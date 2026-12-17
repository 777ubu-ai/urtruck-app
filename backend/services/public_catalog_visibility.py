"""Общие правила видимости публичных объявлений без запуска API и миграций."""
from datetime import datetime

from services.bid_expiry import ACTIVE_DEAL_STATUSES

DIRTY_TOKENS = (
    "test", "demo", "seed", "mock", "qa", "playwright",
    "тест", "тестер", "автотест",
)
QA_RECORD_MARKERS = ("[ar-", "qa2p_", "qa2-e2e-", "qa2 push e2e ")


def is_dirty_text(*fields, production):
    blob = " ".join(str(f or "") for f in fields).lower()
    if any(marker in blob for marker in QA_RECORD_MARKERS):
        return bool(production)
    return any(token in blob for token in DIRTY_TOKENS)


def within_publication_window(row, today=None):
    from services.bid_expiry import listing_deadline, _utc_naive, auto_renewing_listing
    if auto_renewing_listing(dict(row)):
        return True
    now = today if today is not None else datetime.utcnow()
    if not isinstance(now, datetime):
        now = datetime.combine(now, datetime.min.time())
    deadline = listing_deadline(row.get("published_at"), row.get("created_at"))
    return deadline is None or _utc_naive(now) < deadline


def public_cargo_ok(row, today=None, *, production):
    if is_dirty_text(row.get("cargo_desc"), row.get("from_city"),
                     row.get("to_city"), row.get("cargo_type"), production=production):
        return False
    return within_publication_window(row, today=today)


def public_trip_ok(row, today=None, *, production):
    if is_dirty_text(row.get("driver_name"), row.get("from_city"),
                     row.get("to_city"), row.get("truck_type"), production=production):
        return False
    return within_publication_window(row, today=today)


def count_visible(kind, show_demo, now, *, production):
    def visible(description, origin, destination, category, published, created, owner, status):
        row = {"from_city": origin, "to_city": destination, "published_at": published,
               "created_at": created, "status": status}
        if kind == "cargo":
            row.update(cargo_desc=description, cargo_type=category, owner_id=owner)
            check = public_cargo_ok
        else:
            row.update(driver_name=description, truck_type=category, driver_id=owner)
            check = public_trip_ok
        return int(within_publication_window(row, today=now) if show_demo
                   else check(row, today=now, production=production))
    return visible


def public_availability(kind):
    table, owner, occupied, deal_key = {
        "cargo": ("cargos", "owner_id", "taken_by", "cargo_id"),
        "trip": ("trips", "driver_id", "booked_by", "trip_id"),
    }[kind]
    placeholders = ",".join("?" for _ in ACTIVE_DEAL_STATUSES)
    return [
        f"NOT EXISTS (SELECT 1 FROM drivers_registration deleted_owner WHERE "
        f"deleted_owner.id={table}.{owner} AND "
        "(lower(deleted_owner.status)='deleted' OR lower(deleted_owner.role)='deleted'))",
        f"COALESCE({occupied}, '') = ''",
        f"NOT EXISTS (SELECT 1 FROM deals occupied_deal WHERE "
        f"occupied_deal.{deal_key}={table}.id AND occupied_deal.status IN ({placeholders}))",
    ], list(ACTIVE_DEAL_STATUSES)
