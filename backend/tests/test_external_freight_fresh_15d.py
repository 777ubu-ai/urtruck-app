from datetime import datetime, timedelta, timezone

from services.external_freight_parser import apply_core_review, map_selected_messages
from services.external_freight_retention import published_deadline, within_retention
from database import external_freight_dal as dal
from database.external_freight_connection import get_conn


def test_both_kinds_expire_exactly_fifteen_days_after_source():
    source = datetime(2026, 12, 1, tzinfo=timezone.utc)
    for kind in ('cargo', 'vehicle'):
        assert published_deadline(source.isoformat(), kind) == source + timedelta(days=15)
        assert within_retention(source.isoformat(), kind, source + timedelta(days=15, seconds=-1))
        assert not within_retention(source.isoformat(), kind, source + timedelta(days=15))


def test_unambiguous_cargo_without_route_and_contact_remains_active():
    records = map_selected_messages({'source_id': '1', 'source_message_id': '1', 'text': 'Нужен тент, груз готов'})
    assert len(records) == 1
    record = apply_core_review(records[0])
    assert (record['kind'], record['status'], record['contacts']) == ('cargo', 'active', [])


def test_ambiguous_multi_block_contact_is_not_assigned_to_other_request():
    text = '1. Груз готов\nХоргос-Астана\n+998905126071\nУсловия: тент\n2. Груз готов\nАлматы-Москва\nОплата по договорённости'
    records = [apply_core_review(r) for r in map_selected_messages({'source_id': '1', 'source_message_id': '2', 'text': text})]
    assert len(records) == 2
    assert records[0]['contacts']
    assert not records[1]['contacts']
    assert records[1]['status'] == 'review'
    assert records[1]['review_reason'] == 'ambiguous_contact_attribution'


def test_thirty_day_cleanup_preserves_bookmarks_between_fifteen_and_thirty_days(tmp_path, monkeypatch):
    monkeypatch.setenv('EXTERNAL_FREIGHT_DB_PATH', str(tmp_path / 'external-copy.sqlite3'))
    dal.init_schema()
    now = datetime.now(timezone.utc)
    with get_conn() as db:
        for kind in ('cargo', 'vehicle'):
            for age in (14, 15, 20, 29, 30, 31):
                item_id = f'{kind}-{age}'
                stamp = (now - timedelta(days=age)).isoformat()
                db.execute("INSERT INTO external_freight_items "
                           "(id,kind,source_id,source_message_id,source_published_at,ingested_at,updated_at,"
                           "expires_at,original_text,source_revision,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                           (item_id, kind, kind, str(age), stamp, stamp, stamp,
                            (now + timedelta(days=1)).isoformat(), 'Тест', 'v1', 'active'))
                db.execute('INSERT INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)',
                           ('owner', item_id, stamp))
    assert dal.purge_expired_items(now.isoformat()) == 4
    with get_conn() as db:
        retained = {f'{kind}-{age}' for kind in ('cargo', 'vehicle') for age in (14, 15, 20, 29)}
        assert {r[0] for r in db.execute('SELECT id FROM external_freight_items')} == retained
        assert {r[0] for r in db.execute('SELECT item_id FROM external_freight_bookmarks')} == retained


def test_snapshot_reinitialization_can_preserve_stored_rows(tmp_path, monkeypatch):
    monkeypatch.setenv('EXTERNAL_FREIGHT_DB_PATH', str(tmp_path / 'snapshot.sqlite3'))
    dal.init_schema()
    now = datetime.now(timezone.utc)
    published = (now - timedelta(days=20)).isoformat()
    expiry = (now + timedelta(days=1)).isoformat()
    with get_conn() as db:
        db.execute("INSERT INTO external_freight_items "
                   "(id,kind,source_id,source_message_id,source_published_at,ingested_at,updated_at,"
                   "expires_at,original_text,source_revision,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   ('snapshot', 'cargo', 'source', 'message', published, published, published,
                    expiry, 'Груз', 'v1', 'active'))
    dal.init_schema(reconcile_publication=False)
    with get_conn() as db:
        assert tuple(db.execute("SELECT status,expires_at FROM external_freight_items WHERE id='snapshot'").fetchone()) == ('active', expiry)
    dal.init_schema()
    with get_conn() as db:
        assert db.execute("SELECT status FROM external_freight_items WHERE id='snapshot'").fetchone()[0] == 'expired'
