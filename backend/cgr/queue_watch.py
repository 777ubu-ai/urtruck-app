"""Пуш-алерт «🚛 ваша очередь подошла» — слежение за статусом ГРНЗ в CGR.

Водитель сохраняет свой госномер (QueueScreen) → мы кладём watch на сервере →
джоба планировщика периодически смотрит статус в публичном реестре CGR и, когда
он МЕНЯЕТСЯ на важный (вызван / пересёк), шлёт пуш. Данные публичные (Поток А),
но watch привязан к user_id, чтобы адресно пушить.
"""
import logging
from database.db import get_conn

logger = logging.getLogger("cgr.queue_watch")


def init_schema():
    """Expand legacy one-watch-per-plate storage without dropping subscriptions."""
    with get_conn() as c:
        c.execute("""
            CREATE TABLE IF NOT EXISTS queue_watches (
                user_id TEXT NOT NULL, plate TEXT NOT NULL, last_status TEXT,
                checkpoint TEXT, queue_datetime TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, plate)
            )
        """)
        cols = {row["name"] for row in c.execute("PRAGMA table_info(queue_watches)").fetchall()}
        if "checkpoint" not in cols:
            c.execute("ALTER TABLE queue_watches ADD COLUMN checkpoint TEXT")
        if "queue_datetime" not in cols:
            c.execute("ALTER TABLE queue_watches ADD COLUMN queue_datetime TEXT")
        cols = {row["name"] for row in c.execute("PRAGMA table_info(queue_watches)").fetchall()}
        pk = [row["name"] for row in sorted(c.execute("PRAGMA table_info(queue_watches)").fetchall(), key=lambda x: x["pk"]) if row["pk"]]
        if "booking_key" not in cols or pk != ["user_id", "plate", "booking_key"]:
            c.execute("""
                CREATE TABLE queue_watches_v2 (
                    user_id TEXT NOT NULL, plate TEXT NOT NULL, booking_key TEXT NOT NULL,
                    last_status TEXT, checkpoint TEXT, queue_datetime TEXT,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    notify_status INTEGER NOT NULL DEFAULT 1,
                    PRIMARY KEY (user_id, plate, booking_key)
                )
            """)
            notify_expr = "notify_status" if "notify_status" in cols else "1"
            c.execute(f"""
                INSERT OR IGNORE INTO queue_watches_v2
                  (user_id, plate, booking_key, last_status, checkpoint, queue_datetime, created_at, updated_at, notify_status)
                SELECT user_id, plate,
                  CASE WHEN COALESCE(checkpoint,'') <> '' AND COALESCE(queue_datetime,'') <> ''
                       THEN checkpoint || '|' || queue_datetime ELSE 'legacy|' || plate END,
                  last_status, checkpoint, queue_datetime, created_at, updated_at, {notify_expr}
                FROM queue_watches
            """)
            c.execute("DROP TABLE queue_watches")
            c.execute("ALTER TABLE queue_watches_v2 RENAME TO queue_watches")
        cols = {row["name"] for row in c.execute("PRAGMA table_info(queue_watches)").fetchall()}
        if "notify_status" not in cols:
            c.execute("ALTER TABLE queue_watches ADD COLUMN notify_status INTEGER NOT NULL DEFAULT 1")


def _norm(p: str) -> str:
    import re
    return re.sub(r"[\s\-]", "", (p or "")).upper()


def _watch_key(plate: str, checkpoint: str | None, queue_datetime: str | None) -> str:
    if checkpoint and queue_datetime:
        return f"{str(checkpoint).strip()}|{str(queue_datetime).strip()}"
    return f"legacy|{_norm(plate)}"


def add_watch(user_id: str, plate: str, checkpoint: str | None = None, queue_datetime: str | None = None, *, notify_status: bool = True) -> bool:
    p = _norm(plate)
    cp = str(checkpoint or "").strip() or None
    when = str(queue_datetime or "").strip() or None
    if not user_id or len(p) < 3 or bool(cp) != bool(when):
        return False
    key = _watch_key(p, cp, when)
    with get_conn() as c:
        c.execute(
            "INSERT INTO queue_watches (user_id, plate, booking_key, checkpoint, queue_datetime, notify_status) VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(user_id, plate, booking_key) DO UPDATE SET updated_at=CURRENT_TIMESTAMP, "
            "notify_status=MAX(queue_watches.notify_status,excluded.notify_status)",
            (user_id, p, key, cp, when, int(bool(notify_status))),
        )
    return True


def remove_watch(user_id: str, plate: str, checkpoint: str | None = None,
                 queue_datetime: str | None = None) -> bool:
    p = _norm(plate)
    with get_conn() as c:
        if checkpoint and queue_datetime:
            key = _watch_key(p, checkpoint, queue_datetime)
            row = c.execute("SELECT notify_status FROM queue_watches WHERE user_id=? AND plate=? AND booking_key=?",
                            (user_id, p, key)).fetchone()
            if row and _has_active_reminder(c, user_id, p, checkpoint, queue_datetime):
                c.execute("UPDATE queue_watches SET notify_status=0,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND plate=? AND booking_key=?",
                          (user_id, p, key))
            else:
                c.execute("DELETE FROM queue_watches WHERE user_id=? AND plate=? AND booking_key=?",
                          (user_id, p, key))
        else:
            rows = c.execute("SELECT booking_key,checkpoint,queue_datetime FROM queue_watches WHERE user_id=? AND plate=?", (user_id, p)).fetchall()
            for row in rows:
                if _has_active_reminder(c, user_id, p, row["checkpoint"], row["queue_datetime"]):
                    c.execute("UPDATE queue_watches SET notify_status=0,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND plate=? AND booking_key=?",
                              (user_id, p, row["booking_key"]))
                else:
                    c.execute("DELETE FROM queue_watches WHERE user_id=? AND plate=? AND booking_key=?",
                              (user_id, p, row["booking_key"]))
    return True



def remove_plate_only_watch(user_id: str, plate: str) -> bool:
    """Remove only the legacy plate-wide watch, preserving booking watches."""
    p = _norm(plate)
    if not user_id or len(p) < 3:
        return False
    with get_conn() as c:
        c.execute(
            "DELETE FROM queue_watches WHERE user_id=? AND plate=? AND booking_key=?",
            (user_id, p, _watch_key(p, None, None)),
        )
    return True


def _has_active_reminder(conn, user_id, plate, checkpoint, queue_datetime):
    if not checkpoint or not queue_datetime:
        return False
    try:
        from services.border_booking_reminders import init_schema
        init_schema(conn)
        from cgr.booking_service import _booking_identity
        booking_id = _booking_identity(plate, {"checkpoint": checkpoint, "queue_datetime": queue_datetime})
        return bool(conn.execute(
            "SELECT 1 FROM border_booking_reminders WHERE user_id=? AND booking_id=? AND status IN ('pending','queued') LIMIT 1",
            (user_id, booking_id),
        ).fetchone())
    except Exception:
        return False


def remove_reminder_watch(user_id: str, plate: str, checkpoint: str, queue_datetime: str) -> None:
    p = _norm(plate)
    if not user_id or not p or not checkpoint or not queue_datetime:
        return
    with get_conn() as c:
        key = _watch_key(p, checkpoint, queue_datetime)
        row = c.execute("SELECT notify_status FROM queue_watches WHERE user_id=? AND plate=? AND booking_key=?",
                        (user_id, p, key)).fetchone()
        if row and not int(row["notify_status"]):
            c.execute("DELETE FROM queue_watches WHERE user_id=? AND plate=? AND booking_key=?",
                      (user_id, p, key))


def list_watches(user_id: str) -> list[dict]:
    with get_conn() as c:
        rows = c.execute(
            "SELECT plate, booking_key, last_status, checkpoint, queue_datetime, updated_at, notify_status FROM queue_watches WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    return [dict(r) for r in rows]


# Статусы, о которых стоит пушить (важные для водителя переходы).
_NOTIFY = {
    "called":  ("🚛 Ваша очередь подошла", "Вас вызвали на пункт пропуска — можно ехать."),
    "crossed": ("✅ Пункт пропуска пройден", "Ваша машина пересекла границу."),
    "revoked": ("⚠️ Пропуск отозван", "Проверьте статус брони в CarGoRuqsat."),
}


def _active_deals_for_plate(driver_id: str, plate: str, checkpoint: str | None = None,
                            queue_datetime: str | None = None, booking_id: str | None = None) -> list[dict]:
    """Return deals only when a stored booking↔trip identity can be proven."""
    if not checkpoint or not queue_datetime:
        return []
    target = _norm(plate)
    if not target:
        return []
    with get_conn() as c:
        deal_cols = {r["name"] for r in c.execute("PRAGMA table_info(deals)").fetchall()}
        has_snapshot = "vehicle_plate_snapshot" in deal_cols
        rows = c.execute(
            "SELECT d.*, t.vehicle_id AS trip_vehicle_id "
            "FROM deals d LEFT JOIN trips t ON t.id = d.trip_id "
            "WHERE d.driver_id = ? AND d.status IN ('accepted','in_progress','at_border','delivered','received')",
            (driver_id,),
        ).fetchall()
        out = []
        for raw in rows:
            d = dict(raw)
            # Current deal/trip schema has no CGR booking identity. Plate, even
            # together with an active trip, is insufficient to correlate events.
            if (d.get("cgr_checkpoint") != checkpoint
                or d.get("cgr_queue_datetime") != queue_datetime
                or (booking_id and d.get("cgr_booking_id") != booking_id)):
                continue
            candidate = d.get("vehicle_plate_snapshot") if has_snapshot else None
            vehicle_id = d.get("vehicle_id") if "vehicle_id" in deal_cols else None
            vehicle_id = vehicle_id or d.get("trip_vehicle_id")
            if not candidate and vehicle_id:
                try:
                    v = c.execute(
                        "SELECT license_plate FROM vehicles WHERE id = ? AND owner_user_id = ?",
                        (vehicle_id, driver_id),
                    ).fetchone()
                    candidate = v["license_plate"] if v else None
                except Exception:
                    candidate = None
            if candidate and _norm(candidate) == target:
                out.append(d)
        return out


def sync_confirmed_reminder_status(user_id: str, plate: str, booking: dict) -> int:
    """Stop only this account's reminder jobs for an explicitly terminal CGR row."""
    status = str((booking or {}).get("status") or "").lower()
    if status not in {"crossed", "revoked", "annulled", "overdue", "waitlist_revoked", "waitlist_expired"}:
        return 0
    booking_id = (booking or {}).get("booking_id")
    if not user_id or not booking_id:
        return 0
    try:
        from services.border_booking_reminders import init_schema
        init_schema()
        with get_conn() as c:
            cursor = c.execute(
                "UPDATE border_booking_reminders SET status='cancelled',due_at_utc=NULL,updated_at=CURRENT_TIMESTAMP "
                "WHERE user_id=? AND booking_id=? AND status IN ('pending','queued')",
                (user_id, booking_id),
            )
            return cursor.rowcount
    except Exception:
        logger.exception("cgr.queue_watch: confirmed terminal reminder reconciliation failed")
        return 0


def _notify_shipper_cgr(deal: dict, status: str, plate: str, checkpoint: str | None) -> None:
    event = {"called": "cgr_called", "crossed": "cgr_crossed", "revoked": "cgr_revoked"}.get(status)
    if not event or not deal.get("shipper_id") or not deal.get("cgr_event_link_verified"):
        return
    try:
        from services import push_gateway, push_i18n
        from api.push import send_to_user
        from api.notifications import create_notification
        recipient = deal["shipper_id"]
        loc = push_gateway.get_recipient_locale(recipient)
        title, body = push_i18n.push_text(event, loc, booking=plate)
        if checkpoint:
            body = f"{body} {checkpoint}."
        event_key = f"deal:{deal['id']}:cgr:{status}:{_norm(plate)}"
        send_to_user(
            recipient, title, body, url=f"/deals/{deal['id']}", kind="queue",
            data={"event_key": event_key, "event": f"cgr.{status}", "deal_id": deal["id"], "plate": plate},
        )
        create_notification(
            recipient, f"cgr_{status}", title, body, "🛂",
            url=f"/deals/{deal['id']}", event_key=event_key,
        )
    except Exception:
        logger.exception("cgr.queue_watch: shipper notification failed deal=%s status=%s", deal.get("id"), status)


def _sync_crossed_to_deal(deal: dict) -> None:
    """Use the canonical deal FSM; never write deals.status directly."""
    if deal.get("status") != "in_progress" or not deal.get("cgr_event_link_verified"):
        return
    try:
        from api.marketplace import update_deal_status
        update_deal_status(deal["id"], "at_border", user={"id": deal["driver_id"]})
    except Exception as exc:
        # Country/actor/FSM guards stay authoritative. A CGR mismatch must not
        # corrupt the deal; it remains visible as a CGR event/notification.
        logger.warning("cgr.queue_watch: deal FSM sync skipped deal=%s: %s", deal.get("id"), exc)


async def check_watches() -> dict:
    """Джоба планировщика: сверяет статус каждого watched-номера и пушит при
    смене на важный. Публичный lookup CGR, без авторизации."""
    from cgr.settings import cgr_settings
    if not cgr_settings.feature_enabled:
        return {"skipped": True}
    from cgr import booking_service
    from api.push import send_to_user
    # Recreate/upgrade the durable monitor table after worker restarts before polling.
    init_schema()

    with get_conn() as c:
        watches = [dict(r) for r in c.execute(
            "SELECT user_id, plate, booking_key, last_status, checkpoint, queue_datetime, notify_status FROM queue_watches").fetchall()]

    sent = 0
    errors = 0
    unresolved = 0
    lookups_by_plate: dict[str, dict | None] = {}
    for w in watches:
        plate = w["plate"]
        if plate not in lookups_by_plate:
            try:
                lookups_by_plate[plate] = await booking_service.lookup_by_plate(plate)
            except Exception:
                errors += 1
                logger.exception("cgr.queue_watch: CGR lookup failed for plate %s; preserving prior state", plate)
                lookups_by_plate[plate] = None
        res = lookups_by_plate[plate]
        if not res or not res.get("found"):
            unresolved += 1
            continue
        booking = None
        if w.get("checkpoint") and w.get("queue_datetime"):
            for candidate in (res.get("bookings") or []):
                if (str(candidate.get("checkpoint") or "").strip() == w["checkpoint"]
                    and str(candidate.get("queue_datetime") or "").strip() == w["queue_datetime"]):
                    booking = candidate
                    break
            # Absence or a transient source change is not a confirmed cancellation.
            if booking is None:
                unresolved += 1
                continue
        else:
            # A plate-only watch must not guess when the current search window
            # was incomplete or the registry did not apply its filters.
            if not res.get("window_pages_complete") or not res.get("filters_verified"):
                unresolved += 1
                continue
            candidates = res.get("bookings") or []
            if len(candidates) != 1:
                unresolved += 1
                continue
            booking = candidates[0]
        status = booking.get("status")
        if not status:
            unresolved += 1
            continue
        sync_confirmed_reminder_status(w["user_id"], plate, booking)
        if status == w.get("last_status"):
            continue  # не изменился — не пушим
        # Push first; the idempotent event key lets the next poll safely retry
        # if delivery fails or the worker restarts before saving last_status.
        msg = _NOTIFY.get(status)
        notification_ok = True
        cp = booking.get("checkpoint")
        if msg and int(w.get("notify_status", 1)):
            try:
                from services import push_gateway, push_i18n
                from api.notifications import create_notification
                event = {"called": "cgr_called", "crossed": "cgr_crossed", "revoked": "cgr_revoked"}[status]
                loc = push_gateway.get_recipient_locale(w["user_id"])
                title, body = push_i18n.push_text(event, loc, booking=w["plate"])
                if cp:
                    body = f"{body} {cp}."
                booking_identity = w.get("booking_key") or f"{cp or ''}:{w.get('queue_datetime') or ''}"
                # A plate-wide watch and a booking-specific watch can refer to
                # the same actual booking. Use its identity for both so the
                # durable notification gateway can deduplicate the event.
                if not w.get("checkpoint") and cp and booking.get("queue_datetime"):
                    booking_identity = _watch_key(plate, cp, booking["queue_datetime"])
                event_key = f"driver:{w['user_id']}:cgr:{status}:{_norm(w['plate'])}:{booking_identity}"
                send_to_user(
                    w["user_id"], title, body, url="/queue", kind="queue",
                    data={"event_key": event_key, "event": f"cgr.{status}", "plate": w["plate"]},
                )
                create_notification(
                    w["user_id"], f"cgr_{status}", title, body, "🛂",
                    url="/queue", event_key=event_key,
                )
                sent += 1
            except Exception:
                notification_ok = False
                logger.exception("cgr.queue_watch: driver notification failed user=%s status=%s", w.get("user_id"), status)
        if notification_ok:
            with get_conn() as c:
                c.execute(
                    "UPDATE queue_watches SET last_status = ?, updated_at = CURRENT_TIMESTAMP "
                    "WHERE user_id = ? AND plate = ? AND booking_key = ?",
                    (status, w["user_id"], w["plate"], w["booking_key"]),
                )
        # A plate alone cannot identify the trip or prove that this event belongs
        # to a deal. Keep CGR events informational until a booking↔trip link is verified.
    logger.info("cgr.queue_watch: checked %d watches, sent %d pushes, errors %d, unresolved %d",
                len(watches), sent, errors, unresolved)
    return {"watches": len(watches), "sent": sent, "errors": errors, "unresolved": unresolved}
