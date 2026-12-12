import io
import json
import sqlite3
from urllib.error import URLError

import pytest
from fastapi import HTTPException

from services import test_public_market as market


@pytest.mark.parametrize('kind', ['cargos', 'trips'])
def test_public_lists_preserve_ids_and_never_forward_test_auth(monkeypatch, kind):
    captured = {}
    payload = {kind: [{'id': 'original-id', 'from_city': 'A', 'owner_phone': 'secret',
                       'original_published_at': '2026-12-10T18:30:00+00:00',
                       'photos': ['/storage/photo'] }],
               'total': 1, 'has_more': False, 'next_offset': None, 'page_count': 1,
               'data_source_id': 'production-public-market-v1', 'api_commit_sha': 'a' * 40}
    monkeypatch.setenv('URTRUCK_TEST_READONLY_TOKEN', 'server-readonly-secret')

    class Opener:
        def open(self, request, timeout):
            captured.update(url=request.full_url, headers=dict(request.header_items()), timeout=timeout)
            return io.BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    result = market.fetch_list(kind, {'status': 'active', 'limit': 30, 'offset': 60,
                                      'from_city': 'A', 'authorization': 'Bearer test-secret'})
    assert result[kind][0]['id'] == 'original-id'
    assert result[kind][0]['original_published_at'] == '2026-12-10T18:30:00+00:00'
    assert 'owner_phone' not in result[kind][0]
    assert 'authorization' not in captured['url'].lower()
    assert 'test-secret' not in captured['url']
    assert captured['headers'].get('Authorization') == 'Bearer server-readonly-secret'
    assert 'test-secret' not in str(captured['headers'])
    assert '/api/v1/test-readonly/market/' in captured['url']
    assert 'offset=60' in captured['url'] and 'from_city=A' in captured['url']
    if kind == 'cargos':
        assert result[kind][0]['photos'] == ['https://urtruck.kz/storage/photo']


def test_public_bridge_requests_at_most_the_readonly_page_limit(monkeypatch):
    def source(path, query):
        assert path == '/market/cargos'
        assert query == {'limit': 100, 'offset': 100}
        return {'cargos': [], 'total': 264, 'next_offset': 200,
                'has_more': True, 'data_source_id': 'production-public-market-v1'}

    monkeypatch.setattr(market, '_source_get', source)
    page = market.fetch_list('cargos', {'limit': 200, 'offset': 100})
    assert page['matching_total'] == 264
    assert page['next_offset'] == 200


def test_failure_never_returns_legacy_data_and_bookmarks_are_local(monkeypatch):
    class Opener:
        def open(self, request, timeout):
            raise URLError('offline')
    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    monkeypatch.setenv('URTRUCK_TEST_READONLY_TOKEN', 'server-readonly-secret')
    with pytest.raises(HTTPException) as error:
        market.fetch_list('cargos', {'status': 'active'})
    assert error.value.status_code == 503

    monkeypatch.setattr(market, '_market_favorites', lambda kind, authorization: [
        {'id': 'saved-1', 'from_city': 'Обновлённый город', 'to_city': 'Астана', 'status': 'active', 'saved': True,
         'photos': ['https://urtruck.kz/new.jpg']}
    ])
    monkeypatch.setattr(market, 'fetch_detail', lambda kind, item_id: {
        'id': item_id, 'from_city': 'Обновлённый город', 'status': 'active', 'photos': ['https://urtruck.kz/new.jpg']
    })
    result = market.fetch_list('cargos', {'status': 'active', 'saved_only': True,
                                          'authorization': 'Bearer qa-session', 'limit': 20})
    assert result['total'] == 1
    assert result['cargos'][0]['id'] == 'saved-1'
    assert result['cargos'][0]['from_city'] == 'Обновлённый город'
    assert result['cargos'][0]['photos'] == ['https://urtruck.kz/new.jpg']
    assert result['cargos'][0]['saved'] is True


def test_external_public_list_preserves_source_total_and_original_ids(monkeypatch):
    monkeypatch.setenv('URTRUCK_TEST_READONLY_TOKEN', 'server-readonly-secret')
    payload = {'data_source_id': 'production-public-market-v1', 'kind': 'cargo', 'total': 1234,
               'items': [{'id': 'production-id', 'kind': 'cargo', 'origin': 'Алматы'}],
               'next_cursor': 'next-page', 'has_more': True}

    class Opener:
        def open(self, request, timeout):
            return io.BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    result = market.fetch_external_list('cargo', {'limit': 30})
    assert result['total'] == 1234
    assert result['items'][0]['id'] == 'production-id'
    assert result['next_cursor'] == 'next-page'


def test_external_page_allows_bounded_multilingual_original_text(monkeypatch):
    monkeypatch.setenv('URTRUCK_TEST_READONLY_TOKEN', 'server-readonly-secret')
    items = [{'id': str(i), 'kind': 'cargo', 'original_text': '货' * 20000} for i in range(40)]
    payload = json.dumps({'data_source_id': 'production-public-market-v1', 'kind': 'cargo',
                          'total': len(items), 'items': items}, ensure_ascii=False).encode()
    assert 2_000_000 < len(payload) < 12_000_000

    class Opener:
        def open(self, request, timeout):
            return io.BytesIO(payload)

    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    result = market.fetch_external_list('cargo', {'limit': 40})
    assert len(result['items']) == 40
    assert result['items'][0]['original_text'] == '货' * 20000


def test_external_page_rejects_payload_above_bounded_limit(monkeypatch):
    monkeypatch.setenv('URTRUCK_TEST_READONLY_TOKEN', 'server-readonly-secret')

    class Opener:
        def open(self, request, timeout):
            return io.BytesIO(b'x' * 12_000_001)

    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    with pytest.raises(HTTPException) as error:
        market.fetch_external_list('cargo', {'limit': 30})
    assert error.value.status_code == 503
@pytest.mark.parametrize('kind,role', [('cargo', 'driver'), ('vehicle', 'client')])
def test_external_public_unfiltered_pages_use_count_from_same_source(monkeypatch, kind, role):
    calls = []

    def source(path, params=None, role=None):
        calls.append((path, role))
        common = {'data_source_id': 'production-public-market-v1', 'kind': kind}
        if path.endswith('/count'):
            return {**common, 'count': 64}
        return {**common, 'items': [{'id': 'original', 'kind': kind}], 'next_cursor': 'next-page'}

    monkeypatch.setattr(market, '_source_get', source)
    result = market.fetch_external_list(kind, {'limit': 30, 'cursor': 'first-page', 'sort': 'newest'})
    assert calls == [('/external-freight', role), ('/external-freight/count', role)]
    assert result['total'] == 64
    assert result['items'][0]['id'] == 'original'
    assert result['next_cursor'] == 'next-page'


def test_external_public_missing_total_does_not_hide_cards_or_guess_filtered_count(monkeypatch):
    calls = []

    def source(path, params=None, role=None):
        calls.append(path)
        if path.endswith('/count'):
            raise URLError('offline')
        return {'data_source_id': 'production-public-market-v1', 'kind': 'cargo',
                'items': [{'id': 'original', 'kind': 'cargo'}]}

    monkeypatch.setattr(market, '_source_get', source)
    for filters in ({'origin': 'Алматы'}, {}):
        result = market.fetch_external_list('cargo', filters)
        assert 'total' not in result
        assert result['items'][0]['id'] == 'original'
    assert calls == ['/external-freight', '/external-freight', '/external-freight/count']


def test_saved_market_cards_are_refetched_by_original_id(monkeypatch):
    from contextlib import contextmanager

    class Row(dict):
        pass

    class Connection:
        def execute(self, *_args):
            class Result:
                def fetchall(self):
                    return [Row(item_id='original-id', created_at='2026-12-10T00:00:00Z')]
            return Result()

    @contextmanager
    def connection():
        yield Connection()

    from database import db
    monkeypatch.setattr(db, 'get_conn', connection)
    monkeypatch.setattr(market, '_local_user_id', lambda _authorization: 'test-user')
    observed = []
    monkeypatch.setattr(market, 'fetch_detail', lambda kind, item_id: (
        observed.append((kind, item_id)) or {'id': item_id, 'from_city': 'Свежий маршрут', 'status': 'active'}
    ))
    cards = market._market_favorites('cargos', 'Bearer test-token')
    assert observed == [('cargos', 'original-id')]
    assert cards == [{'id': 'original-id', 'from_city': 'Свежий маршрут', 'status': 'active',
                      'saved': True, '_saved_at': '2026-12-10T00:00:00Z'}]


def test_test_mode_is_forbidden_in_production(monkeypatch):
    monkeypatch.setenv('URTRUCK_TEST_PUBLIC_MARKET', 'true')
    monkeypatch.setattr(market.config, 'URTRUCK_ENV', 'production')
    with pytest.raises(RuntimeError, match='forbidden_environment'):
        market.enabled()


@pytest.mark.parametrize('kind,handler', [('cargos', 'list_cargos'), ('trips', 'list_trips')])
def test_enabled_routes_never_read_local_market(monkeypatch, kind, handler):
    from api import marketplace
    monkeypatch.setenv('URTRUCK_TEST_PUBLIC_MARKET', 'true')
    monkeypatch.setattr(market.config, 'URTRUCK_ENV', 'qa')
    monkeypatch.setattr(marketplace, 'get_conn', lambda: pytest.fail('legacy database accessed'))
    monkeypatch.setattr(market, 'fetch_list', lambda name, params: {name: [{'id': 'public'}]})
    assert getattr(marketplace, handler)()[kind][0]['id'] == 'public'


@pytest.mark.parametrize('handler', ['list_cargos', 'list_trips'])
def test_source_failure_does_not_fall_back_to_local_market(monkeypatch, handler):
    from api import marketplace
    monkeypatch.setenv('URTRUCK_TEST_PUBLIC_MARKET', 'true')
    monkeypatch.setattr(market.config, 'URTRUCK_ENV', 'qa')
    monkeypatch.setattr(marketplace, 'get_conn', lambda: pytest.fail('legacy database accessed'))
    def unavailable(*args):
        raise HTTPException(status_code=503, detail='source unavailable')
    monkeypatch.setattr(market, 'fetch_list', unavailable)
    with pytest.raises(HTTPException) as error:
        getattr(marketplace, handler)()
    assert error.value.status_code == 503


@pytest.mark.parametrize('kind', ['cargos', 'trips'])
def test_detail_does_not_forward_auth_and_drops_private_fields(monkeypatch, kind):
    seen = {}
    monkeypatch.setenv('URTRUCK_TEST_READONLY_TOKEN', 'server-readonly-secret')
    class Opener:
        def open(self, request, timeout):
            seen['headers'] = dict(request.header_items())
            return io.BytesIO(json.dumps({'data_source_id': 'production-public-market-v1',
                                          'item': {'id': 'public-id', 'owner_phone': 'private',
                                                   'driver_phone': 'private', 'from_city': 'A'}}).encode())
    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    result = market.fetch_detail(kind, 'public-id')
    assert result == {'id': 'public-id', 'from_city': 'A'}
    assert seen['headers'].get('Authorization') == 'Bearer server-readonly-secret'
    assert 'test-secret' not in str(seen['headers'])
    with pytest.raises(HTTPException) as error:
        market.fetch_detail(kind, '../private')
    assert error.value.status_code == 404


@pytest.mark.parametrize('table,key,owner', [
    ('cargos', 'cargo_id', 'owner_id'), ('trips', 'trip_id', 'driver_id')])
def test_local_detail_is_limited_to_owner_deal_or_bidder(table, key, owner):
    from api.marketplace import _test_local_detail_allowed
    db = sqlite3.connect(':memory:')
    db.execute('CREATE TABLE deals(cargo_id TEXT, trip_id TEXT, shipper_id TEXT, driver_id TEXT, status TEXT)')
    db.execute('CREATE TABLE bids(cargo_id TEXT, trip_id TEXT, bidder_id TEXT)')
    row = {owner: 'owner'}
    assert _test_local_detail_allowed(db, table, 'id', row, {'id': 'owner'})
    assert not _test_local_detail_allowed(db, table, 'id', row, {'id': 'stranger'})
    db.execute(f'INSERT INTO deals({key},shipper_id,driver_id,status) VALUES(?,?,?,?)',
               ('id', 'participant', 'other', 'accepted'))
    assert _test_local_detail_allowed(db, table, 'id', row, {'id': 'participant'})
    assert not _test_local_detail_allowed(db, table, 'id', row, {'id': 'stranger'})
    db.execute(f'INSERT INTO bids({key},bidder_id) VALUES(?,?)', ('id', 'bidder'))
    assert _test_local_detail_allowed(db, table, 'id', row, {'id': 'bidder'})


@pytest.mark.parametrize('table,handler,owner', [
    ('cargos', 'get_cargo', 'owner_id'), ('trips', 'get_trip', 'driver_id')])
def test_unrelated_user_cannot_receive_colliding_legacy_detail(monkeypatch, table, handler, owner):
    from contextlib import contextmanager
    from api import marketplace
    db = sqlite3.connect(':memory:')
    db.row_factory = sqlite3.Row
    db.execute(f'CREATE TABLE {table}(id TEXT,{owner} TEXT)')
    db.execute(f'INSERT INTO {table} VALUES(?,?)', ('same-id', 'other-user'))
    db.execute('CREATE TABLE deals(cargo_id TEXT,trip_id TEXT,shipper_id TEXT,driver_id TEXT,status TEXT)')
    db.execute('CREATE TABLE bids(cargo_id TEXT,trip_id TEXT,bidder_id TEXT)')
    @contextmanager
    def connection():
        yield db
    monkeypatch.setenv('URTRUCK_TEST_PUBLIC_MARKET', 'true')
    monkeypatch.setattr(market.config, 'URTRUCK_ENV', 'qa')
    monkeypatch.setattr(marketplace, 'get_conn', connection)
    monkeypatch.setattr(marketplace, '_maybe_user', lambda authorization: {'id': 'stranger'})
    monkeypatch.setattr(market, 'fetch_detail', lambda kind, item_id: {'id': item_id, 'source': 'public'})
    assert getattr(marketplace, handler)('same-id', authorization='Bearer test')['source'] == 'public'


def test_legacy_bookmark_migration_scans_bookmarks_before_large_feed():
    connection = sqlite3.connect(':memory:')
    connection.executescript('''
        CREATE TABLE external_freight_items(id TEXT PRIMARY KEY, kind TEXT NOT NULL, destination_folded TEXT);
        CREATE INDEX ix_external_freight_destination_route ON external_freight_items(kind,destination_folded);
        CREATE TABLE external_freight_bookmarks(owner_id TEXT, item_id TEXT, PRIMARY KEY(owner_id,item_id));
        CREATE INDEX ix_external_freight_bookmark_item ON external_freight_bookmarks(item_id);
        INSERT INTO external_freight_items VALUES('saved', 'cargo', 'A');
        INSERT INTO external_freight_items VALUES('other', 'vehicle', 'B');
        INSERT INTO external_freight_bookmarks VALUES('owner', 'saved');
    ''')
    statements = []
    connection.set_trace_callback(statements.append)
    assert market._legacy_bookmark_rows(connection) == [('owner', 'saved', 'cargo')]
    query = next(sql for sql in statements if sql.lstrip().upper().startswith('SELECT'))
    plan = [row[3] for row in connection.execute('EXPLAIN QUERY PLAN ' + query)]
    assert 'SCAN b' in plan[0], plan
    assert any('SEARCH i' in step and 'id=?' in step for step in plan), plan
