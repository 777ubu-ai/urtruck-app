"""TEST gateway unit/integration coverage; fake provider and synthetic DB only."""
import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from api import social_auth
from services.testflight_auth_policy import load_test_auth_policy
from services.testflight_ingress import make_testflight_ingress

ISSUER = "https://aaaaaaaaaaaaaaaaaaaa.supabase.co"
KEY = "sb_publishable_synthetic_unit_test_key_1234567890"
EMAIL = "test-owner@example.com"
OTHER = "test-other@example.com"
SYNTHETIC = "testflight-owner@example.invalid"
BASE = "/api/v1/register"


def real_env():
    return {
        "URTRUCK_ENV": "test", "ENV": "test", "BETA_MODE": "false",
        "DB_PATH": "/var/lib/urtruck-test-20261220/security.db",
        "URTRUCK_TEST_AUTH_MODE": "real", "URTRUCK_TEST_AUTH_EMAILS": f"{EMAIL},{OTHER}",
        "REVIEWER_DEMO_EMAIL": "",
        "SUPABASE_AUTH_URL": ISSUER, "SUPABASE_AUTH_ANON_KEY": KEY,
        "EMAIL_SMTP_HOST": "smtp.example.com", "EMAIL_SMTP_PORT": "587",
        "EMAIL_SMTP_USER": "synthetic", "EMAIL_SMTP_PASSWORD": "synthetic-test-only",
        "EMAIL_FROM": "test@example.com", "EMAIL_USE_TLS": "true",
    }


@pytest.mark.parametrize("patch", [
    {"URTRUCK_ENV": "production"}, {"ENV": "production"}, {"BETA_MODE": "true"},
    {"DB_PATH": "/var/lib/urtruck-test-20261220/../production/security.db"},
    {"DB_PATH": "/var/lib/urtruck-test-20261220/nested/security.db"},
    {"REVIEWER_DEMO_EMAIL": SYNTHETIC}, {"URTRUCK_TEST_AUTH_EMAILS": ""},
    {"URTRUCK_TEST_AUTH_EMAILS": SYNTHETIC},
    {"SUPABASE_AUTH_URL": "https://pymddxenwtjcbmrafvnc.supabase.co"},
    {"SUPABASE_AUTH_URL": "https://disabled.invalid"},
    {"SUPABASE_AUTH_ANON_KEY": "sb_secret_unit_test"},
    {"EMAIL_SMTP_PASSWORD": ""}, {"EMAIL_USE_TLS": "false"}, {"EMAIL_SMTP_PORT": "bogus"},
    {"URTRUCK_TEST_AUTH_MODE": "unknown"},
])
def test_real_mode_rejects_unsafe_config(patch):
    with pytest.raises(RuntimeError):
        load_test_auth_policy({**real_env(), **patch})


def test_real_mode_requires_explicit_distinct_realm_real_email_and_allowlist():
    policy = load_test_auth_policy(real_env())
    assert policy.mode == "real"
    assert policy.emails == {EMAIL, OTHER}
    assert policy.issuer == ISSUER
    assert KEY not in repr(policy)


def fake_gateway(policy):
    downstream = FastAPI()

    @downstream.api_route("/{path:path}", methods=["GET", "POST", "DELETE"])
    async def echo(path: str, request: Request):
        raw = await request.body()
        return {"called": path, "body": json.loads(raw) if raw else None}

    dal = SimpleNamespace(
        get_driver_by_token=lambda token: "secondary" if token == "second-role" else (token if token in {"owner", "other", "outsider", "reviewer"} else None),
        principal_driver_for_token=lambda token: "owner" if token == "second-role" else (token if token in {"owner", "other", "outsider", "reviewer"} else None),
        get_driver=lambda user_id: {"email": {
            "owner": EMAIL, "other": OTHER, "outsider": "outsider@example.com", "reviewer": SYNTHETIC,
        }[user_id]},
    )
    return TestClient(make_testflight_ingress(downstream, dal, policy))


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def test_gateway_real_email_only_allowlisted_and_no_guest_upgrade():
    client = fake_gateway(load_test_auth_policy(real_env()))
    for route in ("send", "verify"):
        assert client.post(f"{BASE}/email/{route}", json={"email": EMAIL}).status_code == 200
        assert client.post(f"{BASE}/email/{route}", json={"email": OTHER}).status_code == 200
        assert client.post(f"{BASE}/email/{route}", json={"email": "outsider@example.com"}).status_code == 403
        assert client.post(f"{BASE}/email/{route}", json={"email": EMAIL, "guest_token": "forbidden"}).status_code == 403
    assert client.post(f"{BASE}/email/send", content=b"[").status_code == 400
    assert client.post(f"{BASE}/email/send", content=b"a" * 4097).status_code == 413


def test_gateway_real_social_delegates_only_token_and_rate_limits():
    client = fake_gateway(load_test_auth_policy(real_env()))
    route = f"{BASE}/social/verify"
    assert client.post(route, json={"access_token": "token", "guest_token": "bad"}).status_code == 403
    assert client.post(route, json={"access_token": ""}).status_code == 400
    for _ in range(30):
        assert client.post(route, json={"access_token": "synthetic-not-a-real-provider-token"}).status_code == 200
    assert client.post(route, json={"access_token": "another-token"}).status_code == 429


def test_authenticated_registration_and_other_api_require_allowed_local_session():
    client = fake_gateway(load_test_auth_policy(real_env()))
    assert client.get("/health").status_code == 200
    assert client.get(f"{BASE}/me").status_code == 401
    assert client.get(f"{BASE}/me", headers=bearer("owner")).status_code == 200
    # Secondary role has a different profile ID and no identity email; the
    # owner's verified immutable principal remains the correct allowlist key.
    assert client.get(f"{BASE}/me", headers=bearer("second-role")).status_code == 200
    assert client.get(f"{BASE}/me", headers=bearer("unowned-secondary")).status_code == 401
    assert client.get(f"{BASE}/status", headers=bearer("other")).status_code == 200
    assert client.post(f"{BASE}/vehicle", headers=bearer("owner"), json={}).status_code == 200
    assert client.get(f"{BASE}/me", headers=bearer("outsider")).status_code == 401
    assert client.get("/api/v1/market/cargos", headers=bearer("reviewer")).status_code == 401
    assert client.get("/api/v1/market/cargos", headers=bearer("other")).status_code == 200
    assert client.post(f"{BASE}/moderate", headers=bearer("owner"), json={}).status_code == 403
    assert client.delete(f"{BASE}/account", headers=bearer("owner")).status_code == 403
    assert client.post(f"{BASE}/guest", headers=bearer("owner"), json={}).status_code == 403
    assert client.get("/api/v1/admin/data", headers=bearer("owner")).status_code == 403


def test_gateway_signed_waybill_only_narrow_read_route():
    client = fake_gateway(load_test_auth_policy(real_env()))
    path = "/api/v1/market/deals/12345678-1234-1234-1234-123456789abc/waybill"
    exp, sig = "1797779999", "a" * 64
    query = f"exp={exp}&sig={sig}"
    assert client.get(f"{path}?{query}").status_code == 200
    assert client.get(f"{path}?sig={sig}&exp={exp}").status_code == 200
    for malformed in ("", f"exp={exp}", f"sig={sig}", f"exp=x&sig={sig}",
                      f"{query}&exp={exp}", f"{query}&other=1", f"exp={exp}&sig=a",
                      f"{query}&sig={sig}", f"exp=0&sig={sig}"):
        assert client.get(f"{path}?{malformed}").status_code == 401
    assert client.post(f"{path}?{query}").status_code == 401
    assert client.get(f"{path}-link?{query}").status_code == 401
    assert client.get(f"{path}/extra?{query}").status_code == 401
    assert client.get(f"/api/v1/market/deals/not-a-uuid/waybill?{query}").status_code == 401
    assert client.get(f"/api/v1/market/cargos?{query}").status_code == 401
    reviewer_env = {**real_env(), "URTRUCK_TEST_AUTH_MODE": "reviewer",
                    "REVIEWER_DEMO_EMAIL": SYNTHETIC, "REVIEWER_DEMO_CODE": "1234"}
    reviewer = fake_gateway(load_test_auth_policy(reviewer_env))
    assert reviewer.get(f"{path}?{query}").status_code == 401


def test_signed_waybill_reaches_canonical_signature_check_before_database(monkeypatch):
    import time
    from contextlib import contextmanager
    from api import marketplace

    monkeypatch.setattr(marketplace, "_wb_secret", lambda: b"synthetic-waybill-test-key-only")
    accesses = []

    @contextmanager
    def no_such_deal():
        accesses.append(True)
        yield SimpleNamespace(execute=lambda *args: SimpleNamespace(fetchone=lambda: None))

    monkeypatch.setattr(marketplace, "get_conn", no_such_deal)
    downstream = FastAPI()
    downstream.include_router(marketplace.mp_router, prefix="/api/v1/market")
    client = TestClient(make_testflight_ingress(
        downstream, SimpleNamespace(), load_test_auth_policy(real_env())))
    deal_id = "12345678-1234-1234-1234-123456789abc"
    path = f"/api/v1/market/deals/{deal_id}/waybill"
    future = int(time.time()) + 300
    past = int(time.time()) - 300
    valid = marketplace._wb_sig(deal_id, future)
    invalid = ("0" if valid[0] != "0" else "1") + valid[1:]
    assert client.get(f"{path}?exp={future}&sig={invalid}").status_code == 403
    assert client.get(f"{path}?exp={past}&sig={marketplace._wb_sig(deal_id, past)}").status_code == 403
    assert client.get(path).status_code == 401
    assert accesses == []
    # A valid capability reaches the canonical lookup; our synthetic deal is absent.
    assert client.get(f"{path}?exp={future}&sig={valid}").status_code == 404
    assert accesses == [True]


def test_old_reviewer_mode_remains_narrowly_restricted():
    env = {**real_env(), "URTRUCK_TEST_AUTH_MODE": "reviewer",
           "REVIEWER_DEMO_EMAIL": SYNTHETIC, "REVIEWER_DEMO_CODE": "1234"}
    client = fake_gateway(load_test_auth_policy(env))
    assert client.post(f"{BASE}/email/send", json={"email": SYNTHETIC}).status_code == 200
    assert client.post(f"{BASE}/email/send", json={"email": EMAIL}).status_code == 403
    assert client.post(f"{BASE}/social/verify", json={"access_token": "fake"}).status_code == 403
    assert client.get(f"{BASE}/me", headers=bearer("reviewer")).status_code == 403
    assert client.post(f"{BASE}/logout", headers=bearer("reviewer")).status_code == 200


@pytest.fixture
def verified_social_client(monkeypatch):
    for k, v in real_env().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(social_auth, "SUPABASE_AUTH_URL", ISSUER)
    monkeypatch.setattr(social_auth, "SUPABASE_AUTH_ANON_KEY", KEY)
    app = FastAPI()
    app.include_router(social_auth.social_auth_router, prefix=BASE + "/social")
    return TestClient(app)


def fake_verified(email, provider="google", confirmed=True):
    return ({"email": email, "email_confirmed_at": "2026-12-20T00:00:00Z" if confirmed else None,
             "app_metadata": {"provider": provider}, "user_metadata": {}}, provider)


def test_social_rejects_unallowlisted_unconfirmed_before_any_account_provision(verified_social_client, monkeypatch):
    def forbidden(*a, **k):
        pytest.fail("unauthorized identity reached the account DAL")
    monkeypatch.setattr(social_auth.reg_dal, "get_or_create_driver_by_email", forbidden)
    for identity in [fake_verified("outsider@example.com"), fake_verified(EMAIL, confirmed=False)]:
        monkeypatch.setattr(social_auth, "_verified_supabase_identity", lambda token: identity)
        response = verified_social_client.post(BASE + "/social/verify",
            json={"access_token": "verified-by-stub", "consent": True})
        assert response.status_code == 403


def test_social_rejects_mismatched_issuer_before_provider_request(verified_social_client, monkeypatch):
    monkeypatch.setattr(social_auth, "SUPABASE_AUTH_URL", "https://wrong.org")
    def forbidden(*a, **k):
        pytest.fail("unapproved issuer was contacted")
    monkeypatch.setattr(social_auth, "_verified_supabase_identity", forbidden)
    response = verified_social_client.post(BASE + "/social/verify",
        json={"access_token": "fake", "consent": True})
    assert response.status_code == 503


@pytest.mark.parametrize("provider,email", [("google", EMAIL), ("apple", OTHER)])
def test_allowlisted_verified_social_identity_creates_local_session(verified_social_client, monkeypatch, provider, email):
    monkeypatch.setattr(social_auth, "_verified_supabase_identity", lambda token: fake_verified(email, provider))
    response = verified_social_client.post(BASE + "/social/verify",
        json={"access_token": "verified-by-stub", "consent": True})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["provider"] == provider and result["email"] == email
    assert social_auth.reg_dal.get_driver_by_token(result["token"]) == result["user_id"]
    second = verified_social_client.post(BASE + "/social/verify",
        json={"access_token": "verified-by-stub", "consent": True})
    assert second.status_code == 200 and second.json()["user_id"] == result["user_id"]



def test_real_email_full_registration_login_logout_through_gateway(monkeypatch):
    """Exercise real router/DAL/OTP logic; spoof SMTP result only, no real mail."""
    from api import registration, rate_limit
    from database import registration_dal
    from services import otp_service, email_service

    address = "fresh-test-account@example.com"
    env = {**real_env(), "URTRUCK_TEST_AUTH_EMAILS": address}
    policy = load_test_auth_policy(env)
    monkeypatch.setattr(registration, "BETA_MODE", False)
    monkeypatch.setattr(registration, "REVIEWER_DEMO_EMAIL", "")
    monkeypatch.setattr(otp_service, "BETA_MODE", False)
    rate_limit._store.clear()
    deliveries = []

    def smtp_stub(email, code):
        deliveries.append((email, code))
        return {"sent": True, "mock": False, "channel": "email"}

    monkeypatch.setattr(email_service, "send_otp", smtp_stub)
    backend = FastAPI()
    backend.include_router(registration.reg_router, prefix=BASE)
    client = TestClient(make_testflight_ingress(backend, registration_dal, policy))
    assert client.post(BASE + "/email/send", json={"email": "outsider@example.com", "consent": True}).status_code == 403
    assert deliveries == []
    assert client.post(BASE + "/email/send", json={"email": address, "consent": False}).status_code == 400
    first = client.post(BASE + "/email/send", json={"email": address, "consent": True})
    assert first.status_code == 200
    assert first.json()["sent"] is True and first.json()["mock"] is False
    assert first.json().get("code") is None
    assert len(deliveries) == 1 and deliveries[0][0] == address
    code = deliveries[0][1]
    invalid = "0000" if code != "0000" else "1111"
    assert client.post(BASE + "/email/verify", json={"email": address, "code": invalid}).status_code == 400
    result = client.post(BASE + "/email/verify", json={"email": address, "code": code})
    assert result.status_code == 200, result.text
    token, user_id = result.json()["token"], result.json()["user_id"]
    assert client.get(BASE + "/me", headers=bearer(token)).status_code == 200
    assert client.get(BASE + "/status", headers=bearer(token)).status_code == 200
    assert client.post(BASE + "/email/verify", json={"email": address, "code": code}).status_code == 400
    assert client.post(BASE + "/logout", headers=bearer(token)).status_code == 200
    assert client.get(BASE + "/me", headers=bearer(token)).status_code == 401
    # Retain same identity when logging in again with a newly sent OTP.
    rate_limit._store.clear()
    again_send = client.post(BASE + "/email/send", json={"email": address, "consent": True})
    assert again_send.json()["sent"] is True
    assert len(deliveries) == 2
    again = client.post(BASE + "/email/verify", json={"email": address, "code": deliveries[-1][1]})
    assert again.status_code == 200 and again.json()["user_id"] == user_id
    rate_limit._store.clear()


def test_selfhosted_realm_is_exact_and_requires_own_anon_jwt():
    import base64
    from services.testflight_auth_policy import SELFHOSTED_AUTH_URL, SELFHOSTED_AUTH_REF
    def key(role, ref):
        payload = base64.urlsafe_b64encode(json.dumps(dict(role=role, ref=ref)).encode()).decode().rstrip("=")
        return "eyJ0eXAiOiJKV1QifQ." + payload + ".synthetic"
    config = {**real_env(), "SUPABASE_AUTH_URL": SELFHOSTED_AUTH_URL,
              "SUPABASE_AUTH_ANON_KEY": key("anon", SELFHOSTED_AUTH_REF),
              "EMAIL_SMTP_HOST": "smtp.gmail.com", "EMAIL_SMTP_PORT": "465"}
    assert load_test_auth_policy(config).issuer == SELFHOSTED_AUTH_URL
    for patch in (
        {"SUPABASE_AUTH_URL": "https://pro-test.urtruck.kz:18447"},
        {"SUPABASE_AUTH_URL": "https://pro-test.urtruck.kz:18449"},
        {"SUPABASE_AUTH_URL": "https://urtruck.kz:18448"},
        {"SUPABASE_AUTH_ANON_KEY": KEY},
        {"EMAIL_SMTP_HOST": "smtp.example.com"},
        {"EMAIL_SMTP_PORT": "587"},
        {"SUPABASE_AUTH_ANON_KEY": key("service_role", SELFHOSTED_AUTH_REF)},
        {"SUPABASE_AUTH_ANON_KEY": key("anon", "pymddxenwtjcbmrafvnc")},
    ):
        with pytest.raises(RuntimeError):
            load_test_auth_policy({**config, **patch})


def test_selfhosted_verification_only_via_fixed_unix_gateway(monkeypatch):
    from fastapi import HTTPException
    from services.testflight_auth_policy import SELFHOSTED_AUTH_URL, SELFHOSTED_VERIFY_SOCKET
    for k, v in real_env().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(social_auth, 'SUPABASE_AUTH_URL', SELFHOSTED_AUTH_URL)
    seen = []
    class Client:
        def __init__(self, *, transport, trust_env, timeout):
            assert transport == SELFHOSTED_VERIFY_SOCKET
            assert trust_env is False
            assert timeout == 8.0
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def get(self, url, *, headers):
            seen.append(url)
            assert headers['Authorization'] == 'Bearer synthetic-token'
            return SimpleNamespace(status_code=401)
    monkeypatch.setattr(social_auth.httpx, 'HTTPTransport', lambda *, uds: uds)
    monkeypatch.setattr(social_auth.httpx, 'Client', Client)
    monkeypatch.setattr(social_auth.httpx, 'get', lambda *a, **k: pytest.fail('unexpected network'))
    with pytest.raises(HTTPException) as invalid:
        social_auth._verified_supabase_identity('synthetic-token')
    assert invalid.value.status_code == 401
    assert seen == ['http://localhost/auth/v1/user']
    monkeypatch.setenv('URTRUCK_ENV', 'production')
    with pytest.raises(HTTPException) as blocked:
        social_auth._verified_supabase_identity('synthetic-token')
    assert blocked.value.status_code == 503
    assert len(seen) == 1


def test_selfhosted_smtp_socket_uses_real_tls_hostname_and_rejects_other_hosts(monkeypatch):
    from services import email_service
    from services.testflight_auth_policy import SELFHOSTED_AUTH_URL, SELFHOSTED_SMTP_SOCKET
    for k, v in {**real_env(), "SUPABASE_AUTH_URL": SELFHOSTED_AUTH_URL}.items():
        monkeypatch.setenv(k, v)
    events = []
    raw = SimpleNamespace(settimeout=lambda t: events.append(("timeout", t)),
                          connect=lambda p: events.append(("connect", p)),
                          close=lambda: events.append(("close", None)))
    monkeypatch.setattr(email_service.socket, "socket", lambda *a: raw)
    client = SimpleNamespace(context=SimpleNamespace(
        wrap_socket=lambda sock, *, server_hostname: events.append(("TLS", server_hostname)) or "secured"))
    assert email_service._TestUnixSMTPSSL._get_socket(client, "smtp.gmail.com", 465, 15) == "secured"
    assert events == [("timeout", 15), ("connect", SELFHOSTED_SMTP_SOCKET), ("TLS", "smtp.gmail.com")]
    for host, port in [("smtp.example.com", 465), ("smtp.gmail.com", 587)]:
        with pytest.raises(OSError):
            email_service._TestUnixSMTPSSL._get_socket(client, host, port, 15)
    monkeypatch.setenv("URTRUCK_ENV", "production")
    with pytest.raises(OSError):
        email_service._TestUnixSMTPSSL._get_socket(client, "smtp.gmail.com", 465, 15)


def test_owner_approved_common_auth_only_with_exact_owner_opt_in():
    import base64
    from services.testflight_auth_policy import SHARED_AUTH_URL, PROD_AUTH_HOST
    payload=base64.urlsafe_b64encode(json.dumps({"role":"anon","ref":PROD_AUTH_HOST}).encode()).decode().rstrip("=")
    config={**real_env(), "SUPABASE_AUTH_URL":SHARED_AUTH_URL,
            "SUPABASE_AUTH_ANON_KEY":"e30."+payload+".synthetic",
            "EMAIL_SMTP_HOST":"smtp.gmail.com","EMAIL_SMTP_PORT":"465"}
    with pytest.raises(RuntimeError):
        load_test_auth_policy(config)
    config["URTRUCK_TEST_SHARED_IDENTITY"]="true"
    assert load_test_auth_policy(config).issuer == SHARED_AUTH_URL
    assert load_test_auth_policy({**config,"DB_PATH":"/var/lib/urtruck-test-141-20261220/security.db"}).issuer == SHARED_AUTH_URL
    for patch in [{"ENV":"production"},{"DB_PATH":"/home/ubuntu/urtruck/backend/security.db"},
                  {"SUPABASE_AUTH_ANON_KEY":KEY},{"EMAIL_SMTP_PORT":"587"},
                  {"URTRUCK_TEST_SHARED_IDENTITY":"false"}]:
        with pytest.raises(RuntimeError):
            load_test_auth_policy({**config,**patch})


def test_common_identity_verify_uses_separate_socket_not_direct_network(monkeypatch):
    from fastapi import HTTPException
    from services.testflight_auth_policy import SHARED_AUTH_URL, SHARED_VERIFY_SOCKET
    for k,v in {**real_env(),"URTRUCK_TEST_SHARED_IDENTITY":"true"}.items():
        monkeypatch.setenv(k,v)
    monkeypatch.setattr(social_auth,"SUPABASE_AUTH_URL",SHARED_AUTH_URL)
    seen=[]
    class Client:
        def __init__(self,*,transport,trust_env,timeout):
            assert transport==SHARED_VERIFY_SOCKET and not trust_env and timeout==8.0
        def __enter__(self):return self
        def __exit__(self,*a):pass
        def get(self,url,*,headers):
            seen.append(url)
            return SimpleNamespace(status_code=401)
    monkeypatch.setattr(social_auth.httpx,"HTTPTransport",lambda *,uds:uds)
    monkeypatch.setattr(social_auth.httpx,"Client",Client)
    monkeypatch.setattr(social_auth.httpx,"get",lambda *a,**k:pytest.fail("unexpected direct request"))
    with pytest.raises(HTTPException) as exc:
        social_auth._verified_supabase_identity("synthetic")
    assert exc.value.status_code==401 and seen==["http://localhost/auth/v1/user"]
    monkeypatch.delenv("URTRUCK_TEST_SHARED_IDENTITY")
    with pytest.raises(HTTPException) as exc:
        social_auth._verified_supabase_identity("synthetic")
    assert exc.value.status_code==503 and len(seen)==1


def test_real_gateway_two_role_switch_uses_verified_primary_identity(monkeypatch, tmp_path):
    from api import registration, profile, rate_limit, marketplace, external_freight
    from database import external_freight_dal
    from datetime import datetime, timezone
    from database import registration_dal
    from services import otp_service, email_service

    email = "test-two-role-owner@example.com"
    policy = load_test_auth_policy({**real_env(), "URTRUCK_TEST_AUTH_EMAILS": email})
    monkeypatch.setattr(registration, "BETA_MODE", False)
    monkeypatch.setattr(registration, "REVIEWER_DEMO_EMAIL", "")
    monkeypatch.setattr(otp_service, "BETA_MODE", False)
    rate_limit._store.clear()
    deliveries = []

    def deliver(address, code):
        deliveries.append((address, code))
        return {"sent": True, "mock": False, "channel": "email"}

    monkeypatch.setattr(email_service, "send_otp", deliver)
    backend = FastAPI()
    backend.include_router(registration.reg_router, prefix=BASE)
    users = "/api/v1/users"
    backend.include_router(profile.profile_router, prefix=users)
    backend.include_router(marketplace.mp_router, prefix="/api/v1/market")
    backend.include_router(external_freight.router, prefix="/api/v1/external-freight")
    monkeypatch.setenv("EXTERNAL_FREIGHT_FEED_ENABLED", "true")
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "test-feed.sqlite3"))
    external_freight_dal.init_schema()
    now = datetime.now(timezone.utc).isoformat()
    records = [
        {"source_id": "synthetic-test", "source_message_id": kind, "segment_id": "0", "kind": kind,
         "source_published_at": now, "original_text": ("TEST Ищу машину для перевозки груза" if kind == "cargo" else "TEST Есть свободный тент, ищу груз"),
         "origin": "Алматы", "destination": "Астана", "origin_country": "KZ", "destination_country": "KZ",
         "contacts": ["+7 777 000 00 00"], "status": "active", "classification_status": "approved", "amount": 500, "currency": "USD", "body_types": ["tent"]}
        for kind in ("cargo", "vehicle")
    ]
    imported = external_freight_dal.import_records(records)
    assert all(r["status"] == "active" for r in imported), imported
    client = TestClient(make_testflight_ingress(backend, registration_dal, policy))

    assert client.post(BASE + "/email/send", json={"email": email, "consent": True}).json()["sent"]
    result = client.post(BASE + "/email/verify", json={"email": email, "code": deliveries[-1][1]})
    assert result.status_code == 200
    token, principal_id = result.json()["token"], result.json()["user_id"]
    assert client.patch(users + "/me", headers=bearer(token),
                        json={"name":"Synthetic TEST driver","phone":"+12025550123","role":"driver"}).status_code == 200
    challenge = client.post(users + "/me/profiles/challenge", headers=bearer(token), json={"role": "client"})
    assert challenge.status_code == 200, challenge.text
    created = client.post(users + "/me/profiles", headers=bearer(token), json={
        "challenge_id": challenge.json()["challenge_id"], "name":"Synthetic TEST shipper", "code":deliveries[-1][1]})
    assert created.status_code == 200, created.text
    other = created.json()["profile"]["id"]

    def activate(token, target):
        op = client.post(users + "/me/profiles/switch-operation", headers=bearer(token),
                         json={"profile_id":target,"device_id":"synthetic-test-device"})
        assert op.status_code == 200, op.text
        swapped = client.post(users + "/me/profiles/activate", headers=bearer(token),
                               json={"profile_id":target,"device_id":"synthetic-test-device",
                                     "operation_id":op.json()["operation_id"]})
        assert swapped.status_code == 200, swapped.text
        return swapped.json()["token"]

    # The exact ordinary (not saved-only) feed requests made by the mobile
    # client must still send the verified, current TEST session. No public
    # ingress exception and no anonymous access to real test data.
    def check_feeds(session, kind):
        for resource in ("cargos", "trips", "drivers"):
            route = "/api/v1/market/" + resource
            query = {"status":"active", "saved_only":"false", "include_count":"false",
                     "limit":30, "offset":0, "cursor":"start"} if resource != "drivers" else {}
            assert client.get(route, params=query).status_code == 401
            listed = client.get(route, params=query, headers=bearer(session))
            assert listed.status_code == 200, listed.text
        external = client.get("/api/v1/external-freight", params={"include_counts":"true","limit":30},
                              headers=bearer(session))
        assert external.status_code == 200, external.text
        assert all(item["kind"] == kind for item in external.json()["items"])
        assert external.json()["counts"]["total"] == 1
        assert len(external.json()["items"]) == 1
        assert client.get("/api/v1/external-freight", headers=bearer("expired")).status_code == 401

    check_feeds(token, "cargo")
    secondary = activate(token, other)
    me = client.get(BASE+"/me", headers=bearer(secondary))
    assert me.status_code == 200 and me.json()["role"] == "client"
    profiles = client.get(users+"/me/profiles",headers=bearer(secondary))
    assert profiles.status_code == 200 and len(profiles.json()["profiles"]) == 2
    assert client.get(BASE+"/me",headers=bearer(token)).status_code == 401
    check_feeds(secondary, "vehicle")
    primary = activate(secondary, principal_id)
    me = client.get(BASE+"/me",headers=bearer(primary))
    assert me.status_code == 200 and me.json()["role"] == "driver"
    check_feeds(primary, "cargo")
    assert client.post(BASE+"/logout",headers=bearer(primary)).status_code == 200
    rate_limit._store.clear()
