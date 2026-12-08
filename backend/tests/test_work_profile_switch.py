import os
import subprocess
import sys

import pytest
from fastapi import HTTPException

from api import profile, marketplace, verification_gate
from api import external_freight, driver_expenses
from database import db, registration_dal as reg_dal


@pytest.fixture(autouse=True)
def enable_work_profiles_for_tests(monkeypatch):
    monkeypatch.setattr(profile, "WORK_PROFILES_ENABLED", True)


def test_work_profiles_are_disabled_without_explicit_environment_flag():
    env = dict(os.environ)
    env.pop("WORK_PROFILES_ENABLED", None)
    result = subprocess.run(
        [sys.executable, "-c", "from config import WORK_PROFILES_ENABLED; print(WORK_PROFILES_ENABLED)"],
        cwd=__import__("pathlib").Path(__file__).resolve().parents[1],
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    assert result.stdout.strip() == "False"


def test_secondary_profile_setup_preserves_original_role_and_requires_vehicle(monkeypatch):
    row = {
        "id": "acct-1", "role": "client", "full_name": "Test User",
        "phone": "+77011234567",
    }
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: row)
    monkeypatch.setattr(reg_dal, "mark_account_role_ready", lambda *_args: pytest.fail("must not mark incomplete profile ready"))
    monkeypatch.setattr("database.vehicles_dal.list_vehicles", lambda _uid: [])

    with pytest.raises(HTTPException) as exc:
        profile.setup_work_profile("driver", user={"id": "acct-1"})

    assert exc.value.status_code == 409
    assert exc.value.detail == {"error": "PROFILE_SETUP_REQUIRED", "role": "driver", "fields": ["vehicle"]}
    assert row["role"] == "client"


def test_secondary_driver_profile_ready_after_owned_vehicle_exists(monkeypatch):
    row = {
        "id": "acct-1", "role": "client", "full_name": "Test User",
        "phone": "+77011234567",
    }
    marked = []
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: row)
    monkeypatch.setattr(reg_dal, "mark_account_role_ready", lambda uid, role: marked.append((uid, role)))
    monkeypatch.setattr("database.vehicles_dal.list_vehicles", lambda _uid: [{"id": "vehicle-test"}])

    result = profile.setup_work_profile("driver", user={"id": "acct-1"})

    assert result == {"ok": True, "role": "driver", "ready": True, "original_role": "client"}
    assert marked == [("acct-1", "driver")]
    assert row["role"] == "client"


def test_shipper_profile_setup_requires_account_identity(monkeypatch):
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: {
        "id": "acct-1", "role": "driver", "full_name": "", "phone": "auth_acct-1",
    })
    monkeypatch.setattr(reg_dal, "mark_account_role_ready", lambda *_args: pytest.fail("must not mark incomplete profile ready"))

    with pytest.raises(HTTPException) as exc:
        profile.setup_work_profile("client", user={"id": "acct-1"})

    assert exc.value.status_code == 409
    assert exc.value.detail["fields"] == ["name", "phone"]


def test_setup_rejects_a_third_role(monkeypatch):
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: {"id": "acct-1", "role": "client"})
    with pytest.raises(HTTPException) as exc:
        profile.setup_work_profile("auditor", user={"id": "acct-1"})
    assert exc.value.status_code == 400
    assert exc.value.detail["error"] == "INVALID_ROLE"


def test_activation_requires_ready_profile_and_changes_only_current_session(monkeypatch):
    state = {"original_role": "client", "active_role": "client", "revision": 0, "roles": {
        "client": {"ready": True}, "driver": {"ready": True},
    }}
    writes = []
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: state)
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: {
        "full_name": "Test User", "phone": "+77011234567",
    })
    monkeypatch.setattr("database.vehicles_dal.list_vehicles", lambda _uid: [{"id": "vehicle-test"}])
    def set_active(token, uid, role, expected_revision=None):
        if expected_revision is not None and expected_revision != state["revision"]:
            return False
        writes.append((token, uid, role, expected_revision))
        state["active_role"] = role
        state["revision"] += 1
        return True
    monkeypatch.setattr(reg_dal, "set_session_active_role", set_active)

    result = profile.activate_work_profile(
        profile.ActivateWorkProfileIn(role="driver", expected_revision=0),
        user={"id": "acct-1"}, authorization="Bearer session-token",
    )

    assert result == {"ok": True, "active_role": "driver", "original_role": "client", "revision": 1}
    assert writes == [("session-token", "acct-1", "driver", 0)]
    assert state["original_role"] == "client"


def test_stale_activation_revision_cannot_overwrite_the_newer_role_choice(monkeypatch):
    state = {"original_role": "client", "active_role": "driver", "revision": 8, "roles": {
        "client": {"ready": True}, "driver": {"ready": True},
    }}
    writes = []

    def set_active(token, uid, role, expected_revision=None):
        if expected_revision != state["revision"]:
            return False
        writes.append(role)
        state["active_role"] = role
        state["revision"] += 1
        return True

    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: dict(state))
    monkeypatch.setattr(reg_dal, "set_session_active_role", set_active)

    with pytest.raises(HTTPException) as exc:
        profile.activate_work_profile(
            profile.ActivateWorkProfileIn(role="client", expected_revision=7),
            user={"id": "acct-1"}, authorization="Bearer session-token",
        )

    assert exc.value.status_code == 409
    assert exc.value.detail == {
        "error": "PROFILE_SWITCH_CONFLICT", "active_role": "driver", "revision": 8,
    }
    assert state["active_role"] == "driver"
    assert writes == []


def test_activation_denies_unconfigured_profile(monkeypatch):
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: {
        "original_role": "client", "active_role": "client", "roles": {"driver": {"ready": False}},
    })
    with pytest.raises(HTTPException) as exc:
        profile.activate_work_profile(
            profile.ActivateWorkProfileIn(role="driver"),
            user={"id": "acct-1"}, authorization="Bearer session-token",
        )
    assert exc.value.status_code == 409
    assert exc.value.detail["error"] == "PROFILE_SETUP_REQUIRED"


def test_marketplace_role_guard_uses_session_role_but_keeps_legacy_fallback():
    marketplace._require_role({"role": "client", "active_role": "driver"}, ("driver",), "publish trip")
    with pytest.raises(HTTPException) as exc:
        marketplace._require_role({"role": "client"}, ("driver",), "publish trip")
    assert exc.value.status_code == 403


def test_role_dependent_feeds_and_expenses_use_session_role():
    assert external_freight._user_kind({"role": "client", "active_role": "driver"}) == "cargo"
    assert external_freight._user_kind({"role": "driver", "active_role": "client"}) == "vehicle"
    with pytest.raises(HTTPException):
        driver_expenses.expense_owner(user={"id": "acct-1", "role": "driver", "active_role": "client", "verification_level": 1})


def test_profile_ready_state_is_revalidated_against_owned_vehicle(monkeypatch):
    state = {
        "original_role": "client", "active_role": "driver", "roles": {
            "client": {"ready": True, "state": "ready", "is_original": True},
            "driver": {"ready": True, "state": "ready", "is_original": False},
        },
    }
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: state)
    monkeypatch.setattr(reg_dal, "set_session_active_role", lambda _token, _uid, role, **_kwargs: state.update(active_role=role) is None)
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: {"full_name": "Test User", "phone": "+77011234567"})
    monkeypatch.setattr("database.vehicles_dal.list_vehicles", lambda _uid: [])
    result = profile.get_work_profiles(
        user={"id": "acct-1"}, authorization="Bearer session-token",
    )
    assert result["roles"]["driver"]["ready"] is False
    assert result["active_role"] == "client"


def test_driver_trip_publication_requires_ready_secondary_profile_and_vehicle(monkeypatch):
    row = {"id": "acct-1", "role": "client", "original_role": "client", "active_role": "driver", "verification_level": 1}
    monkeypatch.setattr(verification_gate, "require_active_level", lambda _level: lambda _auth: row)
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: {
        "roles": {"driver": {"ready": True}},
    })
    monkeypatch.setattr("database.vehicles_dal.list_vehicles", lambda _uid: [{"id": "vehicle-test"}])
    assert verification_gate.require_driver_trip_publication("Bearer session-token") is row


def test_session_role_isolated_and_legacy_original_role_unchanged(monkeypatch, tmp_path):
    monkeypatch.setattr(db.config, "DB_PATH", str(tmp_path / "work-profiles.sqlite3"))
    db.init_db()
    reg_dal.init_registration_schema()
    with reg_dal.get_conn() as conn:
        conn.execute(
            "INSERT INTO drivers_registration (id, phone, full_name, role, verification_level) "
            "VALUES (?, ?, ?, ?, ?)",
            ("acct-1", "+77011234567", "Test User", "client", 1),
        )
    first = reg_dal.create_session("acct-1")
    second = reg_dal.create_session("acct-1")
    initial = reg_dal.get_account_role_state("acct-1", first)
    assert initial["original_role"] == "client"
    assert initial["active_role"] == "client"
    assert initial["revision"] == 0
    reg_dal.mark_account_role_ready("acct-1", "driver")
    # The first driver request times out client-side and is delayed before its
    # database write. The user selects client again; even selecting the current
    # role advances the revision, so that newer intent fences the old request.
    assert reg_dal.set_session_active_role(first, "acct-1", "client", expected_revision=0) is True
    assert reg_dal.get_account_role_state("acct-1", first)["active_role"] == "client"
    assert reg_dal.get_account_role_state("acct-1", first)["revision"] == 1
    assert reg_dal.set_session_active_role(first, "acct-1", "driver", expected_revision=0) is False
    assert reg_dal.get_account_role_state("acct-1", first)["active_role"] == "client"
    assert reg_dal.set_session_active_role(first, "acct-1", "driver", expected_revision=1) is True
    assert reg_dal.get_account_role_state("acct-1", first)["active_role"] == "driver"
    assert reg_dal.get_account_role_state("acct-1", first)["revision"] == 2
    assert reg_dal.get_account_role_state("acct-1", second)["active_role"] == "client"
    assert reg_dal.get_driver("acct-1")["role"] == "client"


def test_emergency_disable_restores_original_session_and_blocks_new_switch(monkeypatch):
    state = {"original_role": "client", "active_role": "driver", "roles": {
        "client": {"ready": True, "is_original": True},
        "driver": {"ready": True, "is_original": False},
    }}
    writes = []
    monkeypatch.setattr(profile, "WORK_PROFILES_ENABLED", False)
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: state)
    monkeypatch.setattr(reg_dal, "set_session_active_role", lambda _token, _uid, role: writes.append(role) or state.update(active_role=role) is None)

    result = profile.get_work_profiles(user={"id": "acct-1"}, authorization="Bearer session-token")

    assert result["enabled"] is False
    assert result["active_role"] == "client"
    assert result["roles"]["client"]["ready"] is True
    assert result["roles"]["driver"]["ready"] is False
    assert writes == ["client"]

    with pytest.raises(HTTPException) as exc:
        profile.activate_work_profile(
            profile.ActivateWorkProfileIn(role="driver"),
            user={"id": "acct-1"}, authorization="Bearer session-token",
        )
    assert exc.value.status_code == 503
    assert exc.value.detail["error"] == "WORK_PROFILES_DISABLED"


def test_emergency_disable_makes_existing_auth_use_legacy_role(monkeypatch):
    from api import verification_gate

    driver = {"id": "acct-1", "role": "client"}
    writes = []
    monkeypatch.setattr(verification_gate, "WORK_PROFILES_ENABLED", False)
    monkeypatch.setattr(reg_dal, "get_driver_by_token", lambda _token: "acct-1")
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: driver)
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: {
        "original_role": "client", "active_role": "driver",
    })
    monkeypatch.setattr(reg_dal, "set_session_active_role", lambda _token, _uid, role: writes.append(role) or True)
    monkeypatch.setattr(verification_gate.presence_service, "touch_authenticated", lambda _user: None)

    result = verification_gate._extract_driver("Bearer session-token")

    assert result["role"] == "client"
    assert result["active_role"] == "client"
    assert writes == ["client"]


def test_registration_migration_is_idempotent_and_preserves_existing_ownership_and_deals(monkeypatch, tmp_path):
    db_path = tmp_path / "qa-copy-old-registration.sqlite3"
    monkeypatch.setattr(db.config, "DB_PATH", str(db_path))
    db.init_db()
    marketplace._init()
    reg_dal.init_registration_schema()
    with reg_dal.get_conn() as conn:
        conn.execute(
            "INSERT INTO drivers_registration (id, phone, full_name, role, verification_level) "
            "VALUES ('owner-17', '+77011234567', 'QA owner', 'client', 1)"
        )
        conn.execute(
            "INSERT INTO cargos (id, owner_id, from_city, to_city, cargo_desc, status) "
            "VALUES ('cargo-17', 'owner-17', 'Иу', 'Алматы', 'QA cargo', 'active')"
        )
        conn.execute(
            "INSERT INTO trips (id, driver_id, from_city, to_city, status) "
            "VALUES ('trip-17', 'counterparty-9', 'Алматы', 'Иу', 'active')"
        )
        conn.execute(
            "INSERT INTO deals (id, cargo_id, trip_id, bid_id, shipper_id, driver_id, from_city, to_city, amount, status) "
            "VALUES ('deal-17', 'cargo-17', 'trip-17', 'bid-17', 'owner-17', 'counterparty-9', 'Иу', 'Алматы', 100, 'accepted')"
        )
        conn.execute("ALTER TABLE reg_sessions RENAME TO reg_sessions_new")
        conn.execute("CREATE TABLE reg_sessions (token TEXT PRIMARY KEY, driver_id TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)")
        conn.execute(
            "INSERT INTO reg_sessions (token, driver_id, expires_at) VALUES (?, ?, ?)",
            ("legacy-session-17", "owner-17", "2999-01-01T00:00:00"),
        )
        conn.execute("DROP TABLE reg_sessions_new")
        conn.execute("DROP TABLE account_role_profiles")

    # Simulates startup migration against an old QA database copy, then restart.
    reg_dal.init_registration_schema()
    reg_dal.init_registration_schema()
    with reg_dal.get_conn() as conn:
        cargo = conn.execute("SELECT id, owner_id FROM cargos WHERE id='cargo-17'").fetchone()
        trip = conn.execute("SELECT id, driver_id FROM trips WHERE id='trip-17'").fetchone()
        deal = conn.execute("SELECT id, cargo_id, trip_id, shipper_id, driver_id FROM deals WHERE id='deal-17'").fetchone()
        session_columns = {row["name"] for row in conn.execute("PRAGMA table_info(reg_sessions)")}
        legacy_session = conn.execute(
            "SELECT token, driver_id, active_role, active_role_revision FROM reg_sessions WHERE token='legacy-session-17'"
        ).fetchone()
    assert tuple(cargo) == ("cargo-17", "owner-17")
    assert tuple(trip) == ("trip-17", "counterparty-9")
    assert tuple(deal) == ("deal-17", "cargo-17", "trip-17", "owner-17", "counterparty-9")
    assert "active_role" in session_columns
    assert "active_role_revision" in session_columns
    assert tuple(legacy_session) == ("legacy-session-17", "owner-17", None, 0)
    assert reg_dal.get_driver("owner-17")["role"] == "client"

    token = reg_dal.create_session("owner-17")
    reg_dal.mark_account_role_ready("owner-17", "driver")
    assert reg_dal.set_session_active_role(token, "owner-17", "driver", expected_revision=0) is True
    from api import verification_gate
    monkeypatch.setattr(verification_gate, "WORK_PROFILES_ENABLED", False)
    restored = verification_gate._extract_driver(f"Bearer {token}")
    assert restored["active_role"] == "client"
    state = reg_dal.get_account_role_state("owner-17", token)
    assert state["roles"]["driver"]["ready"] is True
    with reg_dal.get_conn() as conn:
        assert conn.execute("SELECT id FROM cargos WHERE id='cargo-17'").fetchone()["id"] == "cargo-17"
        assert conn.execute("SELECT id FROM trips WHERE id='trip-17'").fetchone()["id"] == "trip-17"
        assert conn.execute("SELECT id FROM deals WHERE id='deal-17'").fetchone()["id"] == "deal-17"
