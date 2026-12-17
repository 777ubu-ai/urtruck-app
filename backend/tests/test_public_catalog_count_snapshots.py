"""Снимок публичного каталога совпадает с правилами выдачи."""
from datetime import datetime, timezone
import uuid

from tests.test_public_feed_search_filters import isolated_market_database, client
from database.db import get_conn
from services import public_catalog_count_snapshots as snapshots


def test_snapshot_matches_public_lists_without_scanning_on_read(monkeypatch):
    now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat()
    with get_conn() as conn:
        for i in range(3):
            conn.execute(
                "INSERT INTO cargos (id,owner_id,from_city,to_city,cargo_desc,cargo_type,status,created_at,published_at,taken_by) "
                "VALUES (?,?,?,?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, "owner", "Алматы", "Астана", "Металл" if i != 1 else "Металл",
                 "tent", "active", now, now, "taken" if i == 2 else ""),
            )
        conn.execute(
            "INSERT INTO trips (id,driver_id,driver_name,from_city,to_city,truck_type,status,created_at,published_at,booked_by) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            (uuid.uuid4().hex, "driver", "Перевозчик", "Алматы", "Астана", "tent", "active", now, now, ""),
        )
    expected = {}
    for kind, endpoint in (("cargo", "cargos"), ("trip", "trips")):
        response = client.get("/api/v1/market/" + endpoint, params={"include_count": "true", "limit": 1})
        assert response.status_code == 200
        expected[kind] = response.json()["total"]
    assert expected == {"cargo": 2, "trip": 1}
    assert snapshots._refresh_snapshot()
    monkeypatch.setattr(snapshots, "compute", lambda: (_ for _ in ()).throw(AssertionError("scan on read")))
    response = client.get("/api/v1/market/catalog-counts")
    assert response.status_code == 200
    assert response.json()["counts"] == expected
    assert response.json()["stale"] is False


def test_missing_or_invalid_snapshot_is_unavailable():
    assert snapshots.read() == {"counts": None, "as_of": None, "stale": True}
    snapshots._path().write_text('{"counts":{"cargo":-1,"trip":0},"as_of":"bad"}')
    assert snapshots.read()["counts"] is None


def test_scheduler_runs_count_in_separate_process(monkeypatch):
    calls = []
    monkeypatch.setattr(snapshots.subprocess, "run", lambda *args, **kwargs: calls.append((args, kwargs)))
    snapshots.refresh()
    assert len(calls) == 1
    args, options = calls[0]
    assert args[0] == [snapshots.sys.executable, "-m", "services.public_catalog_count_snapshots"]
    assert options["check"] and options["timeout"] == 240
