"""Отдельное SQLite-хранилище для внешней ленты. Таблицы не затрагивают сделки UrTruck."""
import hashlib
import json
import sqlite3
import logging
import math
import re
import time
from functools import lru_cache
from datetime import datetime, timedelta, timezone

from database.external_freight_connection import database_path, get_conn, get_test_owned_import_conn, new_id, mirror_enabled, mirror_revision
from services.external_freight_dates import validate_loading_range

MAX_TEXT = 20000
MAX_BATCH = 50
ACTIVE_DAYS = 30
PURGE_BATCH_SIZE = 500
KNOWN_BODY_TYPES = {"tent", "ref", "izoterm", "board", "tipper", "lowboy"}
logger = logging.getLogger(__name__)


def _utc(value=None):
    if value is None:
        return datetime.now(timezone.utc)
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def init_schema(*, tolerate_unavailable_test_mirror=False):
    if mirror_enabled():
        try:
            with get_conn():
                pass
        except Exception as exc:
            if not tolerate_unavailable_test_mirror:
                raise
            # Ошибка тестовой копии не должна останавливать сделки и другие API.
            logger.warning("test_feed_mirror_unavailable error_type=%s", type(exc).__name__)
        return
    with get_conn() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS external_freight_items (
          id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('cargo','vehicle')),
          source_id TEXT NOT NULL, source_message_id TEXT NOT NULL, segment_id TEXT NOT NULL DEFAULT '0',
          source_published_at TEXT, ingested_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          expires_at TEXT, original_text TEXT NOT NULL, source_revision TEXT NOT NULL,
          origin TEXT, destination TEXT, origin_country TEXT, destination_country TEXT,
          origin_folded TEXT, destination_folded TEXT,
          cargo_name TEXT, body_types TEXT, weight REAL, volume REAL,
          vehicle_count INTEGER, loading_date TEXT, ready_text TEXT, amount REAL, currency TEXT,
          price_state TEXT NOT NULL DEFAULT 'unknown' CHECK(price_state IN ('known','negotiable','unknown')),
          contacts TEXT NOT NULL DEFAULT '[]', source_contacts TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'review'
            CHECK(status IN ('active','review','closed','hidden','expired')),
          origin_source TEXT, created_by TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_external_freight_source_segment
          ON external_freight_items(source_id, source_message_id, segment_id);
        CREATE INDEX IF NOT EXISTS ix_external_freight_publication
          ON external_freight_items(kind,status,source_published_at DESC,id DESC,expires_at,ingested_at);
        CREATE INDEX IF NOT EXISTS ix_external_freight_expiry
          ON external_freight_items(status, expires_at);
        CREATE INDEX IF NOT EXISTS ix_external_freight_ingested_purge
          ON external_freight_items(ingested_at,id);
        CREATE INDEX IF NOT EXISTS ix_external_freight_price
          ON external_freight_items(status,currency,amount,id);
        CREATE TABLE IF NOT EXISTS external_freight_item_body_types (
          item_id TEXT NOT NULL, body_type TEXT NOT NULL,
          PRIMARY KEY(item_id,body_type),
          FOREIGN KEY(item_id) REFERENCES external_freight_items(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_external_freight_body_type ON external_freight_item_body_types(body_type,item_id);
        CREATE TABLE IF NOT EXISTS external_freight_bookmarks (
          owner_id TEXT NOT NULL, item_id TEXT NOT NULL, saved_at TEXT NOT NULL,
          PRIMARY KEY(owner_id,item_id),
          FOREIGN KEY(item_id) REFERENCES external_freight_items(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS ix_external_freight_bookmark_item
          ON external_freight_bookmarks(item_id);
        CREATE TABLE IF NOT EXISTS external_freight_audit (
          id TEXT PRIMARY KEY, item_id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
          created_at TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS ix_external_freight_audit_item
          ON external_freight_audit(item_id);
        CREATE TABLE IF NOT EXISTS external_freight_delivery (
          source_id TEXT NOT NULL, source_message_id TEXT NOT NULL, segment_id TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, delivered_at TEXT, last_error TEXT,
          PRIMARY KEY(source_id, source_message_id, segment_id)
        );
        CREATE TABLE IF NOT EXISTS external_freight_expired_sources (
          source_fingerprint TEXT PRIMARY KEY, expired_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS external_freight_metrics (
          event_day TEXT NOT NULL, event_name TEXT NOT NULL, event_count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(event_day,event_name)
        );
        """)
        columns = {row["name"] for row in c.execute("PRAGMA table_info(external_freight_items)").fetchall()}
        for name in ("origin_country", "destination_country", "origin_folded", "destination_folded"):
            if name not in columns:
                c.execute(f"ALTER TABLE external_freight_items ADD COLUMN {name} TEXT")
        if 'source_contacts' not in columns:
            c.execute("ALTER TABLE external_freight_items ADD COLUMN source_contacts TEXT NOT NULL DEFAULT '[]'")
        c.execute("CREATE INDEX IF NOT EXISTS ix_external_freight_origin_route ON external_freight_items(kind,status,origin_folded,source_published_at DESC,id DESC)")
        c.execute("CREATE INDEX IF NOT EXISTS ix_external_freight_destination_route ON external_freight_items(kind,status,destination_folded,source_published_at DESC,id DESC)")
        c.execute("CREATE INDEX IF NOT EXISTS ix_external_freight_source_purge ON external_freight_items(source_published_at,id)")
        _apply_publication_retention(c)


def _source_fingerprint(source_id, source_message_id, segment_id):
    value = "\0".join((str(source_id), str(source_message_id), str(segment_id)))
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _apply_publication_retention(c, now=None):
    """Recompute the 30-day source-based expiry without reopening closures.

    The subsequent purge removes expired feed content and leaves only a
    one-way source-identity digest to prevent a delayed replay from restoring it.
    """
    now = _utc(now)
    rows = c.execute(
        "SELECT id,source_published_at,status,expires_at FROM external_freight_items "
        "WHERE status IN ('active','expired') AND source_published_at IS NOT NULL",
    ).fetchall()
    for row in rows:
        try:
            published = _utc(row["source_published_at"])
        except (TypeError, ValueError):
            continue
        expires = published + timedelta(days=ACTIVE_DAYS)
        expires_at = expires.isoformat()
        status = "expired" if expires <= now else "active"
        if row["status"] != status or row["expires_at"] != expires_at:
            c.execute(
                "UPDATE external_freight_items SET status=?,expires_at=? WHERE id=? AND status IN ('active','expired')",
                (status, expires_at, row["id"]),
            )


def purge_expired_items(now=None):
    """Delete external feed content after its 30-day source-based lifetime."""
    if mirror_enabled():
        return 0
    now = _utc(now)
    cutoff = now - timedelta(days=ACTIVE_DAYS)
    started = time.monotonic()
    with get_conn() as c:
        # Split dated and undated retention queries so both can use their
        # ordered indexes; the previous OR + COALESCE sort scanned all cards.
        dated = c.execute(
            "SELECT id,source_id,source_message_id,segment_id,source_published_at,ingested_at "
            "FROM external_freight_items WHERE source_published_at IS NOT NULL "
            "AND source_published_at<=? ORDER BY source_published_at,id LIMIT ?",
            (cutoff.isoformat(), PURGE_BATCH_SIZE),
        ).fetchall()
        undated = c.execute(
            "SELECT id,source_id,source_message_id,segment_id,source_published_at,ingested_at "
            "FROM external_freight_items INDEXED BY ix_external_freight_ingested_purge "
            "WHERE source_published_at IS NULL "
            "AND ingested_at<=? ORDER BY ingested_at,id LIMIT ?",
            (cutoff.isoformat(), PURGE_BATCH_SIZE),
        ).fetchall()
        rows = sorted(
            (*dated, *undated),
            key=lambda row: (row["source_published_at"] or row["ingested_at"], row["id"]),
        )[:PURGE_BATCH_SIZE]
        if not rows:
            return 0
        item_ids = [row["id"] for row in rows]
        c.executemany(
            "INSERT OR IGNORE INTO external_freight_expired_sources(source_fingerprint,expired_at) VALUES(?,?)",
            [(_source_fingerprint(row["source_id"], row["source_message_id"], row["segment_id"]), now.isoformat())
             for row in rows],
        )
        placeholders = ",".join("?" for _ in item_ids)
        for table in ("external_freight_bookmarks", "external_freight_item_body_types",
                      "external_freight_audit"):
            c.execute(f"DELETE FROM {table} WHERE item_id IN ({placeholders})", item_ids)
        c.executemany(
            "DELETE FROM external_freight_delivery WHERE source_id=? AND source_message_id=? AND segment_id=?",
            [(row["source_id"], row["source_message_id"], row["segment_id"]) for row in rows],
        )
        c.execute(f"DELETE FROM external_freight_items WHERE id IN ({placeholders})", item_ids)
        removed = len(rows)
    duration_ms = round((time.monotonic() - started) * 1000)
    logger.info("external_feed_retention_batch removed=%d duration_ms=%d", removed, duration_ms)
    return removed


def count_active_items(kind: str) -> int:
    """Тот же срок видимости, что у публичной ленты; без страниц и закладок."""
    if kind not in {"cargo", "vehicle"}:
        raise ValueError("invalid_feed_kind")
    with get_conn() as c:
        return c.execute(
            "SELECT COUNT(*) FROM external_freight_items WHERE kind=? AND status='active' AND expires_at>?",
            (kind, _utc().isoformat()),
        ).fetchone()[0]


def normalize_record(raw: dict, *, require_reviewed=True):
    if not isinstance(raw, dict):
        raise ValueError("record_must_be_object")
    if not isinstance(raw.get("original_text"), str):
        raise ValueError("invalid_original_text")
    segment_text = raw["original_text"]
    if not segment_text.strip() or len(segment_text) > MAX_TEXT:
        raise ValueError("invalid_original_text")
    # Классификация уже проверила блок до DAL. Существующее поле БД хранит
    # полный исходник для старых и новых клиентов, без новой схемы/миграции.
    text = raw.get("source_text", segment_text)
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
        raise ValueError("invalid_source_text")
    kind = raw.get("kind")
    status = raw.get("status", "active")
    if kind not in {"cargo", "vehicle"}:
        status = "review"
        kind = "cargo"
    if status not in {"active", "review", "closed", "hidden"}:
        raise ValueError("invalid_status")
    if require_reviewed and raw.get("classification_status") != "approved" and status != "closed":
        status = "review"
    published = _utc(raw.get("source_published_at")) if raw.get("source_published_at") else None
    now = _utc()
    if published is None:
        status = "review"
    elif published > now + timedelta(minutes=5):
        status = "review"
    item_id = str(raw.get("id") or new_id())
    source_id = str(raw.get("source_id") or "")
    source_message_id = str(raw.get("source_message_id") or "")
    segment_id = str(raw.get("segment_id") or "0")
    if len(item_id) > 80 or len(source_id) > 120 or len(source_message_id) > 160 or len(segment_id) > 80:
        raise ValueError("source_identity_too_long")
    if not source_id or not source_message_id:
        raise ValueError("source_identity_required")
    try:
        amount = None if raw.get("amount") is None else float(raw["amount"])
        weight = None if raw.get("weight") is None else float(raw["weight"])
        volume = None if raw.get("volume") is None else float(raw["volume"])
        vehicle_count = None if raw.get("vehicle_count") is None else int(raw["vehicle_count"])
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("invalid_numeric_field") from exc
    if any(x is not None and (not math.isfinite(x) or x < 0 or x > 1_000_000_000) for x in (amount, weight, volume)):
        raise ValueError("numeric_field_out_of_range")
    if vehicle_count is not None and (float(raw["vehicle_count"]) != vehicle_count or not 1 <= vehicle_count <= 10000):
        raise ValueError("invalid_vehicle_count")
    currency = str(raw.get("currency") or "").strip().upper() or None
    if currency and (len(currency) != 3 or not currency.isalpha()):
        raise ValueError("invalid_currency")
    price_state = raw.get("price_state") or ("known" if amount is not None and currency else "unknown")
    if price_state not in {"known", "negotiable", "unknown"}:
        raise ValueError("invalid_price_state")
    if price_state == "known" and (amount is None or not currency or not currency.isalpha() or len(currency) != 3):
        raise ValueError("price_requires_amount_and_currency")
    if price_state == "known" and amount <= 0:
        raise ValueError("known_price_must_be_positive")
    bodies = raw.get("body_types") or []
    if not isinstance(bodies, list) or len(bodies) > 12 or any(not isinstance(x, str) or len(x) > 40 for x in bodies):
        raise ValueError("invalid_body_types")
    if any(x not in KNOWN_BODY_TYPES for x in bodies):
        status = "review"
        bodies = [x for x in bodies if x in KNOWN_BODY_TYPES]
    contacts = raw.get("contacts") or []
    if not isinstance(contacts, list) or len(contacts) > 20 or any(not isinstance(x, str) or len(x) > 200 for x in contacts):
        raise ValueError("invalid_contacts")
    source_contacts = raw.get('source_contacts') or []
    if not isinstance(source_contacts, list) or len(source_contacts) > 20 or any(not isinstance(x, str) or len(x) > 200 for x in source_contacts):
        raise ValueError('invalid_source_contacts')
    source_revision = str(raw.get("source_revision") or "")
    if len(source_revision) > 160:
        raise ValueError("source_revision_too_long")
    revision = hashlib.sha256((source_revision + "\0" + text).encode("utf-8")).hexdigest()
    origin_country = _bounded(raw.get("origin_country"), 3).upper() if raw.get("origin_country") else None
    destination_country = _bounded(raw.get("destination_country"), 3).upper() if raw.get("destination_country") else None
    if any(code and not re.fullmatch(r"[A-Z]{2,3}", code) for code in (origin_country, destination_country)):
        raise ValueError("invalid_country_code")
    return {
        "id": item_id, "kind": kind, "source_id": source_id, "source_message_id": source_message_id,
        "segment_id": segment_id, "source_published_at": published.isoformat() if published else None, "ingested_at": now.isoformat(),
        "updated_at": now.isoformat(), "expires_at": (published + timedelta(days=ACTIVE_DAYS)).isoformat() if published else None,
        "original_text": text, "source_revision": revision,
        "origin": _bounded(raw.get("origin"), 240), "destination": _bounded(raw.get("destination"), 240),
        "origin_country": origin_country, "destination_country": destination_country,
        "origin_folded": (_bounded(raw.get("origin"), 240) or "").casefold(),
        "destination_folded": (_bounded(raw.get("destination"), 240) or "").casefold(),
        "cargo_name": _bounded(raw.get("cargo_name"), 240), "body_types": json.dumps(bodies, ensure_ascii=False),
        "weight": weight, "volume": volume, "vehicle_count": vehicle_count,
        "loading_date": _bounded(raw.get("loading_date"), 80), "ready_text": _bounded(raw.get("ready_text"), 240),
        "amount": amount, "currency": currency, "price_state": price_state,
        "contacts": json.dumps(contacts, ensure_ascii=False), "source_contacts": json.dumps(source_contacts, ensure_ascii=False), "status": "expired" if status == "active" and published and published + timedelta(days=ACTIVE_DAYS) <= now else status,
        "origin_source": _bounded(raw.get("origin_source"), 120), "created_by": _bounded(raw.get("created_by"), 120),
    }


def _bounded(value, limit):
    if value is None:
        return None
    value = str(value).strip()
    if len(value) > limit:
        raise ValueError("text_field_too_long")
    return value or None


def import_records(records, *, test_owned_import=False):
    if mirror_enabled() and not test_owned_import:
        raise RuntimeError('external_feed_test_mirror_read_only')
    if test_owned_import:
        from services.owned_telegram_feed import OWNED_SOURCE
        if not mirror_enabled() or not isinstance(records, list) or any(
            str(record.get('origin_source') or '').casefold() != OWNED_SOURCE.casefold()
            or str(record.get('source_id') or '') != '4325478296' for record in records
        ):
            raise ValueError('test_owned_import_only')
    if not isinstance(records, list) or len(records) > MAX_BATCH:
        raise ValueError("invalid_batch_size")
    normalized_batch = [normalize_record(raw) for raw in records]
    results = []
    columns = ["kind", "source_published_at", "ingested_at", "updated_at", "expires_at", "original_text", "source_revision", "origin", "destination", "origin_country", "destination_country", "origin_folded", "destination_folded", "cargo_name", "body_types", "weight", "volume", "vehicle_count", "loading_date", "ready_text", "amount", "currency", "price_state", "contacts", "source_contacts", "status", "origin_source", "created_by"]
    with (get_test_owned_import_conn() if test_owned_import else get_conn()) as c:
        for values in normalized_batch:
            fingerprint = _source_fingerprint(values["source_id"], values["source_message_id"], values["segment_id"])
            too_old = (values["source_published_at"] and
                       _utc(values["source_published_at"]) <= _utc() - timedelta(days=ACTIVE_DAYS))
            previously_expired = c.execute(
                "SELECT 1 FROM external_freight_expired_sources WHERE source_fingerprint=?", (fingerprint,)
            ).fetchone()
            if too_old or previously_expired:
                c.execute(
                    "INSERT OR IGNORE INTO external_freight_expired_sources(source_fingerprint,expired_at) VALUES(?,?)",
                    (fingerprint, _utc().isoformat()),
                )
                results.append({"id": values["id"], "result": "expired", "status": "expired"})
                continue
            current = c.execute("SELECT * FROM external_freight_items WHERE source_id=? AND source_message_id=? AND segment_id=?", (values["source_id"], values["source_message_id"], values["segment_id"])).fetchone()
            if current:
                values["id"] = current["id"]
                # Replay/edit must keep its original admission time so a new
                # ingest cannot move the row into an in-progress cursor snapshot.
                values["ingested_at"] = current["ingested_at"]
                if current["source_published_at"]:
                    values["source_published_at"] = current["source_published_at"]
                    values["expires_at"] = (_utc(current["source_published_at"])
                                             + timedelta(days=ACTIVE_DAYS)).isoformat()
                elif current["expires_at"]:
                    values["expires_at"] = current["expires_at"]
                unchanged = all(values[key] == current[key] for key in columns
                                if key not in {"status", "ingested_at", "updated_at", "expires_at", "source_published_at"})
                if current["status"] in {"hidden", "closed"} or (
                        current["status"] == "active" and values["status"] == "review" and unchanged):
                    values["status"] = current["status"]
                if values["status"] == "closed":
                    values["kind"] = current["kind"]
                if values["status"] == "active" and (not values["expires_at"] or _utc(values["expires_at"]) <= _utc()):
                    values["status"] = "expired"
                assignments = ",".join(f"{key}=?" for key in columns)
                c.execute(f"UPDATE external_freight_items SET {assignments} WHERE id=?", [values[key] for key in columns] + [values["id"]])
                action = "updated" if not unchanged or values["status"] != current["status"] else "replayed"
            else:
                all_columns = ["id", "source_id", "source_message_id", "segment_id"] + columns
                c.execute(f"INSERT INTO external_freight_items ({','.join(all_columns)}) VALUES ({','.join('?' for _ in all_columns)})", [values[k] for k in all_columns])
                action = "created"
            c.execute("INSERT INTO external_freight_audit(id,item_id,actor,action,created_at,details) VALUES(?,?,?,?,?,?)", (new_id(), values["id"], "importer", action, _utc().isoformat(), "{}"))
            c.execute("DELETE FROM external_freight_item_body_types WHERE item_id=?", (values["id"],))
            c.executemany("INSERT INTO external_freight_item_body_types(item_id,body_type) VALUES(?,?)", [(values["id"], body) for body in json.loads(values["body_types"])])
            results.append({"id": values["id"], "result": action, "status": values["status"]})
    return results


@lru_cache(maxsize=512)
def _source_contacts(text):
    from services.external_freight_parser import block_contacts
    return tuple(block_contacts(text or ""))


def _serialize(row):
    item = dict(row)
    item.pop("origin_folded", None)
    item.pop("destination_folded", None)
    for key in ("body_types", "contacts", "source_contacts"):
        try:
            item[key] = json.loads(item[key] or "[]")
        except (TypeError, ValueError):
            item[key] = []
    # Контакты других блоков не приписываем этому маршруту. Они доступны
    # отдельно как контакты полного исходника, в том числе для старых строк БД.
    from services.external_freight_parser import _phone_identity
    assigned = {_phone_identity(value) for value in item["contacts"]}
    source_contacts = []
    for value in (*item['source_contacts'], *_source_contacts(item.get('original_text'))):
        identity = _phone_identity(value)
        if identity and identity not in assigned:
            source_contacts.append(value)
            assigned.add(identity)
    item['source_contacts'] = source_contacts
    return item


def _mirror_missing_bookmarks(owner_id, kind, after, limit):
    with get_conn() as c:
        return [row[0] for row in c.execute(
            "SELECT b.item_id FROM external_freight_bookmarks b "
            "WHERE b.owner_id=? AND b.kind=? AND b.item_id>? "
            "AND NOT EXISTS (SELECT 1 FROM main.external_freight_items i WHERE i.id=b.item_id AND i.kind=b.kind) "
            "ORDER BY b.item_id LIMIT ?", (str(owner_id), kind, after, limit))]


def _legacy_saved_cards(ids, kind):
    """Возвращает только уже проверенные закладки владельца из старой QA-базы."""
    if not ids:
        return []
    with sqlite3.connect(database_path().as_uri() + '?mode=ro', uri=True, timeout=5) as legacy:
        legacy.row_factory = sqlite3.Row
        cards = []
        for item_id in ids:
            row = legacy.execute(
                "SELECT * FROM external_freight_items WHERE id=? AND kind=? AND status IN ('active','expired','closed')",
                (item_id, kind),
            ).fetchone()
            if row:
                item = _serialize(row)
                item['saved'] = True
                if item['status'] == 'active' and item.get('expires_at') and item['expires_at'] <= _utc().isoformat():
                    item['status'] = 'expired'
            else:
                item = {'id': item_id, 'kind': kind, 'status': 'unavailable', 'saved': True}
            cards.append(item)
        return cards


def _mirror_missing_cursor(kind, sort, filters, snapshot, after):
    import base64
    raw = json.dumps({'kind': kind, 'sort': sort, 'filters': filters, 'snapshot': snapshot,
                      'stage': 'test_missing', 'after': after}, separators=(',', ':')).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def list_items(*, kind, origin=None, destination=None, body_type=None, body_query=None, published_from=None, published_to=None,
               loading_from=None, loading_to=None,
               origin_country=None, destination_country=None, currency=None, min_price=None, max_price=None,
               sort="newest", limit=30, cursor=None, owner_id=None, saved_only=False):
    validate_loading_range(loading_from, loading_to)
    loading_range = {key: value for key, value in (
        ("loading_from", loading_from), ("loading_to", loading_to)
    ) if value is not None}
    now = _utc().isoformat()
    snapshot_at = now
    last_date = last_id = None
    decoded = {}
    revision = mirror_revision()
    cursor_filters = {
        "owner_id": str(owner_id) if owner_id is not None else None, "saved_only": bool(saved_only),
        "origin": origin, "destination": destination, "body_type": body_type,
        **({"body_query": body_query} if body_query else {}),
        "origin_country": origin_country.upper() if origin_country else None,
        "destination_country": destination_country.upper() if destination_country else None,
        "published_from": published_from, "published_to": published_to,
        **loading_range,
        "currency": currency.upper() if currency else None,
        "min_price": min_price, "max_price": max_price,
    }
    if revision is not None:
        cursor_filters["mirror_revision"] = revision
    include_missing = bool(revision is not None and saved_only and owner_id and not any((
        origin, destination, body_type, body_query, published_from, published_to, loading_range,
        origin_country, destination_country, currency, min_price is not None, max_price is not None)))
    if cursor:
        try:
            decoded = json.loads(__import__("base64").urlsafe_b64decode(cursor + "==").decode())
            if decoded["kind"] != kind or decoded.get("sort", "newest") != sort:
                raise ValueError
            if decoded.get("filters") != cursor_filters:
                raise ValueError
            if decoded.get("stage") == "test_missing":
                if not include_missing or not isinstance(decoded.get("after"), str) or len(decoded["after"]) > 240:
                    raise ValueError
                cap = min(max(int(limit), 1), 100)
                missing = _mirror_missing_bookmarks(owner_id, kind, decoded["after"], cap + 1)
                page = missing[:cap]
                next_missing = _mirror_missing_cursor(kind, sort, cursor_filters, decoded["snapshot"], page[-1]) if len(missing) > cap else None
                legacy_cards = _legacy_saved_cards(page, kind)
                if mirror_revision() != revision:
                    raise ValueError
                return {"items": legacy_cards,
                        "next_cursor": next_missing, "has_more": bool(next_missing), "snapshot_at": decoded["snapshot"],
                        "sort_applied": sort, "price_sort_available": False, "price_currencies": [],
                        "sort_error": None, "source_snapshot_at": revision.split(':', 1)[1]}
            snapshot_at, last_date, last_id = decoded["snapshot"], decoded["date"], decoded["id"]
            if decoded.get("unpriced") and decoded.get("effective_sort", sort).startswith("price_"):
                if not isinstance(decoded.get("publication"), str):
                    raise ValueError
                _utc(decoded["publication"])
        except Exception as exc:
            raise ValueError("invalid_cursor") from exc
    clauses = ["kind=?", "ingested_at<=?"]
    params = [kind, snapshot_at]
    items_source = "external_freight_items"
    source_params = []
    if saved_only:
        if not owner_id:
            raise ValueError("bookmark_owner_required")
        bookmark_filter = "owner_id=?"
        source_params.append(str(owner_id))
        if revision is not None:
            bookmark_filter += " AND kind=?"
            source_params.append(kind)
        # CROSS JOIN сохраняет порядок обхода: сначала закладки владельца,
        # затем точечное чтение карточек по первичному ключу.
        items_source = (
            f"(SELECT item_id FROM external_freight_bookmarks WHERE {bookmark_filter}) AS owned_bookmarks "
            "CROSS JOIN external_freight_items ON external_freight_items.id=owned_bookmarks.item_id"
        )
    else:
        clauses.extend(["status='active'", "expires_at>?"])
        params.append(now)
    for field, value in (("origin_folded", origin), ("destination_folded", destination)):
        if value:
            clauses.append(f"{field} LIKE ?")
            params.append(f"{str(value).strip().casefold()}%")
    if origin_country:
        clauses.append("origin_country=?")
        params.append(origin_country.upper())
    if destination_country:
        clauses.append("destination_country=?")
        params.append(destination_country.upper())
    if body_type:
        clauses.append("EXISTS (SELECT 1 FROM external_freight_item_body_types b WHERE b.item_id=external_freight_items.id AND b.body_type=?)")
        params.append(body_type)
    if body_query:
        escaped = str(body_query).strip().casefold().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        clauses.append("(EXISTS (SELECT 1 FROM external_freight_item_body_types b WHERE b.item_id=external_freight_items.id AND CASEFOLD(b.body_type) LIKE ? ESCAPE '\\') OR CASEFOLD(original_text) LIKE ? ESCAPE '\\')")
        params.extend([pattern, pattern])
    if published_from:
        clauses.append("source_published_at>=?")
        params.append(_utc(published_from).isoformat())
    if published_to:
        clauses.append("source_published_at<=?")
        params.append(_utc(published_to).isoformat())
    if loading_from:
        clauses.append("EXTERNAL_LOADING_DAY(loading_date)>=?")
        params.append(loading_from)
    if loading_to:
        clauses.append("EXTERNAL_LOADING_DAY(loading_date)<=?")
        params.append(loading_to)
    if currency:
        clauses.append("currency=?")
        params.append(currency.upper())
    if min_price is not None:
        clauses.append("amount>=?")
        params.append(min_price)
    if max_price is not None:
        clauses.append("amount<=?")
        params.append(max_price)
    # The count is for the full filtered result set, not this cursor page.
    # Keep a copy before adding keyset pagination predicates below.
    count_clauses = tuple(clauses)
    count_params = tuple(params)
    sort_error = None
    price_currencies = []
    effective_sort = sort
    if sort.startswith("price_"):
        with get_conn() as c:
            currency_rows = c.execute(
                f"SELECT DISTINCT currency FROM {items_source} WHERE {' AND '.join(clauses)} "
                "AND price_state='known' AND amount IS NOT NULL AND currency IS NOT NULL ORDER BY currency",
                (*source_params, *params),
            ).fetchall()
            price_currencies = [str(row[0]).upper() for row in currency_rows]
        if not currency and len(price_currencies) != 1:
            effective_sort = "newest"
            sort_error = "mixed_currency" if len(price_currencies) > 1 else "price_unavailable"
    # Порядок фиксируется на весь курсор: новая валюта между страницами
    # не должна превращать ценовой курсор в курсор даты.
    if decoded.get("effective_sort") in {"newest", "price_asc", "price_desc"}:
        effective_sort = decoded["effective_sort"]
        sort_error = decoded.get("sort_error")
    known = "(price_state='known' AND amount IS NOT NULL AND currency IS NOT NULL)"
    unknown = f"NOT {known}"
    if last_id and effective_sort.startswith("price_") and decoded.get("unpriced"):
        if decoded.get("publication") is None:
            clauses.append(f"({unknown} AND source_published_at IS NULL AND id<?)")
            params.append(last_id)
        else:
            clauses.append(f"({unknown} AND (source_published_at<? OR (source_published_at=? AND id<?)))")
            params.extend([decoded["publication"], decoded["publication"], last_id])
    elif last_id and last_date is None and effective_sort == "newest":
        # SQLite places NULL publication dates after known dates in DESC order.
        # Continue within that final group by the stable descending ID key.
        clauses.append("source_published_at IS NULL AND id<?")
        params.append(last_id)
    elif last_date is not None and last_id:
        if effective_sort == "price_asc":
            clauses.append(f"({unknown} OR ({known} AND (amount>? OR (amount=? AND id>?))))")
            params.extend([float(last_date), float(last_date), last_id])
        elif effective_sort == "price_desc":
            clauses.append(f"({unknown} OR ({known} AND (amount<? OR (amount=? AND id<?))))")
            params.extend([float(last_date), float(last_date), last_id])
        else:
            # NULL publication dates sort last in DESC order, so they must be
            # included after every cursor with a known publication timestamp.
            clauses.append("(source_published_at IS NULL OR source_published_at<? OR (source_published_at=? AND id<?))")
            params.extend([last_date, last_date, last_id])
    order = "source_published_at DESC, id DESC"
    if effective_sort.startswith("price_"):
        direction = "ASC" if effective_sort == "price_asc" else "DESC"
        order = (f"CASE WHEN {known} THEN 0 ELSE 1 END ASC, "
                 f"CASE WHEN {known} THEN amount END {direction}, "
                 f"CASE WHEN {known} THEN id END {direction}, source_published_at DESC,id DESC")
    # The expiry index makes the planner sort every matching row before it can
    # return the first page. For the unfiltered newest feed, use the existing
    # publication index, which already provides the requested ordering.
    has_feed_filters = any((
        origin, destination, body_type, body_query, published_from,
        published_to, loading_range, origin_country, destination_country, currency,
        min_price is not None, max_price is not None,
    ))
    page_index_hint = (
        " INDEXED BY ix_external_freight_publication"
        if effective_sort == "newest" and not saved_only and not has_feed_filters
        else ""
    )
    with get_conn() as c:
        total = c.execute(
            f"SELECT COUNT(*) FROM {items_source} WHERE {' AND '.join(count_clauses)}",
            (*source_params, *count_params),
        ).fetchone()[0]
        rows = c.execute(
            f"SELECT external_freight_items.* FROM {items_source}{page_index_hint} "
            f"WHERE {' AND '.join(clauses)} ORDER BY {order} LIMIT ?",
            (*source_params, *params, min(max(int(limit), 1), 100) + 1),
        ).fetchall()
    has_more = len(rows) > min(max(int(limit), 1), 100)
    rows = rows[:min(max(int(limit), 1), 100)]
    next_cursor = None
    if has_more and rows:
        import base64
        final = rows[-1]
        cursor_value = final["amount"] if effective_sort.startswith("price_") else final["source_published_at"]
        unpriced = final["price_state"] != "known" or final["amount"] is None or final["currency"] is None
        raw = json.dumps({"kind": kind, "sort": sort, "filters": cursor_filters, "snapshot": snapshot_at,
                          "date": cursor_value, "id": final["id"], "effective_sort": effective_sort,
                          "sort_error": sort_error, "unpriced": unpriced, "publication": final["source_published_at"]}, separators=(",", ":")).encode()
        next_cursor = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    saved_ids = set()
    if owner_id and rows:
        # Не скачиваем все закладки владельца ради страницы из 30 карточек.
        placeholders = ",".join("?" for _ in rows)
        with get_conn() as c:
            kind_filter = " AND kind=?" if revision is not None else ""
            args = (str(owner_id), *(row["id"] for row in rows), *((kind,) if revision is not None else ()))
            saved_ids = {r[0] for r in c.execute(f"SELECT item_id FROM external_freight_bookmarks WHERE owner_id=? AND item_id IN ({placeholders}){kind_filter}", args)}
    items = []
    for row in rows:
        if row["status"] in {"hidden", "review"}:
            if revision is not None and saved_only and row['id'] in saved_ids:
                item = _legacy_saved_cards([row['id']], kind)[0]
            else:
                item = {"id": row["id"], "kind": row["kind"], "status": "unavailable", "saved": True}
        else:
            item = _serialize(row)
            item["saved"] = row["id"] in saved_ids
            if item["status"] == "active" and item["expires_at"] and item["expires_at"] <= now:
                item["status"] = "expired"
        items.append(item)
    if include_missing and not next_cursor:
        cap = min(max(int(limit), 1), 100)
        remaining = cap - len(items)
        missing = _mirror_missing_bookmarks(owner_id, kind, '', remaining + 1)
        page = missing[:remaining]
        items.extend(_legacy_saved_cards(page, kind))
        if len(missing) > remaining:
            next_cursor = _mirror_missing_cursor(kind, sort, cursor_filters, snapshot_at, page[-1] if page else '')
        has_more = bool(next_cursor)
    if revision is not None and mirror_revision() != revision:
        raise ValueError("test_mirror_updated_retry")
    result = {"items": items, "total": int(total), "next_cursor": next_cursor, "has_more": has_more, "snapshot_at": snapshot_at,
              "sort_applied": effective_sort, "price_sort_available": len(price_currencies) == 1,
              "price_currencies": price_currencies, "sort_error": sort_error}
    if revision is not None:
        result["source_snapshot_at"] = revision.split(':', 1)[1]
    return result


def set_bookmark(owner_id, item_id, kind, saved):
    """Явное идемпотентное состояние; владелец приходит только из auth."""
    revision = mirror_revision()
    with get_conn() as c:
        if revision is not None:
            # Публикатор использует ту же блокировку state во время замены snapshot.
            c.execute("BEGIN IMMEDIATE")
            if mirror_revision() != revision:
                raise RuntimeError("external_feed_test_mirror_updated_retry")
        row = c.execute("SELECT kind,status,expires_at FROM external_freight_items WHERE id=?", (item_id,)).fetchone()
        existing = c.execute("SELECT kind FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?" if revision is not None else
                             "SELECT 1 FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?", (str(owner_id), item_id)).fetchone()
        if revision is not None and existing and existing["kind"] != kind:
            return None
        if not row or row["kind"] != kind:
            if revision is not None and not saved and existing and existing["kind"] == kind:
                c.execute("DELETE FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?", (str(owner_id), item_id))
                if mirror_revision() != revision:
                    raise RuntimeError("external_feed_test_mirror_updated_retry")
                return {"id": item_id, "saved": False}
            return None
        if saved:
            if not existing and (row["status"] != "active" or not row["expires_at"] or row["expires_at"] <= _utc().isoformat()):
                return None
            if revision is not None:
                c.execute("INSERT OR IGNORE INTO external_freight_bookmarks(owner_id,item_id,saved_at,kind) VALUES(?,?,?,?)", (str(owner_id), item_id, _utc().isoformat(), kind))
            else:
                c.execute("INSERT OR IGNORE INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)", (str(owner_id), item_id, _utc().isoformat()))
        else:
            c.execute("DELETE FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?", (str(owner_id), item_id))
        if revision is not None and mirror_revision() != revision:
            raise RuntimeError("external_feed_test_mirror_updated_retry")
    return {"id": item_id, "saved": bool(saved)}


def get_item(item_id, owner_id=None, expected_kind=None):
    revision = mirror_revision()
    kind_filter = " AND b.kind=external_freight_items.kind" if revision is not None else ""
    with get_conn() as c:
        row = c.execute("""SELECT * FROM external_freight_items WHERE id=?
          AND status IN ('active','expired','closed')
          AND ((status='active' AND expires_at>?) OR EXISTS (
            SELECT 1 FROM external_freight_bookmarks b
            WHERE b.item_id=external_freight_items.id AND b.owner_id=?""" + kind_filter + "))",
          (item_id, _utc().isoformat(), str(owner_id) if owner_id is not None else "")).fetchone()
        if row and expected_kind and row['kind'] != expected_kind:
            row = None
        legacy_saved = bool(revision is not None and owner_id and not row and c.execute(
            "SELECT 1 FROM external_freight_bookmarks WHERE owner_id=? AND item_id=? AND (? IS NULL OR kind=?)",
            (str(owner_id), item_id, expected_kind, expected_kind),
        ).fetchone())
    if row:
        return _serialize(row)
    if not legacy_saved:
        return None
    # The old QA feed remains read-only and is only available for the owner's
    # existing bookmark; it never contributes items to the public mirror.
    with sqlite3.connect(database_path().as_uri() + '?mode=ro', uri=True, timeout=5) as legacy:
        legacy.row_factory = sqlite3.Row
        row = legacy.execute("SELECT * FROM external_freight_items WHERE id=? AND (? IS NULL OR kind=?) AND status IN ('active','expired','closed')", (item_id, expected_kind, expected_kind)).fetchone()
        item = _serialize(row) if row else None
        if item and item['status'] == 'active' and item.get('expires_at') and item['expires_at'] <= _utc().isoformat():
            item['status'] = 'expired'
    if mirror_revision() != revision:
        raise RuntimeError('external_feed_test_mirror_updated_retry')
    return item


def hide_item(item_id, actor):
    if mirror_enabled():
        raise RuntimeError('external_feed_test_mirror_read_only')
    with get_conn() as c:
        cur = c.execute("UPDATE external_freight_items SET status='hidden',updated_at=? WHERE id=? AND status!='hidden'", (_utc().isoformat(), item_id))
        if cur.rowcount:
            c.execute("INSERT INTO external_freight_audit(id,item_id,actor,action,created_at,details) VALUES(?,?,?,?,?,?)", (new_id(), item_id, str(actor)[:120], "hidden", _utc().isoformat(), "{}"))
        return cur.rowcount > 0


ALLOWED_EVENTS = {"feed_open", "filter_apply", "card_expand", "contact_copy", "own_listing_entry"}


def record_event(event_name):
    if event_name not in ALLOWED_EVENTS:
        raise ValueError("invalid_event")
    day = _utc().date().isoformat()
    with get_conn() as c:
        c.execute("INSERT INTO external_freight_metrics(event_day,event_name,event_count) VALUES(?,?,1) ON CONFLICT(event_day,event_name) DO UPDATE SET event_count=event_count+1", (day, event_name))
