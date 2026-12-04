"""Durable, account-scoped reminders for dates returned by the public CGR registry."""
from __future__ import annotations

import hashlib
import logging
import re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from database.db import get_conn
from api.notifications import create_notification
from services import push_gateway

LOCAL_TZ = ZoneInfo("Asia/Almaty")
UTC = timezone.utc
LEAD_MINUTES = (10080, 2880, 1440, 720, 120, 60)
TERMINAL = {"crossed", "revoked", "annulled", "overdue", "waitlist_revoked", "waitlist_expired"}
logger = logging.getLogger("border.booking_reminders")


def init_schema(conn=None):
    sql = """
    CREATE TABLE IF NOT EXISTS border_booking_reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      booking_id TEXT NOT NULL,
      plate TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      queue_datetime TEXT NOT NULL,
      source_status TEXT,
      timezone TEXT NOT NULL DEFAULT 'Asia/Almaty',
      lead_minutes INTEGER NOT NULL,
      due_at_utc TEXT,
      schedule_version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','queued','sent','cancelled','skipped_past','failed')),
      outbox_event_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, booking_id, lead_minutes)
    );
    CREATE INDEX IF NOT EXISTS idx_border_reminders_due
      ON border_booking_reminders(status, due_at_utc);
    CREATE INDEX IF NOT EXISTS idx_border_reminders_user
      ON border_booking_reminders(user_id, booking_id);
    CREATE TABLE IF NOT EXISTS border_booking_verification_cache (
      booking_id TEXT PRIMARY KEY,
      plate TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      queue_datetime TEXT NOT NULL,
      official_status TEXT,
      status_raw TEXT,
      verified_at_utc TEXT NOT NULL
    );
    """
    if conn is not None:
        conn.executescript(sql)
        cols = {row['name'] for row in conn.execute('PRAGMA table_info(border_booking_reminders)').fetchall()}
        if 'source_status' not in cols:
            conn.execute('ALTER TABLE border_booking_reminders ADD COLUMN source_status TEXT')
    else:
        with get_conn() as c:
            init_schema(c)


def _utc_iso(value: datetime) -> str:
    return value.astimezone(UTC).replace(microsecond=0).isoformat()


def parse_booking_start(raw: str) -> datetime:
    value = str(raw or "")
    date_match = re.search(r"(\d{2}\.\d{2}\.\d{4})", value)
    time_match = re.search(r"(?<!\d)([01]?\d|2[0-3]):([0-5]\d)", value)
    if not date_match or not time_match:
        # Accept ISO timestamps only when a timezone is explicit.
        iso = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if iso.tzinfo is None:
            raise ValueError("booking_time_needs_offset")
        return iso.astimezone(UTC)
    date_part = datetime.strptime(date_match.group(1), "%d.%m.%Y").date()
    hour, minute = map(int, time_match.groups())
    return datetime(date_part.year, date_part.month, date_part.day, hour, minute, tzinfo=LOCAL_TZ).astimezone(UTC)


def parse_booking_end(raw: str) -> datetime:
    """Return the end of the CGR interval, or its start when no range is supplied."""
    value = str(raw or "")
    date_match = re.search(r"(\d{2}\.\d{2}\.\d{4})", value)
    time_matches = re.findall(r"(?<!\d)([01]?\d|2[0-3]):([0-5]\d)", value)
    if not date_match or len(time_matches) < 2:
        return parse_booking_start(value)
    date_part = datetime.strptime(date_match.group(1), "%d.%m.%Y").date()
    hour, minute = map(int, time_matches[-1])
    end = datetime(date_part.year, date_part.month, date_part.day, hour, minute, tzinfo=LOCAL_TZ)
    start_hour, start_minute = map(int, time_matches[0])
    start = datetime(date_part.year, date_part.month, date_part.day, start_hour, start_minute, tzinfo=LOCAL_TZ)
    if end <= start:
        end += timedelta(days=1)
    return end.astimezone(UTC)


def _clean_plate(value: str) -> str:
    return re.sub(r"[\s-]", "", str(value or "")).upper()


def _validate(payload: dict) -> tuple[str, str, str, str, datetime]:
    plate = _clean_plate(payload.get("plate"))
    checkpoint = str(payload.get("checkpoint") or "").strip()
    queue_datetime = str(payload.get("queue_datetime") or "").strip()
    booking_id = str(payload.get("booking_id") or "").strip()
    if len(plate) < 3 or not checkpoint or not queue_datetime or not re.fullmatch(r"[a-fA-F0-9]{24,64}", booking_id):
        raise ValueError("invalid_booking_identity")
    start = parse_booking_start(queue_datetime)
    return plate, checkpoint, queue_datetime, booking_id.lower(), start


def _event_key(row) -> str:
    return f"border-booking-reminder:{row['id']}:v{row['schedule_version']}"


def record_verified_bookings(plate: str, bookings: list[dict], *, checked_at=None) -> int:
    """Persist exact booking rows returned by a successful server-side CGR lookup."""
    init_schema()
    normalized_plate = _clean_plate(plate)
    verified_at = checked_at or datetime.now(UTC)
    if isinstance(verified_at, str):
        verified_at = datetime.fromisoformat(verified_at.replace("Z", "+00:00"))
    if verified_at.tzinfo is None:
        verified_at = verified_at.replace(tzinfo=UTC)
    verified_at_iso = _utc_iso(verified_at)
    saved = 0
    with get_conn() as c:
        for booking in bookings:
            booking_id = str(booking.get("booking_id") or "").lower()
            checkpoint = str(booking.get("checkpoint") or "").strip()
            queue_datetime = str(booking.get("queue_datetime") or "").strip()
            if not re.fullmatch(r"[a-f0-9]{24,64}", booking_id) or not checkpoint or not queue_datetime:
                continue
            c.execute(
                """INSERT INTO border_booking_verification_cache
                   (booking_id,plate,checkpoint,queue_datetime,official_status,status_raw,verified_at_utc)
                   VALUES(?,?,?,?,?,?,?) ON CONFLICT(booking_id) DO UPDATE SET
                   plate=excluded.plate,checkpoint=excluded.checkpoint,queue_datetime=excluded.queue_datetime,
                   official_status=excluded.official_status,status_raw=excluded.status_raw,
                   verified_at_utc=excluded.verified_at_utc""",
                (booking_id, normalized_plate, checkpoint, queue_datetime,
                 str(booking.get("status") or "").lower() or None,
                 str(booking.get("status_raw") or "") or None, verified_at_iso),
            )
            saved += 1
    return saved


def _verified_booking(conn, booking_id: str, plate: str, checkpoint: str, queue_datetime: str, now: datetime):
    verified = conn.execute(
        "SELECT * FROM border_booking_verification_cache WHERE booking_id=?", (booking_id,)
    ).fetchone()
    if not verified:
        raise ValueError("booking_not_server_verified")
    verified_at = datetime.fromisoformat(verified["verified_at_utc"].replace("Z", "+00:00"))
    if verified_at.tzinfo is None:
        verified_at = verified_at.replace(tzinfo=UTC)
    if now - verified_at.astimezone(UTC) > timedelta(hours=24):
        raise ValueError("booking_verification_expired")
    if (_clean_plate(verified["plate"]) != plate or verified["checkpoint"].strip() != checkpoint
            or verified["queue_datetime"].strip() != queue_datetime):
        raise ValueError("booking_identity_mismatch")
    return verified


def get_preferences(user_id: str, booking_id: str) -> dict:
    init_schema()
    with get_conn() as c:
        rows = c.execute(
            "SELECT lead_minutes,status,due_at_utc,timezone,plate,checkpoint,queue_datetime,source_status FROM border_booking_reminders "
            "WHERE user_id=? AND booking_id=? ORDER BY lead_minutes DESC",
            (user_id, booking_id.lower()),
        ).fetchall()
    by_lead = {int(r["lead_minutes"]): dict(r) for r in rows}
    first = next(iter(by_lead.values()), {})
    return {
        "booking_id": booking_id.lower(),
        "plate": first.get("plate"),
        "checkpoint": first.get("checkpoint"),
        "queue_datetime": first.get("queue_datetime"),
        "status": first.get("source_status") or "unknown",
        "timezone": "Asia/Almaty",
        "options": [
            {"minutes": minute, "enabled": minute in by_lead and by_lead[minute]["status"] in ("pending", "queued"),
             "status": by_lead[minute]["status"] if minute in by_lead else "disabled",
             "due_at": by_lead[minute]["due_at_utc"] if minute in by_lead else None}
            for minute in LEAD_MINUTES
        ],
    }


def save_preferences(user_id: str, payload: dict, *, now=None) -> dict:
    init_schema()
    plate, checkpoint, queue_datetime, booking_id, start = _validate(payload)
    current = (now or datetime.now(UTC))
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    current = current.astimezone(UTC)
    init_schema()
    with get_conn() as c:
        c.execute("BEGIN IMMEDIATE")
        verified = _verified_booking(c, booking_id, plate, checkpoint, queue_datetime, current)
        # The client may select notification times, but CGR owns the official status.
        status_code = str(verified["official_status"] or "").lower()
        if status_code in TERMINAL:
            selected = set()
        else:
            try:
                selected = {int(x) for x in payload.get("lead_minutes", [])}
            except (TypeError, ValueError):
                raise ValueError("invalid_lead_minutes") from None
            if not selected.issubset(LEAD_MINUTES):
                raise ValueError("invalid_lead_minutes")
        existing = c.execute(
            "SELECT * FROM border_booking_reminders WHERE user_id=? AND booking_id=?",
            (user_id, booking_id),
        ).fetchall()
        existing_by_lead = {int(r["lead_minutes"]): r for r in existing}
        for minute, old in existing_by_lead.items():
            if minute not in selected:
                c.execute(
                    "UPDATE border_booking_reminders SET status='cancelled',due_at_utc=NULL,updated_at=CURRENT_TIMESTAMP "
                    "WHERE id=? AND status IN ('pending','queued')", (old["id"],),
                )
        for minute in selected:
            due = start - timedelta(minutes=minute)
            due_iso = _utc_iso(due) if due > current else None
            wanted_status = "pending" if due_iso else "skipped_past"
            old = existing_by_lead.get(minute)
            if old:
                old_due = old["due_at_utc"]
                if old["queue_datetime"] != queue_datetime or old_due != due_iso:
                    c.execute(
                        "UPDATE border_booking_reminders SET plate=?,checkpoint=?,queue_datetime=?,source_status=?,timezone='Asia/Almaty',"
                        "due_at_utc=?,schedule_version=schedule_version+1,status=?,outbox_event_id=NULL,updated_at=CURRENT_TIMESTAMP "
                        "WHERE id=?",
                        (plate, checkpoint, queue_datetime, status_code or None, due_iso, wanted_status, old["id"]),
                    )
                elif old["status"] in ("cancelled", "failed", "skipped_past") and due_iso:
                    c.execute(
                        "UPDATE border_booking_reminders SET plate=?,checkpoint=?,queue_datetime=?,source_status=?,due_at_utc=?,"
                        "schedule_version=schedule_version+1,status='pending',outbox_event_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                        (plate, checkpoint, queue_datetime, status_code or None, due_iso, old["id"]),
                    )
            else:
                rid = hashlib.sha256(f"{user_id}|{booking_id}|{minute}".encode()).hexdigest()[:32]
                c.execute(
                    "INSERT INTO border_booking_reminders(id,user_id,booking_id,plate,checkpoint,queue_datetime,source_status,timezone,lead_minutes,due_at_utc,status) "
                    "VALUES(?,?,?,?,?,?,?,'Asia/Almaty',?,?,?)",
                    (rid, user_id, booking_id, plate, checkpoint, queue_datetime, status_code or None, minute, due_iso, wanted_status),
                )
    prefs = get_preferences(user_id, booking_id)
    try:
        from cgr import queue_watch
        queue_watch.init_schema()
        if any(option["enabled"] for option in prefs["options"]):
            queue_watch.add_watch(user_id, plate, checkpoint, queue_datetime, notify_status=False)
        else:
            queue_watch.remove_reminder_watch(user_id, plate, checkpoint, queue_datetime)
    except Exception:
        # Reminder persistence remains durable; monitoring failure is visible and
        # must be retried by the monitoring worker rather than mistaken for cancel.
        logger.exception("Could not synchronize CGR reminder monitor for user %s booking %s", user_id, booking_id)
    return prefs


def cancel_booking(user_id: str, booking_id: str) -> int:
    init_schema()
    with get_conn() as c:
        row = c.execute("SELECT plate,checkpoint,queue_datetime FROM border_booking_reminders WHERE user_id=? AND booking_id=? LIMIT 1",
                        (user_id, booking_id.lower())).fetchone()
        cur = c.execute(
            "UPDATE border_booking_reminders SET status='cancelled',due_at_utc=NULL,updated_at=CURRENT_TIMESTAMP "
            "WHERE user_id=? AND booking_id=? AND status IN ('pending','queued')",
            (user_id, booking_id.lower()),
        )
    if row:
        from cgr import queue_watch
        queue_watch.remove_reminder_watch(user_id, row["plate"], row["checkpoint"], row["queue_datetime"])
    return cur.rowcount


def queue_due_reminders(*, now=None, limit=100, user_ids=None) -> dict:
    init_schema()
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    current = current.astimezone(UTC)
    stats = {"queued": 0, "sent": 0, "skipped": 0}
    with get_conn() as c:
        c.execute("BEGIN IMMEDIATE")
        user_ids = list(dict.fromkeys(str(uid) for uid in (user_ids or []) if uid))
        user_filter = " AND user_id IN (" + ",".join("?" for _ in user_ids) + ")" if user_ids else ""
        rows = c.execute(
            "SELECT * FROM border_booking_reminders WHERE status='pending' AND due_at_utc<=?" + user_filter +
            " ORDER BY due_at_utc,id LIMIT ?",
            (_utc_iso(current), *user_ids, max(1, min(int(limit), 500))),
        ).fetchall()
        for row in rows:
            row = dict(row)
            event_id = _event_key(row)
            data = {
                "kind": "border_booking_reminder", "notification_category": "border_booking_reminder",
                "reminder_id": row["id"], "booking_id": row["booking_id"], "plate": row["plate"],
                "checkpoint": row["checkpoint"], "queue_datetime": row["queue_datetime"],
                "lead_minutes": row["lead_minutes"], "schedule_version": row["schedule_version"], "event_id": event_id,
                "url": f"/queue?booking_id={row['booking_id']}",
            }
            locale_row = c.execute(
                "SELECT locale FROM push_devices WHERE user_id=? AND enabled=1 ORDER BY last_seen_at DESC,id DESC LIMIT 1",
                (row["user_id"],),
            ).fetchone()
            locale = str(locale_row["locale"] or "ru").lower()[:2] if locale_row else "ru"
            lead_label = {
                "zh": {10080: "7天后", 2880: "48小时后", 1440: "24小时后", 720: "12小时后", 120: "2小时后", 60: "1小时后"}.get(row["lead_minutes"], ""),
                "en": {10080: "in 7 days", 2880: "in 48 hours", 1440: "in 24 hours", 720: "in 12 hours", 120: "in 2 hours", 60: "in 1 hour"}.get(row["lead_minutes"], ""),
                "kk": {10080: "7 күн қалғанда", 2880: "48 сағат қалғанда", 1440: "24 сағат қалғанда", 720: "12 сағат қалғанда", 120: "2 сағат қалғанда", 60: "1 сағат қалғанда"}.get(row["lead_minutes"], ""),
                "ru": {10080: "за 7 дней", 2880: "за 48 часов", 1440: "за 24 часа", 720: "за 12 часов", 120: "за 2 часа", 60: "за 1 час"}.get(row["lead_minutes"], ""),
            }.get(locale, {10080: "in 7 days", 2880: "in 48 hours", 1440: "in 24 hours", 720: "in 12 hours", 120: "in 2 hours", 60: "in 1 hour"}.get(row["lead_minutes"], ""))
            title = {"zh": "边境预约提醒", "en": "Border booking reminder", "kk": "Шекара броні туралы еске салу", "ru": "Напоминание о бронировании"}.get(locale, "Border booking reminder")
            body = {
                "zh": f"{lead_label} · {row['plate']} · {row['checkpoint']} · {row['queue_datetime']}",
                "en": f"Reminder {lead_label}: {row['plate']} · {row['checkpoint']} · {row['queue_datetime']}",
                "kk": f"{lead_label}: {row['plate']} · {row['checkpoint']} · {row['queue_datetime']}",
                "ru": f"Напоминание {lead_label}: {row['plate']} · {row['checkpoint']} · {row['queue_datetime']}",
            }.get(locale, f"Reminder {lead_label}: {row['plate']} · {row['checkpoint']} · {row['queue_datetime']}")
            url = data["url"]
            create_notification(row["user_id"], "border_booking_reminder", title, body, "🔔", url=url, event_key=event_id, conn=c)
            data["url"] = url
            payload = {"title": title, "body": body, "data": data}
            c.execute(
                "UPDATE border_booking_reminders SET status='queued',outbox_event_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'",
                (event_id, row["id"]),
            )
            if push_gateway.enqueue_event(event_id, "border.booking_reminder", row["user_id"], payload, conn=c):
                stats["queued"] += 1
            else:
                # A pre-existing event with the same id is still idempotent; keep linked to outbox.
                stats["skipped"] += 1
    stats.update(reconcile_outbox(limit=limit))
    return stats


def reconcile_outbox(*, limit=500) -> dict:
    init_schema()
    result = {"sent": 0, "failed": 0}
    with get_conn() as c:
        rows = c.execute(
            "SELECT r.id,o.status FROM border_booking_reminders r JOIN push_outbox o ON o.event_id=r.outbox_event_id "
            "AND o.recipient_user_id=r.user_id WHERE r.status='queued' ORDER BY r.updated_at LIMIT ?",
            (max(1, min(int(limit), 1000)),),
        ).fetchall()
        for row in rows:
            status = row["status"]
            if status in ("sent", "sent_partial"):
                c.execute("UPDATE border_booking_reminders SET status='sent',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'", (row["id"],))
                result["sent"] += 1
            elif status in ("dead", "expired", "skipped_no_devices", "skipped_policy"):
                c.execute("UPDATE border_booking_reminders SET status='failed',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'", (row["id"],))
                result["failed"] += 1
    return result


def delivery_block_reason(user_id: str, data: dict, *, conn=None, now=None):
    reminder_id = str(data.get("reminder_id") or "")
    if not reminder_id:
        return "missing_reminder_identity"
    if conn is None:
        with get_conn() as c:
            return delivery_block_reason(user_id, data, conn=c, now=now)
    row = conn.execute(
        "SELECT * FROM border_booking_reminders WHERE id=? AND user_id=?",
        (reminder_id, user_id),
    ).fetchone()
    if not row:
        return "reminder_not_owned"
    if row["status"] != "queued":
        return "reminder_no_longer_queued"
    if str(data.get("booking_id") or "").lower() != row["booking_id"].lower():
        return "booking_identity_mismatch"
    if (_clean_plate(data.get("plate")) != _clean_plate(row["plate"])
            or str(data.get("checkpoint") or "").strip() != row["checkpoint"].strip()
            or str(data.get("queue_datetime") or "").strip() != row["queue_datetime"].strip()):
        return "booking_identity_mismatch"
    if str(data.get("event_id") or "") != str(row["outbox_event_id"] or ""):
        return "stale_outbox_event"
    try:
        if int(data.get("schedule_version")) != int(row["schedule_version"]):
            return "stale_schedule_version"
    except (TypeError, ValueError):
        return "stale_schedule_version"
    if str(row["outbox_event_id"] or "") != _event_key(row):
        return "stale_schedule_version"
    try:
        if int(data.get("lead_minutes")) != int(row["lead_minutes"]):
            return "schedule_mismatch"
    except (TypeError, ValueError):
        return "schedule_mismatch"
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    current = current.astimezone(UTC)
    end = parse_booking_end(row["queue_datetime"])
    if current >= end:
        return "booking_interval_expired"
    verification = conn.execute(
        "SELECT official_status,verified_at_utc,plate,checkpoint,queue_datetime FROM border_booking_verification_cache WHERE booking_id=?",
        (row["booking_id"],),
    ).fetchone()
    if not verification:
        return "booking_not_server_verified"
    verified_at = datetime.fromisoformat(verification["verified_at_utc"].replace("Z", "+00:00"))
    if verified_at.tzinfo is None:
        verified_at = verified_at.replace(tzinfo=UTC)
    if current - verified_at.astimezone(UTC) > timedelta(hours=24):
        return "booking_verification_expired"
    if (_clean_plate(verification["plate"]) != _clean_plate(row["plate"])
            or verification["checkpoint"].strip() != row["checkpoint"].strip()
            or verification["queue_datetime"].strip() != row["queue_datetime"].strip()):
        return "booking_identity_mismatch"
    if str(verification["official_status"] or "").lower() in TERMINAL:
        return "booking_not_active"
    if row["due_at_utc"]:
        if current < datetime.fromisoformat(row["due_at_utc"]).astimezone(UTC):
            return "reminder_not_due"
    return None
