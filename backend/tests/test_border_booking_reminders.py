from datetime import datetime, timedelta, timezone
import hashlib
import pytest

import api.push  # initializes durable outbox tables
from api.notifications import _init as init_notifications
from database.db import get_conn
from services import border_booking_reminders as reminders

init_notifications()


def booking(uid=None, *, date="07.01.2027", interval="16:00–17:00", checkpoint="Нур Жолы — Хоргос"):
    plate = "335BUL05"
    queue_datetime = f"{date}, {interval}"
    identity = hashlib.sha256(f"{plate}|{checkpoint}|{queue_datetime}".encode("utf-8")).hexdigest()[:24]
    result = {
        "booking_id": identity,
        "plate": plate,
        "checkpoint": checkpoint,
        "queue_datetime": queue_datetime,
        "status": "in_queue",
    }
    reminders.record_verified_bookings(plate, [result], checked_at=datetime(2026, 12, 1, tzinfo=timezone.utc))
    return result


def test_reminders_are_account_and_booking_scoped_and_repeat_safe():
    first = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    a = reminders.save_preferences("reminder-user-a", {**first, "lead_minutes": [60, 120]}, now=now)
    reminders.save_preferences("reminder-user-b", {**first, "lead_minutes": [60]}, now=now)
    assert sum(option["enabled"] for option in a["options"]) == 2
    assert sum(option["enabled"] for option in reminders.get_preferences("reminder-user-b", first["booking_id"])["options"]) == 1

    # Both enabled offsets have become due at the synthetic instant; repeated
    # ticks cannot create another inbox row or outbox event.
    due = datetime(2027, 1, 7, 11, 0, tzinfo=timezone.utc)  # 16:00 Asia/Almaty
    stats = reminders.queue_due_reminders(now=due, user_ids=["reminder-user-a", "reminder-user-b"])
    assert stats["queued"] == 3
    assert reminders.queue_due_reminders(now=due, user_ids=["reminder-user-a", "reminder-user-b"])["queued"] == 0
    with get_conn() as c:
        rows = c.execute(
            "SELECT recipient_user_id,event_id FROM push_outbox WHERE event_type='border.booking_reminder' AND recipient_user_id IN (?,?)",
            ("reminder-user-a", "reminder-user-b"),
        ).fetchall()
        inbox = c.execute(
            "SELECT user_id,event_key FROM notifications WHERE type='border_booking_reminder' AND user_id IN (?,?)",
            ("reminder-user-a", "reminder-user-b"),
        ).fetchall()
    assert len(rows) == 3
    assert len(inbox) == 3
    assert len({(r["recipient_user_id"], r["event_id"]) for r in rows}) == 3
    with get_conn() as c:
        sample = c.execute(
            "SELECT payload FROM push_outbox WHERE event_type='border.booking_reminder' AND recipient_user_id=? LIMIT 1",
            ("reminder-user-a",),
        ).fetchone()
    import json
    data = json.loads(sample["payload"])["data"]
    assert data["url"] == f"/queue?booking_id={first['booking_id']}"
    assert data["booking_id"] == first["booking_id"]


def test_all_six_reminder_intervals_schedule_independently():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    result = reminders.save_preferences(
        "reminder-user-six-intervals", {**item, "lead_minutes": list(reminders.LEAD_MINUTES)}, now=now
    )
    assert [option["minutes"] for option in result["options"]] == list(reminders.LEAD_MINUTES)
    assert all(option["enabled"] and option["status"] == "pending" and option["due_at"]
               for option in result["options"])


def test_disabling_one_offset_and_cancelling_stale_outbox_blocks_only_that_delivery():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    reminders.save_preferences("reminder-user-toggle", {**item, "lead_minutes": [60, 120]}, now=now)
    before = reminders.get_preferences("reminder-user-toggle", item["booking_id"])
    assert reminders.save_preferences("reminder-user-toggle", {**item, "lead_minutes": [120]}, now=now)
    after = reminders.get_preferences("reminder-user-toggle", item["booking_id"])
    enabled = {option["minutes"] for option in after["options"] if option["enabled"]}
    assert enabled == {120}

    due = datetime(2027, 1, 7, 10, 0, tzinfo=timezone.utc)  # 12h offset, due
    reminders.record_verified_bookings(item["plate"], [item], checked_at=due - timedelta(hours=1))
    reminders.queue_due_reminders(now=due, user_ids=["reminder-user-toggle"])
    with get_conn() as c:
        row = c.execute(
            "SELECT id,user_id,outbox_event_id FROM border_booking_reminders WHERE user_id=? AND booking_id=? AND lead_minutes=120",
            ("reminder-user-toggle", item["booking_id"]),
        ).fetchone()
        payload = c.execute("SELECT payload FROM push_outbox WHERE event_id=? AND recipient_user_id=?",
                             (row["outbox_event_id"], row["user_id"])).fetchone()
        import json
        data = json.loads(payload["payload"])["data"]
        assert reminders.delivery_block_reason(row["user_id"], data, conn=c, now=due) is None
        reminders.cancel_booking(row["user_id"], item["booking_id"])
        assert reminders.delivery_block_reason(row["user_id"], data, conn=c, now=due) == "reminder_no_longer_queued"


def test_reschedule_recalculates_due_and_skips_past_offsets():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    reminders.save_preferences("reminder-user-reschedule", {**item, "lead_minutes": [60, 10080]}, now=now)
    moved = {**item, "queue_datetime": "08.01.2027, 18:30–19:30"}
    reminders.record_verified_bookings(item["plate"], [moved])
    result = reminders.save_preferences("reminder-user-reschedule", {**moved, "lead_minutes": [60, 10080]}, now=now)
    assert all(option["enabled"] for option in result["options"] if option["minutes"] in (60, 10080))
    with get_conn() as c:
        rows = c.execute(
            "SELECT lead_minutes,due_at_utc,status,schedule_version FROM border_booking_reminders WHERE user_id=? AND booking_id=?",
            ("reminder-user-reschedule", item["booking_id"]),
        ).fetchall()
    assert len(rows) == 2
    assert all(row["schedule_version"] == 2 and row["status"] == "pending" for row in rows)
    past_booking = {**item, "queue_datetime": "01.12.2026, 10:00–11:00"}
    reminders.record_verified_bookings(item["plate"], [past_booking], checked_at=datetime(2026, 12, 1, 12, tzinfo=timezone.utc))
    past = reminders.save_preferences(
        "reminder-user-past", {**past_booking, "lead_minutes": [60]},
        now=datetime(2026, 12, 1, 12, tzinfo=timezone.utc),
    )
    assert past["options"][-1]["status"] == "skipped_past"


def test_unknown_or_other_user_cannot_cancel_reminder():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    reminders.save_preferences("reminder-user-owner", {**item, "lead_minutes": [60]}, now=now)
    assert reminders.cancel_booking("reminder-user-other", item["booking_id"]) == 0
    assert reminders.get_preferences("reminder-user-other", item["booking_id"])["options"][0]["status"] == "disabled"


def test_client_status_cannot_override_source_and_identity_must_match_verified_booking():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    saved = reminders.save_preferences(
        "reminder-user-source-status", {**item, "status": "revoked", "lead_minutes": [60]}, now=now
    )
    assert saved["status"] == "in_queue"
    with pytest.raises(ValueError, match="booking_identity_mismatch"):
        reminders.save_preferences(
            "reminder-user-tampered", {**item, "checkpoint": "Другой КПП", "lead_minutes": [60]}, now=now
        )
    with pytest.raises(ValueError, match="booking_not_server_verified"):
        reminders.save_preferences(
            "reminder-user-forged", {**item, "booking_id": "a" * 24, "lead_minutes": [60]}, now=now
        )


def test_delivery_rejects_stale_event_booking_id_and_expired_interval():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    reminders.save_preferences("reminder-user-stale", {**item, "lead_minutes": [60]}, now=now)
    due = datetime(2027, 1, 7, 10, 0, tzinfo=timezone.utc)
    reminders.record_verified_bookings(item["plate"], [item], checked_at=due - timedelta(hours=1))
    reminders.queue_due_reminders(now=due, user_ids=["reminder-user-stale"])
    with get_conn() as c:
        row = c.execute(
            "SELECT * FROM border_booking_reminders WHERE user_id=? AND booking_id=?",
            ("reminder-user-stale", item["booking_id"]),
        ).fetchone()
        data = {"reminder_id": row["id"], "booking_id": item["booking_id"],
                "event_id": row["outbox_event_id"], "lead_minutes": row["lead_minutes"],
                "schedule_version": row["schedule_version"], "plate": item["plate"],
                "checkpoint": item["checkpoint"], "queue_datetime": item["queue_datetime"]}
        assert reminders.delivery_block_reason("reminder-user-stale", {**data, "event_id": "old-event"}, conn=c, now=due) == "stale_outbox_event"
        assert reminders.delivery_block_reason("reminder-user-stale", {**data, "schedule_version": 0}, conn=c, now=due) == "stale_schedule_version"
        assert reminders.delivery_block_reason("reminder-user-stale", {**data, "booking_id": "b" * 24}, conn=c, now=due) == "booking_identity_mismatch"
        assert reminders.delivery_block_reason("reminder-user-stale", data, conn=c, now=datetime(2027, 1, 7, 11, 59, tzinfo=timezone.utc)) is None
        assert reminders.delivery_block_reason("reminder-user-stale", data, conn=c, now=datetime(2027, 1, 7, 12, 0, tzinfo=timezone.utc)) == "booking_interval_expired"


def test_provider_acceptance_is_distinct_from_queueing_and_reconciles_after_restart():
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    reminders.save_preferences("reminder-user-provider", {**item, "lead_minutes": [60]}, now=now)
    due = datetime(2027, 1, 7, 10, 0, tzinfo=timezone.utc)
    queued = reminders.queue_due_reminders(now=due, user_ids=["reminder-user-provider"])
    assert queued["queued"] == 1
    with get_conn() as c:
        row = c.execute(
            "SELECT id,outbox_event_id,status FROM border_booking_reminders WHERE user_id=? AND booking_id=?",
            ("reminder-user-provider", item["booking_id"]),
        ).fetchone()
        assert row["status"] == "queued"
        c.execute("UPDATE push_outbox SET status='retry' WHERE event_id=? AND recipient_user_id=?",
                  (row["outbox_event_id"], "reminder-user-provider"))
    # A worker restart/reconciliation while the provider retries is not a
    # delivery receipt and must leave the reminder queued.
    assert reminders.reconcile_outbox()["sent"] == 0
    with get_conn() as c:
        assert c.execute("SELECT status FROM border_booking_reminders WHERE id=?", (row["id"],)).fetchone()[0] == "queued"
        c.execute("UPDATE push_outbox SET status='sent',sent_at=CURRENT_TIMESTAMP WHERE event_id=? AND recipient_user_id=?",
                  (row["outbox_event_id"], "reminder-user-provider"))
    # The durable outbox provider acceptance is tracked separately from device
    # receipt; this only proves provider acceptance, not handset delivery.
    assert reminders.reconcile_outbox()["sent"] == 1
    with get_conn() as c:
        assert c.execute("SELECT status FROM border_booking_reminders WHERE id=?", (row["id"],)).fetchone()[0] == "sent"


def test_source_confirmed_terminal_status_cancels_only_matching_booking_and_account():
    from cgr import queue_watch
    first = booking()
    second = booking(date="08.01.2027", interval="10:00–11:00")
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    for user in ("reminder-user-terminal", "reminder-user-terminal-other"):
        reminders.save_preferences(user, {**first, "lead_minutes": [60]}, now=now)
    reminders.save_preferences("reminder-user-terminal", {**second, "lead_minutes": [60]}, now=now)
    assert queue_watch.sync_confirmed_reminder_status(
        "reminder-user-terminal", first["plate"], {**first, "status": "revoked"}
    ) == 1
    with get_conn() as c:
        states = {
            row["booking_id"]: row["status"]
            for row in c.execute(
                "SELECT booking_id,status FROM border_booking_reminders WHERE user_id=? AND lead_minutes=60",
                ("reminder-user-terminal",),
            ).fetchall()
        }
        other = c.execute(
            "SELECT status FROM border_booking_reminders WHERE user_id=? AND booking_id=? AND lead_minutes=60",
            ("reminder-user-terminal-other", first["booking_id"]),
        ).fetchone()[0]
    assert states[first["booking_id"]] == "cancelled"
    assert states[second["booking_id"]] == "pending"
    assert other == "pending"


def test_reminder_watch_reuses_cgr_poll_without_enabling_status_push_and_removes_cleanly():
    from cgr import queue_watch
    item = booking()
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    reminders.save_preferences("reminder-user-monitor", {**item, "lead_minutes": [60]}, now=now)
    rows = queue_watch.list_watches("reminder-user-monitor")
    assert len(rows) == 1 and rows[0]["notify_status"] == 0
    queue_watch.add_watch("reminder-user-monitor", item["plate"], item["checkpoint"], item["queue_datetime"])
    assert queue_watch.list_watches("reminder-user-monitor")[0]["notify_status"] == 1
    queue_watch.remove_watch("reminder-user-monitor", item["plate"], item["checkpoint"], item["queue_datetime"])
    assert queue_watch.list_watches("reminder-user-monitor")[0]["notify_status"] == 0
    reminders.cancel_booking("reminder-user-monitor", item["booking_id"])
    assert queue_watch.list_watches("reminder-user-monitor") == []


def test_disabling_one_booking_preserves_other_watch_and_active_reminder():
    from cgr import queue_watch
    first = booking()
    second = booking(date="08.01.2027", interval="10:00–11:00")
    user = "reminder-user-two-bookings"
    reminders.save_preferences(user, {**first, "lead_minutes": [60]}, now=datetime(2026, 12, 1, tzinfo=timezone.utc))
    for item in (first, second):
        assert queue_watch.add_watch(user, item["plate"], item["checkpoint"], item["queue_datetime"])
    queue_watch.remove_watch(user, first["plate"], first["checkpoint"], first["queue_datetime"])
    states = {row["queue_datetime"]: row["notify_status"] for row in queue_watch.list_watches(user)}
    assert states == {first["queue_datetime"]: 0, second["queue_datetime"]: 1}
    with get_conn() as c:
        assert c.execute("SELECT status FROM border_booking_reminders WHERE user_id=? AND booking_id=?", (user, first["booking_id"])).fetchone()[0] == "pending"
    queue_watch.add_watch(user, first["plate"])
    queue_watch.remove_watch(user, first["plate"], legacy_only=True)
    assert {row["queue_datetime"]: row["notify_status"] for row in queue_watch.list_watches(user)} == states


def test_watch_delete_exposes_scope_and_keeps_legacy_request(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.borders import borders_router, _current_user_id
    from cgr import queue_watch

    app = FastAPI()
    app.include_router(borders_router, prefix="/borders")
    app.dependency_overrides[_current_user_id] = lambda: "qa-owner"
    calls = []
    monkeypatch.setattr(queue_watch, "remove_watch", lambda *args, **kwargs: calls.append((args, kwargs)))
    client = TestClient(app)
    names = {p["name"] for p in client.get("/openapi.json").json()["paths"]["/borders/watch"]["delete"]["parameters"]}
    assert "legacy_only" in names
    assert client.delete("/borders/watch", params={"plate": "TEST123", "legacy_only": "true"}).status_code == 200
    assert calls[-1][1]["legacy_only"] is True
    assert client.delete("/borders/watch", params={"plate": "TEST123"}).status_code == 200
    assert calls[-1][1]["legacy_only"] is False
    assert client.delete("/borders/watch", params={"plate": "TEST123", "checkpoint": "Бахты"}).status_code == 400


def test_cgr_monitor_error_is_logged_as_unresolved_and_does_not_cancel_booking(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    from cgr import booking_service, queue_watch

    item = booking()
    reminders.save_preferences("reminder-user-monitor-error", {**item, "lead_minutes": [60]},
                               now=datetime(2026, 12, 1, tzinfo=timezone.utc))
    monkeypatch.setattr(booking_service.cgr_settings, "feature_enabled", True)
    monkeypatch.setattr(booking_service, "lookup_by_plate", AsyncMock(side_effect=RuntimeError("CGR offline")))
    stats = asyncio.run(queue_watch.check_watches())
    assert stats["errors"] == 1
    assert stats["unresolved"] >= 1
    with get_conn() as c:
        row = c.execute(
            "SELECT status FROM border_booking_reminders WHERE user_id=? AND booking_id=?",
            ("reminder-user-monitor-error", item["booking_id"]),
        ).fetchone()
    assert row["status"] == "pending"
