"""Read-only client API and isolated importer for external freight feed."""
import hmac
import os
import sqlite3
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from api.verification_gate import require_level, require_admin
from database import external_freight_dal as dal
from services import test_public_market
from services.external_freight_classifier import classify_message
from services.external_freight_dates import DATE_PATTERN, validate_loading_range
from services.owned_telegram_feed import OWNED_SOURCE

class TestMirrorAwareRoute(APIRoute):
    def get_route_handler(self):
        original = super().get_route_handler()

        async def handler(request):
            try:
                return await original(request)
            except RuntimeError as exc:
                if str(exc).startswith('external_feed_test_mirror_'):
                    raise HTTPException(status_code=503, detail={"error": "test_mirror_unavailable"}) from exc
                raise
            except sqlite3.Error as exc:
                if dal.mirror_enabled():
                    raise HTTPException(status_code=503, detail={"error": "test_mirror_unavailable"}) from exc
                raise
        return handler


router = APIRouter(tags=["external-freight"], route_class=TestMirrorAwareRoute)
OWNED_TELEGRAM_SOURCE_ID = "4325478296"  # Telethon peer id; marked Telegram id is -1004325478296.


def feature_enabled():
    return os.getenv("EXTERNAL_FREIGHT_FEED_ENABLED", "false").strip().lower() in {"1", "true", "yes"}


class ImportBatch(BaseModel):
    records: list[dict[str, Any]] = Field(max_length=dal.MAX_BATCH)


class AnalyticsEvent(BaseModel):
    name: str = Field(min_length=1, max_length=40)


def _user_kind(user: dict):
    # The stored account role remains immutable for old clients. New sessions
    # select which direction of the external feed they use through active_role.
    role = (user.get("active_role") or user.get("role") or "").strip().lower()
    if role == "driver":
        return "cargo"
    if role in ("client", "shipper"):
        return "vehicle"
    raise HTTPException(status_code=403, detail={"error": "external_feed_role_required"})


def _ensure_enabled():
    if not feature_enabled():
        raise HTTPException(status_code=404, detail={"error": "external_feed_disabled"})


@router.get("/directory")
def list_carrier_directory(
    query: str = Query("", max_length=120), cursor: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100), user: dict = Depends(require_level(1)),
):
    _ensure_enabled()
    if _user_kind(user) != "vehicle":
        raise HTTPException(status_code=403, detail={"error": "carrier_directory_client_required"})
    if test_public_market.enabled():
        return test_public_market.fetch_carrier_directory(query, cursor, limit)
    from services.carrier_directory import list_contacts
    return list_contacts(query=query, cursor=cursor, limit=limit)


@router.get("/count")
def count_external_feed(include_carriers: bool = Query(False), user: dict = Depends(require_level(1))):
    _ensure_enabled()
    kind = _user_kind(user)
    if test_public_market.enabled():
        source = test_public_market.fetch_external_count(kind, include_carriers=include_carriers and kind == "vehicle")
        return {
            "kind": kind, "count": source["count"], "offer_count": source["offer_count"],
            "carrier_count": source.get("carrier_count", 0), "data_source_id": source["data_source_id"],
            "api_commit_sha": source["api_commit_sha"], "served_at": source["served_at"],
            "source_last_updated_at": source.get("source_last_updated_at"),
        }
    from services.carrier_directory import list_contacts
    extra = list_contacts(limit=1)["total"] if include_carriers and kind == "vehicle" else 0
    revision = dal.mirror_revision()
    offers = dal.count_active_items(kind)
    if revision is not None and dal.mirror_revision() != revision:
        raise HTTPException(status_code=503, detail={"error": "test_mirror_updated_retry"})
    result = {"kind": kind, "count": offers + extra, "offer_count": offers, "carrier_count": extra}
    if revision is not None:
        result["source_snapshot_at"] = revision.split(':', 1)[1]
    return result


@router.get("")
def list_external_feed(
    origin: str | None = Query(None, max_length=240), destination: str | None = Query(None, max_length=240),
    origin_country: str | None = Query(None, min_length=2, max_length=3),
    destination_country: str | None = Query(None, min_length=2, max_length=3),
    body_type: str | None = Query(None, max_length=40), body_query: str | None = Query(None, max_length=80), published_from: str | None = Query(None, max_length=40),
    published_to: str | None = Query(None, max_length=40), currency: str | None = Query(None, min_length=3, max_length=3),
    loading_from: Annotated[str | None, Query(pattern=DATE_PATTERN)] = None,
    loading_to: Annotated[str | None, Query(pattern=DATE_PATTERN)] = None,
    min_price: float | None = Query(None, ge=0), max_price: float | None = Query(None, ge=0),
    sort: str = Query("newest", pattern="^(newest|price_asc|price_desc)$"),
    limit: int = Query(30, ge=1, le=100), cursor: str | None = Query(None, max_length=1000),
    saved_only: bool = Query(False),
    include_carriers: bool = Query(False),
    user: dict = Depends(require_level(1)),
):
    _ensure_enabled()
    if min_price is not None and max_price is not None and min_price > max_price:
        raise HTTPException(status_code=422, detail={"error": "invalid_price_range"})
    if currency and not currency.isalpha():
        raise HTTPException(status_code=422, detail={"error": "invalid_currency"})
    if (min_price is not None or max_price is not None) and not currency:
        raise HTTPException(status_code=422, detail={"error": "currency_required_for_price_filter"})
    if body_type and body_type not in dal.KNOWN_BODY_TYPES:
        raise HTTPException(status_code=422, detail={"error": "invalid_body_type"})
    if published_from and published_to:
        try:
            if dal._utc(published_from) > dal._utc(published_to):
                raise HTTPException(status_code=422, detail={"error": "invalid_date_range"})
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"error": "invalid_date_range"}) from exc
    try:
        validate_loading_range(loading_from, loading_to)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"error": str(exc)}) from exc
    kind = _user_kind(user)
    if test_public_market.enabled():
        return test_public_market.fetch_external_list(kind, locals(), owner_id=user["id"])
    use_carriers = include_carriers and kind == "vehicle" and not saved_only and sort == "newest" and not any((
        origin, destination, origin_country, destination_country, body_type, body_query, published_from, published_to,
        loading_from, loading_to, currency,
        min_price is not None, max_price is not None))
    try:
        if cursor and cursor.startswith("carrier:"):
            if not use_carriers or not cursor[8:].isdigit() or len(cursor) > 30:
                raise ValueError("invalid_directory_cursor")
            from services.carrier_directory import list_contacts
            page = list_contacts(cursor=int(cursor[8:]), limit=limit)
            return {"kind": kind, "items": page["items"], "next_cursor": "carrier:" + str(page["next_cursor"]) if page["next_cursor"] is not None else None}
        result = dal.list_items(kind=kind, origin=origin, destination=destination, body_type=body_type, body_query=body_query,
                              origin_country=origin_country, destination_country=destination_country,
                              published_from=published_from, published_to=published_to, currency=currency,
                              loading_from=loading_from, loading_to=loading_to,
                              min_price=min_price, max_price=max_price, sort=sort, limit=limit, cursor=cursor,
                              owner_id=user["id"], saved_only=saved_only)
        if use_carriers:
            from services.carrier_directory import append_contacts
            return append_contacts(result, limit=limit)
        if loading_from or loading_to:
            result["loading_range"] = {"from": loading_from, "to": loading_to}
        return result
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"error": str(exc)}) from exc


@router.put("/{item_id}/bookmark")
def save_external_item(item_id: str, user: dict = Depends(require_level(1))):
    _ensure_enabled()
    kind = _user_kind(user)
    result = (test_public_market.set_external_bookmark(user["id"], item_id, kind, True)
              if test_public_market.enabled() else dal.set_bookmark(user["id"], item_id, kind, True))
    if result is None:
        raise HTTPException(status_code=404, detail={"error": "external_item_not_found"})
    return result


@router.delete("/{item_id}/bookmark")
def unsave_external_item(item_id: str, user: dict = Depends(require_level(1))):
    _ensure_enabled()
    kind = _user_kind(user)
    result = (test_public_market.set_external_bookmark(user["id"], item_id, kind, False)
              if test_public_market.enabled() else dal.set_bookmark(user["id"], item_id, kind, False))
    if result is None:
        raise HTTPException(status_code=404, detail={"error": "external_item_not_found"})
    return result


@router.post("/events")
def record_external_event(event: AnalyticsEvent, user: dict = Depends(require_level(1))):
    _ensure_enabled()
    _user_kind(user)
    try:
        dal.record_event(event.name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"error": str(exc)}) from exc
    return {"ok": True}


@router.get("/{item_id}")
def get_external_item(item_id: str, user: dict = Depends(require_level(1))):
    _ensure_enabled()
    kind = _user_kind(user)
    if test_public_market.enabled():
        item = test_public_market.fetch_external_detail(kind, item_id)
        item["saved"] = test_public_market.external_bookmark_saved(user["id"], item_id, kind)
        return {"item": item}
    item = dal.get_item(item_id, owner_id=user["id"], expected_kind=kind)
    if not item or item["kind"] != kind:
        raise HTTPException(status_code=404, detail={"error": "external_item_not_found"})
    return {"item": item}


@router.post("/{item_id}/translate")
def translate_external_item(item_id: str, target_lang: str = Query(..., min_length=2, max_length=2), user: dict = Depends(require_level(1))):
    """Совместимый отказ старым клиентам: перевод ленты отключён владельцем."""
    _ensure_enabled()
    kind = _user_kind(user)
    if test_public_market.enabled():
        test_public_market.fetch_external_detail(kind, item_id)
        raise HTTPException(status_code=503, detail={"error": "external_feed_translation_disabled"})
    item = dal.get_item(item_id, owner_id=user["id"], expected_kind=kind)
    if not item or item["kind"] != kind:
        raise HTTPException(status_code=404, detail={"error": "external_item_not_found"})
    raise HTTPException(status_code=503, detail={"error": "external_feed_translation_disabled"})


@router.post("/import")
def import_external_batch(batch: ImportBatch, importer_key: str | None = Header(None, alias="X-External-Importer-Key")):
    _ensure_enabled()
    test_mirror = dal.mirror_enabled()
    if test_mirror and (not batch.records or any(
        str(record.get('origin_source') or '').casefold() != OWNED_SOURCE.casefold()
        or str(record.get('source_id') or '') != OWNED_TELEGRAM_SOURCE_ID for record in batch.records
    )):
        raise HTTPException(status_code=503, detail={"error": "test_mirror_read_only"})
    configured = os.getenv("EXTERNAL_FREIGHT_IMPORTER_KEY", "")
    if not configured or not importer_key or not hmac.compare_digest(configured, importer_key):
        raise HTTPException(status_code=401, detail={"error": "importer_auth_required"})
    # Never trust a client-provided kind alone. Classify the preserved source
    # text. The owner's confirmed group is the one explicit pass-through source;
    # its imported posts remain visible even when route/type/contact parsing is
    # incomplete. Other sources still require an unambiguous classification.
    for record in batch.records:
        classification = classify_message(record.get("original_text", ""))
        owned_source = (
            str(record.get("origin_source") or "").casefold() == OWNED_SOURCE.casefold()
            and str(record.get("source_id") or "") == OWNED_TELEGRAM_SOURCE_ID
        )
        record["classification_status"] = "approved" if owned_source or (
            classification["status"] == "active" and classification["kind"] == record.get("kind")
        ) else "review"
        if classification["status"] == "closed":
            record["status"] = "closed"
    try:
        return {"results": dal.import_records(batch.records, test_owned_import=True) if test_mirror else dal.import_records(batch.records)}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"error": str(exc)}) from exc


@router.post("/{item_id}/hide")
def hide_external_item(item_id: str, admin: dict = Depends(require_admin)):
    _ensure_enabled()
    if dal.mirror_enabled():
        raise HTTPException(status_code=503, detail={"error": "test_mirror_read_only"})
    if not dal.hide_item(item_id, admin.get("id", "operator")):
        raise HTTPException(status_code=404, detail={"error": "external_item_not_found"})
    return {"ok": True, "id": item_id}


@router.post("/{item_id}/approve")
def approve_external_item(item_id: str, admin: dict = Depends(require_admin)):
    """Оператор публикует только карточку, проверенную по оригинальному тексту."""
    _ensure_enabled()
    if dal.mirror_enabled():
        raise HTTPException(status_code=503, detail={"error": "test_mirror_read_only"})
    item = dal.get_item(item_id)
    if not item:
        # Review/expired rows are intentionally omitted from public get_item.
        from database.external_freight_connection import get_conn
        with get_conn() as c:
            row = c.execute("SELECT * FROM external_freight_items WHERE id=? AND status='review'", (item_id,)).fetchone()
        item = dict(row) if row else None
    if not item or not item.get("source_published_at"):
        raise HTTPException(status_code=404, detail={"error": "review_item_not_found"})
    from database.external_freight_connection import get_conn
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET status='active',updated_at=? WHERE id=? AND status='review' AND expires_at>?",
                  (dal._utc().isoformat(), item_id, dal._utc().isoformat()))
        updated = c.execute("SELECT changes()").fetchone()[0] > 0
        if updated:
            c.execute("INSERT INTO external_freight_audit(id,item_id,actor,action,created_at,details) VALUES(?,?,?,?,?,?)",
                      (dal.new_id(), item_id, str(admin.get("id", "operator"))[:120], "approved", dal._utc().isoformat(), "{}"))
    if not updated:
        raise HTTPException(status_code=409, detail={"error": "review_item_expired_or_changed"})
    return {"ok": True, "id": item_id}
