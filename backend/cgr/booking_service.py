"""Сервис броней водителей — создание + опрос статусов."""
import logging
import hashlib
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from database import cgr_dal

from .client import cgr_client
from .exceptions import CGRException, CGRRateLimitError
from .parsers import inspect_booking_page
from .settings import cgr_settings

logger = logging.getLogger("cgr.booking")


# Метрики
_metrics_polls = 0


# Статусы парсера (in_queue/crossed/...) → жизненный цикл cgr_booking_status
# (CHECK: pending|verified|active|completed|cancelled|not_found).
_STATUS_TO_LIFECYCLE = {
    "in_queue": "active",
    "called": "active",
    "crossed": "completed",
    "revoked": "cancelled",
    "payment": "pending",
    "not_paid": "pending",
    "validating": "pending",
    "review_failed": "pending",
    "entered": "active",
    "annulled": "cancelled",
    "waitlist_revoked": "cancelled",
    "waitlist_expired": "cancelled",
}


def _send_booking_change_push(booking: dict, parsed: dict | None,
                              old_status: str | None, old_position: int | None,
                              new_status: str, new_position: int | None) -> bool:
    """Send one throttled push for a meaningful CGR booking change.

    The CGR parser exposes a more precise public status (``called``,
    ``crossed``, ``revoked``) than the local lifecycle constraint.  Keep the
    database lifecycle normalized, but use the precise code for the driver's
    notification text.
    """
    parsed_code = (parsed or {}).get("status")
    status_kind = {
        "called": "queue_called",
        "crossed": "queue_crossed",
        "revoked": "queue_revoked",
    }.get(parsed_code)

    position_changed = (
        new_position is not None
        and old_position is not None
        and new_position != old_position
    )
    lifecycle_changed = old_status != new_status
    if not status_kind and not position_changed and not lifecycle_changed:
        return False

    # Do not notify about the first harmless transition pending -> active
    # unless CGR has a precise event or a known queue position.
    if lifecycle_changed and old_status == "pending" and not status_kind and not position_changed:
        return False

    push_kind = status_kind or ("queue_position" if position_changed else f"queue_{new_status}")
    if not cgr_dal.should_send_push(
        booking["id"], push_kind, throttle_minutes=cgr_settings.push_throttle_minutes
    ):
        return False

    plate_or_booking = booking.get("cgr_booking_number") or "бронь"
    checkpoint = booking.get("checkpoint_code")
    # Push-closure track: called/crossed/revoked are localized (recipient's
    # push_devices.locale) via push_i18n and durable — each happens at most
    # once per booking, so booking_id+status_kind is inherently a stable,
    # unique-per-occurrence event key (same key already used for the Bell
    # entry below, kept unchanged). position_changed/generic status text
    # stays RU-only and non-durable by design — that is the high-frequency
    # telemetry case this track was told not to add durability/Bell entries
    # for; localizing text that changes every few minutes is not worth the
    # added surface here.
    event_key = None
    if status_kind in ("queue_called", "queue_crossed", "queue_revoked"):
        from services import push_gateway, push_i18n
        loc = push_gateway.get_recipient_locale(booking["urtruck_user_id"])
        i18n_event = {"queue_called": "cgr_called", "queue_crossed": "cgr_crossed", "queue_revoked": "cgr_revoked"}[status_kind]
        title, body = push_i18n.push_text(i18n_event, loc, booking=plate_or_booking)
        event_key = f"{status_kind}:{booking['id']}"
    elif position_changed:
        title = "📍 Обновилась позиция в очереди"
        body = f"Бронь {plate_or_booking}: позиция {new_position}."
    else:
        title = "🔄 Обновился статус очереди"
        body = f"Бронь {plate_or_booking}: статус обновлён."
    if checkpoint:
        body += f" Пункт: {checkpoint}."

    try:
        from api.push import send_to_user
        push_data = {"booking_id": booking["id"], "status": parsed_code or new_status}
        if event_key:
            push_data["event_key"] = event_key
            push_data["event"] = f"cgr.{status_kind}"
            push_data["i18n_event"] = i18n_event
            push_data["i18n_params"] = {"booking": plate_or_booking}
        send_to_user(booking["urtruck_user_id"], title, body,
                     url="/queue", kind="queue", data=push_data)
        # Push-recovery track, Phase 4 (event-matrix audit finding): CGR
        # events were push-only, never reaching the in-app Bell/notifications
        # table. Only the 3 significant lifecycle events (called/crossed/
        # revoked) get a Bell entry — position_changed / generic status
        # updates are exactly the "high-frequency telemetry" this track was
        # told NOT to add to Bell history (queue position can shift several
        # times while a driver waits; called/crossed/revoked each happen at
        # most once per booking).
        if event_key:
            try:
                from api.notifications import create_notification
                create_notification(booking["urtruck_user_id"], status_kind, title, body, "🛂",
                                    url="/queue", event_key=event_key)
            except Exception:
                pass
        cgr_dal.log_push_sent(booking["id"], push_kind)
        return True
    except Exception:
        logger.exception("cgr.booking: push failed for booking %s", booking.get("id"))
        return False


def _to_lifecycle(code: str | None, current: str | None = None) -> str:
    # Unknown source labels never erase a previously verified lifecycle.
    return _STATUS_TO_LIFECYCLE.get(code or "", current or "pending")


def _booking_date(raw: str) -> date | None:
    match = re.search(r"(\d{2}\.\d{2}\.\d{4})", raw or "")
    if not match:
        return None
    try:
        return datetime.strptime(match.group(1), "%d.%m.%Y").date()
    except ValueError:
        return None


def _booking_window(raw: str) -> tuple[datetime | None, datetime | None]:
    date_match = re.search(r"(\d{2}\.\d{2}\.\d{4})", raw or "")
    times = re.findall(r"(?<!\d)([01]?\d|2[0-3]):([0-5]\d)", raw or "")
    if not date_match:
        return None, None
    try:
        day = datetime.strptime(date_match.group(1), "%d.%m.%Y").date()
    except ValueError:
        return None, None
    if not times:
        return datetime.combine(day, datetime.min.time(), ZoneInfo("Asia/Almaty")), None
    start_hour, start_minute = map(int, times[0])
    start = datetime(day.year, day.month, day.day, start_hour, start_minute,
                     tzinfo=ZoneInfo("Asia/Almaty"))
    if len(times) < 2:
        return start, start
    end_hour, end_minute = map(int, times[-1])
    end = datetime(day.year, day.month, day.day, end_hour, end_minute,
                   tzinfo=ZoneInfo("Asia/Almaty"))
    if end <= start:
        end += timedelta(days=1)
    return start, end


def _booking_identity(plate: str, booking: dict) -> str:
    source_id = booking.get("cgr_booking_id") or booking.get("booking_id")
    raw = str(source_id or "|".join((plate, booking.get("checkpoint", ""), booking.get("queue_datetime", ""))))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


async def lookup_by_plate(plate: str, date_from: str | None = None,
                          date_to: str | None = None, max_pages: int = 10) -> dict:
    """Bounded public-registry search. Contractual horizon is not yet verified."""
    if not cgr_settings.feature_enabled:
        return {"enabled": False}
    today = datetime.now(ZoneInfo("Asia/Almaty")).date()
    try:
        start = datetime.strptime(date_from, "%d.%m.%Y").date() if date_from else today - timedelta(days=7)
        end = datetime.strptime(date_to, "%d.%m.%Y").date() if date_to else start + timedelta(days=60)
    except ValueError as exc:
        raise ValueError("date_from/date_to must use DD.MM.YYYY") from exc
    if end < start or (end - start).days > 60:
        raise ValueError("lookup range must be ordered and no longer than 60 days")
    from_text, to_text = start.strftime("%d.%m.%Y"), end.strftime("%d.%m.%Y")
    page_limit = max(1, min(int(max_pages), 20))
    all_rows: dict[str, dict] = {}
    filters_verified = True
    page = last_page = 1
    pages_checked = 0
    partial_reason = None
    try:
        while page <= page_limit:
            payload = await cgr_client.fetch_booking_lookup(plate, from_text, to_text, page)
            result = inspect_booking_page(payload, plate, from_text, to_text)
            pages_checked = page
            filters_verified = filters_verified and result["filters_verified"]
            last_page = result["last_page"]
            for row in result["bookings"]:
                row_date = _booking_date(row.get("queue_datetime", ""))
                if row_date is None or row_date < start or row_date > end:
                    filters_verified = False
                    continue
                row["booking_id"] = _booking_identity(plate, row)
                row["source"] = "cgr_public_registry"
                all_rows[row["booking_id"]] = row
            if page >= last_page:
                break
            page += 1
    except Exception as exc:
        if not all_rows:
            raise
        partial_reason = "rate_limited" if isinstance(exc, CGRRateLimitError) else "source_error"
    checked_at = datetime.now(ZoneInfo("Asia/Almaty")).isoformat(timespec="seconds")
    pages_complete = pages_checked >= last_page
    ordered = sorted(all_rows.values(), key=lambda row: (
        _booking_date(row.get("queue_datetime", "")) or date.max,
        row.get("checkpoint", ""), row["booking_id"],
    ))
    # The public-access window is bounded and not a verified contractual horizon.
    window_verified = bool(pages_complete and filters_verified)
    state = ("found" if window_verified else "found_partial") if ordered else ("not_found_partial" if window_verified else "partial")
    now_local = datetime.now(ZoneInfo("Asia/Almaty"))
    active_rows, future_rows, completed_rows, revoked_rows = [], [], [], []
    cancelled = {"revoked", "annulled", "overdue", "waitlist_revoked", "waitlist_expired"}
    completed = {"crossed"}
    for row in ordered:
        row_date = _booking_date(row.get("queue_datetime", ""))
        window_start, window_end = _booking_window(row.get("queue_datetime", ""))
        code = str(row.get("status") or "").lower()
        if code in cancelled:
            row["booking_group"] = "expired" if code == "overdue" else "revoked"
            (revoked_rows if code in cancelled else completed_rows).append(row)
        elif code in completed or (row_date and row_date < now_local.date()):
            row["booking_group"] = "completed"
            completed_rows.append(row)
        elif window_start and window_start > now_local:
            row["booking_group"] = "future"
            future_rows.append(row)
        elif window_end and window_end <= now_local:
            row["booking_group"] = "completed"
            completed_rows.append(row)
        else:
            row["booking_group"] = "active"
            active_rows.append(row)
        row["checked_at"] = checked_at
        row["checked_range"] = {"from": from_text, "to": to_text}
    # Keep each source-confirmed result as a short-lived server cache for reminder
    # validation. The client cannot make a booking official by submitting a status.
    try:
        from services.border_booking_reminders import record_verified_bookings
        if filters_verified:
            record_verified_bookings(plate, ordered, checked_at=checked_at)
    except Exception:
        logger.exception("Failed to persist verified CGR booking lookup for %s", plate)
    def booking_order(row):
        start, _ = _booking_window(row.get("queue_datetime", ""))
        return (start or datetime.max.replace(tzinfo=ZoneInfo("Asia/Almaty")), row.get("checkpoint", ""), row["booking_id"])
    active_rows.sort(key=booking_order)
    future_rows.sort(key=booking_order)
    ordered = active_rows + future_rows + completed_rows + revoked_rows
    first = ordered[0] if ordered else {}
    return {
        "found": bool(ordered), "plate": plate, "status": first.get("status"),
        "is_late": first.get("is_late", False), "status_raw": first.get("status_raw"),
        "checkpoint": first.get("checkpoint"), "queue_datetime": first.get("queue_datetime"),
        "bookings": ordered, "active_bookings": active_rows,
        "future_bookings": future_rows, "completed_bookings": completed_rows,
        "revoked_bookings": revoked_rows,
        "search_state": state, "complete": False,
        "window_pages_complete": pages_complete, "filters_verified": filters_verified,
        "checked_range": {"from": from_text, "to": to_text}, "checked_at": checked_at,
        "source": "cgr_public_registry", "pages_checked": pages_checked,
        "freshness": "fresh" if window_verified else "partial", "partial_reason": partial_reason,
    }


def create_booking(
    urtruck_user_id: str,
    urtruck_trip_id: str | None,
    booking_number: str,
    checkpoint_code: str | None = None,
) -> dict:
    """Создаёт запись cgr_booking_status. Возвращает {booking_id, verification_status, message}.

    Раздел 3.2 ТЗ. Валидация формата номера — в API (Pydantic).
    После создания планируется фоновая проверка через poll_active().
    """
    bid = cgr_dal.create_booking(
        urtruck_user_id=urtruck_user_id,
        urtruck_trip_id=urtruck_trip_id,
        cgr_booking_number=booking_number,
        checkpoint_code=checkpoint_code,
    )
    return {
        "booking_id": bid,
        "verification_status": "pending",
        "message": "Проверяем номер брони...",
    }


async def poll_active() -> dict:
    """Cron: каждые CGR_BOOKING_POLL_INTERVAL_MIN минут — опрашивать активные брони.

    Раздел 3.3 ТЗ + раздел 5.1 чеклиста. Важные изменения отправляются
    адресным throttled push через общий UrTruck push-контур.
    """
    global _metrics_polls

    if not cgr_settings.feature_enabled:
        return {"skipped": True}

    active = cgr_dal.get_active_bookings()
    polled = 0
    changed = 0
    errors = 0

    for b in active:
        try:
            lookup = await lookup_by_plate(b["cgr_booking_number"])
            candidates = lookup.get("bookings", [])
            # A plate can have several bookings. Without a persisted official
            # booking key/trip-time match, never apply one booking's state to another.
            if len(candidates) != 1:
                polled += 1
                continue
            parsed = candidates[0]
        except NotImplementedError:
            logger.warning("cgr.booking: parser not implemented (waiting on discovery)")
            return {"skipped": True, "reason": "parser_pending_discovery"}
        except CGRException as e:
            errors += 1
            logger.warning("cgr.booking: fetch failed for booking %s: %s", b["id"], e)
            continue

        polled += 1
        if parsed is None:
            # The public lookup currently covers only one page and its default
            # date window. Absence there cannot prove that a booking vanished.
            continue
        # parsed["status"] — код парсера (in_queue/crossed/...), маппим в
        # lifecycle, иначе нарушим CHECK-констрейнт cgr_booking_status.
        new_status = _to_lifecycle(parsed.get("status"), b.get("status"))
        new_position = parsed.get("queue_position")

        was_changed = (new_status != b["status"]) or (new_position != b.get("queue_position"))
        push_sent = False
        cgr_dal.update_booking_status(
            booking_id=b["id"],
            status=new_status,
            queue_position=new_position,
            last_known_payload=parsed,
        )
        if was_changed:
            changed += 1
            push_sent = _send_booking_change_push(
                b, parsed, b["status"], b.get("queue_position"),
                new_status, new_position,
            )

        cgr_dal.log_booking_poll(
            booking_id=b["id"],
            old_status=b["status"],
            new_status=new_status,
            old_position=b.get("queue_position"),
            new_position=new_position,
            push_sent=push_sent,
        )

    _metrics_polls += polled
    logger.info("cgr.booking: polled %d active bookings, %d changed, %d errors", polled, changed, errors)
    return {"polled": polled, "changed": changed, "errors": errors}


def metrics() -> dict[str, int]:
    return {"polls": _metrics_polls}
