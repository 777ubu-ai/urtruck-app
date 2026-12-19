"""Isolated integration coverage for per-session role profiles.

The fixture pins config.DB_PATH to a fresh tmp_path SQLite file before any
router initialization. No production or QA database is read or written.
"""
from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest


@pytest.fixture
def profile_api(tmp_path, monkeypatch):
    from database import db, registration_dal as reg_dal

    isolated_db = tmp_path / "role-profiles.sqlite3"
    monkeypatch.setattr(db.config, "DB_PATH", str(isolated_db))
    db.init_db()
    reg_dal.init_registration_schema()

    from api import chat, driver_registration, marketplace, profile, push, registration
    marketplace._init()
    chat._init()
    push._init_schema()

    app = FastAPI()
    app.include_router(profile.profile_router, prefix="/api/v1/users")
    app.include_router(registration.reg_router, prefix="/api/v1/register")
    app.include_router(driver_registration.driver_reg_router, prefix="/api/v1/driver/registration")
    app.include_router(marketplace.mp_router, prefix="/api/v1/market")
    app.include_router(chat.chat_router, prefix="/api/v1/chat")

    def account(uid, role, phone, *, email=None):
        with db.get_conn() as c:
            c.execute(
                "INSERT INTO drivers_registration "
                "(id,phone,email,whatsapp_verified,verification_level,role,full_name,status) "
                "VALUES (?,?,?,1,1,?,?, 'pending')",
                (uid, phone, email, role, uid),
            )
        return reg_dal.create_session(uid)

    return {
        "client": TestClient(app), "db": db, "dal": reg_dal,
        "profile": profile, "push": push, "account": account,
    }


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _create_alternate(client, token, role, name="Alternate"):
    challenge = client.post(
        "/api/v1/users/me/profiles/challenge", json={"role": role}, headers=_auth(token)
    )
    assert challenge.status_code == 200, challenge.text
    assert challenge.json()["channel"] == "whatsapp"
    created = client.post(
        "/api/v1/users/me/profiles",
        json={"challenge_id": challenge.json()["challenge_id"], "code": challenge.json()["code"], "name": name},
        headers=_auth(token),
    )
    assert created.status_code == 200, created.text
    profile_id = created.json()["profile"]["id"]
    activated = client.post(
        "/api/v1/users/me/profiles/activate", json={"profile_id": profile_id}, headers=_auth(token)
    )
    assert activated.status_code == 200, activated.text
    return profile_id


@pytest.fixture(autouse=True)
def mock_profile_step_up(monkeypatch):
    from api import profile
    from api import rate_limit
    rate_limit._store.clear()
    monkeypatch.setattr(profile.otp_service, "generate_code", lambda: "2468")
    monkeypatch.setattr(
        profile.otp_service,
        "send_otp",
        lambda identity, code, channel="whatsapp": {"sent": True, "mock": True, "code": code},
    )


@pytest.mark.parametrize("primary_role", ["driver", "client"])
def test_create_switch_back_persists_per_token_and_never_inherits_trust(profile_api, primary_role):
    api = profile_api
    token = api["account"]("owner-a", primary_role, "+77001230001")
    parallel = api["dal"].create_session("owner-a")
    target_role = "client" if primary_role == "driver" else "driver"

    profile_id = _create_alternate(api["client"], token, target_role)
    selected = api["dal"].get_session_context(token)
    assert selected == {"account_id": "owner-a", "profile_id": profile_id}
    active_me = api["client"].get("/api/v1/register/me", headers=_auth(token))
    assert active_me.status_code == 200
    assert active_me.json()["id"] == profile_id
    assert active_me.json()["role"] == target_role
    profile_row = api["dal"].get_driver(profile_id)
    assert profile_row["basic_onboarding_completed"] == 0
    if target_role == "driver":
        unpublished = api["client"].post(
            "/api/v1/market/trips", json={"from_city": "Almaty", "to_city": "Astana"}, headers=_auth(token)
        )
        assert unpublished.status_code == 403
        assert unpublished.json()["detail"]["error"] == "basic_onboarding_required"
        completed = api["client"].post("/api/v1/driver/registration/complete-basic", headers=_auth(token))
        assert completed.status_code == 200, completed.text
        assert api["dal"].get_driver(profile_id)["basic_onboarding_completed"] == 1
    assert api["dal"].get_driver_by_token(parallel) == "owner-a"

    # A process restart reruns the additive schema migration and keeps the
    # per-token active persona without rewriting existing registration IDs.
    api["dal"].init_registration_schema()
    assert api["dal"].get_session_context(token)["profile_id"] == profile_id

    profile_row = api["dal"].get_driver(profile_id)
    assert profile_row["role"] == target_role
    assert profile_row["verification_level"] == 1
    assert profile_row["status"] == ("basic" if target_role == "driver" else "pending")
    assert profile_row["basic_onboarding_completed"] == (1 if target_role == "driver" else 0)
    assert profile_row["license_verified"] == 0
    assert profile_row["security_score"] is None

    listed = api["client"].get("/api/v1/users/me/profiles", headers=_auth(token))
    assert listed.status_code == 200
    assert {item["role"] for item in listed.json()["profiles"]} == {primary_role, target_role}
    assert sum(item["active"] for item in listed.json()["profiles"]) == 1

    switched_back = api["client"].post(
        "/api/v1/users/me/profiles/activate", json={"profile_id": "owner-a"}, headers=_auth(token)
    )
    assert switched_back.status_code == 200
    assert switched_back.json()["profile"]["role"] == primary_role
    assert api["dal"].get_driver_by_token(token) == "owner-a"
    assert api["dal"].get_driver_by_token(parallel) == "owner-a"
    restored_me = api["client"].get("/api/v1/register/me", headers=_auth(token))
    assert restored_me.json()["id"] == "owner-a"
    assert restored_me.json()["role"] == primary_role

    # Generic role writes retain the existing anti-flip protection.
    response = api["client"].patch(
        "/api/v1/users/me", json={"role": target_role}, headers=_auth(token)
    )
    assert response.status_code == 409
    assert response.json()["detail"]["error"] == "ROLE_ALREADY_SET"


def test_foreign_profile_id_and_client_supplied_role_are_rejected(profile_api):
    api = profile_api
    token_a = api["account"]("owner-a", "driver", "+77001230002")
    token_b = api["account"]("owner-b", "client", "+77001230003")
    foreign_id = _create_alternate(api["client"], token_a, "client")

    response = api["client"].post(
        "/api/v1/users/me/profiles/activate", json={"profile_id": foreign_id}, headers=_auth(token_b)
    )
    assert response.status_code == 403
    assert response.json()["detail"]["error"] == "PROFILE_NOT_OWNED"
    assert api["dal"].get_driver_by_token(token_b) == "owner-b"

    challenge = api["client"].post(
        "/api/v1/users/me/profiles/challenge", json={"role": "client"}, headers=_auth(token_a)
    )
    assert challenge.status_code == 409  # existing complementary profile
    forged = api["client"].post(
        "/api/v1/users/me/profiles",
        json={"challenge_id": "x", "code": "2468", "name": "Evil", "role": "admin"},
        headers=_auth(token_a),
    )
    assert forged.status_code == 422


def test_account_without_second_profile_lists_only_primary_and_cannot_switch(profile_api):
    api = profile_api
    token = api["account"]("owner-a", "driver", "+77001230008")
    listed = api["client"].get("/api/v1/users/me/profiles", headers=_auth(token))
    assert listed.status_code == 200
    assert listed.json()["profiles"] == [
        {"id": "owner-a", "role": "driver", "name": "owner-a", "active": True}
    ]
    denied = api["client"].post(
        "/api/v1/users/me/profiles/activate", json={"profile_id": "not-owned"}, headers=_auth(token)
    )
    assert denied.status_code == 403
    assert api["dal"].get_driver_by_token(token) == "owner-a"


def test_additive_migration_keeps_legacy_session_and_registration_id(profile_api):
    api = profile_api
    token = api["account"]("legacy-owner", "client", "+77001230010")
    with api["db"].get_conn() as c:
        legacy_session = c.execute(
            "SELECT driver_id, expires_at FROM reg_sessions WHERE token=?", (token,)
        ).fetchone()
        c.execute("ALTER TABLE reg_sessions RENAME TO reg_sessions_before_profile_switch")
        c.execute(
            "CREATE TABLE reg_sessions (token TEXT PRIMARY KEY, driver_id TEXT NOT NULL, "
            "expires_at TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
        )
        c.execute(
            "INSERT INTO reg_sessions(token,driver_id,expires_at) VALUES(?,?,?)",
            (token, legacy_session["driver_id"], legacy_session["expires_at"]),
        )
        c.execute("DROP TABLE reg_sessions_before_profile_switch")

    api["dal"].init_registration_schema()
    assert api["dal"].get_session_context(token) == {
        "account_id": "legacy-owner", "profile_id": "legacy-owner"
    }
    assert api["dal"].get_driver("legacy-owner")["id"] == "legacy-owner"


def test_otp_validation_attempts_and_single_use(profile_api):
    api = profile_api
    token = api["account"]("owner-a", "client", "+77001230004")
    challenge = api["client"].post(
        "/api/v1/users/me/profiles/challenge", json={"role": "driver"}, headers=_auth(token)
    ).json()
    payload = {"challenge_id": challenge["challenge_id"], "code": "0000", "name": "Driver"}
    bad = api["client"].post("/api/v1/users/me/profiles", json=payload, headers=_auth(token))
    assert bad.status_code == 400
    assert bad.json()["detail"]["error"] == "PROFILE_CHALLENGE_INVALID"
    assert api["dal"].get_driver_by_token(token) == "owner-a"

    payload["code"] = challenge["code"]
    created = api["client"].post("/api/v1/users/me/profiles", json=payload, headers=_auth(token))
    assert created.status_code == 200
    assert api["dal"].get_driver_by_token(token) == "owner-a"
    replay = api["client"].post("/api/v1/users/me/profiles", json=payload, headers=_auth(token))
    assert replay.status_code == 404


def test_forged_session_selection_fails_closed_and_logout_revokes_only_that_token(profile_api, monkeypatch):
    api = profile_api
    token = api["account"]("owner-a", "driver", "+77001230005")
    parallel = api["dal"].create_session("owner-a")
    profile_id = _create_alternate(api["client"], token, "client")
    with api["db"].get_conn() as c:
        c.execute("UPDATE reg_sessions SET active_profile_id=? WHERE token=?", ("owner-b", token))
    assert api["dal"].get_driver_by_token(token) is None
    assert api["client"].get("/api/v1/users/me/profiles", headers=_auth(token)).status_code == 401

    # Restore a valid selection to exercise session-scoped logout behavior.
    with api["db"].get_conn() as c:
        c.execute("UPDATE reg_sessions SET active_profile_id=? WHERE token=?", (profile_id, token))
    monkeypatch.setattr(
        api["push"], "logout_session_and_deactivate_push",
        lambda _uid, raw: {"revoked": api["dal"].delete_session(raw)},
    )
    logout = api["client"].post("/api/v1/register/logout", headers=_auth(token))
    assert logout.status_code == 200
    assert logout.json()["revoked"] is True
    assert api["dal"].get_driver_by_token(token) is None
    assert api["dal"].get_driver_by_token(parallel) == "owner-a"


def test_account_deletion_from_alternate_revokes_all_owned_profiles_and_sessions(profile_api, monkeypatch):
    api = profile_api
    token = api["account"]("owner-a", "client", "+77001230009")
    parallel = api["dal"].create_session("owner-a")
    profile_id = _create_alternate(api["client"], token, "driver")
    monkeypatch.setattr(api["push"], "deactivate_user_push", lambda *args, **kwargs: {"web": 0, "native": 0, "devices": 0})

    deleted = api["client"].delete("/api/v1/register/account", headers=_auth(token))
    assert deleted.status_code == 200, deleted.text
    assert api["dal"].get_driver_by_token(token) is None
    assert api["dal"].get_driver_by_token(parallel) is None
    assert api["dal"].get_driver("owner-a")["status"] == "deleted"
    assert api["dal"].get_driver(profile_id)["status"] == "deleted"


def test_active_profile_cannot_edit_another_profile_listing_or_read_its_chat(profile_api):
    api = profile_api
    owner_token = api["account"]("shipper-a", "client", "+77001230006")
    foreign_token = api["account"]("shipper-b", "client", "+77001230007")
    profile_id = _create_alternate(api["client"], owner_token, "driver")
    back_to_owner = api["client"].post(
        "/api/v1/users/me/profiles/activate", json={"profile_id": "shipper-a"}, headers=_auth(owner_token)
    )
    assert back_to_owner.status_code == 200

    cargo = api["client"].post(
        "/api/v1/market/cargos",
        json={"from_city": "Almaty", "to_city": "Astana", "cargo_desc": "Owner cargo"},
        headers=_auth(owner_token),
    )
    assert cargo.status_code == 200, cargo.text
    cargo_id = cargo.json()["id"]
    with api["db"].get_conn() as c:
        row = c.execute("SELECT owner_id FROM cargos WHERE id=?", (cargo_id,)).fetchone()
    assert row["owner_id"] == "shipper-a"

    # The same session now acts as the owned driver persona. It must not inherit
    # the shipper persona's ownership of the cargo.
    switched = api["client"].post(
        "/api/v1/users/me/profiles/activate", json={"profile_id": profile_id}, headers=_auth(owner_token)
    )
    assert switched.status_code == 200
    child_edit = api["client"].patch(
        f"/api/v1/market/cargos/{cargo_id}", json={"cargo_desc": "stolen"}, headers=_auth(owner_token)
    )
    assert child_edit.status_code == 403
    foreign_edit = api["client"].patch(
        f"/api/v1/market/cargos/{cargo_id}", json={"cargo_desc": "stolen"}, headers=_auth(foreign_token)
    )
    assert foreign_edit.status_code == 403

    # The original persona remains a participant; the alternate profile ID
    # is not substituted into the room and cannot read that conversation.
    with api["db"].get_conn() as c:
        c.execute(
            "INSERT INTO chat_rooms(id,participant_1,participant_2,deal_key) VALUES(?,?,?,?)",
            ("room-private", "shipper-a", "driver-b", "p:shipper-a:driver-b"),
        )
    child_access = api["client"].get("/api/v1/chat/messages/room-private", headers=_auth(owner_token))
    assert child_access.status_code == 403
