import asyncio
import sys
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from cgr import booking_service
from cgr.exceptions import CGRParseError


def _page(rows, date_from="03.12.2026", date_to="31.01.2027", page=1, last=1, plate="335BUL05"):
    row_html = "".join(
        f"<tr><td>{cp}</td><td>{row_plate}</td><td>{when}</td><td>{status}</td></tr>"
        for cp, row_plate, when, status in rows
    )
    links = "".join(f'<li class="page-item"><a href="?p={n}">{n}</a></li>' for n in range(1, last + 1))
    return f'''<html><form>
      <input name="flTruckNumber" value="{plate}">
      <input name="flDate_from" value="{date_from}">
      <input name="flDate_to" value="{date_to}">
    </form><table><tr><th>Пункт пропуска</th><th>Номерной знак ТС</th><th>Дата и время очереди</th><th>Статус</th></tr>
      {row_html}</table><ul class="pagination">{links}</ul></html>'''


def test_future_booking_outside_30_day_window_and_year_transition(monkeypatch):
    pages = {
        1: _page([("Нур Жолы - Хоргос", "335BUL05", "07.01.2027 16:00-17:00", "В очереди")])
    }
    monkeypatch.setattr(booking_service.cgr_settings, "feature_enabled", True)
    async def fetch(plate, date_from, date_to, page):
        assert (plate, date_from, date_to) == ("335BUL05", "03.12.2026", "31.01.2027")
        return pages[page]
    monkeypatch.setattr(booking_service.cgr_client, "fetch_booking_lookup", fetch)
    result = asyncio.run(booking_service.lookup_by_plate("335BUL05", "03.12.2026", "31.01.2027"))
    assert result["found"] is True
    assert result["bookings"][0]["queue_datetime"] == "07.01.2027 16:00-17:00"
    assert result["bookings"][0]["status"] == "in_queue"
    assert result["checked_range"] == {"from": "03.12.2026", "to": "31.01.2027"}
    assert result["complete"] is False


def test_search_deduplicates_and_marks_page_cap_as_partial(monkeypatch):
    row = ("Нур Жолы - Хоргос", "335BUL05", "07.01.2027 16:00-17:00", "В очереди")
    pages = {1: _page([row], last=2), 2: _page([row], last=2)}
    monkeypatch.setattr(booking_service.cgr_settings, "feature_enabled", True)
    async def fetch(plate, date_from, date_to, page):
        return pages[page]
    monkeypatch.setattr(booking_service.cgr_client, "fetch_booking_lookup", fetch)
    result = asyncio.run(booking_service.lookup_by_plate("335BUL05", "03.12.2026", "31.01.2027", max_pages=1))
    assert len(result["bookings"]) == 1
    assert result["window_pages_complete"] is False
    assert result["search_state"] == "found_partial"
    assert result["freshness"] == "partial"


def test_search_does_not_claim_empty_when_filters_not_echoed(monkeypatch):
    html = _page([], date_from="01.01.2027")
    monkeypatch.setattr(booking_service.cgr_settings, "feature_enabled", True)
    async def fetch(*args):
        return html
    monkeypatch.setattr(booking_service.cgr_client, "fetch_booking_lookup", fetch)
    result = asyncio.run(booking_service.lookup_by_plate("335BUL05", "03.12.2026", "31.01.2027"))
    assert result["found"] is False
    assert result["search_state"] == "partial"
    assert result["filters_verified"] is False


def test_lookup_rejects_range_longer_than_bounded_public_window():
    async def run():
        return await booking_service.lookup_by_plate("335BUL05", "01.01.2026", "15.03.2026")
    with pytest.raises(ValueError):
        asyncio.run(run())

def test_all_pages_are_loaded_sorted_and_statuses_stay_distinct(monkeypatch):
    first = ("Нур Жолы - Хоргос", "335BUL05", "07.01.2027 16:00-17:00", "В очереди")
    second = ("Достык - Алашанькоу", "335BUL05", "10.12.2026 08:00-09:00", "Пропуск отозван")
    pages = {
        1: _page([first], last=2),
        2: _page([second, first], last=2),
    }
    monkeypatch.setattr(booking_service.cgr_settings, "feature_enabled", True)
    calls = []
    async def fetch(plate, date_from, date_to, page):
        calls.append(page)
        return pages[page]
    monkeypatch.setattr(booking_service.cgr_client, "fetch_booking_lookup", fetch)
    result = asyncio.run(booking_service.lookup_by_plate("335BUL05", "03.12.2026", "31.01.2027"))
    assert calls == [1, 2]
    assert result["pages_checked"] == 2
    assert result["window_pages_complete"] is True
    assert len(result["bookings"]) == 2
    assert result["bookings"][0]["status"] == "in_queue"
    assert result["bookings"][1]["status"] == "revoked"
    assert len({row["booking_id"] for row in result["bookings"]}) == 2
    assert result["bookings"][0]["checked_at"] == result["checked_at"]


def test_primary_booking_orders_active_then_future_then_history(monkeypatch):
    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            fixed = cls(2026, 12, 5, 12, 0, tzinfo=ZoneInfo("Asia/Almaty"))
            return fixed.astimezone(tz) if tz else fixed.replace(tzinfo=None)

    monkeypatch.setattr(booking_service, "datetime", FixedDateTime)
    now_local = FixedDateTime.now(ZoneInfo("Asia/Almaty"))
    today = now_local.date()
    active_start = (now_local - timedelta(minutes=2)).strftime("%H:%M")
    active_end = (now_local + timedelta(minutes=30)).strftime("%H:%M")
    today_text = today.strftime("%d.%m.%Y")
    tomorrow_text = (today + timedelta(days=1)).strftime("%d.%m.%Y")
    yesterday_text = (today - timedelta(days=1)).strftime("%d.%m.%Y")
    rows = [
        ("Нур Жолы - Хоргос", "335BUL05", f"{tomorrow_text} 16:00-17:00", "В очереди"),
        ("Достык - Алашанькоу", "335BUL05", f"{today_text} {active_start}-{active_end}", "В очереди"),
        ("Көлжат - Дулаты", "335BUL05", f"{yesterday_text} 08:00-09:00", "Пересёк границу"),
        ("Бахты - Покиту", "335BUL05", f"{tomorrow_text} 09:00-10:00", "Пропуск отозван"),
        ("Нур Жолы - Хоргос", "335BUL05", f"{tomorrow_text} 11:00-12:00", "Пропуск просрочен"),
    ]
    html = _page(rows, date_from=yesterday_text, date_to=tomorrow_text)
    monkeypatch.setattr(booking_service.cgr_settings, "feature_enabled", True)

    async def fetch(*args):
        return html

    monkeypatch.setattr(booking_service.cgr_client, "fetch_booking_lookup", fetch)
    result = asyncio.run(booking_service.lookup_by_plate("335BUL05", yesterday_text, tomorrow_text))
    assert [row["booking_group"] for row in result["bookings"]] == ["active", "future", "completed", "revoked", "expired"]
    assert result["status"] == result["bookings"][0]["status"]
    assert result["active_bookings"][0]["queue_datetime"].startswith(today_text)


def test_unknown_source_status_preserves_current_internal_lifecycle():
    assert booking_service._to_lifecycle("unknown", "active") == "active"
    assert booking_service._to_lifecycle("entered", "pending") == "active"
    assert booking_service._to_lifecycle("annulled", "active") == "cancelled"
