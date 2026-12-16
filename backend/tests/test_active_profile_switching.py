"""Explicit second-profile creation and per-session role switching."""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.profile import profile_router
from api.registration import reg_router
from api.vehicles import router as vehicles_router
from database import db as dbm
from database import registration_dal as reg_dal
from database import vehicles_dal


def _client(monkeypatch, tmp_path):
    monkeypatch.setattr(dbm.config, "DB_PATH", str(tmp_path / "active-profile.sqlite3"))
    dbm.init_db()
    reg_dal.init_registration_schema()
    vehicles_dal.init_vehicles_schema()
    app = FastAPI()
    app.include_router(profile_router, prefix="/api/v1/users")
    app.include_router(reg_router, prefix="/api/v1/register")
    app.include_router(vehicles_router, prefix="/api/v1/driver/vehicles")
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


def test_driver_and_shipper_profile_fields_are_independent(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    driver_id, auth = _driver_session()
    created = client.post("/api/v1/users/me/profiles", headers=auth, json={
        "role": "client",
        "profile": {"name": "Ship Co Owner", "city": "Almaty", "company_name": "Ship Co"},
    })
    assert created.status_code == 200, created.text
    retried = client.post("/api/v1/users/me/profiles", headers=auth, json={
        "role": "client", "profile": {"name": "Must Not Replace Existing"},
    })
    assert retried.status_code == 200, retried.text
    assert reg_dal.get_role_profile(driver_id, "client")["full_name"] == "Ship Co Owner"

    switched = client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "client"})
    assert switched.status_code == 200, switched.text
    shipper = client.get("/api/v1/users/me", headers=auth).json()
    assert (shipper["role"], shipper["name"], shipper["company_name"]) == (
        "client", "Ship Co Owner", "Ship Co"
    )
    assert shipper["vehicle_type"] is None
    assert client.get("/api/v1/register/me", headers=auth).json()["full_name"] == "Ship Co Owner"
    edited = client.patch("/api/v1/users/me", headers=auth, json={"name": "Updated Shipper"})
    assert edited.status_code == 200, edited.text

    switched = client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "driver"})
    assert switched.status_code == 200, switched.text
    driver = client.get("/api/v1/users/me", headers=auth).json()
    assert driver["role"] == "driver"
    assert driver["name"] == "QA Driver"
    assert not driver.get("company_name")
    assert reg_dal.get_driver(driver_id)["full_name"] == "QA Driver"


def test_driver_vehicles_are_available_only_in_active_driver_profile(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    _, auth = _driver_session()
    assert client.post("/api/v1/users/me/profiles", headers=auth, json={
        "role": "client", "profile": {"name": "Ship Co"},
    }).status_code == 200

    assert client.get("/api/v1/driver/vehicles", headers=auth).status_code == 200
    assert client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "client"}).status_code == 200
    assert client.get("/api/v1/driver/vehicles", headers=auth).status_code == 403
    assert client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "driver"}).status_code == 200
    assert client.get("/api/v1/driver/vehicles", headers=auth).status_code == 200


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


def test_two_cycles_and_new_test_client_keeps_session_role(monkeypatch,tmp_path):
    client=_client(monkeypatch,tmp_path)
    driver_id,auth=_driver_session()
    assert client.post('/api/v1/users/me/profiles',headers=auth,json={'role':'client','profile':{'name':'QA Client'}}).status_code==200
    assert client.patch('/api/v1/users/me/active-profile',headers=auth,json={'role':'client'}).json()['ok']
    assert client.get('/api/v1/users/me',headers=auth).json()['role']=='client'
    assert client.patch('/api/v1/users/me/active-profile',headers=auth,json={'role':'driver'}).json()['ok']
    assert client.get('/api/v1/users/me',headers=auth).json()['role']=='driver'
    assert client.patch('/api/v1/users/me/active-profile',headers=auth,json={'role':'client'}).json()['ok']
    reopened=TestClient(client.app)
    assert reopened.get('/api/v1/users/me',headers=auth).json()['role']=='client'
    assert reopened.patch('/api/v1/users/me/active-profile',headers=auth,json={'role':'driver'}).json()['ok']
    assert reopened.get('/api/v1/users/me',headers=auth).json()['role']=='driver'
    assert reg_dal.get_driver(driver_id)['role']=='driver'


def test_border_context_uses_session_role_and_isolates_role_data(monkeypatch, tmp_path):
    import sqlite3
    from pathlib import Path
    from api.borders import borders_router

    client = _client(monkeypatch, tmp_path)
    client.app.include_router(borders_router, prefix="/api/v1/borders")
    base = Path(dbm.__file__).parent
    with sqlite3.connect(dbm.config.DB_PATH) as conn:
        for name in ("marketplace_schema.sql", "deals_schema.sql"):
            conn.executescript((base / name).read_text())
        conn.execute("""CREATE TABLE IF NOT EXISTS deal_locations (
            deal_id TEXT PRIMARY KEY, lat REAL, lng REAL, speed REAL,
            heading REAL, updated_at TEXT)""")

    user_id, auth = _driver_session()
    other_auth = {"Authorization": "Bearer " + reg_dal.create_session(user_id)}
    vehicle = vehicles_dal.upsert_vehicle(user_id, {
        "vehicle_registration_country_code": "KZ", "vehicle_type": "truck",
        "body_type": "tent", "make": "Test", "model": "Test",
        "license_plate": "TEST1612", "payload_tons": 20, "cargo_volume_m3": 82,
    })
    with dbm.get_conn() as conn:
        conn.execute(
            "INSERT INTO trips (id,driver_id,from_city,to_city,status) VALUES (?,?,?,?,?)",
            ("driver-trip", user_id, "A", "B", "active"),
        )
        for deal_id, shipper_id, driver_id in (
            ("driver-deal", "other-shipper", user_id),
            ("shipper-deal", user_id, "other-driver"),
        ):
            conn.execute(
                "INSERT INTO deals (id,bid_id,shipper_id,driver_id,from_city,to_city,amount,status) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (deal_id, deal_id + "-bid", shipper_id, driver_id, "A", "B", 100, "accepted"),
            )

    assert client.get("/api/v1/borders/context").status_code == 401
    assert client.post("/api/v1/users/me/profiles", headers=auth, json={
        "role": "client", "profile": {"name": "QA Client"},
    }).status_code == 200

    def context(headers):
        response = client.get("/api/v1/borders/context", headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    driver = context(auth)
    assert driver["role"] == "driver"
    assert [v["id"] for v in driver["vehicles"]] == [vehicle["id"]]
    assert [t["id"] for t in driver["trips"]] == ["driver-trip"]
    assert [d["deal_id"] for d in driver["deals"]] == ["driver-deal"]

    assert client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "client"}).status_code == 200
    shipper = context(auth)
    assert shipper["role"] == "client"
    assert shipper["vehicles"] == [] and shipper["trips"] == []
    assert [d["deal_id"] for d in shipper["deals"]] == ["shipper-deal"]
    assert context(other_auth)["role"] == "driver"

    assert client.patch("/api/v1/users/me/active-profile", headers=auth, json={"role": "driver"}).status_code == 200
    assert context(auth) == driver
