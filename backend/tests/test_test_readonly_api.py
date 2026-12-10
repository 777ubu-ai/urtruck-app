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
                               "X-UrTruck-Readonly-Role": "client"}).status_code == 404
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


def test_external_feed_scope_selects_only_role_list_and_never_carriers(monkeypatch):
    client, token = _client(monkeypatch)
    monkeypatch.setattr(test_readonly.feed_dal, "count_active_items", lambda kind: 7 if kind == "cargo" else 3)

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


def test_external_readonly_list_excludes_contacts_and_raw_source_text(monkeypatch):
    client, token = _client(monkeypatch)
    monkeypatch.setattr(test_readonly.feed_dal, "list_items", lambda **_kwargs: {
        "items": [{"id": "feed-1", "kind": "cargo", "origin": "Алматы",
                   "contacts": ["private"], "source_contacts": ["private"],
                   "original_text": "private source text"}],
        "total": 19, "next_cursor": None, "has_more": False,
    })
    response = client.get("/api/v1/test-readonly/external-freight?limit=1", headers={
        "Authorization": "Bearer " + token, "X-UrTruck-Readonly-Role": "driver",
    })
    assert response.status_code == 200
    assert response.json()["items"] == [{"id": "feed-1", "kind": "cargo", "origin": "Алматы"}]
    assert response.json()["total"] == 19
    assert "private" not in response.text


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
