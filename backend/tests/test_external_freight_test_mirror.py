"""Проверки тестового зеркала без подключения рабочих баз и сетевых сервисов."""
from datetime import datetime, timezone
import importlib.util
import hashlib
import json
from pathlib import Path
import sqlite3

import pytest
import config
from database import external_freight_connection as conn, external_freight_dal as dal

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('prepare_feed_mirror', ROOT / 'scripts/release/prepare_feed_mirror.py')
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


@pytest.fixture
def setup_mirror(monkeypatch, tmp_path):
    monkeypatch.delenv('EXTERNAL_FREIGHT_TEST_MIRROR', raising=False)
    monkeypatch.setattr(config, 'URTRUCK_ENV', 'test')
    monkeypatch.setattr(config, 'DB_PATH', str(tmp_path/'security.sqlite'))
    legacy = tmp_path/'legacy.sqlite'
    monkeypatch.setenv('EXTERNAL_FREIGHT_DB_PATH', str(legacy))
    dal.init_schema()
    timestamp = datetime.now(timezone.utc).isoformat()
    dal.import_records([{'id':'test-feed-1','kind':'cargo','source_id':'s','source_message_id':'m',
                         'source_revision':'r','classification_status':'approved','original_text':'Тест',
                         'source_published_at':timestamp,'status':'active'}])
    assert dal.set_bookmark('old-owner','test-feed-1','cargo',True)
    # SQLite snapshot копирует WAL согласованно, не трогая исходник.
    source = tmp_path/'snapshot.sqlite'
    with sqlite3.connect(legacy.as_uri()+'?mode=ro', uri=True) as src, sqlite3.connect(source) as dst:
        src.backup(dst)
    mirror = tmp_path/'mirror.sqlite'
    prepare.prepare(source, mirror, reserve_bytes=0)
    (tmp_path/'runtime').mkdir()
    state = tmp_path/'runtime'/'test-state.sqlite'
    manifest = tmp_path/'manifest.json'
    manifest.write_text(json.dumps({'source_snapshot_at':timestamp,'mirror_name':mirror.name,'bytes':mirror.stat().st_size,'sha256':hashlib.sha256(mirror.read_bytes()).hexdigest(),'device':mirror.stat().st_dev,'inode':mirror.stat().st_ino,'mtime_ns':mirror.stat().st_mtime_ns}))
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MANIFEST', str(manifest))
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MIRROR_ROOT', str(tmp_path))
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MIRROR', str(mirror))
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_STATE_DB', str(state))
    return legacy, mirror, state


def test_mirror_retains_counters_and_isolates_bookmarks(setup_mirror):
    legacy, mirror, state = setup_mirror
    original = mirror.read_bytes()
    dal.init_schema()
    assert dal.count_active_items('cargo') == 1
    assert dal.list_items(kind='cargo', owner_id='old-owner')['items'][0]['saved'] is True
    assert dal.set_bookmark('another-user','test-feed-1','cargo',True)['saved'] is True
    assert dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True)['items'][0]['id'] == 'test-feed-1'
    assert dal.purge_expired_items() == 0
    with pytest.raises(RuntimeError, match='read_only'):
        dal.hide_item('test-feed-1','operator')
    with pytest.raises(RuntimeError, match='read_only'):
        dal.import_records([])
    with conn.get_conn() as c, pytest.raises(sqlite3.OperationalError, match='readonly'):
        c.execute("UPDATE main.external_freight_items SET status='closed'")
    assert mirror.read_bytes() == original
    with sqlite3.connect(legacy) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 1
    with sqlite3.connect(state) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 2


def test_mirror_cannot_enable_in_production(monkeypatch, setup_mirror):
    monkeypatch.setattr(config, 'URTRUCK_ENV', 'production')
    with pytest.raises(RuntimeError, match='forbidden_environment'):
        dal.count_active_items('cargo')


def test_missing_legacy_bookmark_fails_closed(setup_mirror):
    legacy, mirror, state = setup_mirror
    with sqlite3.connect(legacy) as c:
        c.execute('PRAGMA foreign_keys=OFF')
        c.execute("INSERT INTO external_freight_bookmarks VALUES('old-owner','missing-id','2026-01-01')")
    with pytest.raises(RuntimeError, match='legacy_bookmark_kind_missing'):
        dal.init_schema()
    with sqlite3.connect(legacy) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 2


def test_mirror_refuses_a_source_containing_private_tables(monkeypatch, setup_mirror):
    legacy, mirror, state = setup_mirror
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MIRROR', str(legacy))
    with pytest.raises(RuntimeError, match='path_conflict'):
        dal.count_active_items('cargo')


def test_admin_and_import_writes_are_disabled(monkeypatch, setup_mirror):
    from api import external_freight as api
    from fastapi import HTTPException
    monkeypatch.setenv('EXTERNAL_FREIGHT_FEED_ENABLED', 'true')
    for action in (
        lambda: api.hide_external_item('test-feed-1', {'id': 'operator'}),
        lambda: api.approve_external_item('test-feed-1', {'id': 'operator'}),
        lambda: api.import_external_batch(api.ImportBatch(records=[]), 'unused'),
    ):
        with pytest.raises(HTTPException) as error:
            action()
        assert error.value.status_code == 503


def test_owned_import_stays_in_qa_legacy_without_changing_mirror(monkeypatch, setup_mirror):
    from fastapi import HTTPException
    from api import external_freight as api
    from services.owned_telegram_feed import OWNED_SOURCE
    legacy, mirror, state = setup_mirror
    monkeypatch.setenv('EXTERNAL_FREIGHT_FEED_ENABLED', 'true')
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORTER_KEY', 'isolated-key')
    before = hashlib.sha256(mirror.read_bytes()).hexdigest()
    record = {'id': 'owned-qa-only', 'kind': 'cargo', 'source_id': api.OWNED_TELEGRAM_SOURCE_ID,
              'source_message_id': 'owned-message-1', 'source_revision': 'r',
              'origin_source': OWNED_SOURCE, 'original_text': 'Тестовый груз',
              'source_published_at': datetime.now(timezone.utc).isoformat(), 'status': 'active'}
    with pytest.raises(HTTPException) as unauthorized:
        api.import_external_batch(api.ImportBatch(records=[record]), 'wrong-key')
    assert unauthorized.value.status_code == 401
    api.import_external_batch(api.ImportBatch(records=[record]), 'isolated-key')
    with sqlite3.connect(legacy) as c:
        assert c.execute("SELECT count(*) FROM external_freight_items WHERE id='owned-qa-only'").fetchone()[0] == 1
    assert all(x['id'] != 'owned-qa-only' for x in dal.list_items(kind='cargo', owner_id='old-owner')['items'])
    assert hashlib.sha256(mirror.read_bytes()).hexdigest() == before
    with pytest.raises(HTTPException) as denied:
        api.import_external_batch(api.ImportBatch(records=[{**record, 'source_id': 'other'}]), 'isolated-key')
    assert denied.value.status_code == 503


def test_qa_cargo_write_does_not_mutate_either_snapshot(monkeypatch, setup_mirror, tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from database import db as primary_db, registration_dal
    from tests.auth_harness import override_require_level
    legacy, mirror, state = setup_mirror
    primary_db.init_db()
    registration_dal.init_registration_schema()
    from api import marketplace, saved_searches
    marketplace._init()
    monkeypatch.setattr(saved_searches, 'notify_matching_users', lambda *args, **kwargs: None)
    market_snapshot = tmp_path / 'market-snapshot.json'
    market_snapshot.write_text('{"cargos":[{"id":"public-snapshot"}]}')
    before_feed = hashlib.sha256(mirror.read_bytes()).hexdigest()
    before_market = hashlib.sha256(market_snapshot.read_bytes()).hexdigest()
    app = FastAPI()
    app.include_router(marketplace.mp_router, prefix='/api/v1/market')
    override_require_level(app, lambda: {'id': 'isolated-qa-owner', 'role': 'client', 'verification_level': 1})
    client = TestClient(app)
    result = client.post('/api/v1/market/cargos', json={'from_city': 'A', 'to_city': 'B', 'cargo_desc': 'isolated test'})
    assert result.status_code == 200
    cargo_id = result.json()['id']
    with sqlite3.connect(config.DB_PATH) as c:
        assert c.execute('SELECT owner_id FROM cargos WHERE id=?', (cargo_id,)).fetchone() == ('isolated-qa-owner',)
    assert hashlib.sha256(mirror.read_bytes()).hexdigest() == before_feed
    assert hashlib.sha256(market_snapshot.read_bytes()).hexdigest() == before_market


def test_stale_or_missing_snapshot_metadata_never_returns_old_feed(monkeypatch, setup_mirror, tmp_path):
    import json
    manifest = tmp_path/'manifest.json'
    value = json.loads(manifest.read_text())
    value['source_snapshot_at'] = '2020-01-01T00:00:00+00:00'
    manifest.write_text(json.dumps(value))
    with pytest.raises(RuntimeError, match='stale_or_invalid'):
        dal.count_active_items('cargo')
    monkeypatch.delenv('EXTERNAL_FREIGHT_TEST_MANIFEST')
    with pytest.raises(RuntimeError, match='manifest_missing'):
        dal.count_active_items('cargo')


def test_state_hardlinked_to_mirror_is_rejected(monkeypatch, setup_mirror, tmp_path):
    import os
    legacy, mirror, state = setup_mirror
    os.link(mirror, state)
    with pytest.raises(RuntimeError, match='path_conflict'):
        dal.count_active_items('cargo')


def test_separate_root_is_required_for_every_test_database(monkeypatch, setup_mirror, tmp_path):
    outside = tmp_path/'narrow-root'
    outside.mkdir()
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MIRROR_ROOT', str(outside))
    with pytest.raises(RuntimeError, match='outside_root'):
        dal.count_active_items('cargo')


def test_two_roles_get_only_their_feed_and_isolated_saved_cards(monkeypatch, setup_mirror):
    from fastapi import FastAPI, HTTPException
    from fastapi.testclient import TestClient
    from api import external_freight
    from api.verification_gate import require_admin
    monkeypatch.setenv('EXTERNAL_FREIGHT_FEED_ENABLED', 'true')
    actor = {'value': None}
    def role():
        if actor['value'] is None:
            raise HTTPException(status_code=401)
        return actor['value']
    app = FastAPI()
    app.include_router(external_freight.router, prefix='/api/v1/external-freight')
    for route in external_freight.router.routes:
        for dependency in getattr(getattr(route, 'dependant', None), 'dependencies', []):
            if getattr(dependency.call, '__name__', '') == 'dependency' or dependency.call is require_admin:
                app.dependency_overrides[dependency.call] = role
    client = TestClient(app)
    prefix = '/api/v1/external-freight'
    assert client.get(prefix+'/count').status_code == 401
    actor['value'] = {'id':'old-owner','role':'driver'}
    counted = client.get(prefix+'/count').json()
    assert counted['count'] == 1 and counted['source_snapshot_at']
    page = client.get(prefix).json()
    assert page['source_snapshot_at'] == counted['source_snapshot_at']
    assert page['items'][0]['saved'] is True
    actor['value'] = {'id':'other-driver','role':'driver'}
    assert client.get(prefix).json()['items'][0]['saved'] is False
    assert client.put(prefix+'/test-feed-1/bookmark').json()['saved'] is True
    actor['value'] = {'id':'shipper','role':'client'}
    assert client.get(prefix+'/count').json()['count'] == 0
    assert client.get(prefix).json()['items'] == []
    assert client.put(prefix+'/test-feed-1/bookmark').status_code == 404


def test_refresh_rejects_cursor_from_old_snapshot(setup_mirror, tmp_path):
    from datetime import timedelta
    legacy, mirror, state = setup_mirror
    with sqlite3.connect(mirror) as c:
        c.execute("""INSERT INTO external_freight_items
          SELECT 'test-feed-2',kind,source_id,'m2',segment_id,source_published_at,ingested_at,updated_at,
                 expires_at,original_text,source_revision,origin,destination,origin_country,destination_country,
                 origin_folded,destination_folded,cargo_name,body_types,weight,volume,vehicle_count,loading_date,
                 ready_text,amount,currency,price_state,contacts,source_contacts,status,origin_source,created_by
          FROM external_freight_items WHERE id='test-feed-1'""")
    manifest = tmp_path/'manifest.json'
    value = json.loads(manifest.read_text())
    value['bytes'] = mirror.stat().st_size
    value['mtime_ns'] = mirror.stat().st_mtime_ns
    value['sha256'] = hashlib.sha256(mirror.read_bytes()).hexdigest()
    manifest.write_text(json.dumps(value))
    page = dal.list_items(kind='cargo', limit=1)
    assert page['next_cursor']
    value['source_snapshot_at'] = (datetime.now(timezone.utc) + timedelta(seconds=1)).isoformat()
    manifest.write_text(json.dumps(value))
    with pytest.raises(ValueError, match='invalid_cursor'):
        dal.list_items(kind='cargo', limit=1, cursor=page['next_cursor'])


def test_concurrent_test_bookmarks_remain_isolated(setup_mirror):
    from concurrent.futures import ThreadPoolExecutor
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    def save(i):
        return dal.set_bookmark('test-user-'+str(i), 'test-feed-1', 'cargo', True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        assert all(result['saved'] for result in pool.map(save, range(12)))
    with sqlite3.connect(state) as c:
        assert c.execute('SELECT COUNT(*) FROM external_freight_bookmarks').fetchone()[0] == 13
    assert dal.list_items(kind='cargo', owner_id='different-user')['items'][0]['saved'] is False


def test_unsanitized_copy_is_rejected(monkeypatch, setup_mirror, tmp_path):
    legacy, mirror, state = setup_mirror
    unsanitized = tmp_path/'unsanitized.sqlite'
    with sqlite3.connect(legacy.as_uri()+'?mode=ro', uri=True) as src, sqlite3.connect(unsanitized) as dst:
        src.backup(dst)
    manifest = tmp_path/'manifest.json'
    metadata = json.loads(manifest.read_text())
    metadata.update(mirror_name=unsanitized.name, bytes=unsanitized.stat().st_size,
                    device=unsanitized.stat().st_dev, inode=unsanitized.stat().st_ino,
                    mtime_ns=unsanitized.stat().st_mtime_ns,
                    sha256=hashlib.sha256(unsanitized.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(metadata))
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MIRROR', str(unsanitized))
    with pytest.raises(RuntimeError, match='unexpected_tables'):
        dal.count_active_items('cargo')


def test_refresh_cannot_silently_hide_a_saved_card(setup_mirror, tmp_path):
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    with sqlite3.connect(mirror) as c:
        c.execute("DELETE FROM external_freight_item_body_types")
        c.execute("DELETE FROM external_freight_items")
    manifest = tmp_path/'manifest.json'
    value = json.loads(manifest.read_text())
    value.update(bytes=mirror.stat().st_size, mtime_ns=mirror.stat().st_mtime_ns,
                 sha256=hashlib.sha256(mirror.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(value))
    assert dal.count_active_items('cargo') == 0
    saved = dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True)['items']
    assert len(saved) == 1 and saved[0]['id'] == 'test-feed-1' and saved[0]['saved'] is True
    assert saved[0]['original_text'] == 'Тест'
    assert dal.list_items(kind='cargo', owner_id='other-owner', saved_only=True)['items'] == []
    assert dal.set_bookmark('other-owner','test-feed-1','cargo',False) is None
    assert dal.set_bookmark('old-owner','test-feed-1','vehicle',False) is None
    assert dal.set_bookmark('old-owner','test-feed-1','cargo',False)['saved'] is False
    with sqlite3.connect(state) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 0


def test_changed_snapshot_fails_closed_until_new_manifest(setup_mirror):
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    with sqlite3.connect(mirror) as c:
        c.execute("UPDATE external_freight_items SET status='closed' WHERE id='test-feed-1'")
    with pytest.raises(RuntimeError, match='stale_or_invalid'):
        dal.count_active_items('cargo')


def test_legacy_bookmark_remains_openable_only_for_its_owner(setup_mirror, tmp_path):
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    with sqlite3.connect(mirror) as c:
        c.execute('DELETE FROM external_freight_item_body_types')
        c.execute('DELETE FROM external_freight_items')
    manifest = tmp_path / 'manifest.json'
    value = json.loads(manifest.read_text())
    value.update(bytes=mirror.stat().st_size, mtime_ns=mirror.stat().st_mtime_ns,
                 sha256=hashlib.sha256(mirror.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(value))
    assert dal.count_active_items('cargo') == 0
    item = dal.get_item('test-feed-1', owner_id='old-owner')
    assert item and item['id'] == 'test-feed-1'
    assert dal.get_item('test-feed-1', owner_id='other-owner') is None
    assert dal.get_item('test-feed-1') is None


def test_hidden_mirror_placeholder_opens_original_only_in_owners_saved_list(setup_mirror, tmp_path):
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    with sqlite3.connect(mirror) as c:
        c.execute("UPDATE external_freight_items SET status='hidden' WHERE id='test-feed-1'")
    manifest = tmp_path / 'manifest.json'
    value = json.loads(manifest.read_text())
    value.update(bytes=mirror.stat().st_size, mtime_ns=mirror.stat().st_mtime_ns,
                 sha256=hashlib.sha256(mirror.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(value))
    saved = dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True)['items']
    assert saved[0]['original_text'] == 'Тест' and saved[0]['saved'] is True
    assert dal.list_items(kind='cargo', owner_id='other-owner', saved_only=True)['items'] == []
    assert dal.count_active_items('cargo') == 0


def test_stale_feed_does_not_stop_backend_startup(setup_mirror, tmp_path):
    manifest = tmp_path/'manifest.json'
    metadata = json.loads(manifest.read_text())
    metadata['source_snapshot_at'] = '2020-01-01T00:00:00+00:00'
    manifest.write_text(json.dumps(metadata))
    dal.init_schema(tolerate_unavailable_test_mirror=True)
    with pytest.raises(RuntimeError, match='stale_or_invalid'):
        dal.count_active_items('cargo')


def test_stale_feed_api_returns_503_instead_of_zero(monkeypatch, setup_mirror, tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api import external_freight
    monkeypatch.setenv('EXTERNAL_FREIGHT_FEED_ENABLED', 'true')
    app = FastAPI()
    app.include_router(external_freight.router, prefix='/api/v1/external-freight')
    for route in external_freight.router.routes:
        for dependency in getattr(getattr(route, 'dependant', None), 'dependencies', []):
            if getattr(dependency.call, '__name__', '') == 'dependency':
                app.dependency_overrides[dependency.call] = lambda: {'id':'test-driver','role':'driver'}
    metadata_path = tmp_path/'manifest.json'
    metadata = json.loads(metadata_path.read_text())
    metadata['source_snapshot_at'] = '2020-01-01T00:00:00+00:00'
    metadata_path.write_text(json.dumps(metadata))
    response = TestClient(app).get('/api/v1/external-freight/count')
    assert response.status_code == 503
    assert response.json()['detail']['error'] == 'test_mirror_unavailable'


def test_bookmark_during_rotation_cannot_use_old_snapshot(monkeypatch, setup_mirror, tmp_path):
    import threading
    import uuid
    from concurrent.futures import ThreadPoolExecutor
    from scripts.release import rotate_feed_mirror
    legacy, mirror, state = setup_mirror
    releases = tmp_path/'feed-releases'
    releases.mkdir()
    initial = releases/'initial'
    initial.mkdir()
    moved = initial/'feed.sqlite3'
    mirror.rename(moved)
    old_manifest = tmp_path/'manifest.json'
    metadata = json.loads(old_manifest.read_text())
    metadata['mirror_name'] = moved.name
    (initial/'manifest.json').write_text(json.dumps(metadata))
    (tmp_path/'feed-current').symlink_to(initial, target_is_directory=True)
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MIRROR', str(tmp_path/'feed-current'/'feed.sqlite3'))
    monkeypatch.setenv('EXTERNAL_FREIGHT_TEST_MANIFEST', str(tmp_path/'feed-current'/'manifest.json'))
    dal.init_schema()
    outside_source = tmp_path.parent/('source-'+uuid.uuid4().hex+'.sqlite')
    with sqlite3.connect(legacy.as_uri()+'?mode=ro', uri=True) as src, sqlite3.connect(outside_source) as dst:
        src.backup(dst)
    staged = rotate_feed_mirror.stage(outside_source, tmp_path, reserve_bytes=0)
    captured = threading.Event()
    resume = threading.Event()
    original = dal.mirror_revision
    def delayed_revision():
        value = original()
        if threading.current_thread().name.startswith('bookmark-race') and not captured.is_set():
            captured.set()
            assert resume.wait(10)
        return value
    monkeypatch.setattr(dal, 'mirror_revision', delayed_revision)
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix='bookmark-race') as pool:
        future = pool.submit(dal.set_bookmark, 'new-owner', 'test-feed-1', 'cargo', True)
        assert captured.wait(10)
        rotate_feed_mirror.activate(tmp_path, staged['release'], state)
        resume.set()
        with pytest.raises(RuntimeError, match='updated_retry'):
            future.result(timeout=10)
    with sqlite3.connect(state) as c:
        assert c.execute("SELECT COUNT(*) FROM external_freight_bookmarks WHERE owner_id='new-owner'").fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM external_freight_bookmarks WHERE owner_id='old-owner'").fetchone()[0] == 1


def test_missing_saved_cards_paginate_without_leaking_between_owners(setup_mirror):
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    with sqlite3.connect(state) as c:
        c.executemany('INSERT INTO external_freight_bookmarks(owner_id,item_id,saved_at,kind) VALUES(?,?,?,?)',
                      [('old-owner', f'missing-{i:02d}', '2026-01-01', 'cargo') for i in range(35)])
        c.execute("INSERT INTO external_freight_bookmarks VALUES('other-owner','private-id','2026-01-01','cargo')")
        c.execute("INSERT INTO external_freight_bookmarks VALUES('old-owner','truck-id','2026-01-01','vehicle')")
    cursor = None
    items = []
    first_next = None
    for _ in range(10):
        page = dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True, limit=10, cursor=cursor)
        items.extend(page['items'])
        cursor = page['next_cursor']
        if first_next is None:
            first_next = cursor
        if not cursor:
            break
    assert len(items) == 36 and len({item['id'] for item in items}) == 36
    assert sum(item['status'] == 'unavailable' for item in items) == 35
    assert all(item['id'] not in {'private-id','truck-id'} for item in items)
    with pytest.raises(ValueError, match='invalid_cursor'):
        dal.list_items(kind='cargo', owner_id='other-owner', saved_only=True, limit=10, cursor=first_next)
    assert dal.list_items(kind='vehicle', owner_id='old-owner', saved_only=True)['items'] == [
        {'id':'truck-id','kind':'vehicle','status':'unavailable','saved':True}]
    # Неизвестный маршрут нельзя подставить под конкретный фильтр.
    assert dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True, origin='несуществующий')['items'] == []


def test_changed_kind_cannot_mix_role_bookmarks(setup_mirror, tmp_path):
    legacy, mirror, state = setup_mirror
    dal.init_schema()
    with sqlite3.connect(mirror) as c:
        c.execute("UPDATE external_freight_items SET kind='vehicle' WHERE id='test-feed-1'")
    manifest = tmp_path/'manifest.json'
    value = json.loads(manifest.read_text())
    value.update(bytes=mirror.stat().st_size, mtime_ns=mirror.stat().st_mtime_ns,
                 sha256=hashlib.sha256(mirror.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(value))
    saved = dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True)['items']
    assert len(saved) == 1 and saved[0]['id'] == 'test-feed-1'
    assert saved[0]['kind'] == 'cargo' and saved[0]['saved'] is True
    assert dal.get_item('test-feed-1', owner_id='old-owner', expected_kind='cargo')['kind'] == 'cargo'
    assert dal.get_item('test-feed-1', owner_id='other-owner', expected_kind='cargo') is None
    assert dal.list_items(kind='vehicle', owner_id='old-owner')['items'][0]['saved'] is False
    assert dal.list_items(kind='vehicle', owner_id='old-owner', saved_only=True)['items'] == []
    assert dal.set_bookmark('old-owner','test-feed-1','vehicle',False) is None
    assert dal.set_bookmark('old-owner','test-feed-1','cargo',False)['saved'] is False


def test_legacy_saved_card_absent_from_new_snapshot_stays_visible(setup_mirror, tmp_path):
    legacy, mirror, state = setup_mirror
    with sqlite3.connect(mirror) as c:
        c.execute('DELETE FROM external_freight_item_body_types')
        c.execute('DELETE FROM external_freight_items')
    manifest = tmp_path/'manifest.json'
    value = json.loads(manifest.read_text())
    value.update(bytes=mirror.stat().st_size, mtime_ns=mirror.stat().st_mtime_ns,
                 sha256=hashlib.sha256(mirror.read_bytes()).hexdigest())
    manifest.write_text(json.dumps(value))
    dal.init_schema()
    saved = dal.list_items(kind='cargo', owner_id='old-owner', saved_only=True)['items']
    assert len(saved) == 1 and saved[0]['id'] == 'test-feed-1'
    assert saved[0]['kind'] == 'cargo' and saved[0]['saved'] is True
    assert dal.count_active_items('cargo') == 0
    with sqlite3.connect(legacy) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 1
        assert c.execute('SELECT count(*) FROM external_freight_items').fetchone()[0] == 1
