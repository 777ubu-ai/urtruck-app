import hashlib

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import test_readonly
from services import test_readonly_auth


def _client(monkeypatch):
    token = "t" * 64
    monkeypatch.setenv("URTRUCK_TEST_READONLY_TOKEN_SHA256", hashlib.sha256(token.encode()).hexdigest())
    monkeypatch.setattr(test_readonly_auth.config, "URTRUCK_ENV", "production")
    test_readonly_auth.reset_rate_limit_for_tests()
    app = FastAPI()
    app.include_router(test_readonly.router, prefix="/api/v1/test-readonly")
    return TestClient(app), token


def test_only_explicit_get_routes_accept_readonly_identity(monkeypatch):
    client, token = _client(monkeypatch)
    assert client.get("/api/v1/test-readonly/external-freight/count").status_code == 401
    assert client.get("/api/v1/test-readonly/external-freight/count",
                      headers={"Authorization": "Bearer " + token,
                               "X-UrTruck-Readonly-Role": "admin"}).status_code == 403
    assert client.post("/api/v1/test-readonly/external-freight/count",
                       headers={"Authorization": "Bearer " + token,
                                "X-UrTruck-Readonly-Role": "driver"}).status_code == 405
    assert client.get("/api/v1/test-readonly/external-freight/directory",
                      headers={"Authorization": "Bearer " + token,
                               "X-UrTruck-Readonly-Role": "driver"}).status_code == 403
    assert client.get("/api/v1/market/cargos",
                      headers={"Authorization": "Bearer " + token}).status_code == 404


def test_readonly_market_list_returns_allowlisted_cards(monkeypatch):
    client, token = _client(monkeypatch)
    monkeypatch.setattr("api.marketplace.list_cargos", lambda **kwargs: {
        "cargos": [{"id": "cargo-1", "from_city": "Алматы", "owner_phone": "private",
                    "photos": ["https://urtruck.kz/public.jpg"]}],
        "total": 1, "next_offset": None, "page_count": 1, "has_more": False,
    })
    monkeypatch.setattr(test_readonly, "_count_public_market", lambda kind, filters: 1)
    response = client.get("/api/v1/test-readonly/market/cargos?limit=20&offset=0",
                          headers={"Authorization": "Bearer " + token})
    assert response.status_code == 200
    body = response.json()
    assert body["data_source_id"] == "production-public-market-v1"
    assert body["total"] == 1
    assert response.headers["cache-control"] == "private, no-store"
    assert "Authorization" in response.headers["vary"]
    assert body["cargos"] == [{"id": "cargo-1", "from_city": "Алматы",
                                "photos": ["https://urtruck.kz/public.jpg"]}]
    assert "owner_phone" not in response.text


def test_market_source_uses_filtered_full_count_instead_of_page_length(monkeypatch):
    client, token = _client(monkeypatch)
    monkeypatch.setattr("api.marketplace.list_cargos", lambda **kwargs: {
        "cargos": [{"id": "cargo-1", "from_city": "Алматы"}],
        "total": 1, "next_offset": 50, "page_count": 1, "has_more": True,
    })
    monkeypatch.setattr(test_readonly, "_count_public_market", lambda kind, filters: 262)
    response = client.get("/api/v1/test-readonly/market/cargos?limit=50&offset=0",
                          headers={"Authorization": "Bearer " + token})
    assert response.status_code == 200
    assert response.json()["total"] == 262
    assert response.json()["page_count"] == 1
    assert response.json()["has_more"] is True


def test_external_feed_scope_counts_catalog_only_for_client_when_requested(monkeypatch):
    client, token = _client(monkeypatch)
    monkeypatch.setattr(test_readonly.feed_dal, "count_active_items", lambda kind: 7 if kind == "cargo" else 3)
    import services.carrier_directory as directory
    monkeypatch.setattr(directory, "list_contacts", lambda **kwargs: {"total": 4})

    class _Result:
        def fetchone(self):
            return ("2026-12-10T00:00:00+00:00",)

    class _Connection:
        def __enter__(self):
            return self
        def __exit__(self, *args):
            return False
        def execute(self, *_args):
            return _Result()

    monkeypatch.setattr(test_readonly.feed_dal, "get_conn", lambda: _Connection())
    headers = {"Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "driver"}
    response = client.get("/api/v1/test-readonly/external-freight/count", headers=headers)
    assert response.status_code == 200
    assert response.json()["count"] == 7
    assert response.json()["carrier_count"] == 0
    assert client.get("/api/v1/test-readonly/external-freight/count", headers={
        "Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "client",
    }).json()["count"] == 3
    with_carriers = client.get("/api/v1/test-readonly/external-freight/count?include_carriers=true", headers={
        "Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "client",
    }).json()
    assert (with_carriers["count"], with_carriers["offer_count"], with_carriers["carrier_count"]) == (7, 3, 4)
    assert client.get("/api/v1/test-readonly/external-freight/count?include_carriers=true", headers=headers).json()["carrier_count"] == 0


def test_external_readonly_list_preserves_public_content_but_excludes_unlisted_fields(monkeypatch):
    client, token = _client(monkeypatch)
    monkeypatch.setattr(test_readonly.feed_dal, "list_items", lambda **_kwargs: {
        "items": [{"id": "feed-1", "kind": "cargo", "origin": "Алматы",
                   "contacts": ["+77000000000"], "source_contacts": ["private"],
                   "original_text": "public source text", "secret": "private"}],
        "total": 19, "next_cursor": None, "has_more": False,
    })
    response = client.get("/api/v1/test-readonly/external-freight?limit=1", headers={
        "Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "driver",
    })
    assert response.status_code == 200
    assert response.json()["items"] == [{"id": "feed-1", "kind": "cargo", "origin": "Алматы",
                                        "original_text": "public source text", "contacts": ["+77000000000"]}]
    assert response.json()["total"] == 19
    assert "source_contacts" not in response.text
    assert "secret" not in response.text


def test_external_source_link_only_exposes_valid_public_telegram_reference():
    base = {'id': 'feed-1', 'kind': 'cargo'}
    valid = test_readonly._feed_response({**base, 'origin_source': '@PublicChannel', 'source_message_id': '123'})
    assert valid['origin_source'] == '@PublicChannel'
    assert valid['source_message_id'] == '123'
    for source, message in [('private group', '123'), ('PublicChannel', '1/2'), ('-1004325478296', '123')]:
        result = test_readonly._feed_response({**base, 'origin_source': source, 'source_message_id': message})
        assert 'origin_source' not in result and 'source_message_id' not in result


def test_readonly_external_list_confirms_applied_loading_range(monkeypatch):
    client, token = _client(monkeypatch)
    params = {}

    def list_items(**kwargs):
        params.update(kwargs)
        return {"items": [], "total": 0, "has_more": False}

    monkeypatch.setattr(test_readonly.feed_dal, "list_items", list_items)
    headers = {"Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "driver"}
    url = "/api/v1/test-readonly/external-freight"
    response = client.get(url, params={"loading_from": "2026-12-16"}, headers=headers)
    assert response.status_code == 200
    assert params["loading_from"] == "2026-12-16"
    assert params["published_from"] is None
    assert response.json()["loading_range"] == {"from": "2026-12-16", "to": None}
    assert client.get(url, params={"loading_from": "2026-02-30"}, headers=headers).status_code == 422


def test_vehicle_catalog_count_list_and_access_match_public_rules(monkeypatch):
    client, token = _client(monkeypatch)
    import services.carrier_directory as directory
    carrier = {"id": "carrier_123", "kind": "carrier_contact", "record_type": "carrier",
               "phones": ["+77000000000"], "sources": [], "availability": "unknown", "secret": "private"}
    monkeypatch.setattr(directory, "list_contacts", lambda **kwargs: {
        "items": [carrier], "total": 1, "next_cursor": None, "kind": "carrier_contact"})
    monkeypatch.setattr(test_readonly.feed_dal, "list_items", lambda **kwargs: {
        "items": [{"id": "vehicle_1", "kind": "vehicle", "status": "active"}],
        "total": 1, "next_cursor": None, "has_more": False})
    monkeypatch.setattr(test_readonly.feed_dal, "count_active_items", lambda kind: 1)
    headers = {"Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "client"}
    response = client.get("/api/v1/test-readonly/external-freight?include_carriers=true", headers=headers)
    assert response.status_code == 200
    assert response.json()["total"] == 2
    assert [item["kind"] for item in response.json()["items"]] == ["vehicle", "carrier_contact"]
    assert "secret" not in response.text
    found = client.get("/api/v1/test-readonly/external-freight/directory?query=carrier", headers=headers)
    assert found.status_code == 200
    assert found.json()["items"][0]["availability"] == "unknown"
    assert "secret" not in found.text


def test_carrier_cursor_and_filtered_feed_keep_distinct_totals(monkeypatch):
    client, token = _client(monkeypatch)
    import services.carrier_directory as directory
    monkeypatch.setattr(directory, "list_contacts", lambda **kwargs: {
        "items": [{"id": "carrier_123", "kind": "carrier_contact", "phones": [], "sources": []}],
        "total": 7, "next_cursor": None, "kind": "carrier_contact"})
    monkeypatch.setattr(test_readonly.feed_dal, "count_active_items", lambda kind: 3)
    monkeypatch.setattr(test_readonly.feed_dal, "list_items", lambda **kwargs: {
        "items": [{"id": "vehicle_1", "kind": "vehicle", "status": "active"}],
        "total": 1, "next_cursor": None, "has_more": False})
    headers = {"Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "client"}
    page = client.get("/api/v1/test-readonly/external-freight?include_carriers=true&cursor=carrier:0", headers=headers)
    assert page.status_code == 200
    assert page.json()["total"] == 10
    assert page.json()["items"][0]["kind"] == "carrier_contact"
    filtered = client.get("/api/v1/test-readonly/external-freight?include_carriers=true&origin=Almaty", headers=headers)
    assert filtered.json()["total"] == 1
    assert [item["kind"] for item in filtered.json()["items"]] == ["vehicle"]
    invalid = client.get("/api/v1/test-readonly/external-freight?cursor=carrier:0&origin=Almaty&include_carriers=true", headers=headers)
    assert invalid.status_code == 422


def test_public_source_to_test_bridge_preserves_fields_and_catalog(monkeypatch):
    client, token = _client(monkeypatch)
    from services import test_public_market as bridge
    import services.carrier_directory as directory
    monkeypatch.setattr(bridge, '_migrate_legacy_external_bookmarks', lambda: None)
    monkeypatch.setattr(directory, 'list_contacts', lambda **kwargs: {
        'items': [{'id': 'carrier_123', 'kind': 'carrier_contact', 'phones': ['+77000000000'],
                   'sources': [], 'availability': 'unknown', 'internal_secret': 'never-export'}],
        'total': 1, 'next_cursor': None, 'kind': 'carrier_contact'})
    monkeypatch.setattr(test_readonly.feed_dal, 'list_items', lambda **kwargs: {
        'items': [{'id': 'v1', 'kind': 'vehicle', 'status': 'active', 'origin': 'Алматы',
                   'destination': 'Москва', 'original_text': 'Алматы — Москва',
                   'contacts': ['+77000000000'], 'source_contacts': ['never-export']}],
        'total': 1, 'next_cursor': None, 'has_more': False})

    def request_source(path, params=None, role=None):
        response = client.get('/api/v1/test-readonly' + path, params=params, headers={
            'Authorization': 'Bearer ' + token, 'X-UrTruck-Readonly-Role': role})
        assert response.status_code == 200
        return response.json()

    monkeypatch.setattr(bridge, '_source_get', request_source)
    result = bridge.fetch_external_list('vehicle', {'include_carriers': True}, owner_id=None)
    assert result['total'] == 2
    assert result['items'][0]['original_text'] == 'Алматы — Москва'
    assert result['items'][0]['contacts'] == ['+77000000000']
    assert result['items'][1]['availability'] == 'unknown'
    assert 'never-export' not in str(result)


def test_readonly_token_fails_closed_without_server_hash(monkeypatch):
    token = "t" * 64
    monkeypatch.delenv("URTRUCK_TEST_READONLY_TOKEN_SHA256", raising=False)
    monkeypatch.setattr(test_readonly_auth.config, "URTRUCK_ENV", "production")
    test_readonly_auth.reset_rate_limit_for_tests()
    app = FastAPI()
    app.include_router(test_readonly.router, prefix="/api/v1/test-readonly")
    response = TestClient(app).get("/api/v1/test-readonly/external-freight/count", headers={
        "Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "driver",
    })
    assert response.status_code == 503
