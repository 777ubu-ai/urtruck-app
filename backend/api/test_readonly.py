"""Узкий публичный источник production для изолированной тестовой среды."""
from datetime import datetime, timezone
from pathlib import Path
import os
import re

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request

from database import external_freight_dal as feed_dal
from services.external_freight_dates import DATE_PATTERN, validate_loading_range
from services.test_readonly_auth import authorize_test_readonly

router = APIRouter(tags=["test-readonly-source"])
DATA_SOURCE_ID = "production-public-market-v1"
_MARKET_FIELDS = {
    "cargos": frozenset({
        "id", "owner_id", "from_city", "to_city", "cargo_desc", "cargo_type",
        "weight_tons", "volume_m3", "price", "currency", "payment_type", "pickup_date",
        "photos", "bids_count", "status", "created_at", "published_at", "from_country",
        "from_point_type", "from_point_name", "to_country", "to_point_type", "to_point_name",
    }),
    "trips": frozenset({
        "id", "driver_id", "driver_name", "from_city", "to_city", "transit", "truck_type",
        "capacity_tons", "available_m3", "price", "currency", "departure", "arrival",
        "status", "created_at", "published_at", "from_country", "from_point_type",
        "from_point_name", "to_country", "to_point_type", "to_point_name", "driver_verified",
        "driver_rating", "driver_reviews_count",
    }),
}
_MARKET_DETAIL_FIELDS = {
    "cargos": _MARKET_FIELDS["cargos"] | frozenset({
        "owner_name", "owner_rating", "owner_reviews_count", "owner_verified", "taken_by", "updated_at",
    }),
    "trips": _MARKET_FIELDS["trips"] | frozenset({
        "driver_display_name", "booked_by", "vehicle_id", "updated_at",
    }),
}
_FEED_FIELDS = frozenset({
    "id", "kind", "source_published_at", "expires_at", "status", "origin", "destination",
    "origin_country", "destination_country", "cargo_name", "body_types", "weight", "volume",
    "vehicle_count", "loading_date", "ready_text", "amount", "currency", "price_state",
    "updated_at", "original_text", "contacts",
})

_CARRIER_FIELDS = frozenset({
    "id", "kind", "record_type", "name", "phones", "emails", "city", "country",
    "transport_type", "notes", "availability", "contact_verification", "sources",
    "imported_at", "directory_sequence", "status", "expires_at", "source_published_at",
})


def _carrier_response(item):
    if not isinstance(item, dict) or item.get("kind") != "carrier_contact":
        raise HTTPException(status_code=503, detail="readonly_source_invalid_card")
    return {key: value for key, value in item.items() if key in _CARRIER_FIELDS}


def _sha():
    configured = os.getenv("URTRUCK_TEST_READONLY_ROUTE_SHA", "").strip()
    if re.fullmatch(r"[0-9a-f]{40}", configured):
        return configured
    try:
        value = (Path(__file__).resolve().parents[1] / "RELEASE_SHA").read_text(encoding="utf-8").strip()
    except OSError:
        value = ""
    return value if re.fullmatch(r"[0-9a-f]{40}", value) else "unknown"


def _meta():
    return {
        "data_source_id": DATA_SOURCE_ID,
        "api_commit_sha": _sha(),
        "served_at": datetime.now(timezone.utc).isoformat(),
    }


def _market_response(kind, result):
    if not isinstance(result, dict) or not isinstance(result.get(kind), list):
        raise HTTPException(status_code=503, detail="readonly_source_invalid_response")
    cards = []
    for card in result[kind]:
        if not isinstance(card, dict) or not isinstance(card.get("id"), str):
            raise HTTPException(status_code=503, detail="readonly_source_invalid_card")
        cards.append({key: value for key, value in card.items() if key in _MARKET_FIELDS[kind]})
    return {
        **_meta(),
        **{key: result[key] for key in ("total", "next_offset", "page_count", "has_more", "search_contract") if key in result},
        kind: cards,
    }


def _count_public_market(kind, filters):
    """Подсчитывает тот же активный публичный набор без загрузки карточек."""
    from api import marketplace

    if kind == "cargos":
        table, item_type, date_column = "cargos", "cargo", "pickup_date"
        text_fields = ("cargo_desc", "from_city", "to_city", "cargo_type")
        unavailable_column = "taken_by"
    elif kind == "trips":
        table, item_type, date_column = "trips", "trip", "departure"
        text_fields = ("driver_name", "from_city", "to_city", "truck_type")
        unavailable_column = "booked_by"
    else:
        raise ValueError("invalid_market_kind")

    where = ["status = ?"]
    values = ["active"]
    for field, parameter in (("from_city", "from_city"), ("to_city", "to_city")):
        value = filters.get(parameter)
        if value:
            where.append(f"{field} LIKE ?")
            values.append(f"%{value}%")
    type_field = "cargo_type" if kind == "cargos" else "truck_type"
    type_value = filters.get(type_field)
    if type_value:
        where.append(f"{type_field} = ?")
        values.append(type_value)
    for field in ("from_country", "to_country"):
        value = filters.get(field)
        if value:
            where.append(f"UPPER({field}) = ?")
            values.append(value.upper())
    for field in ("from_point_type", "to_point_type"):
        value = filters.get(field)
        if value:
            where.append(f"{field} = ?")
            values.append(value.lower())

    search_where, search_values, _ = marketplace._public_search_filters(
        table=table, date_column=date_column, item_type=item_type,
        date_from=filters.get("date_from", ""), date_to=filters.get("date_to", ""),
        min_price=filters.get("min_price"), max_price=filters.get("max_price"),
        currency=filters.get("currency", ""), sort_by=filters.get("sort_by", "newest"),
        saved_only=False, authorization=None,
    )
    where.extend(search_where)
    values.extend(search_values)
    where.append(
        "NOT EXISTS (SELECT 1 FROM drivers_registration deleted_owner "
        f"WHERE deleted_owner.id={table}.{('owner_id' if kind == 'cargos' else 'driver_id')} "
        "AND (lower(deleted_owner.status)='deleted' OR lower(deleted_owner.role)='deleted'))"
    )
    where.append(f"COALESCE({unavailable_column}, '') = ''")
    deal_field = "cargo_id" if kind == "cargos" else "trip_id"
    placeholders = ",".join("?" for _ in marketplace._ACTIVE_DEAL_STATUSES)
    where.append(
        f"NOT EXISTS (SELECT 1 FROM deals occupied_deal WHERE occupied_deal.{deal_field}={table}.id "
        f"AND occupied_deal.status IN ({placeholders}))"
    )
    values.extend(marketplace._ACTIVE_DEAL_STATUSES)
    selected = ",".join(("id", *text_fields, "published_at", "created_at"))
    today = datetime.utcnow()
    with marketplace.get_conn() as connection:
        rows = connection.execute(
            f"SELECT {selected} FROM {table} WHERE {' AND '.join(where)}", values,
        ).fetchall()
    is_public = marketplace._public_cargo_ok if kind == "cargos" else marketplace._public_trip_ok
    return sum(1 for row in rows if is_public(dict(row), today=today))


@router.get("/market/cargos")
def read_public_cargos(
    request: Request,
    status: str = Query("active"), from_city: str = Query("", max_length=240),
    to_city: str = Query("", max_length=240), cargo_type: str = Query("", max_length=120),
    from_country: str = Query("", max_length=3), to_country: str = Query("", max_length=3),
    from_point_type: str = Query("", max_length=40), to_point_type: str = Query("", max_length=40),
    limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=100000),
    date_from: str = Query("", max_length=40), date_to: str = Query("", max_length=40),
    min_price: float | None = Query(None, ge=0), max_price: float | None = Query(None, ge=0),
    currency: str = Query("", max_length=3), sort_by: str = Query("newest", pattern="^(newest|price_asc|price_desc)$"),
    _service=Depends(authorize_test_readonly),
):
    if status != "active":
        raise HTTPException(status_code=422, detail="public_active_only")
    from api.marketplace import list_cargos
    result = list_cargos(
        status=status, from_city=from_city, to_city=to_city, cargo_type=cargo_type,
        from_country=from_country, to_country=to_country, from_point_type=from_point_type,
        to_point_type=to_point_type, show_demo=False, limit=limit, offset=offset,
        date_from=date_from, date_to=date_to, min_price=min_price, max_price=max_price,
        currency=currency, sort_by=sort_by, saved_only=False, authorization=None,
    )
    response = _market_response("cargos", result)
    response["total"] = _count_public_market("cargos", locals())
    return response


@router.get("/market/trips")
def read_public_trips(
    request: Request,
    status: str = Query("active"), from_city: str = Query("", max_length=240),
    to_city: str = Query("", max_length=240), truck_type: str = Query("", max_length=120),
    from_country: str = Query("", max_length=3), to_country: str = Query("", max_length=3),
    from_point_type: str = Query("", max_length=40), to_point_type: str = Query("", max_length=40),
    limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=100000),
    date_from: str = Query("", max_length=40), date_to: str = Query("", max_length=40),
    min_price: float | None = Query(None, ge=0), max_price: float | None = Query(None, ge=0),
    currency: str = Query("", max_length=3), sort_by: str = Query("newest", pattern="^(newest|price_asc|price_desc)$"),
    _service=Depends(authorize_test_readonly),
):
    if status != "active":
        raise HTTPException(status_code=422, detail="public_active_only")
    from api.marketplace import list_trips
    result = list_trips(
        status=status, from_city=from_city, to_city=to_city, truck_type=truck_type,
        from_country=from_country, to_country=to_country, from_point_type=from_point_type,
        to_point_type=to_point_type, show_demo=False, limit=limit, offset=offset,
        date_from=date_from, date_to=date_to, min_price=min_price, max_price=max_price,
        currency=currency, sort_by=sort_by, saved_only=False, authorization=None,
    )
    response = _market_response("trips", result)
    response["total"] = _count_public_market("trips", locals())
    return response


@router.get("/market/cargos/{cargo_id}")
def read_public_cargo_detail(
    cargo_id: str, request: Request, _service=Depends(authorize_test_readonly),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", cargo_id):
        raise HTTPException(status_code=404, detail="readonly_item_not_found")
    from api.marketplace import get_cargo
    result = get_cargo(cargo_id, authorization=None)
    if not isinstance(result, dict) or result.get("id") != cargo_id:
        raise HTTPException(status_code=503, detail="readonly_source_invalid_card")
    return {**_meta(), "item": {key: value for key, value in result.items() if key in _MARKET_DETAIL_FIELDS["cargos"]}}


@router.get("/market/trips/{trip_id}")
def read_public_trip_detail(
    trip_id: str, request: Request, _service=Depends(authorize_test_readonly),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", trip_id):
        raise HTTPException(status_code=404, detail="readonly_item_not_found")
    from api.marketplace import get_trip
    result = get_trip(trip_id, authorization=None)
    if not isinstance(result, dict) or result.get("id") != trip_id:
        raise HTTPException(status_code=503, detail="readonly_source_invalid_card")
    return {**_meta(), "item": {key: value for key, value in result.items() if key in _MARKET_DETAIL_FIELDS["trips"]}}


def _external_kind(role):
    if role == "driver":
        return "cargo"
    if role == "client":
        return "vehicle"
    raise HTTPException(status_code=403, detail="readonly_role_required")


def _feed_response(item):
    if not isinstance(item, dict) or not isinstance(item.get("id"), str):
        raise HTTPException(status_code=503, detail="readonly_source_invalid_card")
    result = {key: value for key, value in item.items() if key in _FEED_FIELDS}
    source = item.get("origin_source")
    message = item.get("source_message_id")
    if (isinstance(source, str) and re.fullmatch(r"@?[A-Za-z][A-Za-z0-9_]{4,31}", source)
            and isinstance(message, (str, int)) and re.fullmatch(r"[0-9]{1,30}", str(message))):
        result.update(origin_source=source, source_message_id=str(message))
    return result


@router.get("/external-freight/count")
def read_external_count(
    request: Request,
    include_carriers: bool = Query(False),
    role: str | None = Header(None, alias="X-UrTruck-Readonly-Role"),
    _service=Depends(authorize_test_readonly),
):
    kind = _external_kind(role)
    offers = feed_dal.count_active_items(kind)
    with feed_dal.get_conn() as connection:
        updated = connection.execute(
            "SELECT MAX(updated_at) FROM external_freight_items WHERE kind=? AND status='active'",
            (kind,),
        ).fetchone()[0]
    from services.carrier_directory import list_contacts
    carriers = list_contacts(limit=1)["total"] if include_carriers and kind == "vehicle" else 0
    return {**_meta(), "kind": kind, "count": offers + carriers, "offer_count": offers,
            "carrier_count": carriers, "source_last_updated_at": updated}


@router.get("/external-freight/directory")
def read_external_directory(
    request: Request, query: str = Query("", max_length=120),
    cursor: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=100),
    role: str | None = Header(None, alias="X-UrTruck-Readonly-Role"),
    _service=Depends(authorize_test_readonly),
):
    if _external_kind(role) != "vehicle":
        raise HTTPException(status_code=403, detail="carrier_directory_client_required")
    from services.carrier_directory import list_contacts
    page = list_contacts(query=query, cursor=cursor, limit=limit)
    return {**_meta(), **page, "items": [_carrier_response(item) for item in page["items"]]}


@router.get("/external-freight")
def read_external_list(
    request: Request,
    origin: str | None = Query(None, max_length=240), destination: str | None = Query(None, max_length=240),
    origin_country: str | None = Query(None, min_length=2, max_length=3),
    destination_country: str | None = Query(None, min_length=2, max_length=3),
    body_type: str | None = Query(None, max_length=40), body_query: str | None = Query(None, max_length=80),
    published_from: str | None = Query(None, max_length=40), published_to: str | None = Query(None, max_length=40),
    loading_from: str | None = Query(None, pattern=DATE_PATTERN),
    loading_to: str | None = Query(None, pattern=DATE_PATTERN),
    currency: str | None = Query(None, min_length=3, max_length=3),
    min_price: float | None = Query(None, ge=0), max_price: float | None = Query(None, ge=0),
    sort: str = Query("newest", pattern="^(newest|price_asc|price_desc)$"),
    limit: int = Query(30, ge=1, le=100), cursor: str | None = Query(None, max_length=1000),
    include_carriers: bool = Query(False), saved_only: bool = Query(False),
    role: str | None = Header(None, alias="X-UrTruck-Readonly-Role"),
    _service=Depends(authorize_test_readonly),
):
    if saved_only:
        raise HTTPException(status_code=422, detail="readonly_public_list_only")
    try:
        validate_loading_range(loading_from, loading_to)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    kind = _external_kind(role)
    use_carriers = include_carriers and kind == "vehicle" and sort == "newest" and not any((
        origin, destination, origin_country, destination_country, body_type, body_query,
        published_from, published_to, loading_from, loading_to, currency,
        min_price is not None, max_price is not None,
    ))
    if cursor and cursor.startswith("carrier:"):
        if not use_carriers or not cursor[8:].isdigit() or len(cursor) > 30:
            raise HTTPException(status_code=422, detail="invalid_directory_cursor")
        from services.carrier_directory import list_contacts
        page = list_contacts(cursor=int(cursor[8:]), limit=limit)
        next_cursor = "carrier:" + str(page["next_cursor"]) if page["next_cursor"] is not None else None
        return {**_meta(), "kind": kind, "items": [_carrier_response(item) for item in page["items"]],
                "total": feed_dal.count_active_items(kind) + page["total"],
                "next_cursor": next_cursor, "has_more": bool(next_cursor)}
    result = feed_dal.list_items(
        kind=kind, origin=origin, destination=destination, body_type=body_type,
        body_query=body_query, origin_country=origin_country,
        destination_country=destination_country, published_from=published_from,
        published_to=published_to, loading_from=loading_from, loading_to=loading_to,
        currency=currency, min_price=min_price,
        max_price=max_price, sort=sort, limit=limit, cursor=cursor,
        owner_id=None, saved_only=False,
    )
    items = result.get("items")
    if not isinstance(items, list):
        raise HTTPException(status_code=503, detail="readonly_source_invalid_response")
    if use_carriers:
        from services.carrier_directory import append_contacts, list_contacts
        result = append_contacts(result, limit=limit)
        result["total"] = result["total"] + list_contacts(limit=1)["total"]
        result["has_more"] = bool(result.get("next_cursor"))
        items = result["items"]
    loading_range = {"loading_range": {"from": loading_from, "to": loading_to}} if loading_from or loading_to else {}
    return {**_meta(), **loading_range, "kind": kind, "items": [
                _carrier_response(item) if item.get("kind") == "carrier_contact" else _feed_response(item)
                for item in items],
            **{key: result[key] for key in ("total", "next_cursor", "has_more", "snapshot_at", "sort_applied",
                                             "price_sort_available", "price_currencies", "sort_error") if key in result}}


@router.get("/external-freight/items/{item_id}")
def read_external_detail(
    item_id: str,
    request: Request,
    role: str | None = Header(None, alias="X-UrTruck-Readonly-Role"),
    _service=Depends(authorize_test_readonly),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", item_id):
        raise HTTPException(status_code=404, detail="readonly_item_not_found")
    item = feed_dal.get_item(item_id, expected_kind=_external_kind(role))
    if not item:
        raise HTTPException(status_code=404, detail="readonly_item_not_found")
    return {**_meta(), "item": _feed_response(item)}
