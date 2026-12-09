import io
import json
from urllib.error import URLError

import pytest
from fastapi import HTTPException

from services import test_public_market as market


@pytest.mark.parametrize('kind', ['cargos', 'trips'])
def test_public_lists_preserve_ids_and_never_forward_test_auth(monkeypatch, kind):
    captured = {}
    payload = {kind: [{'id': 'original-id', 'from_city': 'A', 'owner_phone': 'secret',
                       'photos': ['/storage/photo'] }],
               'total': 1, 'has_more': False, 'next_offset': None, 'page_count': 1}

    class Opener:
        def open(self, request, timeout):
            captured.update(url=request.full_url, headers=dict(request.header_items()), timeout=timeout)
            return io.BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    result = market.fetch_list(kind, {'status': 'active', 'limit': 30, 'offset': 60,
                                      'from_city': 'A', 'authorization': 'Bearer test-secret'})
    assert result[kind][0]['id'] == 'original-id'
    assert 'owner_phone' not in result[kind][0]
    assert 'authorization' not in captured['url'].lower()
    assert 'test-secret' not in captured['url']
    assert all('authorization' not in key.lower() for key in captured['headers'])
    assert 'offset=60' in captured['url'] and 'from_city=A' in captured['url']
    if kind == 'cargos':
        assert result[kind][0]['photos'] == ['https://urtruck.kz/storage/photo']


def test_failure_and_saved_mode_never_return_legacy_data(monkeypatch):
    class Opener:
        def open(self, request, timeout):
            raise URLError('offline')
    monkeypatch.setattr(market, 'build_opener', lambda *args: Opener())
    for params in ({'status': 'active'}, {'status': 'active', 'saved_only': True}):
        with pytest.raises(HTTPException) as error:
            market.fetch_list('cargos', params)
        assert error.value.status_code == 503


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
