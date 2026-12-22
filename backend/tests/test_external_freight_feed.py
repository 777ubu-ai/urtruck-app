"""Контракт отдельной внешней ленты на отдельной изолированной тестовой БД."""
import base64
import hashlib
import json
import os
import sqlite3
import stat
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import external_freight
from api.verification_gate import require_admin
from database import external_freight_dal as dal
from database.external_freight_connection import get_conn

_actor = None


def _actor_dep():
    from fastapi import HTTPException
    actor = _actor
    if not actor:
        raise HTTPException(status_code=401, detail="auth_required")
    return actor


def _admin_dep():
    from fastapi import HTTPException
    actor = _actor
    if not actor or actor.get("role") not in {"admin", "support"}:
        raise HTTPException(status_code=403, detail="admin_required")
    return actor


app = FastAPI()
app.include_router(external_freight.router, prefix="/api/v1/external-freight")
for route in external_freight.router.routes:
    for dependency in getattr(route, "dependant", ()).dependencies if getattr(route, "dependant", None) else []:
        if getattr(dependency.call, "__name__", "") == "dependency":
            app.dependency_overrides[dependency.call] = _actor_dep
        elif dependency.call is require_admin:
            app.dependency_overrides[dependency.call] = _admin_dep
client = TestClient(app)


@pytest.fixture(autouse=True)
def _feed_setup(monkeypatch, tmp_path):
    global _actor
    _actor = None
    monkeypatch.setenv("EXTERNAL_FREIGHT_FEED_ENABLED", "true")
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORTER_KEY", "test-importer-key-only")
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    yield
    with get_conn() as c:
        c.execute("DELETE FROM external_freight_bookmarks")
        c.execute("DELETE FROM external_freight_audit")
        c.execute("DELETE FROM external_freight_delivery")
        c.execute("DELETE FROM external_freight_metrics")
        c.execute("DELETE FROM external_freight_item_body_types")
        c.execute("DELETE FROM external_freight_items")


def _record(*, source="telegram-test", message=None, kind="cargo", text="Ищу машину для перевозки груза", published=None,
            origin="Ташкент", destination="Алматы", origin_country=None, destination_country=None,
            amount=None, currency=None, body_types=None, status="active"):
    return {
        "source_id": source, "source_message_id": message or uuid.uuid4().hex, "segment_id": "0", "kind": kind,
        "source_published_at": (published or datetime.now(timezone.utc)).isoformat(), "original_text": text,
        "origin_country": origin_country, "destination_country": destination_country,
        "origin": origin, "destination": destination, "amount": amount, "currency": currency,
        "body_types": body_types or [], "contacts": ["+7 777 000 00 00"], "status": status,
    }


def _import(record, *, key="test-importer-key-only"):
    return client.post("/api/v1/external-freight/import", headers={"X-External-Importer-Key": key}, json={"records": [record]})


def test_feed_requests_do_not_run_expiry_writer_when_sqlite_is_locked(monkeypatch):
    record = _record(source="sqlite-lock-read-path")
    created = _import(record)
    assert created.status_code == 200
    item_id = created.json()["results"][0]["id"]

    def locked_cleanup(*args, **kwargs):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(dal, "purge_expired_items", locked_cleanup)
    global _actor
    _actor = {"id": "lock-test-driver", "role": "driver"}

    # Visibility is enforced by SELECT predicates; a cleanup write must not sit
    # on the request path and turn list/count/item reads into HTTP 500s.
    assert client.get("/api/v1/external-freight").status_code == 200
    assert client.get("/api/v1/external-freight/count").status_code == 200
    assert client.get(f"/api/v1/external-freight/{item_id}").status_code == 200

    # Imports have their own transactional writes and should not run a second,
    # unrelated retention batch before accepting the durable outbox batch.
    replay = _import(_record(source="sqlite-lock-import"))
    assert replay.status_code == 200


def test_retention_lookups_use_item_and_ingest_indexes():
    with get_conn() as c:
        c.executemany(
            "INSERT INTO external_freight_audit(id,item_id,actor,action,created_at,details) VALUES(?,?,?,?,?,?)",
            [(str(i), f"item-{i % 100}", "test", "created", "2026-01-01T00:00:00+00:00", "{}")
             for i in range(2000)],
        )
        c.execute("ANALYZE external_freight_audit")
        audit_plan = c.execute(
            "EXPLAIN QUERY PLAN DELETE FROM external_freight_audit WHERE item_id=?", ("item",)
        ).fetchall()
        undated_plan = c.execute(
            "EXPLAIN QUERY PLAN SELECT id FROM external_freight_items "
            "INDEXED BY ix_external_freight_ingested_purge "
            "WHERE source_published_at IS NULL AND ingested_at<=? ORDER BY ingested_at,id LIMIT ?",
            ("2000-01-01T00:00:00+00:00", 10),
        ).fetchall()
        startup_plan = c.execute(
            "EXPLAIN QUERY PLAN SELECT id,kind,source_published_at,status,expires_at "
            "FROM external_freight_items INDEXED BY ix_external_freight_publication "
            "WHERE kind IN ('cargo','vehicle') AND status IN ('active','expired') "
            "AND source_published_at IS NOT NULL"
        ).fetchall()
    assert any("ix_external_freight_audit_item" in str(tuple(row)) for row in audit_plan), [tuple(row) for row in audit_plan]
    assert any("ix_external_freight_ingested_purge" in str(tuple(row)) for row in undated_plan), [tuple(row) for row in undated_plan]
    assert any("COVERING INDEX ix_external_freight_publication" in str(tuple(row)) for row in startup_plan), [tuple(row) for row in startup_plan]


def test_concurrent_expiry_cleanup_and_import_preserve_both_results():
    now = datetime.now(UTC)
    expired = [_record(source="concurrent-expiry", message=f"old-{i}", published=now)
               for i in range(24)]
    assert all(result["result"] == "created" for result in dal.import_records(expired))
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET source_published_at=?,ingested_at=?,expires_at=?,status='expired' "
                  "WHERE source_id=?", ("2000-01-01T00:00:00+00:00", "2000-01-01T00:00:00+00:00",
                                         "2000-01-11T00:00:00+00:00", "concurrent-expiry"))

    barrier = Barrier(3)
    def cleanup():
        barrier.wait()
        return dal.purge_expired_items(now=now)
    def write_batch(batch):
        barrier.wait()
        return dal.import_records(batch)
    imports = [
        [_record(source="concurrent-live", message=f"batch-{batch}-{i}") for i in range(12)]
        for batch in range(2)
    ]
    with ThreadPoolExecutor(max_workers=3) as pool:
        purge_future = pool.submit(cleanup)
        import_futures = [pool.submit(write_batch, batch) for batch in imports]
        purged = purge_future.result(timeout=10)
        outcomes = [future.result(timeout=10) for future in import_futures]

    assert purged == 24
    assert all(result["result"] == "created" for batch in outcomes for result in batch)
    with get_conn() as c:
        assert c.execute("SELECT count(*) FROM external_freight_items WHERE source_id='concurrent-expiry'").fetchone()[0] == 0
        assert c.execute("SELECT count(*) FROM external_freight_expired_sources").fetchone()[0] == 24
        assert c.execute("SELECT count(*) FROM external_freight_items WHERE source_id='concurrent-live'").fetchone()[0] == 24


def test_hidden_entity_contact_without_confirmed_assignment_remains_in_review():
    from services.external_freight_parser import map_selected_messages
    text = 'Алматы → Москва\nНужен тент\n\nТашкент → Казань\nНужен тент'
    items = map_selected_messages({'source_id': 'entity-test', 'source_message_id': '44',
        'source_published_at': datetime.now(timezone.utc).isoformat(), 'text': text,
        'phones': '["+998901234567"]'})
    assert len(items) == 2
    for item in items:
        assert _import(item).status_code == 200
    global _actor
    _actor = {'id': 'driver', 'role': 'driver'}
    rows = client.get('/api/v1/external-freight').json()['items']
    assert rows == []
    with get_conn() as c:
        stored = c.execute("SELECT status,contacts,source_contacts,original_text FROM external_freight_items WHERE source_id='entity-test'").fetchall()
    assert len(stored) == 2
    for row in stored:
        assert row['status'] == 'review' and row['contacts'] == '[]'
        assert row['source_contacts'] == '[\"+998901234567\"]'
        assert row['original_text'] == text


def test_split_post_survives_adapter_import_and_public_api_without_losing_footer(tmp_path, monkeypatch):
    from services.external_freight_parser import map_selected_messages
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter

    text = ('Самарканд → Москва\nНужен тент\nГруз: плитка\n4000 USD\n\n'
            'Самарканд → Казань\nНужен тент\nГруз: плитка\n'
            '📞 +998901234567\nTelegram, WhatsApp')
    records = map_selected_messages({
        'source_id': 'full-source-post', 'source_message_id': '42',
        'source_published_at': datetime.now(timezone.utc).isoformat(), 'text': text,
    })
    assert len(records) == 2
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED', 'true')

    def send(request, timeout):
        response = client.post('/api/v1/external-freight/import',
                               headers={'X-External-Importer-Key': 'test-importer-key-only'},
                               json=json.loads(request.data))
        assert response.status_code == 200, response.text
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *_): return False
            def read(self): return response.content
        return Response()

    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path/'full-post-outbox.db'),
        api_url='https://qa2.urtruck.kz', importer_key='test-importer-key-only', opener=send)
    for record in records:
        adapter.enqueue(record)
    assert adapter.flush_once()['sent'] == 2
    global _actor
    _actor = {'id': 'full-post-reader', 'role': 'driver'}
    items = client.get('/api/v1/external-freight').json()['items']
    assert len(items) == 2
    assert all(item['original_text'] == text for item in items)
    assert all(item['contacts'] == ['+998901234567'] for item in items)
    assert {item['destination']: item['amount'] for item in items} == {'Москва': 4000, 'Казань': None}
    assert all(item['status'] == 'active' for item in items)


def test_footer_contact_is_carried_to_each_route_block():
    from services.external_freight_parser import map_selected_messages

    text = ('Самарканд → Москва\nНужен тент\nГруз: плитка\n'
            'Самарканд → Казань\nНужен тент\nГруз: плитка\nДата: завтра\n'
            'Общий телефон: +998901234567')
    records = map_selected_messages({'source_id': 'shared-mid-post', 'source_message_id': '43', 'text': text})

    assert len(records) == 2
    assert all(item['contacts'] == ['+998901234567'] for item in records)
    assert all(item['source_text'] == text for item in records)


@pytest.mark.parametrize('source_text', [None, 123, '', 'x' * 20001])
def test_invalid_full_source_text_does_not_replace_original(source_text):
    record = _record()
    record['source_text'] = source_text
    response = _import(record)
    assert response.status_code == 422


def test_adapter_keeps_long_unicode_source_post_with_segment(tmp_path):
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    record = _record(text='Нужен тент, груз готов')
    record['source_text'] = '🛻' * 20000
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path/'long-source.db'))
    assert adapter.enqueue(record)
    with adapter._connect() as db:
        saved = json.loads(db.execute('SELECT payload FROM selected_outbox').fetchone()[0])
    assert saved['source_text'] == record['source_text']


def test_cargo_listing_expires_fifteen_days_after_source_publication():
    published = datetime.now(timezone.utc) - timedelta(days=1)
    record = _record(source="thirty-day-ttl", published=published)
    response = _import(record)
    assert response.status_code == 200
    result = response.json()["results"][0]
    assert result["status"] == "active"
    with get_conn() as c:
        expires = datetime.fromisoformat(c.execute(
            "SELECT expires_at FROM external_freight_items WHERE source_id='thirty-day-ttl'"
        ).fetchone()[0])
    assert expires == published + timedelta(days=15)


@pytest.fixture
def retention_now(monkeypatch):
    # Возраст публикации и часы DAL должны использовать один момент времени.
    # Парсинг дат остаётся настоящим, фиксируем только чтение текущего времени.
    now = datetime(2026, 11, 6, 12, 0, tzinfo=timezone.utc)
    real_utc = dal._utc
    monkeypatch.setattr(dal, "_utc", lambda value=None: now if value is None else real_utc(value))
    return now


RETENTION_BOUNDARIES = [
    (timedelta(days=14), "active"),
    (timedelta(days=15) - timedelta(microseconds=1), "active"),
    (timedelta(days=15), "expired"),
    (timedelta(days=15) + timedelta(microseconds=1), "expired"),
    (timedelta(days=16), "expired"),
]


@pytest.mark.parametrize(("age", "expected"), RETENTION_BOUNDARIES)
def test_cargo_publication_has_exact_utc_15_day_boundary(age, expected, retention_now):
    published = retention_now - age
    record = _record(source=f"retention-boundary-{age}", published=published)
    record["classification_status"] = "approved"
    result = dal.normalize_record(record)
    assert result["status"] == expected
    assert datetime.fromisoformat(result["expires_at"]) == published + timedelta(days=15)


def test_old_route_date_does_not_change_external_cargo_publication_ttl():
    published = datetime.now(timezone.utc) - timedelta(days=2)
    normalized = dal.normalize_record(_record(published=published, text="Нужен тент, груз готов"), require_reviewed=False)
    assert normalized["status"] == "active"
    assert datetime.fromisoformat(normalized["expires_at"]) == published + timedelta(days=15)


def test_external_vehicle_public_window_is_fifteen_days():
    published = datetime.now(timezone.utc) - timedelta(days=14)
    record = _record(kind="vehicle", published=published, text="Есть свободная машина")
    normalized = dal.normalize_record(record, require_reviewed=False)
    assert datetime.fromisoformat(normalized["expires_at"]) == published + timedelta(days=15)


@pytest.mark.parametrize(("age", "expected"), RETENTION_BOUNDARIES)
def test_vehicle_publication_uses_same_exact_utc_15_day_boundary(age, expected, retention_now):
    published = retention_now - age
    raw = _record(kind="vehicle", source=f"vehicle-retention-boundary-{age}",
                  published=published, text="Есть свободная машина")
    result = dal.normalize_record(raw, require_reviewed=False)
    assert result["status"] == expected
    assert datetime.fromisoformat(result["expires_at"]) == published + timedelta(days=15)


def test_vehicle_is_hidden_after_15_days_without_early_cleanup():
    published = datetime.now(timezone.utc) - timedelta(days=14)
    raw = _record(kind="vehicle", source="vehicle-cleanup-boundary", published=published,
                  text="Есть свободная машина")
    raw["classification_status"] = "approved"
    result = _import(raw).json()["results"][0]
    item_id = result["id"]
    assert result["status"] == "active"
    assert dal.purge_expired_items() == 0
    old_published = datetime.now(timezone.utc) - timedelta(days=15)
    deadline = (old_published + timedelta(days=15)).isoformat()
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET source_published_at=?,expires_at=? WHERE id=?",
                  (old_published.isoformat(), deadline, item_id))
    assert dal.count_active_items("vehicle") == 0
    assert dal.purge_expired_items() == 0
    with get_conn() as c:
        assert c.execute("SELECT COUNT(*) FROM external_freight_items WHERE id=?", (item_id,)).fetchone()[0] == 1
        c.execute("INSERT INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)",
                  ("owner", item_id, old_published.isoformat()))
        assert c.execute("SELECT COUNT(*) FROM external_freight_bookmarks WHERE item_id=?", (item_id,)).fetchone()[0] == 1
        assert c.execute("SELECT COUNT(*) FROM external_freight_expired_sources").fetchone()[0] == 0


def test_ttl_does_not_override_explicit_closed_hidden_or_review_status():
    published = datetime.now(timezone.utc) - timedelta(days=31)
    for status in ("closed", "hidden", "review"):
        normalized = dal.normalize_record(
            _record(source=f"old-{status}", status=status, published=published),
            require_reviewed=False,
        )
        assert normalized["status"] == status


def test_replaying_recent_card_uses_source_based_fifteen_day_expiry():
    published = datetime.now(timezone.utc) - timedelta(days=3)
    record = _record(source="replay-fifteen-day-ttl", published=published)
    with get_conn() as c:
        c.execute("INSERT INTO external_freight_items(id,source_id,source_message_id,segment_id,kind,source_published_at,ingested_at,updated_at,expires_at,original_text,source_revision,origin,destination,body_types,price_state,contacts,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("old-ttl", record["source_id"], record["source_message_id"], record["segment_id"], record["kind"], published.isoformat(), published.isoformat(), published.isoformat(), (published+timedelta(days=7)).isoformat(), record["original_text"], "old", record["origin"], record["destination"], "[]", "unknown", '["+7 777 000 00 00"]', "expired"))
    response = _import(record)
    assert response.status_code == 200
    assert response.json()["results"][0]["status"] == "active"
    with get_conn() as c:
        row = c.execute("SELECT expires_at FROM external_freight_items WHERE id='old-ttl'").fetchone()
    assert datetime.fromisoformat(row[0]) == published + timedelta(days=15)


def test_schema_migration_applies_fifteen_day_ttl_and_preserves_explicit_closures():
    published = datetime.now(timezone.utc) - timedelta(days=3)
    ids = {}
    for status in ("active", "expired", "hidden", "closed", "review"):
        ids[status] = _import(_record(source=f"migration-{status}", published=published)).json()["results"][0]["id"]
    vehicle = _record(kind="vehicle", source="migration-vehicle", published=published,
                      text="Есть свободная машина")
    vehicle["classification_status"] = "approved"
    ids["vehicle"] = _import(vehicle).json()["results"][0]["id"]
    old_expiry = (published + timedelta(days=7)).isoformat()
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET expires_at=? WHERE id IN (?,?)", (old_expiry, ids["active"], ids["expired"]))
        c.execute("UPDATE external_freight_items SET status='expired' WHERE id=?", (ids["expired"],))
        c.execute("UPDATE external_freight_items SET status='hidden' WHERE id=?", (ids["hidden"],))
        c.execute("UPDATE external_freight_items SET status='closed' WHERE id=?", (ids["closed"],))
        c.execute("UPDATE external_freight_items SET status='review' WHERE id=?", (ids["review"],))
        c.execute("UPDATE external_freight_items SET expires_at=?,status='expired' WHERE id=?",
                  ((published + timedelta(days=7)).isoformat(), ids["vehicle"]))
    dal.init_schema()
    with get_conn() as c:
        rows = {r["id"]: dict(r) for r in c.execute(
            "SELECT id,status,expires_at FROM external_freight_items WHERE id IN (?,?,?,?,?,?)",
            tuple(ids.values()),
        )}
    assert rows[ids["active"]]["status"] == "active"
    assert datetime.fromisoformat(rows[ids["active"]]["expires_at"]) == published + timedelta(days=15)
    assert rows[ids["expired"]]["status"] == "active"
    assert datetime.fromisoformat(rows[ids["expired"]]["expires_at"]) == published + timedelta(days=15)
    assert rows[ids["hidden"]]["status"] == "hidden"
    assert rows[ids["closed"]]["status"] == "closed"
    assert rows[ids["review"]]["status"] == "review"
    assert rows[ids["vehicle"]]["status"] == "active"
    assert datetime.fromisoformat(rows[ids["vehicle"]]["expires_at"]) == published + timedelta(days=15)


def test_thirty_day_physical_cleanup_removes_item_bookmark_and_blocks_replay():
    record = _record(source="retained-after-thirty-days", text="Нужен тент, груз готов")
    item_id = _import(record).json()["results"][0]["id"]
    old_publication = datetime.now(timezone.utc) - timedelta(days=31)
    record["source_published_at"] = old_publication.isoformat()
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET source_published_at=?,expires_at=?,status='expired' WHERE id=?",
                  (old_publication.isoformat(), (old_publication + timedelta(days=30)).isoformat(), item_id))
        c.execute("INSERT INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES('saved-driver',?,?)",
                  (item_id, datetime.now(timezone.utc).isoformat()))
    assert dal.purge_expired_items() == 1
    assert dal.count_active_items("cargo") == 0
    assert _import(record).json()["results"][0]["status"] == "expired"
    with get_conn() as c:
        assert c.execute("SELECT COUNT(*) FROM external_freight_items WHERE id=?", (item_id,)).fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM external_freight_bookmarks WHERE item_id=?", (item_id,)).fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM external_freight_audit WHERE item_id=?", (item_id,)).fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM external_freight_expired_sources").fetchone()[0] == 1


def test_import_requires_secret_and_user_is_read_only():
    record = _record()
    assert client.post("/api/v1/external-freight/import", json={"records": [record]}).status_code == 401
    assert _import(record, key="wrong").status_code == 401
    global _actor
    _actor = {"id": "client-1", "role": "client"}
    assert client.post("/api/v1/external-freight", json={"records": [record]}).status_code == 405
    assert client.get("/api/v1/external-freight").status_code == 200


def test_only_verified_owned_telegram_source_can_pass_through_incomplete_posts():
    owned = _record(
        source="4325478296", message="raw-owned-post", text="Пост без распознанного направления",
        origin=None, destination=None,
    )
    owned.update(origin_source="UrTruck_obyavleniya", contacts=[])
    response = _import(owned)
    assert response.status_code == 200, response.text
    assert response.json()["results"][0]["status"] == "review"

    other = _record(
        source="another-source", message="raw-other-post", text="Пост без распознанного направления",
        origin=None, destination=None,
    )
    other.update(origin_source="UrTruck_obyavleniya", contacts=[])
    response = _import(other)
    assert response.status_code == 200, response.text
    assert response.json()["results"][0]["status"] == "review"


def test_roles_only_see_their_feed_kind_and_publications_are_not_transactions():
    cargo = _record(source="tg-cargo", text="Нужен тент, груз готов")
    vehicle = _record(source="tg-vehicle", kind="vehicle", text="Есть свободный тент, ищу груз")
    a, b = _import(cargo).json()["results"][0]["id"], _import(vehicle).json()["results"][0]["id"]
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    listed = client.get("/api/v1/external-freight").json()["items"]
    assert [row["id"] for row in listed] == [a]
    assert client.get(f"/api/v1/external-freight/{b}").status_code == 404
    _actor = {"id": "shipper", "role": "client"}
    listed = client.get("/api/v1/external-freight").json()["items"]
    assert [row["id"] for row in listed] == [b]
    assert client.get(f"/api/v1/external-freight/{a}").status_code == 404


def test_ambiguous_missing_date_and_closed_source_keep_visibility_rules():
    ambiguous = _record(source="ambiguous", text="Есть груз и свободная машина", kind="cargo")
    missing_date = _record(source="no-date", text="Нужен тент, груз готов")
    missing_date.pop("source_published_at")
    closed = _record(source="closed", text="Нужен тент, груз готов. Уже нашли машину")
    items = [_import(x).json()["results"][0] for x in (ambiguous, missing_date, closed)]
    assert [item["status"] for item in items] == ["review", "review", "closed"]
    assert items[1]["id"] and items[1]["status"] == "review"
    with get_conn() as c:
        stored = c.execute("SELECT source_published_at,expires_at FROM external_freight_items WHERE id=?", (items[1]["id"],)).fetchone()
    assert stored["source_published_at"] is None
    assert stored["expires_at"] is not None
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    feed = client.get("/api/v1/external-freight").json()["items"]
    assert [row["id"] for row in feed] == []
    assert client.get(f"/api/v1/external-freight/{items[1]['id']}").status_code == 404


def test_vehicle_without_source_date_is_reviewed_and_retained_for_thirty_days():
    vehicle = _record(source="vehicle-no-date", kind="vehicle", text="Есть свободный тент, ищу груз")
    vehicle.pop("source_published_at")
    result = _import(vehicle).json()["results"][0]
    assert result["status"] == "review"
    with get_conn() as c:
        row = c.execute("SELECT id,source_published_at,ingested_at,expires_at FROM external_freight_items WHERE id=?", (result["id"],)).fetchone()
        original = dict(row)
    assert row["source_published_at"] is None
    assert 29.9 < (dal._utc(row["expires_at"]) - dal._utc(row["ingested_at"])).total_seconds() / 86400 <= 30
    global _actor
    _actor = {"id": "shipper", "role": "client"}
    assert client.get("/api/v1/external-freight").json()["items"] == []
    assert client.get(f"/api/v1/external-freight/{result['id']}").status_code == 404
    replay = _import(vehicle).json()["results"][0]
    assert replay["id"] == result["id"] and replay["status"] == "review"
    with get_conn() as c:
        updated = dict(c.execute("SELECT id,source_published_at,ingested_at,expires_at FROM external_freight_items WHERE id=?", (result["id"],)).fetchone())
    assert updated == original


def test_api_publishes_clear_kinds_with_incomplete_fields_and_keeps_explicit_review_demotion():
    valid = _record(source="core-contract", message="valid", kind="cargo",
                    text="Груз готов. Маршрут Алматы → Москва")
    created = _import(valid).json()["results"][0]
    assert created["status"] == "active"
    no_contact = _record(source="core-contract", message="no-contact", kind="cargo",
                         text="Груз готов. Маршрут Алматы → Москва", status="active")
    no_contact["contacts"] = []
    no_route = _record(source="core-contract", message="no-route", kind="cargo",
                       text="Груз готов", status="active")
    no_route["origin"] = no_route["destination"] = None
    no_vehicle_location = _record(source="core-contract", message="no-vehicle-location",
                                  kind="vehicle", text="Есть свободная машина", status="active")
    no_vehicle_location["origin"] = no_vehicle_location["destination"] = None
    assert _import(no_contact).json()["results"][0]["status"] == "active"
    no_route_result = _import(no_route).json()["results"][0]
    no_vehicle_result = _import(no_vehicle_location).json()["results"][0]
    assert no_route_result["status"] == "active"
    assert no_vehicle_result["status"] == "active"

    demoted = _import({**valid, "status": "review", "classification_status": "review"}).json()["results"][0]
    assert demoted["id"] == created["id"] and demoted["status"] == "review"
    with get_conn() as c:
        assert c.execute("SELECT status FROM external_freight_items WHERE id=?", (created["id"],)).fetchone()[0] == "review"
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    assert all(row["id"] != created["id"] for row in client.get("/api/v1/external-freight").json()["items"])


def test_invalid_contacts_are_removed_without_hiding_a_clear_freight_kind():
    bad = _record(source="phone-contract", message="bad-contact",
                  text="Груз готов. Маршрут Алматы → Москва")
    bad["contacts"] = ["@driver123", "неизвестно", "22 тонн", "15000 USD"]
    bad["source_contacts"] = ["@driver123", "контакт"]
    response = _import(bad)
    assert response.status_code == 200
    result = response.json()["results"][0]
    assert result["status"] == "active"
    with get_conn() as c:
        stored = c.execute("SELECT contacts,source_contacts,status FROM external_freight_items WHERE id=?",
                           (result["id"],)).fetchone()
    assert stored["status"] == "active"
    assert json.loads(stored["contacts"]) == []
    assert json.loads(stored["source_contacts"]) == []

    local = _record(source="phone-contract", message="local-contact",
                    text="Груз готов. Маршрут Алматы → Москва")
    local["contacts"] = ["901 234 567"]
    local["source_contacts"] = ["@driver123", "901 234 567"]
    accepted = _import(local).json()["results"][0]
    assert accepted["status"] == "active"
    with get_conn() as c:
        stored = c.execute("SELECT contacts,source_contacts FROM external_freight_items WHERE id=?",
                           (accepted["id"],)).fetchone()
    assert json.loads(stored["contacts"]) == ["901 234 567"]
    assert json.loads(stored["source_contacts"]) == ["901 234 567"]


def test_bulk_cargo_wording_is_not_misclassified_as_a_free_vehicle():
    text = "Актуальные загрузки: требуются машины. Груз: хлопок, маршрут Алматы → Ташкент"
    cargo = _record(source="bulk-cargo", message="cargo", kind="cargo", text=text)
    wrong_role = _record(source="bulk-cargo", message="vehicle", kind="vehicle", text=text)
    cargo_result = _import(cargo).json()["results"][0]
    wrong_role_result = _import(wrong_role).json()["results"][0]

    assert cargo_result["status"] == "active"
    assert wrong_role_result["status"] == "review"

    mixed = _record(
        source="mixed-intent",
        text="Порожний тент, ищу груз. Груз: полиэтилен, одновременно требуются 3 машины",
        kind="vehicle",
    )
    assert _import(mixed).json()["results"][0]["status"] == "review"


def test_replay_and_edit_preserve_original_expiry_and_identity():
    published = datetime.now(timezone.utc) - timedelta(hours=20)
    original = _record(source="replay", message="1", published=published)
    first = _import(original).json()["results"][0]
    with get_conn() as c:
        before_row = c.execute("SELECT expires_at,ingested_at,source_revision FROM external_freight_items WHERE id=?", (first["id"],)).fetchone()
        before, before_ingested_at, before_revision = before_row["expires_at"], before_row["ingested_at"], before_row["source_revision"]
    second = _import(original).json()["results"][0]
    edited = {**original, "original_text": "Нужен тент, груз готов. Обновили описание", "source_revision": original.get("source_revision")}
    third = _import(edited).json()["results"][0]
    with get_conn() as c:
        row = c.execute("SELECT id,expires_at,ingested_at,source_revision FROM external_freight_items WHERE source_id='replay' AND source_message_id='1'").fetchone()
    assert second["id"] == first["id"] == third["id"] == row["id"]
    assert row["expires_at"] == before
    assert row["ingested_at"] == before_ingested_at
    assert row["source_revision"] != before_revision
    assert second["result"] == "replayed" and third["result"] == "updated"


def test_expired_rows_are_hidden_without_cleanup_job():
    expired = _record(source="old", published=datetime.now(timezone.utc) - timedelta(days=31))
    inserted = _import(expired).json()["results"][0]
    assert inserted["status"] == "expired"
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    assert client.get("/api/v1/external-freight").json()["items"] == []


def test_import_validates_whole_batch_before_writing_and_does_not_turn_unknown_into_zero():
    good = _record(source="atomic", message="one", text="Нужен тент, груз готов")
    bad = _record(source="atomic", message="two", text="Нужен тент, груз готов", amount=0, currency="USD")
    response = client.post("/api/v1/external-freight/import", headers={"X-External-Importer-Key": "test-importer-key-only"}, json={"records": [good, bad]})
    assert response.status_code == 422
    with get_conn() as c:
        assert c.execute("SELECT COUNT(*) FROM external_freight_items WHERE source_id='atomic'").fetchone()[0] == 0
    no_price = _record(source="no-zero", amount=None, currency=None)
    assert _import(no_price).json()["results"][0]["status"] == "active"
    with get_conn() as c:
        item = c.execute("SELECT amount,price_state FROM external_freight_items WHERE source_id='no-zero'").fetchone()
    assert item["amount"] is None and item["price_state"] == "unknown"


def test_all_filters_are_combined_currency_sort_and_cursor_are_stable():
    ids = []
    for amount in (300, 100, 200):
        record = _record(source="filters", text="Нужен тент, груз готов", amount=amount, currency="USD", body_types=["tent"], origin_country="UZ", destination_country="KZ")
        ids.append(_import(record).json()["results"][0]["id"])
    _import(_record(source="filters", text="Нужен тент, груз готов", amount=1, currency="KZT", body_types=["ref"], origin_country="UZ", destination_country="KZ"))
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    date_from = (datetime.now(timezone.utc)-timedelta(days=1)).isoformat()
    date_to = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
    params = {"origin": "таш", "destination": "алм", "origin_country": "UZ", "destination_country": "KZ", "body_type": "tent", "currency": "USD", "min_price": 100, "max_price": 300, "sort": "price_asc", "published_from": date_from, "published_to": date_to, "limit": 2}
    response = client.get("/api/v1/external-freight", params=params)
    assert response.status_code == 200, response.text
    first = response.json()
    assert [row["amount"] for row in first["items"]] == [100.0, 200.0]
    assert first["has_more"] is True
    page2 = client.get("/api/v1/external-freight", params={**params, "cursor": first["next_cursor"]}).json()
    assert [row["amount"] for row in page2["items"]] == [300.0]
    assert set(row["id"] for row in first["items"] + page2["items"]) == set(ids)
    homogeneous = client.get("/api/v1/external-freight", params={"sort": "price_desc", "body_type": "tent", "limit": 10}).json()
    assert homogeneous["price_currencies"] == ["USD"]
    assert homogeneous["sort_applied"] == "price_desc"
    assert homogeneous["sort_error"] is None
    assert [row["amount"] for row in homogeneous["items"]] == [300.0, 200.0, 100.0]
    mixed = client.get("/api/v1/external-freight", params={"sort": "price_asc", "limit": 1}).json()
    assert mixed["sort_applied"] == "newest"
    assert mixed["sort_error"] == "mixed_currency"
    assert set(mixed["price_currencies"]) == {"USD", "KZT"}
    assert mixed["has_more"] is True
    page2 = client.get("/api/v1/external-freight", params={"sort": "price_asc", "limit": 1, "cursor": mixed["next_cursor"]}).json()
    assert mixed["items"][0]["id"] != page2["items"][0]["id"]
    assert page2["sort_applied"] == "newest"


def _encode_cursor(payload):
    raw = json.dumps(payload, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _legacy_filters(owner_id, **changes):
    # Полный контракт старого курсора до добавления необязательного body_query.
    return {
        "owner_id": owner_id, "saved_only": False, "origin": None, "destination": None,
        "body_type": None, "origin_country": None, "destination_country": None,
        "published_from": None, "published_to": None, "currency": None,
        "min_price": None, "max_price": None, **changes,
    }


def test_custom_body_query_matches_original_text_case_insensitively():
    _import(_record(source="custom-body", message="ref", text="Нужен РЕФРИЖЕРАТОР, груз готов", body_types=[]))
    _import(_record(source="custom-body", message="ref2", text="Нужен рефрижератор, груз готов", body_types=[]))
    _import(_record(source="custom-body", message="tent", text="Нужен тент, груз готов", body_types=[]))
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    response = client.get("/api/v1/external-freight", params={"body_query": "рефрижератор", "limit": 1})
    assert response.status_code == 200, response.text
    first = response.json()
    assert first["has_more"] is True
    assert first["items"][0]["source_message_id"] in {"ref", "ref2"}
    decoded = json.loads(base64.urlsafe_b64decode(first["next_cursor"] + "==").decode())
    filters = _legacy_filters("driver", body_query="рефрижератор")
    canonical = json.dumps(filters, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    assert decoded["filters_hash"] == hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    assert "filters" not in decoded
    second = client.get("/api/v1/external-freight", params={"body_query": "рефрижератор", "limit": 1, "cursor": first["next_cursor"]}).json()
    assert second["items"][0]["source_message_id"] in {"ref", "ref2"}
    assert first["items"][0]["source_message_id"] != second["items"][0]["source_message_id"]
    # Старый курсор без body_query продолжает исходную выдачу без текстового фильтра.
    no_filter = client.get("/api/v1/external-freight", params={"limit": 1}).json()
    old_cursor = json.loads(base64.urlsafe_b64decode(no_filter["next_cursor"] + "==").decode())
    old_cursor.pop("filters_hash")
    old_cursor["filters"] = _legacy_filters("driver")
    compatible = _encode_cursor(old_cursor)
    page = client.get("/api/v1/external-freight", params={"limit": 1, "cursor": compatible})
    assert page.status_code == 200
    assert page.json()["items"][0]["id"] != no_filter["items"][0]["id"]
    assert page.json()["snapshot_at"] == no_filter["snapshot_at"]
    assert client.get("/api/v1/external-freight", params={"body_query": "рефрижератор " * 20}).status_code == 422


def test_cursor_snapshot_excludes_new_rows_but_keeps_replayed_rows():
    records = [_record(source="snapshot", message=str(i), text="Нужен тент, груз готов") for i in range(3)]
    for record in records:
        _import(record)
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    first = client.get("/api/v1/external-freight", params={"limit": 1}).json()
    assert first["has_more"]
    _import({**records[0], "original_text": "Нужен тент, груз готов. Обновлённый текст"})
    new_record = _record(source="snapshot-new", message="new", text="Нужен тент, груз готов")
    _import(new_record)
    second = client.get("/api/v1/external-freight", params={"limit": 1, "cursor": first["next_cursor"]}).json()
    assert len(second["items"]) == 1
    assert second["items"][0]["source_id"] == "snapshot"
    assert second["items"][0]["source_message_id"] != first["items"][0]["source_message_id"]


def test_admin_hide_audits_and_removes_only_external_listing():
    item_id = _import(_record(source="hide" )).json()["results"][0]["id"]
    global _actor
    _actor = {"id": "operator-1", "role": "support"}
    assert client.post(f"/api/v1/external-freight/{item_id}/hide").status_code == 200
    with get_conn() as c:
        assert c.execute("SELECT status FROM external_freight_items WHERE id=?", (item_id,)).fetchone()[0] == "hidden"
        assert c.execute("SELECT COUNT(*) FROM external_freight_audit WHERE item_id=?", (item_id,)).fetchone()[0] == 2


@pytest.mark.parametrize("text,kind,status", [
    ("Нужен тент, груз готов", "cargo", "active"),
    ("Есть свободный тент, ищу груз", "vehicle", "active"),
    ("груз тент машина", None, "review"),
    ("Нужен груз. Есть свободная машина", "vehicle", "active"),
    ("Нужен груз. Свободный тент. Алматы → Ташкент", "vehicle", "active"),
    ("Нужен тент. Есть груз и свободная машина", None, "review"),
    ("Уже нашли машину", None, "closed"),
])
def test_conservative_classifier(text, kind, status):
    from services.external_freight_classifier import classify_message
    result = classify_message(text)
    assert result["kind"] == kind
    assert result["status"] == status


def test_agent_adapter_durable_retry_and_edit_are_independent_of_telegram(tmp_path, monkeypatch):
    import json
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter

    now = [1000.0]
    calls = []
    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def read(self): return json.dumps({"results": [{"id": "external-1", "result": "created"}]}).encode()
    def send(request, timeout):
        calls.append((request, timeout))
        return Response()
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    db_path = str(tmp_path / "agent-state.db")
    adapter = ExternalFreightFeedAdapter(db_path=db_path, api_url="https://qa.example", importer_key="secret", opener=send, clock=lambda: now[0])
    record = _record(source="agent", message="42")
    assert adapter.enqueue(record) is True
    assert adapter.enqueue(record) is False
    restarted = ExternalFreightFeedAdapter(db_path=db_path, api_url="https://qa.example", importer_key="secret", opener=send, clock=lambda: now[0])
    assert restarted.pending_count() == 1
    result = restarted.flush_once()
    assert result["status"] == "delivered" and result["sent"] == 1
    assert calls[0][1] == 8 and calls[0][0].full_url.endswith("/api/v1/external-freight/import")
    changed = {**record, "original_text": "Нужен тент, груз готов. Изменено"}
    assert restarted.enqueue(changed) is True
    assert restarted.pending_count() == 1


def test_import_ack_expires_only_the_expired_segment_and_keeps_row(tmp_path, monkeypatch):
    import json
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter

    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def read(self):
            return json.dumps({"results": [
                {"id": "visible-item", "result": "created", "status": "active"},
                {"id": "expired-item", "result": "expired", "status": "expired"},
            ]}).encode()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "expired-ack.db"),
        api_url="https://qa.example", importer_key="test-only", opener=lambda *_a, **_k: Response())
    live = _record(source="ack", message="live")
    old = _record(source="ack", message="old")
    adapter.enqueue(live); adapter.enqueue(old)
    result = adapter.flush_once()
    assert result["status"] == "delivered" and result["sent"] == 1
    assert result["outcomes"] == {"created": 1, "updated": 0, "replayed": 0, "expired": 1, "stale_ack": 0, "active": 1, "review": 0, "unknown": 0}
    assert adapter.pending_count() == 0 and adapter.ready_pending_count() == 0
    assert adapter.terminal_expired_count() == 1
    with adapter._connect() as db:
        rows = {row["source_message_id"]: row for row in db.execute(
            "SELECT source_message_id,delivered_at,terminal_at,terminal_reason FROM selected_outbox")}
    assert rows["live"]["delivered_at"] is not None and rows["live"]["terminal_at"] is None
    assert rows["old"]["delivered_at"] is None
    assert rows["old"]["terminal_reason"] == "api_expired"


def test_real_importer_expired_replay_is_terminal_not_a_batch_retry(tmp_path, monkeypatch):
    import json
    from datetime import datetime, timedelta, timezone
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    now = datetime.now(timezone.utc)
    source = _record(source="expired-replay", message="stable-id", published=now-timedelta(days=31))
    assert _import(source).json()["results"][0]["result"] == "expired"
    fresh_revision = {**source, "source_published_at": now.isoformat(), "original_text": "Обновленная заявка"}
    requests = []
    def send(request, timeout):
        requests.append(1)
        response = client.post("/api/v1/external-freight/import",
            headers={"X-External-Importer-Key": "test-importer-key-only", "Content-Type": "application/json"},
            content=request.data)
        assert response.status_code == 200
        class Response:
            status = response.status_code
            def __enter__(self): return self
            def __exit__(self, *_): return False
            def read(self): return response.content
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "real-expired-replay.db"),
        api_url="https://qa.example", importer_key="test-importer-key-only", opener=send)
    adapter.enqueue(fresh_revision)
    result = adapter.flush_once()
    assert result["status"] == "terminalized" and result["sent"] == 0
    assert result["http_status"] == 200 and result["outcomes"]["expired"] == 1
    assert result["pending"] == result["ready_pending"] == 0
    assert adapter.terminal_expired_count() == 1 and requests == [1]


def test_source_expired_rows_become_terminal_but_are_not_deleted(tmp_path, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    now = datetime(2026, 10, 31, tzinfo=timezone.utc).timestamp()
    calls = []
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "source-expired.db"),
        api_url="https://qa.example", importer_key="test-only",
        opener=lambda *a, **k: calls.append(a), clock=lambda: now)
    old = _record(source="retention", message="kept", published=datetime.fromtimestamp(now, timezone.utc)-timedelta(days=31))
    adapter.enqueue(old)
    result = adapter.flush_once()
    assert result["status"] == "idle" and result["sent"] == 0
    assert result["terminalized_expired"] == 1
    assert adapter.pending_count() == adapter.ready_pending_count(now) == adapter.expired_pending_count(now) == 0
    assert adapter.terminal_expired_count() == 1 and calls == []
    with adapter._connect() as db:
        row = db.execute("SELECT payload,terminal_reason FROM selected_outbox WHERE source_message_id='kept'").fetchone()
    assert row is not None and row["terminal_reason"] == "source_retention_expired"
    assert "original_text" in row["payload"]


def test_import_adapter_accepts_edits_inside_fifteen_day_window(tmp_path, monkeypatch):
    import json
    from datetime import datetime, timedelta, timezone
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    now = datetime(2026, 10, 31, tzinfo=timezone.utc)
    sent = []

    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *_args): return False
        def read(self):
            return json.dumps({"results": [{"id": str(i), "result": "created"} for i in range(len(sent[-1]["records"]))]}).encode()

    def send(request, timeout):
        sent.append(json.loads(request.data))
        return Response()

    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "kind-retention.db"),
        api_url="https://qa.example", importer_key="test-only", opener=send, clock=lambda: now.timestamp())
    cargo = _record(source="retention-cargo", message="cargo", published=now-timedelta(days=14))
    vehicle = _record(source="retention-vehicle", message="vehicle", kind="vehicle",
                      text="Есть свободная машина", published=now-timedelta(days=14))
    adapter.enqueue(cargo)
    adapter.enqueue(vehicle)
    result = adapter.flush_once()
    assert result["status"] == "delivered" and result["sent"] == 2
    assert {r["source_message_id"] for r in sent[0]["records"]} == {"cargo", "vehicle"}
    with adapter._connect() as db:
        rows = {r["source_message_id"]: r for r in db.execute("SELECT source_message_id,terminal_reason FROM selected_outbox")}
    assert rows["vehicle"]["terminal_reason"] is None
    assert rows["cargo"]["terminal_reason"] is None


def test_retry_result_has_private_identifier_and_operational_metrics(tmp_path, monkeypatch):
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    def fail(*_args, **_kwargs):
        raise TimeoutError("request timeout")
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "retry-metrics.db"),
        api_url="https://qa.example", importer_key="test-secret", opener=fail, clock=lambda: 1000)
    adapter.enqueue(_record(source="private-source", message="private-message"))
    result = adapter.flush_once()
    assert result["status"] == "retry_scheduled"
    assert result["http_status"] is None and result["error_type"] == "TimeoutError"
    assert result["retry_after_seconds"] == 5 and result["ready_pending"] == 0
    assert result["duration_ms"] >= 0 and result["pending"] == 1
    assert len(result["retry_id"]) == 12
    assert result["retry_rows"][0]["attempt"] == 1
    assert result["retry_rows"][0]["delay_seconds"] == 5
    assert "private-message" not in str(result) and "private-source" not in str(result)


def test_invalid_200_ack_is_classified_with_http_status_and_duration(tmp_path, monkeypatch):
    import json
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def read(self): return json.dumps({"results": []}).encode()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "invalid-ack.db"),
        api_url="https://qa.example", importer_key="test-only", opener=lambda *_a, **_k: Response())
    adapter.enqueue(_record(source="invalid-ack", message="record"))
    result = adapter.flush_once()
    assert result["status"] == "retry_scheduled"
    assert result["http_status"] == 200 and result["error_type"] == "ImportAckError"
    assert result["duration_ms"] >= 0 and result["attempted_records"] == 1


def test_agent_adapter_maps_private_queue_shape_without_forwarding_queue_fields(tmp_path, monkeypatch):
    import json
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter

    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    sent = []

    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def read(self): return json.dumps({"results": [{"id": "item-1", "result": "created"}]}).encode()

    def opener(request, timeout):
        sent.append(json.loads(request.data.decode()))
        return Response()

    adapter = ExternalFreightFeedAdapter(
        db_path=str(tmp_path / "queue-adapter.db"), api_url="https://isolated.invalid",
        importer_key="local-test-only", opener=opener,
        # Keep this contract fixture inside its 15-day public window regardless
        # of the wall clock when the suite is run.
        clock=lambda: datetime(2026, 10, 30, tzinfo=timezone.utc).timestamp(),
    )
    queue_row = {
        "id": 901, "source": "reviewed-channel", "source_id": 44,
        "source_message": 771, "source_date": 1792540800,
        "text": "Нужен тент, груз готов\nХоргос → Алматы\n25 т\nЦена договорная",
        "phones": '["+7 700 123 45 67"]', "fingerprint": "private-fingerprint",
        "status": "published", "destination_message": 1901,
    }
    assert adapter.enqueue(queue_row) is True
    assert adapter.flush_once()["status"] == "delivered"
    mapped = sent[0]["records"][0]
    assert mapped["source_message_id"] == "771"
    assert mapped["origin"] == "Хоргос" and mapped["destination"] == "Алматы"
    assert mapped["price_state"] == "negotiable"
    assert mapped["contacts"] == ["+7 700 123 45 67"]
    assert mapped["source_published_at"] == "2026-10-21T00:00:00+00:00"
    assert not {"text", "phones", "fingerprint", "destination_message"}.intersection(mapped)


def test_adapter_recovers_after_server_commit_and_lost_response_without_duplicate(tmp_path, monkeypatch):
    import json
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter

    now = [5000.0]
    calls = [0]
    responses = []
    class Response:
        status = 200
        def __init__(self, body): self.body = body
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def read(self): return self.body
    def send(request, timeout):
        calls[0] += 1
        answer = client.post("/api/v1/external-freight/import", headers={"X-External-Importer-Key": "test-importer-key-only", "Content-Type": "application/json"}, content=request.data)
        responses.append((answer.status_code, answer.text))
        assert answer.status_code == 200, answer.text
        if calls[0] == 1:
            raise TimeoutError("response lost after commit")
        return Response(answer.content)
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    record = _record(source="lost-response", message="message-7", text="Нужен тент, груз готов")
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "durable.db"), api_url="https://qa.example", importer_key="server-only", opener=send, clock=lambda: now[0])
    adapter.enqueue(record)
    assert adapter.flush_once()["status"] == "retry_scheduled"
    assert responses[0][0] == 200, responses[0]
    with get_conn() as c:
        first_id = c.execute("SELECT id FROM external_freight_items WHERE source_id='lost-response'").fetchone()[0]
        assert c.execute("SELECT COUNT(*) FROM external_freight_items WHERE source_id='lost-response'").fetchone()[0] == 1
    now[0] += 5
    restarted = ExternalFreightFeedAdapter(db_path=str(tmp_path / "durable.db"), api_url="https://qa.example", importer_key="server-only", opener=send, clock=lambda: now[0])
    assert restarted.flush_once()["status"] == "delivered"
    with get_conn() as c:
        assert c.execute("SELECT COUNT(*) FROM external_freight_items WHERE source_id='lost-response'").fetchone()[0] == 1
        assert c.execute("SELECT id FROM external_freight_items WHERE source_id='lost-response'").fetchone()[0] == first_id
    assert calls[0] == 2


def test_translation_is_disabled_without_loading_shared_ai(monkeypatch):
    import sys
    monkeypatch.setitem(sys.modules, "services.translate_service", None)
    item_id = _import(_record(source="ai-down", text="Нужен тент. 1500 KZT")).json()["results"][0]["id"]
    globals()["_actor"] = {"id": "driver", "role": "driver"}
    assert client.get("/api/v1/external-freight").json()["items"][0]["id"] == item_id
    assert client.put(f"/api/v1/external-freight/{item_id}/bookmark").status_code == 200
    for lang in ("RU", "KK", "ZH", "EN"):
        response = client.post(f"/api/v1/external-freight/{item_id}/translate", params={"target_lang": lang})
        assert response.status_code == 503
        assert response.json()["detail"]["error"] == "external_feed_translation_disabled"
    assert sys.modules["services.translate_service"] is None


def test_bookmarks_are_idempotent_private_and_role_scoped():
    global _actor
    item_id = _import(_record(text="Нужен тент, груз готов")).json()["results"][0]["id"]
    _actor = {"id": "saved-owner", "role": "driver"}
    url = f"/api/v1/external-freight/{item_id}/bookmark"
    for _ in range(2):
        assert client.put(url).json() == {"id": item_id, "saved": True}
    assert client.get("/api/v1/external-freight").json()["items"][0]["saved"] is True
    assert len(client.get("/api/v1/external-freight?saved_only=true").json()["items"]) == 1
    with get_conn() as c:
        assert c.execute("SELECT COUNT(*) FROM external_freight_bookmarks").fetchone()[0] == 1
    _actor = {"id": "other-driver", "role": "driver"}
    assert client.get("/api/v1/external-freight?saved_only=true").json()["items"] == []
    assert client.delete(url).status_code == 200
    _actor = {"id": "shipper", "role": "client"}
    assert client.put(url).status_code == 404
    _actor = {"id": "saved-owner", "role": "driver"}
    assert len(client.get("/api/v1/external-freight?saved_only=true").json()["items"]) == 1
    assert client.delete(url).json()["saved"] is False
    assert client.delete(url).json()["saved"] is False
    assert client.get("/api/v1/external-freight?saved_only=true").json()["items"] == []
    _actor = None
    assert client.put(url).status_code == 401


def test_saved_expired_closed_and_hidden_do_not_leak_or_extend_ttl():
    global _actor
    item_id = _import(_record(text="Нужен тент, груз готов")).json()["results"][0]["id"]
    _actor = {"id": "saved-owner", "role": "driver"}
    url = f"/api/v1/external-freight/{item_id}/bookmark"
    assert client.put(url).status_code == 200
    past = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET expires_at=? WHERE id=?", (past, item_id))
    assert client.get("/api/v1/external-freight").json()["items"] == []
    saved = client.get("/api/v1/external-freight?saved_only=true").json()["items"][0]
    assert saved["status"] == "expired" and saved["contacts"]
    assert client.get(f"/api/v1/external-freight/{item_id}").status_code == 200
    _actor = {"id": "not-saved", "role": "driver"}
    assert client.get(f"/api/v1/external-freight/{item_id}").status_code == 404
    _actor = {"id": "saved-owner", "role": "driver"}
    assert client.put(url).status_code == 200
    with get_conn() as c:
        assert c.execute("SELECT expires_at FROM external_freight_items WHERE id=?", (item_id,)).fetchone()[0] == past
        c.execute("UPDATE external_freight_items SET status='closed' WHERE id=?", (item_id,))
    assert client.get("/api/v1/external-freight?saved_only=true").json()["items"][0]["status"] == "closed"
    dal.hide_item(item_id, "operator")
    saved = client.get("/api/v1/external-freight?saved_only=true").json()["items"][0]
    assert saved == {"id": item_id, "kind": "cargo", "status": "unavailable", "saved": True}
    assert client.get(f"/api/v1/external-freight/{item_id}").status_code == 404
    assert client.post(f"/api/v1/external-freight/{item_id}/translate?target_lang=EN").status_code == 404
    assert client.delete(url).status_code == 200


@pytest.mark.parametrize("failure", [False, True])
def test_adapter_inflight_edit_survives_stale_ack_or_error(tmp_path, monkeypatch, failure):
    import json
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    record = _record(source="inflight", message="one")
    class Response:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def read(self): return json.dumps({"results": [{"id": "one", "result": "updated"}]}).encode()
    def send(request, timeout):
        adapter.enqueue({**record, "original_text": "Нужен тент. Новая версия"})
        # Другой sender не должен обогнать ещё не завершившийся запрос.
        assert adapter.flush_once()["status"] == "busy"
        if failure:
            raise TimeoutError("lost response")
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "inflight.db"), api_url="https://qa.example", importer_key="test", opener=send)
    adapter.enqueue(record)
    adapter.flush_once()
    assert adapter.pending_count() == 1
    with adapter._connect() as db:
        row = db.execute("SELECT * FROM selected_outbox").fetchone()
        assert row["attempts"] == 0 and row["next_attempt_at"] == 0
        assert json.loads(row["payload"])["original_text"].endswith("Новая версия")
    adapter.opener = lambda *a, **kw: Response()
    assert adapter.flush_once()["status"] == "delivered"
    assert adapter.pending_count() == 0


def test_import_read_bookmark_do_not_touch_primary_database_or_actor(monkeypatch):
    import config
    import sqlite3
    from database import db

    def snapshot():
        with sqlite3.connect(config.DB_PATH) as conn:
            return tuple(conn.iterdump())

    before = snapshot()
    def forbidden_primary_connection():
        raise AssertionError("Лента не должна открывать основную БД для хранения")
    monkeypatch.setattr(db, "get_conn", forbidden_primary_connection)
    item_id = _import(_record(source="isolated", text="Нужен тент, груз готов")).json()["results"][0]["id"]
    global _actor
    _actor = {"id": "scope-driver", "role": "driver", "profile": {"name": "Тест"}}
    actor_before = repr(_actor)
    assert client.get("/api/v1/external-freight").json()["items"][0]["id"] == item_id
    assert client.put(f"/api/v1/external-freight/{item_id}/bookmark").status_code == 200
    assert client.get("/api/v1/external-freight?saved_only=true").json()["items"][0]["id"] == item_id
    assert client.delete(f"/api/v1/external-freight/{item_id}/bookmark").status_code == 200
    assert snapshot() == before
    assert repr(_actor) == actor_before
    with get_conn() as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert tables and all(name.startswith("external_freight_") for name in tables)


def test_external_connection_rejects_primary_file_and_alias(tmp_path, monkeypatch):
    import config
    from pathlib import Path
    from database.external_freight_connection import database_path
    with monkeypatch.context() as patch:
        patch.setenv("EXTERNAL_FREIGHT_DB_PATH", config.DB_PATH)
        with pytest.raises(RuntimeError, match="must_be_separate"):
            database_path()
        alias = tmp_path / "primary-alias.sqlite3"
        alias.symlink_to(Path(config.DB_PATH).resolve())
        patch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(alias))
        with pytest.raises(RuntimeError, match="must_be_separate"):
            database_path()


def test_external_database_and_existing_wal_files_are_private(tmp_path, monkeypatch):
    path = tmp_path / "private-feed.sqlite3"
    raw = sqlite3.connect(path)
    try:
        raw.execute("PRAGMA journal_mode=WAL")
        raw.execute("CREATE TABLE sample (value TEXT)")
        raw.execute("INSERT INTO sample VALUES ('private')")
        raw.commit()
        for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
            assert candidate.exists()
            candidate.chmod(0o644)

        with monkeypatch.context() as patch:
            patch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(path))
            with get_conn() as conn:
                assert conn.execute("SELECT value FROM sample").fetchone()[0] == "private"

        for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
            assert stat.S_IMODE(candidate.stat().st_mode) == 0o600
    finally:
        raw.close()


def test_new_external_database_sidecars_are_private_with_permissive_umask(tmp_path, monkeypatch):
    path = tmp_path / "new-private-feed.sqlite3"
    previous_umask = os.umask(0o022)
    try:
        with monkeypatch.context() as patch:
            patch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(path))
            with get_conn() as conn:
                conn.execute("CREATE TABLE sample (value TEXT)")
                conn.execute("INSERT INTO sample VALUES ('private')")
                conn.commit()
                for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
                    assert candidate.exists()
                    assert stat.S_IMODE(candidate.stat().st_mode) == 0o600
    finally:
        os.umask(previous_umask)


def test_review_approval_uses_only_external_database(monkeypatch):
    from database import db
    def forbidden_main_connection(*args, **kwargs):
        pytest.fail("Лента обратилась к основной базе")
    monkeypatch.setattr(db, "get_conn", forbidden_main_connection)
    item_id = _import(_record(source="approve-isolation", text="Есть груз и свободная машина")).json()["results"][0]["id"]
    global _actor
    _actor = {"id": "operator", "role": "support"}
    assert client.post(f"/api/v1/external-freight/{item_id}/approve").status_code == 200
    assert client.post(f"/api/v1/external-freight/{item_id}/approve").status_code == 409
    with get_conn() as c:
        assert c.execute("SELECT status FROM external_freight_items WHERE id=?", (item_id,)).fetchone()[0] == "active"
        assert c.execute("SELECT COUNT(*) FROM external_freight_audit WHERE item_id=? AND action='approved'", (item_id,)).fetchone()[0] == 1


def test_count_is_authorized_role_scoped_and_excludes_inactive_and_expired(monkeypatch):
    global _actor
    assert client.get("/api/v1/external-freight/count").status_code == 401
    for index in range(3):
        _import(_record(source=f"count-{index}"))
    _import(_record(source="count-vehicle", kind="vehicle", text="Есть свободный тент, ищу груз"))
    _import(_record(source="count-review", text="Есть груз и свободная машина"))
    hidden = _import(_record(source="count-hidden")).json()["results"][0]["id"]
    _actor = {"id": "support", "role": "support"}
    client.post(f"/api/v1/external-freight/{hidden}/hide")
    expired = _import(_record(source="count-expired")).json()["results"][0]["id"]
    # Даже без запуска cleanup истёкшая active-запись не учитывается.
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET expires_at=? WHERE id=?", ((datetime.now(timezone.utc)-timedelta(seconds=1)).isoformat(), expired))
    _actor = {"id": "driver", "role": "driver"}
    assert client.get("/api/v1/external-freight/count?kind=vehicle&limit=1").json() == {"kind": "cargo", "count": 3, "offer_count": 3, "carrier_count": 0}
    _actor = {"id": "client", "role": "client"}
    assert client.get("/api/v1/external-freight/count").json() == {"kind": "vehicle", "count": 1, "offer_count": 1, "carrier_count": 0}
    _actor = {"id": "guest", "role": "guest"}
    assert client.get("/api/v1/external-freight/count").status_code == 403
    monkeypatch.setenv("EXTERNAL_FREIGHT_FEED_ENABLED", "false")
    _actor = {"id": "driver", "role": "driver"}
    assert client.get("/api/v1/external-freight/count").status_code == 404


def test_count_zero_and_six_digit_count_without_cap():
    global _actor
    _actor = {"id": "driver", "role": "driver"}
    assert client.get("/api/v1/external-freight/count").json()["count"] == 0
    item_id = _import(_record(source="count-large")).json()["results"][0]["id"]
    with get_conn() as c:
        c.execute("""WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<100000)
            INSERT INTO external_freight_items(id,kind,source_id,source_message_id,segment_id,source_published_at,ingested_at,updated_at,expires_at,original_text,source_revision,status)
            SELECT 'large-'||n,'cargo','large',CAST(n AS TEXT),'0',source_published_at,ingested_at,updated_at,expires_at,original_text,source_revision,'active'
            FROM numbers CROSS JOIN external_freight_items WHERE id=?""", (item_id,))
    assert client.get("/api/v1/external-freight/count").json()["count"] == 100001


def test_manual_approval_survives_identical_replay_but_changed_payload_requires_review():
    global _actor
    record = _record(source="manual-replay", text="Есть груз и свободная машина")
    item_id = _import(record).json()["results"][0]["id"]
    _actor = {"id": "operator", "role": "support"}
    assert client.post(f"/api/v1/external-freight/{item_id}/approve").status_code == 200
    with get_conn() as c:
        before = dict(c.execute("SELECT * FROM external_freight_items WHERE id=?", (item_id,)).fetchone())
    repeated = _import(record).json()["results"][0]
    assert repeated["result"] == "replayed"
    assert repeated["status"] == "active"
    with get_conn() as c:
        after = dict(c.execute("SELECT * FROM external_freight_items WHERE id=?", (item_id,)).fetchone())
    assert after["expires_at"] == before["expires_at"]
    assert after["ingested_at"] == before["ingested_at"]
    _actor = {"id": "driver", "role": "driver"}
    assert client.get("/api/v1/external-freight/count").json()["count"] == 1
    changed = _import({**record, "amount": 2500, "currency": "USD"}).json()["results"][0]
    assert changed["status"] == "review"
    assert client.get("/api/v1/external-freight/count").json()["count"] == 0


def test_permanent_422_quarantines_only_invalid_record_and_corrected_generation_delivers(tmp_path, monkeypatch):
    import urllib.error
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    calls = []
    def opener(request, timeout):
        import json
        payload = json.loads(request.data)
        calls.append(len(payload["records"]))
        response = client.post("/api/v1/external-freight/import", headers={"X-External-Importer-Key": "test-importer-key-only"}, json=payload)
        if response.status_code >= 400:
            raise urllib.error.HTTPError(request.full_url, response.status_code, "test", {}, None)
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return response.content
        return Response()
    options = dict(db_path=str(tmp_path / "adapter.sqlite3"), api_url="https://qa2.urtruck.kz",
                   importer_key="test-importer-key-only", opener=opener)
    adapter = ExternalFreightFeedAdapter(**options)
    bad = _record(source="a-invalid", message="one", amount=2_000_000_000, currency="KZT")
    good = _record(source="b-valid", message="two", amount=1500, currency="KZT")
    adapter.enqueue(bad)
    adapter.enqueue(good)
    result = adapter.flush_once()
    assert result["sent"] == 1
    assert adapter.pending_count() == 0
    assert adapter.quarantined_count() == 1
    assert calls == [2, 1, 1]
    restarted = ExternalFreightFeedAdapter(**options)
    assert restarted.flush_once()["status"] == "idle"
    assert not restarted.enqueue(bad)
    assert restarted.enqueue({**bad, "amount": 2500})
    assert restarted.quarantined_count() == 0
    assert restarted.flush_once()["sent"] == 1
    assert restarted.pending_count() == 0


@pytest.mark.parametrize("failure_status", [401, 403, 429, 503])
def test_isolation_does_not_quarantine_auth_rate_or_temporary_failure(tmp_path, monkeypatch, failure_status):
    import urllib.error
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    attempts = []
    def send(request, timeout):
        attempts.append(1)
        raise urllib.error.HTTPError(request.full_url, 422 if len(attempts) == 1 else failure_status, "test", {}, None)
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "state.sqlite3"), api_url="https://qa2.urtruck.kz",
        importer_key="test", opener=send)
    adapter.enqueue(_record(source="a"))
    adapter.enqueue(_record(source="b"))
    result = adapter.flush_once()
    assert result["status"] == "retry_scheduled"
    assert result["http_status"] == failure_status
    assert result["pending"] == 2
    assert adapter.quarantined_count() == 0
    assert len(attempts) == 2


def test_stale_422_never_quarantines_corrected_inflight_generation(tmp_path, monkeypatch):
    import json
    import urllib.error
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    record = _record(source="generation", amount=2_000_000_000, currency="KZT")
    calls = []
    def send(request, timeout):
        calls.append(1)
        if len(calls) == 2:
            adapter.enqueue({**record, "amount": 1500})
        if len(calls) <= 2:
            raise urllib.error.HTTPError(request.full_url, 422, "test", {}, None)
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return json.dumps({"results": [{"id": "one", "result": "created"}]}).encode()
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "state.sqlite3"), api_url="https://qa2.urtruck.kz",
        importer_key="test", opener=send)
    adapter.enqueue(record)
    assert adapter.flush_once()["pending"] == 1
    assert adapter.quarantined_count() == 0
    assert adapter.flush_once()["sent"] == 1


def test_full_invalid_batch_cannot_starve_following_valid_record(tmp_path, monkeypatch):
    import json
    import urllib.error
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    def send(request, timeout):
        records = json.loads(request.data)["records"]
        if any(r.get("amount", 0) > 1_000_000_000 for r in records):
            raise urllib.error.HTTPError(request.full_url, 422, "test", {}, None)
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return json.dumps({"results": [{"id": r["source_id"], "result": "created"} for r in records]}).encode()
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "state.sqlite3"), api_url="https://qa2.urtruck.kz",
        importer_key="test", opener=send)
    for index in range(50):
        adapter.enqueue(_record(source=f"a-invalid-{index:02}", amount=2_000_000_000, currency="KZT"))
    adapter.enqueue(_record(source="z-valid", amount=1500, currency="KZT"))
    first = adapter.flush_once()
    assert first['sent'] == 1, 'свежая корректная запись не ждёт всю ошибочную историю'
    second = adapter.flush_once()
    assert first['sent'] + second['sent'] == 1
    assert adapter.quarantined_count() == 50
    assert adapter.pending_count() == 0


def test_delivery_reserves_closures_vehicles_fresh_and_retry_without_starving_old_tail(tmp_path, monkeypatch):
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED', 'true')
    received = []
    def send(request, timeout):
        records = json.loads(request.data)['records']; received.extend(records)
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *_): return False
            def read(self): return json.dumps({'results': [{'id': r['source_id'], 'result': 'created'} for r in records]}).encode()
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path/'priority.db'), api_url='https://qa2.urtruck.kz', importer_key='test', opener=send)
    old = datetime.now(timezone.utc)-timedelta(days=2)
    for i in range(70):
        adapter.enqueue(_record(source=f'a-history-{i:03}', published=old+timedelta(minutes=i)))
    adapter.enqueue(_record(source='z-free-truck', kind='vehicle', text='Машина свободна', published=old))
    adapter.enqueue(_record(source='z-close', status='closed', text='Заявка закрыта', published=old))
    fresh = _record(source='z-fresh', text='Груз: свежий', published=datetime.now(timezone.utc))
    adapter.enqueue(fresh)
    adapter.enqueue(_record(source='z-retry', published=old))
    with adapter._connect() as state:
        state.execute("UPDATE selected_outbox SET attempts=4,next_attempt_at=? WHERE source_id='z-retry'", (adapter.clock()-1,))
    first = adapter.flush_once()
    assert first['sent'] == len(received) == 50
    ids = {r['source_id'] for r in received}
    assert {'z-free-truck','z-close','z-fresh','z-retry'} <= ids
    assert any(ident.startswith('a-history-') for ident in ids)
    assert next(r for r in received if r['source_id']=='z-fresh')['source_published_at'] == fresh['source_published_at']
    assert adapter.flush_once()['sent'] == 24
    assert adapter.pending_count() == 0


def test_bridge_edit_and_close_reach_real_importer_without_extending_ttl(tmp_path, monkeypatch):
    import hashlib
    import sqlite3
    import urllib.error
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    from services.external_freight_queue_bridge import PublishedQueueBridge
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    source = tmp_path / "published.sqlite3"
    published = (datetime.now(timezone.utc)-timedelta(hours=6)).timestamp()
    with sqlite3.connect(source) as c:
        c.execute("CREATE TABLE queue(id INTEGER PRIMARY KEY,source_id TEXT,source_message INTEGER,source_date REAL,text TEXT,phones TEXT,status TEXT,destination_message INTEGER)")
        c.execute("INSERT INTO queue VALUES(1,'vehicle',1,?,?,'[]','published',1)", (published, "Алматы → Ташкент\nЕсть свободный тент, ищу груз"))
    def send(request, timeout):
        response = client.post("/api/v1/external-freight/import",
            headers={"X-External-Importer-Key": "test-importer-key-only", "Content-Type": "application/json"}, content=request.data)
        if response.status_code != 200:
            raise urllib.error.HTTPError(request.full_url, response.status_code, "test", {}, None)
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return response.content
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "bridge.sqlite3"),
        api_url="https://qa2.urtruck.kz", importer_key="test-importer-key-only", opener=send)
    def run():
        before = hashlib.sha256(source.read_bytes()).hexdigest()
        result = PublishedQueueBridge(source, adapter).run_once()
        assert hashlib.sha256(source.read_bytes()).hexdigest() == before
        assert result["sent"] == 1
    run()
    with get_conn() as c:
        before = dict(c.execute("SELECT * FROM external_freight_items").fetchone())
    assert before["kind"] == "vehicle"
    with sqlite3.connect(source) as c:
        c.execute("UPDATE queue SET text=text || '\nЦена 1500 USD',source_date=source_date+3600")
    run()
    with get_conn() as c:
        edited = dict(c.execute("SELECT * FROM external_freight_items").fetchone())
    assert edited["id"] == before["id"]
    assert edited["amount"] == 1500
    assert edited["expires_at"] == before["expires_at"]
    assert edited["source_published_at"] == before["source_published_at"]
    with sqlite3.connect(source) as c:
        c.execute("UPDATE queue SET text='Уже нашли машину'")
    run()
    with get_conn() as c:
        closed = dict(c.execute("SELECT * FROM external_freight_items").fetchone())
    assert closed["status"] == "closed"
    assert closed["kind"] == "vehicle"
    assert closed["id"] == before["id"]
    assert closed["expires_at"] == before["expires_at"]
    global _actor
    _actor = {"id": "client", "role": "client"}
    assert client.get("/api/v1/external-freight/count").json()["count"] == 0


@pytest.mark.parametrize("partial_quarantine_column", [False, True])
def test_adapter_schema_upgrade_preserves_legacy_pending_payload(tmp_path, partial_quarantine_column):
    import json
    import sqlite3
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    state = tmp_path / "legacy.sqlite3"
    payload = json.dumps(_record(source="legacy-state", message="one"))
    with sqlite3.connect(state) as c:
        c.execute("""CREATE TABLE selected_outbox(source_id TEXT,source_message_id TEXT,segment_id TEXT,
            payload TEXT,attempts INTEGER DEFAULT 0,next_attempt_at REAL DEFAULT 0,
            delivered_at REAL,last_http_status INTEGER,PRIMARY KEY(source_id,source_message_id,segment_id))""")
        c.execute("INSERT INTO selected_outbox(source_id,source_message_id,segment_id,payload) VALUES('legacy-state','one','0',?)", (payload,))
        if partial_quarantine_column:
            c.execute("ALTER TABLE selected_outbox ADD COLUMN quarantined_at TEXT")
    adapter = ExternalFreightFeedAdapter(db_path=str(state), api_url="https://qa2.urtruck.kz", importer_key="test")
    assert adapter.pending_count() == 1
    with adapter._connect() as c:
        row = c.execute("SELECT * FROM selected_outbox").fetchone()
        assert row["payload"] == payload
        assert row["generation"] == 1
        assert row["quarantined_at"] is None and row["quarantine_reason"] is None


def test_isolation_time_budget_preserves_unexamined_rows_for_retry(tmp_path, monkeypatch):
    import time
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "budget.sqlite3"),
        api_url="https://qa2.urtruck.kz", importer_key="test", clock=lambda: 1000,
        opener=lambda *args, **kwargs: pytest.fail("После истечения бюджета сеть не вызывается"))
    adapter.enqueue(_record(source="budget"))
    with adapter._connect() as c:
        rows = c.execute("SELECT * FROM selected_outbox").fetchall()
    result = adapter._isolate_validation_errors(rows, 1000, time.monotonic()-1)
    assert result["status"] == "retry_scheduled"
    assert result["pending"] == 1
    assert adapter.quarantined_count() == 0
    with adapter._connect() as c:
        row = c.execute("SELECT * FROM selected_outbox").fetchone()
        assert row["next_attempt_at"] == 1005 and row["attempts"] == 1


def test_condition_edits_do_not_close_listing_but_explicit_closure_does():
    global _actor
    _actor = {"id": "driver-test", "role": "driver"}
    from services.external_freight_parser import map_selected_message
    raw = _record(source='closure-context', message='one', text='Нужен тент, груз готов\nАлматы → Москва')
    def send(text):
        mapped = map_selected_message({**raw, 'original_text': text})
        response = _import(mapped)
        assert response.status_code == 200
        return response.json()['results'][0]
    original = send(raw['original_text'])
    for condition in ['Кузов закрытый, тент', 'Граница закрыта до 25.10, погрузка 26.10']:
        updated = send(raw['original_text'] + '\n' + condition)
        assert updated['id'] == original['id']
        assert updated['status'] == 'active'
        assert client.get('/api/v1/external-freight/count').json()['count'] == 1
    closed = send(raw['original_text'] + '\nСтатус: закрыто')
    assert closed['id'] == original['id']
    assert closed['status'] == 'closed'
    assert client.get('/api/v1/external-freight/count').json()['count'] == 0


def test_import_and_read_preserve_explicit_jpy_without_currency_conversion():
    global _actor
    _actor = {"id": "driver-test", "role": "driver"}
    from services.external_freight_parser import map_selected_message
    text = 'Токио → Осака\nИщу машину для перевозки\nГруз: оборудование\nЦена 2000 ¥ (JPY)'
    record = map_selected_message(_record(source='explicit-jpy', text=text))
    response = _import(record)
    assert response.status_code == 200
    item_id = response.json()['results'][0]['id']
    read = client.get(f'/api/v1/external-freight/{item_id}')
    assert read.status_code == 200
    item = read.json()['item']
    assert (item['amount'], item['currency'], item['original_text']) == (2000, 'JPY', text)


def test_continuous_source_to_api_both_roles_without_telegram_publication(tmp_path, monkeypatch):
    """Полная цепочка на синтетической БД; не является живой приёмкой QA2."""
    import importlib.util
    import json
    from pathlib import Path
    from services.external_freight_queue_bridge import IncomingQueueBridge
    from services.external_freight_import_adapter import ExternalFreightFeedAdapter
    script=next(parent/'ops/telegram-feed/feed.py' for parent in Path(__file__).parents if (parent/'ops/telegram-feed/feed.py').exists())
    spec=importlib.util.spec_from_file_location('integration_collector',script)
    collector=importlib.util.module_from_spec(spec);spec.loader.exec_module(collector)
    source=tmp_path/'source.sqlite3';db=collector.database(source)
    published=collector.utcnow()
    collector.capture_for_app(db,'test_channel',98765,1,'Алматы → Москва\nНужна машина\nГруз: шины\n+77000000001',published)
    collector.capture_for_app(db,'test_channel',98765,2,'Астана → Бишкек\nЕсть свободная машина\n+77000000002',published)
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED','true')
    def opener(request,timeout):
        response=client.post('/api/v1/external-freight/import',headers={'X-External-Importer-Key':'test-importer-key-only'},json=json.loads(request.data))
        class Response:
            status=response.status_code
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return response.content
        return Response()
    adapter=ExternalFreightFeedAdapter(db_path=str(tmp_path/'adapter.sqlite3'),api_url='https://qa2.urtruck.kz',importer_key='test-importer-key-only',opener=opener)
    assert IncomingQueueBridge(source,adapter).run_once()['sent']==2
    global _actor
    for role,kind in [('driver','cargo'),('client','vehicle')]:
        _actor={'id':'actor-'+role,'role':role}
        rows=client.get('/api/v1/external-freight').json()['items']
        assert len(rows)==1 and rows[0]['kind']==kind and rows[0]['contacts']
        assert rows[0]['price_state']=='unknown'
    assert IncomingQueueBridge(source,adapter).run_once()['sent']==0
    assert db.execute('select count(*) from queue').fetchone()[0]==0


def test_clear_partial_vehicle_without_phone_is_public_without_fabricated_contact():
    from services.external_freight_parser import map_selected_message
    record=map_selected_message({'source_id':'tg-free-location','source_message':1,
        'source_date':datetime.now(timezone.utc).timestamp(),
        'text':'Свободный Реф в Маньчжурии , готов к погрузке. Рассмотрю варианты за Урал в сторону Запада.'})
    response=_import(record)
    assert response.status_code==200
    result=response.json()['results'][0]
    assert result['status']=='active'
    global _actor
    _actor={'id':'partial-shipper','role':'client'}
    client_rows=client.get('/api/v1/external-freight').json()['items']
    assert len(client_rows)==1 and client_rows[0]['id']==result['id'] and client_rows[0]['contacts']==[]
    assert _import(record).json()['results'][0]['result']=='replayed'
    _actor={'id':'partial-driver','role':'driver'}
    assert client.get('/api/v1/external-freight').json()['items']==[]


def test_count_and_first_page_share_read_snapshot_during_concurrent_update(monkeypatch):
    from contextlib import contextmanager
    record = _record(kind='vehicle', source='snapshot-test', message='snapshot-test', text='машина +7 777 000 00 00')
    record['classification_status'] = 'approved'
    item_id = dal.import_records([record])[0]['id']
    original = dal.get_conn
    changed = False

    class ConnectionProxy:
        def __init__(self, conn):
            self.conn = conn

        def execute(self, sql, *args):
            nonlocal changed
            result = self.conn.execute(sql, *args)
            if not changed and sql.startswith('SELECT COUNT(*) FROM external_freight_items'):
                changed = True
                with original() as writer:
                    writer.execute("UPDATE external_freight_items SET status='closed' WHERE id=?", (item_id,))
            return result

        def __getattr__(self, name):
            return getattr(self.conn, name)

    @contextmanager
    def wrapped():
        with original() as conn:
            yield ConnectionProxy(conn)

    monkeypatch.setattr(dal, 'get_conn', wrapped)
    page = dal.list_items(kind='vehicle', include_total=True, limit=30)
    assert changed
    assert page['total'] == 1
    assert [item['id'] for item in page['items']] == [item_id]


def test_count_uses_covering_index_and_preserves_kind_status_and_expiry(monkeypatch):
    """Avoid the live expiry-index/table-read plan without timing-dependent tests."""
    from contextlib import contextmanager
    now = datetime.now(timezone.utc)
    future, past = (now + timedelta(days=1)).isoformat(), (now - timedelta(days=1)).isoformat()
    with get_conn() as c:
        for i, (kind, status, expires) in enumerate([
            ("cargo", "active", future), ("cargo", "active", future),
            ("vehicle", "active", future), ("cargo", "closed", future),
            ("cargo", "active", past), ("cargo", "active", None),
        ]):
            c.execute("""INSERT INTO external_freight_items
                (id,kind,source_id,source_message_id,source_published_at,ingested_at,updated_at,
                 expires_at,original_text,source_revision,status)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (str(i), kind, "count-plan", str(i), now.isoformat(), now.isoformat(), now.isoformat(),
                 expires, "synthetic payload " * 1000, "1", status))
    statements = []

    @contextmanager
    def traced_connection():
        with get_conn() as c:
            c.set_trace_callback(statements.append)
            yield c

    monkeypatch.setattr(dal, "get_conn", traced_connection)
    assert dal.count_active_items("cargo") == 2
    assert dal.count_active_items("vehicle") == 1
    queries = [sql for sql in statements if sql.startswith("SELECT COUNT(*)")]
    assert len(queries) == 2
    with get_conn() as c:
        for sql in queries:
            plan = " ".join(str(row[3]) for row in c.execute("EXPLAIN QUERY PLAN " + sql))
            assert "COVERING INDEX" in plan, plan
            assert "kind=? AND status=?" in plan, plan
    with pytest.raises(ValueError, match="invalid_feed_kind"):
        dal.count_active_items("other")


def test_vehicle_public_window_is_fifteen_days_without_mutating_storage(retention_now):
    global _actor
    ids = []
    for name in ('recent', 'edge', 'old'):
        record = _record(source='vehicle-public-window', message=name, kind='vehicle',
                         published=retention_now - timedelta(days=14), text='Есть свободный тент, ищу груз')
        result = _import(record)
        assert result.status_code == 200, result.text
        ids.append(result.json()['results'][0]['id'])
    cargo = _record(source='cargo-public-window', kind='cargo', published=retention_now - timedelta(days=14))
    assert _import(cargo).status_code == 200
    with get_conn() as c:
        for ident, age in zip(ids, (14, 15, 16)):
            published = retention_now - timedelta(days=age)
            c.execute('UPDATE external_freight_items SET source_published_at=?,expires_at=? WHERE id=?',
                      (published.isoformat(), (published + timedelta(days=15)).isoformat(), ident))
        before = [tuple(row) for row in c.execute('SELECT id,status,expires_at FROM external_freight_items ORDER BY id')]
        c.execute('INSERT INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)',
                  ('client', ids[2], retention_now.isoformat()))
    _actor = {'id': 'client', 'role': 'client'}
    page = client.get('/api/v1/external-freight', params={'include_counts': 'true', 'limit': 1}).json()
    assert [item['id'] for item in page['items']] == [ids[0]]
    assert datetime.fromisoformat(page['items'][0]['expires_at']) == retention_now + timedelta(days=1)
    assert page['counts'] == {'total': 1, 'offers': 1, 'carriers': 0}
    assert page['next_cursor'] is None
    assert client.get('/api/v1/external-freight/count').json()['count'] == 1
    assert client.get(f'/api/v1/external-freight/{ids[1]}').status_code == 404
    assert client.put(f'/api/v1/external-freight/{ids[1]}/bookmark').status_code == 404
    saved = client.get('/api/v1/external-freight', params={'saved_only': 'true'}).json()
    assert [(x['id'], x['status']) for x in saved['items']] == [(ids[2], 'expired')]
    assert client.get(f'/api/v1/external-freight/{ids[2]}').json()['item']['status'] == 'expired'
    _actor = {'id': 'driver', 'role': 'driver'}
    assert client.get('/api/v1/external-freight/count').json()['count'] == 1
    with get_conn() as c:
        after = [tuple(row) for row in c.execute('SELECT id,status,expires_at FROM external_freight_items ORDER BY id')]
        assert c.execute('SELECT COUNT(*) FROM external_freight_bookmarks WHERE owner_id=? AND item_id=?', ('client', ids[2])).fetchone()[0] == 1
    assert after == before


def test_vehicle_window_paginated_ids_match_count(retention_now):
    global _actor
    expected = set()
    for index in range(35):
        record = _record(source='vehicle-pagination-window', message=str(index), kind='vehicle',
                         published=retention_now - timedelta(days=index % 9),
                         text='Есть свободный тент, ищу груз')
        expected.add(_import(record).json()['results'][0]['id'])
    for index in range(3):
        record = _record(source='vehicle-pagination-window-old', message=str(index), kind='vehicle',
                         published=retention_now - timedelta(days=16),
                         text='Есть свободный тент, ищу груз')
        _import(record)
    _actor = {'id': 'client', 'role': 'client'}
    seen = []
    params = {'limit': 7, 'include_counts': 'true'}
    while True:
        response = client.get('/api/v1/external-freight', params=params)
        assert response.status_code == 200, response.text
        page = response.json()
        if not seen:
            assert page['counts']['total'] == len(expected)
        seen.extend(item['id'] for item in page['items'])
        if not page['next_cursor']:
            break
        params['cursor'] = page['next_cursor']
    assert len(seen) == len(set(seen)) == len(expected)
    assert set(seen) == expected
    assert client.get('/api/v1/external-freight/count').json()['count'] == len(expected)


def test_count_uses_persisted_snapshots_without_querying_feed_on_request(monkeypatch):
    global _actor
    from services import external_freight_count_snapshots as snapshots

    url = "/api/v1/external-freight/count"
    monkeypatch.setenv("EXTERNAL_FREIGHT_COUNT_SNAPSHOTS_ENABLED", "true")
    assert client.get(url).status_code == 401
    _actor = {"role": "driver", "id": "count-cargo-test"}
    assert client.get(url).status_code == 503

    assert _import(_record()).status_code == 200
    monkeypatch.setattr(snapshots, "list_contacts", lambda **_: {"total": 1297})
    snapshots.refresh()

    def unavailable(*args, **kwargs):
        raise RuntimeError("simulated database read failure")

    monkeypatch.setattr(snapshots.dal, "count_active_items", unavailable)
    monkeypatch.setattr(snapshots, "list_contacts", unavailable)
    cargo = client.get(url + "?include_carriers=true")
    assert cargo.status_code == 200
    assert cargo.json()["count"] == cargo.json()["offer_count"] == 1
    assert cargo.json()["carrier_count"] == 0
    assert cargo.json()["stale"] is False
    page = client.get("/api/v1/external-freight?limit=1&include_counts=true")
    assert page.status_code == 200
    assert page.json()["counts"] == {"total": 1, "offers": 1, "carriers": 0}

    _actor = {"role": "client", "user_id": "count-vehicle-test"}
    assert client.get(url).json()["count"] == 0
    vehicles = client.get(url + "?include_carriers=true").json()
    assert vehicles["count"] == vehicles["carrier_count"] == 1297
    assert vehicles["offer_count"] == 0
    snapshots.refresh()
    assert client.get(url + "?include_carriers=true").json() == vehicles

    now = snapshots.time.time()
    monkeypatch.setattr(snapshots.time, "time", lambda: now + snapshots.STALE_SECONDS + 1)
    stale = client.get(url + "?include_carriers=true").json()
    assert stale == {**vehicles, "stale": True}


def test_count_snapshot_refresh_reuses_publication_rules_and_can_decrease(monkeypatch):
    global _actor
    from services import external_freight_count_snapshots as snapshots

    _actor = {"role": "driver", "user_id": "count-expiry-test"}
    url = "/api/v1/external-freight/count"
    assert _import(_record()).status_code == 200
    legacy = client.get(url).json()
    assert legacy == {"kind": "cargo", "count": 1, "offer_count": 1, "carrier_count": 0}
    monkeypatch.setenv("EXTERNAL_FREIGHT_COUNT_SNAPSHOTS_ENABLED", "true")
    snapshots.refresh()
    assert client.get(url).json()["count"] == 1

    with get_conn() as conn:
        conn.execute("UPDATE external_freight_items SET expires_at = '2000-01-01T00:00:00+00:00'")
    assert client.get(url).json()["count"] == 1
    snapshots.refresh()
    assert client.get(url).json()["count"] == 0


def test_feed_price_metadata_opt_out_keeps_cursors_and_price_sort_compatible():
    global _actor
    _actor = {"id": "price-metadata-test", "role": "driver"}
    for amount, currency in [(100, "USD"), (200, "KZT"), (150, "USD")]:
        assert _import(_record(amount=amount, currency=currency)).status_code == 200
    url = "/api/v1/external-freight"

    legacy = client.get(url, params={"limit": 2}).json()
    assert set(legacy["price_currencies"]) == {"USD", "KZT"}
    fast = client.get(url, params={"limit": 2, "include_price_metadata": "false"}).json()
    assert fast["price_currencies"] == []
    assert [item["id"] for item in fast["items"]] == [item["id"] for item in legacy["items"]]
    following = client.get(url, params={"limit": 2, "cursor": fast["next_cursor"]}).json()
    assert len(following["items"]) == 1
    assert following["items"][0]["id"] not in {item["id"] for item in fast["items"]}

    mixed = client.get(url, params={"sort": "price_asc", "include_price_metadata": "false"}).json()
    assert mixed["sort_error"] == "mixed_currency"
    sorted_usd = client.get(url, params={"sort": "price_asc", "currency": "USD", "include_price_metadata": "false"}).json()
    assert sorted_usd["sort_applied"] == "price_asc"
    assert [item["amount"] for item in sorted_usd["items"]] == [100, 150]

@pytest.mark.parametrize("sort", ["newest", "price_asc", "price_desc"])
def test_cursor_includes_undated_records_without_duplicates(sort):
    records = [_record(source="undated-cursor", message=str(i), amount=None) for i in range(65)]
    for record in records:
        record["id"] = f"cursor-{int(record['source_message_id']):03}"
        record["classification_status"] = "approved"
    records[-1].update(amount=1000, currency="KZT")
    for start in range(0, len(records), dal.MAX_BATCH):
        dal.import_records(records[start:start + dal.MAX_BATCH])
    with get_conn() as c:
        c.execute("UPDATE external_freight_items SET source_published_at=NULL WHERE source_id=? AND id<?", ("undated-cursor", "cursor-035"))
    expected = [row[0] for row in get_expected_cursor_records()]
    if sort != "newest":
        expected.remove("cursor-064")
        expected.insert(0, "cursor-064")
    found = []
    cursor = None
    while True:
        page = dal.list_items(kind="cargo", sort=sort, limit=30, cursor=cursor, include_price_metadata=False)
        found.extend(item["id"] for item in page["items"])
        cursor = page["next_cursor"]
        if not cursor:
            break
        assert len(found) <= 65
    assert found == expected


def get_expected_cursor_records():
    with get_conn() as c:
        return c.execute("SELECT id FROM external_freight_items WHERE source_id='undated-cursor' ORDER BY source_published_at DESC, id DESC").fetchall()


@pytest.mark.parametrize("role,kind,prefix", [
    ("driver", "cargo", "Нужен тент, груз готов"),
    ("client", "vehicle", "Свободная машина Алматы → Москва. Ищу груз"),
])
def test_long_text_search_cursor_retry_and_snapshot(role, kind, prefix):
    global _actor
    _actor = {"id": str(uuid.uuid4()), "role": role}
    url = "/api/v1/external-freight"
    query = "я" * 78 + "%_"
    stamp = datetime.now(timezone.utc) - timedelta(hours=1)
    records = [
        dict(_record(kind=kind, published=stamp, text=f"{prefix}\n{query.upper()} {i}"),
             classification_status="approved")
        for i in range(120)
    ]
    expected = []
    for index in range(0, len(records), dal.MAX_BATCH):
        results = dal.import_records(records[index:index + dal.MAX_BATCH])
        expected.extend(row["id"] for row in results)
    dal.import_records([{**records[0], "source_message_id": "other",
                         "original_text": prefix + "\n" + "я" * 78 + "ab"}])
    params = {"body_query": query, "limit": 30, "include_counts": True, "include_carriers": True}
    first = client.get(url, params=params).json()
    assert first["counts"] == {"total": 120, "offers": 120, "carriers": 0}
    ids = [row["id"] for row in first["items"]]
    assert len(ids) == 30
    cursor = first["next_cursor"]
    mismatch = client.get(url, params={**params, "cursor": cursor, "body_query": "другой"})
    assert mismatch.status_code == 422 and mismatch.json()["detail"]["error"] == "invalid_cursor"
    oversized = client.get(url, params={**params, "cursor": "x" * 4097})
    assert oversized.status_code == 422 and oversized.json()["detail"][0]["loc"] == ["query", "cursor"]
    dal.import_records([{**records[0], "source_message_id": "late"}])
    for _ in range(3):
        request = {**params, "cursor": cursor}
        page = client.get(url, params=request)
        assert page.status_code == 200
        assert client.get(url, params=request).json() == page.json()
        assert page.json()["snapshot_at"] == first["snapshot_at"]
        assert len(page.json()["items"]) == 30
        ids.extend(row["id"] for row in page.json()["items"])
        cursor = page.json()["next_cursor"]
    assert cursor is None
    assert len(set(ids)) == 120
    assert ids == sorted(expected, reverse=True)


@pytest.mark.parametrize("role,kind", [("driver", "cargo"), ("client", "vehicle")])
@pytest.mark.parametrize("letters", ["яжю", "🚛📦🛣"], ids=["cyrillic", "non-bmp"])
def test_compact_cursor_with_maximum_text_filters(role, kind, letters):
    global _actor
    _actor = {"id": str(uuid.uuid4()), "role": role}
    url = "/api/v1/external-freight"
    filters = {"origin": letters[0] * 240, "destination": letters[1] * 240, "body_query": letters[2] * 80}
    stamp = datetime.now(timezone.utc) - timedelta(hours=1)
    records = [
        dict(_record(kind=kind, origin=filters["origin"], destination=filters["destination"],
                     text=filters["body_query"] + str(i), published=stamp), classification_status="approved")
        for i in range(3)
    ]
    expected = sorted((row["id"] for row in dal.import_records(records)), reverse=True)
    params = {**filters, "limit": 1, "include_counts": True}
    first = client.get(url, params=params).json()
    assert first["counts"] == {"total": 3, "offers": 3, "carriers": 0}
    cursor = first["next_cursor"]
    seen = [first["items"][0]["id"]]
    for field in filters:
        mismatch = client.get(url, params={**params, "cursor": cursor, field: filters[field][:-1]})
        assert mismatch.status_code == 422 and mismatch.json()["detail"]["error"] == "invalid_cursor"
    for _ in range(2):
        assert 0 < len(cursor) < 512
        payload = json.loads(base64.urlsafe_b64decode(cursor + "=="))
        assert "filters" not in payload and len(payload["filters_hash"]) == 64
        request = {**params, "cursor": cursor}
        response = client.get(url, params=request)
        assert response.status_code == 200
        page = response.json()
        assert client.get(url, params=request).json() == page
        assert page["snapshot_at"] == first["snapshot_at"]
        seen.append(page["items"][0]["id"])
        cursor = page["next_cursor"]
    assert cursor is None and seen == expected


@pytest.mark.parametrize("role,kind", [("driver", "cargo"), ("client", "vehicle")])
def test_cursor_legacy_continuation_and_request_binding(role, kind):
    global _actor
    _actor = {"id": "owner", "role": role}
    url = "/api/v1/external-freight"
    dal.import_records([dict(_record(kind=kind, text=f"Металл {i}"), classification_status="approved")
                        for i in range(3)])
    params = {"body_query": "металл", "limit": 1}
    first = client.get(url, params=params).json()
    compact = first["next_cursor"]
    payload = json.loads(base64.urlsafe_b64decode(compact + "=="))
    filters = _legacy_filters("owner", body_query="металл")
    mixed = _encode_cursor({**payload, "filters": filters, "filters_hash": "0" * 64})
    payload.pop("filters_hash")
    legacy = _encode_cursor({**payload, "filters": filters})
    second = client.get(url, params={**params, "cursor": compact}).json()
    assert second["items"][0]["id"] != first["items"][0]["id"]
    assert "filters_hash" in json.loads(base64.urlsafe_b64decode(second["next_cursor"] + "=="))
    assert client.get(url, params={**params, "cursor": legacy}).json() == second

    def rejected(cursor, **changes):
        result = client.get(url, params={**params, "cursor": cursor, **changes})
        assert result.status_code == 422 and result.json()["detail"]["error"] == "invalid_cursor"

    rejected(mixed)
    rejected(_encode_cursor(payload))
    for cursor in (compact, legacy):
        rejected(cursor, body_query="другой")
        rejected(cursor, saved_only=True)
        rejected(cursor, sort="price_asc")
        _actor = {"id": "other", "role": role}
        rejected(cursor)
        _actor = {"id": "owner", "role": "client" if role == "driver" else "driver"}
        rejected(cursor)
        _actor = {"id": "owner", "role": role}
