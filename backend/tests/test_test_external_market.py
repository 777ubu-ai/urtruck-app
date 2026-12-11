import json
import sqlite3
from contextlib import contextmanager
from fastapi import HTTPException
import pytest

from api import external_freight
from services import test_public_market as market


def _enable_test(monkeypatch):
    monkeypatch.setenv('URTRUCK_TEST_PUBLIC_MARKET', 'true')
    monkeypatch.setenv('EXTERNAL_FREIGHT_FEED_ENABLED', 'true')
    monkeypatch.setattr(market.config, 'URTRUCK_ENV', 'qa')


def test_external_counter_reads_production_count_and_excludes_carrier_catalog(monkeypatch):
    _enable_test(monkeypatch)
    monkeypatch.setattr(external_freight.dal, 'count_active_items', lambda _kind: (_ for _ in ()).throw(AssertionError('legacy feed used')))
    monkeypatch.setattr(market, 'fetch_external_count', lambda kind, include_carriers=False: {
        'kind': kind, 'count': 63821, 'offer_count': 63821, 'data_source_id': 'production-public-market-v1',
        'api_commit_sha': 'a' * 40, 'served_at': '2026-12-10T00:00:00+00:00',
    })
    result = external_freight.count_external_feed(include_carriers=True,
                                                   user={'id': 'qa-driver', 'active_role': 'driver'})
    assert result['kind'] == 'cargo'
    assert result['count'] == result['offer_count'] == 63821
    assert result['carrier_count'] == 0
    assert result['data_source_id'] == 'production-public-market-v1'


def test_external_list_uses_role_source_and_keeps_test_saved_filter_local(monkeypatch):
    _enable_test(monkeypatch)
    captured = {}

    def fetch(kind, params, owner_id):
        captured.update(kind=kind, params=params, owner_id=owner_id)
        return {'kind': kind, 'items': [], 'total': 0, 'has_more': False, 'next_cursor': None}

    monkeypatch.setattr(market, 'fetch_external_list', fetch)
    result = external_freight.list_external_feed(origin='Алматы', destination=None,
        origin_country=None, destination_country=None, body_type=None, body_query=None,
        published_from=None, published_to=None, currency=None, min_price=None, max_price=None,
        sort='newest', limit=30, cursor=None, saved_only=True, include_carriers=True,
        user={'id': 'qa-client', 'active_role': 'client'})
    assert captured['kind'] == 'vehicle'
    assert captured['owner_id'] == 'qa-client'
    assert captured['params']['origin'] == 'Алматы'
    assert result['kind'] == 'vehicle'


def test_external_bookmark_persists_original_id_in_test_favorites(monkeypatch):
    connection = sqlite3.connect(':memory:')
    connection.row_factory = sqlite3.Row
    connection.execute('CREATE TABLE favorites(user_id TEXT,item_type TEXT,item_id TEXT,item_data TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id,item_type,item_id))')

    @contextmanager
    def get_conn():
        yield connection

    import database.db
    monkeypatch.setattr(database.db, 'get_conn', get_conn)
    monkeypatch.setattr(market, '_migrate_legacy_external_bookmarks', lambda: None)
    monkeypatch.setattr(market, 'fetch_external_detail', lambda kind, item_id: {
        'id': item_id, 'kind': kind, 'status': 'active', 'origin': 'Алматы', 'destination': 'Астана',
    })

    saved = market.set_external_bookmark('qa-user', 'production-original-id', 'cargo', True)
    listed = market._external_favorites('qa-user', 'cargo')
    assert saved['saved'] is True
    assert listed[0]['id'] == 'production-original-id'
    assert listed[0]['kind'] == 'cargo'
    assert market.external_bookmark_saved('qa-user', 'production-original-id', 'cargo') is True
    market.set_external_bookmark('qa-user', 'production-original-id', 'cargo', False)
    assert market.external_bookmark_saved('qa-user', 'production-original-id', 'cargo') is False
    connection.close()


def test_carrier_page_remains_separate_from_vehicle_offers(monkeypatch):
    _enable_test(monkeypatch)
    monkeypatch.setattr(market, '_migrate_legacy_external_bookmarks', lambda: None)
    captured = {}
    def source(path, query, role):
        captured.update(path=path, query=query, role=role)
        return {'data_source_id': 'production-public-market-v1', 'kind': 'vehicle', 'total': 4,
                'items': [{'id': 'v1', 'kind': 'vehicle'}, {'id': 'carrier_1', 'kind': 'carrier_contact', 'phones': ['+77000000000']}]}
    monkeypatch.setattr(market, '_source_get', source)
    result = market.fetch_external_list('vehicle', {'include_carriers': True}, owner_id=None)
    assert captured['role'] == 'client'
    assert captured['query']['include_carriers'] is True
    assert result['items'][1]['kind'] == 'carrier_contact'
    assert 'saved' not in result['items'][1]
    assert result['total'] == 4


def test_external_loading_filter_requires_source_confirmation(monkeypatch):
    _enable_test(monkeypatch)
    monkeypatch.setattr(market, '_migrate_legacy_external_bookmarks', lambda: None)
    payload = {'data_source_id': 'production-public-market-v1', 'kind': 'cargo', 'total': 1,
               'items': [{'kind': 'cargo', 'id': 'first', 'loading_date': '16.12.2026'}]}

    def source(path, query, role):
        assert path == '/external-freight'
        assert role == 'driver'
        assert query['loading_from'] == '2026-12-16'
        return payload

    monkeypatch.setattr(market, '_source_get', source)
    filters = {'loading_from': '2026-12-16'}
    with pytest.raises(HTTPException) as missing:
        market.fetch_external_list('cargo', filters)
    assert missing.value.status_code == 503

    payload['loading_range'] = {'from': '2026-12-16', 'to': None}
    result = market.fetch_external_list('cargo', filters)
    assert result['loading_range'] == payload['loading_range']
    assert result['total'] == 1


def test_legacy_source_keeps_cargo_and_appends_only_test_catalog_to_vehicles(monkeypatch):
    from io import BytesIO
    from urllib.error import HTTPError
    from services import carrier_directory

    monkeypatch.setattr(market, '_migrate_legacy_external_bookmarks', lambda: None)
    meta = {'data_source_id': 'production-public-market-v1', 'api_commit_sha': 'a' * 40}
    carrier = {'id': 'carrier_fixture', 'kind': 'carrier_contact', 'phones': ['+77000000000']}

    def source(path, query, role):
        kind = 'cargo' if role == 'driver' else 'vehicle'
        if path.endswith('/count'):
            return {**meta, 'kind': kind, 'count': 1, 'offer_count': 1, 'carrier_count': 0}
        if query.get('include_carriers'):
            assert role == 'client'
            raise HTTPError('https://urtruck.kz', 422, 'Unprocessable Entity', {},
                            BytesIO(b'{"detail":"readonly_public_list_only"}'))
        return {**meta, 'kind': kind, 'items': [{'id': kind + '_fixture', 'kind': kind}],
                'total': 1, 'has_more': False, 'next_cursor': None}

    monkeypatch.setattr(market, '_source_get', source)
    monkeypatch.setattr(carrier_directory, 'list_contacts', lambda **kwargs: {
        'total': 1, 'items': [carrier], 'next_cursor': None,
    })
    cargo = market.fetch_external_list('cargo', {'include_carriers': True, 'limit': 1})
    assert cargo['total'] == 1 and [item['kind'] for item in cargo['items']] == ['cargo']
    vehicles = market.fetch_external_list('vehicle', {'include_carriers': True, 'limit': 1})
    assert vehicles['total'] == 2 and vehicles['next_cursor'] == 'carrier:0' and vehicles['has_more']
    catalog = market.fetch_external_list('vehicle', {'include_carriers': True, 'limit': 1, 'cursor': vehicles['next_cursor']})
    assert catalog['total'] == 2 and catalog['items'] == [carrier] and not catalog['has_more']
    filtered = market.fetch_external_list('vehicle', {'include_carriers': True, 'origin': 'Алматы'})
    assert filtered['total'] == 1 and [item['kind'] for item in filtered['items']] == ['vehicle']
