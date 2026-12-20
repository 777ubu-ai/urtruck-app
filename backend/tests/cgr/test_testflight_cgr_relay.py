"""The isolated TEST socket cannot weaken production TLS or reach another host."""
import asyncio
import pytest
from cgr import client as module

SOCKET = '/run/urtruck-test-cgr-20261220/cgr.sock'

@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv('ENV', 'test')
    monkeypatch.setenv('URTRUCK_ENV', 'test')
    monkeypatch.setenv('CGR_TEST_UNIX_SOCKET', SOCKET)
    monkeypatch.setattr(module.cgr_settings, 'base_url', 'https://cgr.qoldau.kz')
    calls = {}
    marker = object()
    def transport(**kwargs):
        calls['transport'] = kwargs
        return marker
    def client(**kwargs):
        calls['client'] = kwargs
        return object()
    monkeypatch.setattr(module.httpx, 'AsyncHTTPTransport', transport)
    monkeypatch.setattr(module.httpx, 'AsyncClient', client)
    return calls, marker

def test_testflight_socket_keeps_tls_validation_and_exact_official_host(configured):
    calls, marker = configured
    asyncio.run(module.CGRClient()._ensure())
    assert calls['transport'] == {'uds': SOCKET, 'verify': True}
    assert calls['client']['transport'] is marker
    assert calls['client']['base_url'] == 'https://cgr.qoldau.kz'
    assert calls['client']['trust_env'] is False

@pytest.mark.parametrize('key,value', [('ENV','production'), ('URTRUCK_ENV','production'), ('CGR_TEST_UNIX_SOCKET','/tmp/anything.sock')])
def test_relay_is_rejected_outside_exact_isolated_config(configured, monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with pytest.raises(ValueError, match='Invalid isolated TEST CGR relay'):
        asyncio.run(module.CGRClient()._ensure())
    assert configured[0] == {}

def test_relay_cannot_target_another_origin(configured, monkeypatch):
    monkeypatch.setattr(module.cgr_settings, 'base_url', 'https://other.example')
    with pytest.raises(ValueError, match='Invalid isolated TEST CGR relay'):
        asyncio.run(module.CGRClient()._ensure())
    assert configured[0] == {}

def test_normal_client_unchanged_when_relay_not_set(configured, monkeypatch):
    monkeypatch.delenv('CGR_TEST_UNIX_SOCKET')
    monkeypatch.setenv('ENV', 'production')
    monkeypatch.setenv('URTRUCK_ENV', 'production')
    calls, _ = configured
    asyncio.run(module.CGRClient()._ensure())
    assert 'transport' not in calls and 'transport' not in calls['client']
    assert 'trust_env' not in calls['client']
