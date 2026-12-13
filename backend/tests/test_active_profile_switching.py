"""Explicit second-profile creation and per-session role switching."""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.profile import profile_router
from database import db as dbm
from database import registration_dal as reg_dal


def _client(monkeypatch, tmp_path):
    monkeypatch.setattr(dbm.config, "DB_PATH", str(tmp_path / "active-profile.sqlite3"))
    dbm.init_db()
    reg_dal.init_registration_schema()
    app = FastAPI()
    app.include_router(profile_router, prefix="/api/v1/users")
    return TestClient(app)


def _driver_session():
    driver = reg_dal.create_guest()
    reg_dal.update_driver(driver["id"], {
        "role": "driver", "available_roles": '["driver"]',
        "verification_level": 1, "full_name": "QA Driver",
    })
    token = reg_dal.create_session(driver["id"])
    return driver["id"], {"Authorization": f"Bearer {token}"}


def test_create_and_switch_profiles_is_scoped_to_current_session(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    driver_id, auth = _driver_session()

    created = client.post("/api/v1/users/me/profiles", headers=auth, json={"role": "client"})
    assert created.status_code == 200, created.text
    assert created.json()["available_roles"] == ["driver", "client"]
    assert reg_dal.get_driver(driver_id)["role"] == "driver"  # primary role stays unchanged

    shipper = client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "client"})
    assert shipper.status_code == 200, shipper.text
    assert client.get("/api/v1/users/me", headers=auth).json()["role"] == "client"

    driver = client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "driver"})
    assert driver.status_code == 200, driver.text
    assert client.get("/api/v1/users/me", headers=auth).json()["role"] == "driver"


def test_switching_to_profile_that_was_not_created_is_rejected(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    _, auth = _driver_session()

    response = client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "client"})
    assert response.status_code == 409
    assert response.json()["detail"]["error"] == "PROFILE_NOT_AVAILABLE"


def test_profile_creation_requires_authenticated_session(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    response = client.post("/api/v1/users/me/profiles", json={"role": "client"})
    assert response.status_code == 401
