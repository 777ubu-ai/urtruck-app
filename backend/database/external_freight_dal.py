"""Отдельное SQLite-хранилище для внешней ленты. Таблицы не затрагивают сделки UrTruck."""
import base64
import hashlib
import json
import logging
import math
import re
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache

from database.external_freight_connection import get_conn, new_id
from services.external_freight_parser import valid_phone_contacts
from services.external_freight_retention import active_days, published_deadline

# Срок показа не меняет срок хранения или существующие записи/закладки.
VEHICLE_PUBLIC_DAYS = active_days('vehicle')
PHYSICAL_RETENTION_DAYS = 30


def _vehicle_public_cutoff(now=None):
    return (_utc(now) - timedelta(days=VEHICLE_PUBLIC_DAYS)).isoformat()


def _apply_vehicle_public_expiry(item):
    if item["kind"] == "vehicle" and item.get("source_published_at"):
        deadline = (_utc(item["source_published_at"]) + timedelta(days=VEHICLE_PUBLIC_DAYS)).isoformat()
        if not item.get("expires_at") or item["expires_at"] > deadline:
            item["expires_at"] = deadline
    return item


MAX_TEXT = 20000
MAX_BATCH = 50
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


def init_schema(*, reconcile_publication=True):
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
        if reconcile_publication:
            _apply_publication_retention(c)


def _source_fingerprint(source_id, source_message_id, segment_id):
    value = "\0".join((str(source_id), str(source_message_id), str(segment_id)))
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _apply_publication_retention(c, now=None):
    """Recompute per-kind source-based expiry without reopening closures.

    Expired content and its links are retained; visibility is enforced on reads.
    """
    now = _utc(now)
    rows = c.execute(
        "SELECT id,kind,source_published_at,status,expires_at FROM external_freight_items "
        "INDEXED BY ix_external_freight_publication "
        "WHERE kind IN ('cargo','vehicle') AND status IN ('active','expired') "
        "AND source_published_at IS NOT NULL",
    ).fetchall()
    for row in rows:
        try:
            published = _utc(row["source_published_at"])
        except (TypeError, ValueError):
            continue
        expires = published + timedelta(days=active_days(row["kind"]))
        expires_at = expires.isoformat()
        status = "expired" if expires <= now else "active"
        if row["status"] != status or row["expires_at"] != expires_at:
            c.execute(
                "UPDATE external_freight_items SET status=?,expires_at=? WHERE id=? AND status IN ('active','expired')",
                (status, expires_at, row["id"]),
            )


def purge_expired_items(now=None):
    """Существующая физическая очистка спустя 30 суток, независимо от показа."""
    now = _utc(now)
    cutoff = now - timedelta(days=PHYSICAL_RETENTION_DAYS)
    with get_conn() as c:
        dated = c.execute(
            "SELECT id,source_id,source_message_id,segment_id,source_published_at,ingested_at "
            "FROM external_freight_items WHERE source_published_at IS NOT NULL "
            "AND source_published_at<=? ORDER BY source_published_at,id LIMIT ?",
            (cutoff.isoformat(), PURGE_BATCH_SIZE)).fetchall()
        undated = c.execute(
            "SELECT id,source_id,source_message_id,segment_id,source_published_at,ingested_at "
            "FROM external_freight_items INDEXED BY ix_external_freight_ingested_purge "
            "WHERE source_published_at IS NULL AND ingested_at<=? ORDER BY ingested_at,id LIMIT ?",
            (cutoff.isoformat(), PURGE_BATCH_SIZE)).fetchall()
        rows = sorted((*dated, *undated),
                      key=lambda row: (row['source_published_at'] or row['ingested_at'], row['id']))[:PURGE_BATCH_SIZE]
        if not rows:
            return 0
        c.executemany("INSERT OR IGNORE INTO external_freight_expired_sources(source_fingerprint,expired_at) VALUES(?,?)",
                      [(_source_fingerprint(row['source_id'], row['source_message_id'], row['segment_id']), now.isoformat()) for row in rows])
        ids = [row['id'] for row in rows]
        placeholders = ','.join('?' for _ in ids)
        for table in ('external_freight_bookmarks', 'external_freight_item_body_types', 'external_freight_audit'):
            c.execute(f'DELETE FROM {table} WHERE item_id IN ({placeholders})', ids)
        c.executemany('DELETE FROM external_freight_delivery WHERE source_id=? AND source_message_id=? AND segment_id=?',
                      [(row['source_id'], row['source_message_id'], row['segment_id']) for row in rows])
        c.execute(f'DELETE FROM external_freight_items WHERE id IN ({placeholders})', ids)
        return len(ids)


def count_active_items(kind: str) -> int:
    """Тот же срок видимости, что у публичной ленты; без страниц и закладок."""
    if kind not in {"cargo", "vehicle"}:
        raise ValueError("invalid_feed_kind")
    with get_conn() as c:
        now = _utc()
        vehicle_filter = " AND (source_published_at IS NULL OR source_published_at>?)" if kind == "vehicle" else ""
        params = (kind, now.isoformat(), _vehicle_public_cutoff(now)) if vehicle_filter else (kind, now.isoformat())
        return c.execute(
            # The expiry index requires table reads to filter kind; on the live feed this
            # exceeds the mobile timeout. The existing publication index covers
            # every predicate and counts without reading large message payloads.
            "SELECT COUNT(*) FROM external_freight_items INDEXED BY ix_external_freight_publication "
            "WHERE kind=? AND status='active' AND expires_at>?" + vehicle_filter,
            params,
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
    # Initial publication is allowed only when source age can be proven.
    # Preserve undated records for review, but never expose them as fresh.
    if published is None:
        status = "review"
    if published is not None and published > now + timedelta(minutes=5):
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
    contacts = valid_phone_contacts(contacts, text)
    source_contacts = valid_phone_contacts(source_contacts, text)
    source_revision = str(raw.get("source_revision") or "")
    if len(source_revision) > 160:
        raise ValueError("source_revision_too_long")
    revision = hashlib.sha256((source_revision + "\0" + text).encode("utf-8")).hexdigest()
    origin_country = _bounded(raw.get("origin_country"), 3).upper() if raw.get("origin_country") else None
    destination_country = _bounded(raw.get("destination_country"), 3).upper() if raw.get("destination_country") else None
    if any(code and not re.fullmatch(r"[A-Z]{2,3}", code) for code in (origin_country, destination_country)):
        raise ValueError("invalid_country_code")
    # Enforce the same publication contract at the API storage boundary, even
    # if a caller bypasses the Telegram bridge. Optional commercial fields are
    # deliberately excluded; vehicle offers require one location, cargo needs
    # both route endpoints.
    has_route = bool(raw.get("origin") and raw.get("destination"))
    has_vehicle_location = bool(raw.get("origin") or raw.get("destination"))
    missing_core = []
    if kind == "cargo" and not has_route:
        missing_core.append("missing_route" if not has_vehicle_location else "incomplete_route")
    elif kind == "vehicle" and not has_vehicle_location:
        missing_core.append("missing_location")
    if not contacts:
        missing_core.append("missing_contact")
    core_fields_complete = not missing_core and (
        has_route if kind == "cargo" else has_vehicle_location if kind == "vehicle" else False
    )
    explicit_review_reason = bool(raw.get("review_reason"))
    review_reason = str(raw.get("review_reason") or ("missing_source_date" if published is None else ""))[:128]
    if review_reason and not re.fullmatch(r"[a-z][a-z0-9_|]{0,127}", review_reason):
        raise ValueError("invalid_review_reason")
    if status == "review":
        if missing_core:
            tokens = review_reason.split("_and_") if review_reason else []
            tokens.extend(reason for reason in missing_core if reason not in tokens)
            review_reason = "_and_".join(tokens)
        elif not review_reason:
            review_reason = "classification_review"
    return {
        "id": item_id, "kind": kind, "source_id": source_id, "source_message_id": source_message_id,
        "segment_id": segment_id, "source_published_at": published.isoformat() if published else None, "ingested_at": now.isoformat(),
        # A missing source date remains unknown. Valid active records use the
        # same visibility-window length from first ingestion; replays preserve
        # this deadline, and no source publication date is synthesized.
        # Undated review rows are not public, but remain stored under the
        # physical-retention policy rather than inheriting the public window.
        "updated_at": now.isoformat(), "expires_at": (published_deadline(published, kind) if published else now + timedelta(days=PHYSICAL_RETENTION_DAYS)).isoformat(),
        "original_text": text, "source_revision": revision,
        "origin": _bounded(raw.get("origin"), 240), "destination": _bounded(raw.get("destination"), 240),
        "origin_country": origin_country, "destination_country": destination_country,
        "origin_folded": (_bounded(raw.get("origin"), 240) or "").casefold(),
        "destination_folded": (_bounded(raw.get("destination"), 240) or "").casefold(),
        "cargo_name": _bounded(raw.get("cargo_name"), 240), "body_types": json.dumps(bodies, ensure_ascii=False),
        "weight": weight, "volume": volume, "vehicle_count": vehicle_count,
        "loading_date": _bounded(raw.get("loading_date"), 80), "ready_text": _bounded(raw.get("ready_text"), 240),
        "amount": amount, "currency": currency, "price_state": price_state,
        "contacts": json.dumps(contacts, ensure_ascii=False), "source_contacts": json.dumps(source_contacts, ensure_ascii=False), "status": "expired" if status == "active" and published and published_deadline(published, kind) <= now else status,
        "origin_source": _bounded(raw.get("origin_source"), 120), "created_by": _bounded(raw.get("created_by"), 120),
        "review_reason": review_reason or None,
        "core_fields_complete": core_fields_complete,
        "review_requested": raw.get("status") == "review",
        "review_reason_explicit": explicit_review_reason,
    }


def _bounded(value, limit):
    if value is None:
        return None
    value = str(value).strip()
    if len(value) > limit:
        raise ValueError("text_field_too_long")
    return value or None


def import_records(records):
    if not isinstance(records, list) or len(records) > MAX_BATCH:
        raise ValueError("invalid_batch_size")
    normalized_batch = [normalize_record(raw) for raw in records]
    results = []
    columns = ["kind", "source_published_at", "ingested_at", "updated_at", "expires_at", "original_text", "source_revision", "origin", "destination", "origin_country", "destination_country", "origin_folded", "destination_folded", "cargo_name", "body_types", "weight", "volume", "vehicle_count", "loading_date", "ready_text", "amount", "currency", "price_state", "contacts", "source_contacts", "status", "origin_source", "created_by"]
    transaction_started = time.monotonic()
    try:
        with get_conn() as c:
            for values in normalized_batch:
                fingerprint = _source_fingerprint(values["source_id"], values["source_message_id"], values["segment_id"])
                too_old = (values["source_published_at"] and
                           published_deadline(values["source_published_at"], values["kind"]) <= _utc())
                previously_expired = c.execute(
                    "SELECT expired_at FROM external_freight_expired_sources WHERE source_fingerprint=?", (fingerprint,)
                ).fetchone()
                # A tombstone means the content was intentionally purged under
                # the prior policy. Never resurrect it from a delayed import.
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
                        values["expires_at"] = published_deadline(
                            current["source_published_at"], current["kind"]
                        ).isoformat()
                    else:
                        values["expires_at"] = current["expires_at"] or (_utc(current["ingested_at"]) + timedelta(days=PHYSICAL_RETENTION_DAYS)).isoformat()
                    unchanged = all(values[key] == current[key] for key in columns
                                    if key not in {"status", "ingested_at", "updated_at", "expires_at", "source_published_at"})
                    if current["status"] in {"hidden", "closed"} or (
                            current["status"] == "active" and values["status"] == "review" and unchanged
                            and values["core_fields_complete"] and not values["review_requested"]
                            and not values["review_reason_explicit"]):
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
                audit_details = json.dumps(
                    {"review_reason": values["review_reason"]} if values["status"] == "review" else {},
                    separators=(",", ":"),
                )
                c.execute("INSERT INTO external_freight_audit(id,item_id,actor,action,created_at,details) VALUES(?,?,?,?,?,?)", (new_id(), values["id"], "importer", action, _utc().isoformat(), audit_details))
                c.execute("DELETE FROM external_freight_item_body_types WHERE item_id=?", (values["id"],))
                c.executemany("INSERT INTO external_freight_item_body_types(item_id,body_type) VALUES(?,?)", [(values["id"], body) for body in json.loads(values["body_types"])])
                results.append({"id": values["id"], "result": action, "status": values["status"]})
    except Exception as exc:
        logger.warning(
            "external_feed_import_transaction_failed batch_size=%d error_class=%s duration_ms=%d",
            len(normalized_batch), type(exc).__name__, round((time.monotonic() - transaction_started) * 1000),
        )
        raise
    duration_ms = round((time.monotonic() - transaction_started) * 1000)
    logger.info("external_feed_import_transaction batch_size=%d duration_ms=%d", len(normalized_batch), duration_ms)
    return results


@lru_cache(maxsize=512)
def _source_contacts(text):
    from services.external_freight_parser import block_contacts
    return tuple(block_contacts(text or ""))


def _public_source_links(conn, item_ids):
    """Читаем только публичные ссылки, добавленные изолированным зеркалом."""
    if not item_ids or not conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        ("urtruck_public_mirror_links_v1",),
    ).fetchone():
        return {}
    placeholders = ",".join("?" for _ in item_ids)
    rows = conn.execute(
        "SELECT m.test_id,l.origin_source,l.source_message_id FROM urtruck_public_mirror_map_v1 m "
        "LEFT JOIN urtruck_public_mirror_links_v1 l ON l.test_id=m.test_id "
        f"WHERE m.test_id IN ({placeholders})",
        tuple(item_ids),
    )
    links = {}
    for row in rows:
        links[row["test_id"]] = None
        source = str(row["origin_source"] or "").removeprefix("@")
        message = str(row["source_message_id"] or "")
        if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{4,31}", source) and re.fullmatch(r"[0-9]{1,20}", message):
            links[row["test_id"]] = (source, message)
    return links


def _serialize(row, public_links=None):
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
    if public_links and item["id"] in public_links:
        link = public_links[item["id"]]
        if link:
            item["origin_source"], item["source_message_id"] = link
        else:
            # Синтетический идентификатор зеркала не является ссылкой на публикацию.
            item["origin_source"] = None
    return item


def list_items(*, kind, origin=None, destination=None, body_type=None, body_query=None, published_from=None, published_to=None,
               origin_country=None, destination_country=None, currency=None, min_price=None, max_price=None,
               sort="newest", limit=30, cursor=None, owner_id=None, saved_only=False, include_total=False,
               include_price_metadata=True):
    now = _utc().isoformat()
    snapshot_at = now
    last_date = last_id = None
    decoded = {}
    cursor_filters = {
        "owner_id": str(owner_id) if owner_id is not None else None, "saved_only": bool(saved_only),
        "origin": origin, "destination": destination, "body_type": body_type,
        **({"body_query": body_query} if body_query else {}),
        "origin_country": origin_country.upper() if origin_country else None,
        "destination_country": destination_country.upper() if destination_country else None,
        "published_from": published_from, "published_to": published_to,
        "currency": currency.upper() if currency else None,
        "min_price": min_price, "max_price": max_price,
    }
    # Включаем владельца и режим закладок, но не дублируем длинные фильтры в URL.
    canonical = json.dumps(cursor_filters, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    filters_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    if cursor:
        try:
            decoded = json.loads(base64.urlsafe_b64decode(cursor + "==").decode())
            if decoded["kind"] != kind or decoded.get("sort", "newest") != sort:
                raise ValueError
            if "filters_hash" in decoded:
                if "filters" in decoded or decoded["filters_hash"] != filters_hash:
                    raise ValueError
            elif decoded.get("filters") != cursor_filters:
                # Курсоры прежней версии содержат весь словарь фильтров.
                raise ValueError
            snapshot_at, last_date, last_id = decoded["snapshot"], decoded["date"], decoded["id"]
            if decoded.get("unpriced") and decoded.get("effective_sort", sort).startswith("price_"):
                if "publication" not in decoded:
                    raise ValueError
                if decoded["publication"] is not None:
                    if not isinstance(decoded["publication"], str):
                        raise ValueError
                    _utc(decoded["publication"])
        except Exception as exc:
            raise ValueError("invalid_cursor") from exc
    clauses = ["kind=?", "ingested_at<=?"]
    params = [kind, snapshot_at]
    if saved_only:
        if not owner_id:
            raise ValueError("bookmark_owner_required")
        clauses.append("EXISTS (SELECT 1 FROM external_freight_bookmarks b WHERE b.item_id=external_freight_items.id AND b.owner_id=?)")
        params.append(str(owner_id))
    else:
        clauses.extend(["status='active'", "expires_at>?"])
        params.append(now)
        if kind == "vehicle":
            clauses.append("(source_published_at IS NULL OR source_published_at>?)")
            params.append(_vehicle_public_cutoff(now))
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
    if currency:
        clauses.append("currency=?")
        params.append(currency.upper())
    if min_price is not None:
        clauses.append("amount>=?")
        params.append(min_price)
    if max_price is not None:
        clauses.append("amount<=?")
        params.append(max_price)
    sort_error = None
    price_currencies = []
    count_clauses, count_params = list(clauses), list(params)
    price_sort = sort.startswith("price_")
    if include_price_metadata or price_sort:
        with get_conn() as c:
            currency_rows = c.execute(
                f"SELECT DISTINCT currency FROM external_freight_items WHERE {' AND '.join(clauses)} "
                "AND price_state='known' AND amount IS NOT NULL AND currency IS NOT NULL ORDER BY currency",
                tuple(params),
            ).fetchall()
        price_currencies = [str(row[0]).upper() for row in currency_rows]
    effective_sort = sort
    if price_sort and not currency and len(price_currencies) != 1:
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
        if decoded["publication"] is None:
            clauses.append(f"({unknown} AND source_published_at IS NULL AND id<?)")
            params.append(last_id)
        else:
            clauses.append(f"({unknown} AND (source_published_at<? OR (source_published_at=? AND id<?) OR source_published_at IS NULL))")
            params.extend([decoded["publication"], decoded["publication"], last_id])
    elif last_date is not None and last_id:
        if effective_sort == "price_asc":
            clauses.append(f"({unknown} OR ({known} AND (amount>? OR (amount=? AND id>?))))")
            params.extend([float(last_date), float(last_date), last_id])
        elif effective_sort == "price_desc":
            clauses.append(f"({unknown} OR ({known} AND (amount<? OR (amount=? AND id<?))))")
            params.extend([float(last_date), float(last_date), last_id])
        else:
            clauses.append("(source_published_at<? OR (source_published_at=? AND id<?) OR source_published_at IS NULL)")
            params.extend([last_date, last_date, last_id])
    elif last_id and effective_sort == "newest":
        clauses.append("source_published_at IS NULL AND id<?")
        params.append(last_id)
    order = "source_published_at DESC, id DESC"
    if effective_sort.startswith("price_"):
        direction = "ASC" if effective_sort == "price_asc" else "DESC"
        order = (f"CASE WHEN {known} THEN 0 ELSE 1 END ASC, "
                 f"CASE WHEN {known} THEN amount END {direction}, "
                 f"CASE WHEN {known} THEN id END {direction}, source_published_at DESC,id DESC")
    has_feed_filters = any((origin, destination, body_type, body_query, published_from,
                            published_to, origin_country, destination_country, currency,
                            min_price is not None, max_price is not None))
    page_index_hint = (" INDEXED BY ix_external_freight_publication"
                       if effective_sort == "newest" and not saved_only and not has_feed_filters else "")
    with get_conn() as c:
        if include_total:
            # Один read snapshot для счётчика и карточек, даже при параллельной записи.
            c.execute("BEGIN")
            total = c.execute(f"SELECT COUNT(*) FROM external_freight_items WHERE {' AND '.join(count_clauses)}", tuple(count_params)).fetchone()[0]
        rows = c.execute(f"SELECT * FROM external_freight_items{page_index_hint} WHERE {' AND '.join(clauses)} ORDER BY {order} LIMIT ?", (*params, min(max(int(limit), 1), 100) + 1)).fetchall()
    has_more = len(rows) > min(max(int(limit), 1), 100)
    rows = rows[:min(max(int(limit), 1), 100)]
    next_cursor = None
    if has_more and rows:
        final = rows[-1]
        cursor_value = final["amount"] if effective_sort.startswith("price_") else final["source_published_at"]
        unpriced = final["price_state"] != "known" or final["amount"] is None or final["currency"] is None
        raw = json.dumps({"kind": kind, "sort": sort, "filters_hash": filters_hash, "snapshot": snapshot_at,
                          "date": cursor_value, "id": final["id"], "effective_sort": effective_sort,
                          "sort_error": sort_error, "unpriced": unpriced, "publication": final["source_published_at"]}, separators=(",", ":")).encode()
        next_cursor = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    saved_ids = set()
    public_links = {}
    if rows:
        # Не скачиваем все закладки владельца ради страницы из 30 карточек.
        placeholders = ",".join("?" for _ in rows)
        with get_conn() as c:
            if owner_id:
                saved_ids = {r[0] for r in c.execute(f"SELECT item_id FROM external_freight_bookmarks WHERE owner_id=? AND item_id IN ({placeholders})", (str(owner_id), *(row["id"] for row in rows)))}
            public_links = _public_source_links(c, [row["id"] for row in rows])
    items = []
    for row in rows:
        if row["status"] in {"hidden", "review"}:
            item = {"id": row["id"], "kind": row["kind"], "status": "unavailable", "saved": True}
        else:
            item = _apply_vehicle_public_expiry(_serialize(row, public_links))
            item["saved"] = row["id"] in saved_ids
            if item["status"] == "active" and (
                (item["expires_at"] and item["expires_at"] <= now)
                or (item["kind"] == "vehicle" and item["source_published_at"]
                    and item["source_published_at"] <= _vehicle_public_cutoff(now))
            ):
                item["status"] = "expired"
        items.append(item)
    result = {"items": items, "next_cursor": next_cursor, "has_more": has_more, "snapshot_at": snapshot_at,
              "sort_applied": effective_sort, "price_sort_available": len(price_currencies) == 1,
              "price_currencies": price_currencies, "sort_error": sort_error}
    if include_total:
        result["total"] = total
    return result


def set_bookmark(owner_id, item_id, kind, saved):
    """Явное идемпотентное состояние; владелец приходит только из auth."""
    with get_conn() as c:
        row = c.execute("SELECT kind,status,expires_at,source_published_at FROM external_freight_items WHERE id=?", (item_id,)).fetchone()
        existing = c.execute("SELECT 1 FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?", (str(owner_id), item_id)).fetchone()
        if not row or row["kind"] != kind:
            return None
        if saved:
            if not existing and (row["status"] != "active" or not row["expires_at"] or row["expires_at"] <= _utc().isoformat()
                                 or (kind == "vehicle" and row["source_published_at"]
                                     and row["source_published_at"] <= _vehicle_public_cutoff())):
                return None
            c.execute("INSERT OR IGNORE INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)", (str(owner_id), item_id, _utc().isoformat()))
        else:
            c.execute("DELETE FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?", (str(owner_id), item_id))
    return {"id": item_id, "saved": bool(saved)}


def get_item(item_id, owner_id=None):
    now = _utc()
    cutoff = _vehicle_public_cutoff(now)
    with get_conn() as c:
        row = c.execute("""SELECT * FROM external_freight_items WHERE id=?
          AND status IN ('active','expired','closed')
          AND ((status='active' AND expires_at>? AND (kind!='vehicle' OR source_published_at IS NULL OR source_published_at>?)) OR EXISTS (
            SELECT 1 FROM external_freight_bookmarks b
            WHERE b.item_id=external_freight_items.id AND b.owner_id=?))""",
          (item_id, now.isoformat(), cutoff, str(owner_id) if owner_id is not None else "")).fetchone()
        public_links = _public_source_links(c, [row["id"]]) if row else {}
    if not row:
        return None
    item = _apply_vehicle_public_expiry(_serialize(row, public_links))
    if item["kind"] == "vehicle" and item["status"] == "active" and item["source_published_at"] and item["source_published_at"] <= cutoff:
        item["status"] = "expired"
    return item


def hide_item(item_id, actor):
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
