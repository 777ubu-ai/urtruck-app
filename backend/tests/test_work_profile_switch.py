import pytest
from fastapi import HTTPException

from api import profile, marketplace, verification_gate
from api import external_freight, driver_expenses
from database import db, registration_dal as reg_dal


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
    state = {"original_role": "client", "active_role": "client", "roles": {
        "client": {"ready": True}, "driver": {"ready": True},
    }}
    writes = []
    monkeypatch.setattr(reg_dal, "get_account_role_state", lambda *_args: state)
    monkeypatch.setattr(reg_dal, "get_driver", lambda _uid: {
        "full_name": "Test User", "phone": "+77011234567",
    })
    monkeypatch.setattr("database.vehicles_dal.list_vehicles", lambda _uid: [{"id": "vehicle-test"}])
    monkeypatch.setattr(reg_dal, "set_session_active_role", lambda token, uid, role: writes.append((token, uid, role)) or True)

    result = profile.activate_work_profile(
        profile.ActivateWorkProfileIn(role="driver"),
        user={"id": "acct-1"}, authorization="Bearer session-token",
    )

    assert result == {"ok": True, "active_role": "driver", "original_role": "client"}
    assert writes == [("session-token", "acct-1", "driver")]
    assert state["original_role"] == "client"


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
    monkeypatch.setattr(reg_dal, "set_session_active_role", lambda _token, _uid, role: state.update(active_role=role) is None)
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
    reg_dal.mark_account_role_ready("acct-1", "driver")
    assert reg_dal.set_session_active_role(first, "acct-1", "driver") is True
    assert reg_dal.get_account_role_state("acct-1", first)["active_role"] == "driver"
    assert reg_dal.get_account_role_state("acct-1", second)["active_role"] == "client"
    assert reg_dal.get_driver("acct-1")["role"] == "client"
