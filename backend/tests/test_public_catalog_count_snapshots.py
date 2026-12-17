"""Инкрементальный индекс совпадает с публичной выдачей."""
from datetime import datetime, timedelta, timezone
import uuid

import pytest

from tests.test_public_feed_search_filters import isolated_market_database, client
from database.db import get_conn
from services import public_catalog_count_index as index
from services import public_catalog_count_snapshots as snapshots


def initialize():
    with get_conn() as conn:
        index.initialize(conn)


def cargo(item_id, owner="owner", description="Металл", status="active", published=None):
    now = published or datetime.now(timezone.utc).replace(tzinfo=None).isoformat()
    with get_conn() as conn:
        conn.execute("""INSERT INTO cargos
            (id,owner_id,from_city,to_city,cargo_desc,cargo_type,status,created_at,published_at,taken_by)
            VALUES (?,?,?,?,?,?,?,?,?,?)""",
                     (item_id, owner, "Алматы", "Астана", description, "tent", status, now, now, ""))


def trip(item_id, owner="driver", description="Перевозчик", status="active", published=None):
    now = published or datetime.now(timezone.utc).replace(tzinfo=None).isoformat()
    with get_conn() as conn:
        conn.execute("""INSERT INTO trips
            (id,driver_id,from_city,to_city,driver_name,truck_type,status,created_at,published_at,booked_by)
            VALUES (?,?,?,?,?,?,?,?,?,?)""",
                     (item_id, owner, "Алматы", "Астана", description, "tent", status, now, now, ""))


def assert_matches():
    assert snapshots._refresh_snapshot()
    actual = snapshots.read()
    assert actual["stale"] is False
    assert actual["counts"] == snapshots.compute()["counts"]
    for kind, endpoint in (("cargo", "cargos"), ("trip", "trips")):
        response = client.get("/api/v1/market/" + endpoint, params={"include_count": "true", "limit": 1})
        assert response.status_code == 200
        assert actual["counts"][kind] == response.json()["total"]
    return actual["counts"]


def test_index_tracks_listing_changes_without_a_full_scan(monkeypatch):
    cargo("c1")
    cargo("c2", description="test")
    trip("t1")
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 1}
    monkeypatch.setattr(snapshots, "compute", lambda: pytest.fail("Полный скан при обновлении"))
    with get_conn() as conn:
        conn.execute("UPDATE cargos SET cargo_desc='Металл' WHERE id='c2'")
        conn.execute("UPDATE trips SET booked_by='other' WHERE id='t1'")
    assert snapshots._refresh_snapshot()
    assert snapshots.read()["counts"] == {"cargo": 2, "trip": 0}
    with get_conn() as conn:
        conn.execute("DELETE FROM cargos WHERE id='c1'")
    assert snapshots._refresh_snapshot()
    assert snapshots.read()["counts"] == {"cargo": 1, "trip": 0}


def test_index_tracks_deals_and_owner_changes():
    cargo("c1", owner="u1")
    trip("t1", owner="u2")
    with get_conn() as conn:
        for uid in ("u1", "u2"):
            conn.execute("INSERT INTO drivers_registration(id,role,status) VALUES(?, 'driver', 'active')", (uid,))
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 1}
    with get_conn() as conn:
        conn.execute("UPDATE drivers_registration SET status='deleted' WHERE id='u1'")
        conn.execute("""INSERT INTO deals(id,cargo_id,trip_id,bid_id,shipper_id,driver_id,from_city,to_city,amount,status)
                        VALUES('d1',NULL,'t1','b1','u1','u2','Алматы','Астана',1,'accepted')""")
    assert assert_matches() == {"cargo": 0, "trip": 0}
    with get_conn() as conn:
        conn.execute("UPDATE drivers_registration SET status='active' WHERE id='u1'")
        conn.execute("UPDATE deals SET status='cancelled' WHERE id='d1'")
    assert assert_matches() == {"cargo": 1, "trip": 1}
    with get_conn() as conn:
        conn.execute("DELETE FROM deals WHERE id='d1'")
    assert assert_matches() == {"cargo": 1, "trip": 1}


def test_expiration_is_scheduled_without_a_listing_write(monkeypatch):
    old = (datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=29)).isoformat()
    cargo("c1", owner="", published=old)
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 0}
    with get_conn() as conn:
        assert conn.execute("SELECT recheck_at FROM public_catalog_count_entries WHERE listing_id='c1'").fetchone()[0]
        conn.execute("UPDATE public_catalog_count_entries SET recheck_at='2000-01-01T00:00:00.000000Z' WHERE listing_id='c1'")
        conn.execute("UPDATE cargos SET created_at='2000-01-01',published_at='2000-01-01' WHERE id='c1'")
        conn.execute("DELETE FROM public_catalog_count_dirty")
    assert assert_matches() == {"cargo": 0, "trip": 0}


def test_missing_migration_and_missing_trigger_are_unavailable():
    assert not snapshots._refresh_snapshot()
    assert snapshots.read()["counts"] is None
    initialize()
    assert assert_matches() == {"cargo": 0, "trip": 0}
    with get_conn() as conn:
        conn.execute("DROP TRIGGER pc_count_cargo_insert")
    assert not snapshots._refresh_snapshot()
    assert snapshots.read()["counts"] is None
    initialize()
    cargo("new")
    assert assert_matches() == {"cargo": 1, "trip": 0}


def test_migration_is_idempotent_and_read_does_not_scan(monkeypatch):
    cargo("c1")
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 0}
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 0}
    monkeypatch.setattr(index, "refresh_index", lambda: pytest.fail("Скан при чтении"))
    response = client.get("/api/v1/market/catalog-counts")
    assert response.status_code == 200
    assert response.json()["counts"] == {"cargo": 1, "trip": 0}


def test_scheduler_uses_worker_process(monkeypatch):
    calls = []
    monkeypatch.setattr(snapshots.subprocess, "run", lambda *args, **kwargs: calls.append((args, kwargs)))
    snapshots.refresh()
    assert calls[0][0][0] == [snapshots.sys.executable, "-m", "services.public_catalog_count_snapshots"]
    assert calls[0][1]["check"] and calls[0][1]["timeout"] == 240


def test_owner_fanout_is_processed_in_batches(monkeypatch):
    monkeypatch.setattr(index, "BATCH", 17)
    for i in range(43):
        cargo(f"c{i:03}", owner="u1")
    trip("t1", owner="u1")
    with get_conn() as conn:
        conn.execute("INSERT INTO drivers_registration(id,role,status) VALUES('u1','driver','active')")
    initialize()
    assert assert_matches() == {"cargo": 43, "trip": 1}
    with get_conn() as conn:
        conn.execute("UPDATE drivers_registration SET status='deleted' WHERE id='u1'")
    assert assert_matches() == {"cargo": 0, "trip": 0}
    with get_conn() as conn:
        conn.execute("UPDATE drivers_registration SET status='active' WHERE id='u1'")
    assert assert_matches() == {"cargo": 43, "trip": 1}


def test_policy_and_period_changes_require_no_user_listing_update():
    cargo("c1", owner="u1")
    with get_conn() as conn:
        conn.execute("CREATE TABLE owned_publication_policy(id INTEGER PRIMARY KEY,enabled INTEGER,enabled_at TEXT)")
        conn.execute("""CREATE TABLE owned_publication_periods(
            kind TEXT,listing_id TEXT,owner_id TEXT,period_id TEXT,started_at TEXT,
            expires_at TEXT,previous_period_id TEXT,owner_hidden INTEGER DEFAULT 0,
            PRIMARY KEY(kind,listing_id))""")
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 0}
    with get_conn() as conn:
        conn.execute("INSERT INTO owned_publication_policy VALUES(1,1,'2000-01-01')")
        conn.execute("""INSERT INTO owned_publication_periods
            (kind,listing_id,owner_id,period_id,started_at,expires_at)
            VALUES('cargo','c1','u1','p1','2000-01-01','2000-02-01T00:00:00.000000Z')""")
    assert assert_matches() == {"cargo": 0, "trip": 0}
    with get_conn() as conn:
        conn.execute("INSERT INTO drivers_registration(id,role,status) VALUES('u1','client','active')")
    assert assert_matches() == {"cargo": 1, "trip": 0}
    with get_conn() as conn:
        conn.execute("UPDATE owned_publication_periods SET owner_hidden=1 WHERE listing_id='c1'")
    assert assert_matches() == {"cargo": 0, "trip": 0}
    with get_conn() as conn:
        conn.execute("UPDATE owned_publication_policy SET enabled=0 WHERE id=1")
    assert assert_matches() == {"cargo": 1, "trip": 0}


def test_due_entry_is_rechecked_when_clock_advances(monkeypatch):
    import json
    fixed = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(seconds=30)

    class Clock(datetime):
        current = fixed

        @classmethod
        def utcnow(cls):
            return cls.current

    monkeypatch.setattr(index, "datetime", Clock)
    cargo("c1", owner="", published=(fixed - timedelta(days=30) + timedelta(seconds=5)).isoformat())
    initialize()
    assert snapshots._refresh_snapshot()
    assert json.loads(snapshots._path().read_text())["counts"]["cargo"] == 1
    Clock.current = fixed + timedelta(seconds=10)
    assert snapshots._refresh_snapshot()
    assert json.loads(snapshots._path().read_text())["counts"]["cargo"] == 0


def test_late_period_schema_requires_explicit_migration():
    initialize()
    cargo("c1")
    assert assert_matches() == {"cargo": 1, "trip": 0}
    with get_conn() as conn:
        conn.execute("CREATE TABLE owned_publication_policy(id INTEGER PRIMARY KEY,enabled INTEGER,enabled_at TEXT)")
        conn.execute("""CREATE TABLE owned_publication_periods(
            kind TEXT,listing_id TEXT,owner_id TEXT,period_id TEXT,started_at TEXT,
            expires_at TEXT,previous_period_id TEXT,owner_hidden INTEGER DEFAULT 0,
            PRIMARY KEY(kind,listing_id))""")
    assert not snapshots._refresh_snapshot()
    assert snapshots.read()["counts"] is None
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 0}


def test_worker_imports_do_not_initialize_application_schema(tmp_path):
    import os
    import subprocess
    import sys

    path = tmp_path / "not-created.db"
    env = {**os.environ, "DB_PATH": str(path), "PYTHONDONTWRITEBYTECODE": "1"}
    subprocess.run(
        [sys.executable, "-c",
         "import sys; from services import public_catalog_count_index, public_catalog_count_snapshots; "
         "from services import public_catalog_visibility; assert 'api.marketplace' not in sys.modules; "
         "assert 'api.push' not in sys.modules"],
        env=env, check=True,
    )
    assert not path.exists()


def test_production_visibility_matches_the_feed(monkeypatch):
    from api import marketplace
    import config
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.setattr(marketplace, "IS_PRODUCTION", True)
    cargo("real", description="Металл")
    cargo("qa", description="Металл [ar-123]")
    trip("real-trip", description="Перевозчик")
    trip("test-trip", description="test")
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 1}


def test_owner_cursor_resets_when_owner_changes_during_expansion():
    cargo("c1", owner="u1")
    with get_conn() as conn:
        conn.execute("INSERT INTO drivers_registration(id,role,status) VALUES('u1','driver','active')")
    initialize()
    assert assert_matches() == {"cargo": 1, "trip": 0}
    with get_conn() as conn:
        conn.execute("INSERT INTO public_catalog_count_owners VALUES('u1','c9',NULL,1,0)")
        conn.execute("UPDATE OR IGNORE drivers_registration SET status='deleted' WHERE id='u1'")
        row = conn.execute("SELECT cargo_after,cargo_done FROM public_catalog_count_owners WHERE owner_id='u1'").fetchone()
        assert tuple(row) == (None, 0)
    assert assert_matches() == {"cargo": 0, "trip": 0}


def test_shared_availability_statuses_match_deal_guard():
    from api import marketplace
    from services import public_catalog_visibility
    assert tuple(marketplace._ACTIVE_DEAL_STATUSES) == tuple(public_catalog_visibility.ACTIVE_DEAL_STATUSES)
