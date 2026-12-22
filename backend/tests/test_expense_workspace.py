"""Проверки личных расходов на отдельной временной базе."""
import base64
import io
from PIL import Image
import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

import config
from api import driver_expenses as legacy, expense_workspace as ws


@pytest.fixture
def client(tmp_path, monkeypatch):
    path = tmp_path / "workspace.sqlite"
    monkeypatch.setattr(config, "DB_PATH", str(path))
    schemas = Path(__file__).resolve().parents[1] / "database"
    with sqlite3.connect(path) as c:
        for name in ("vehicles_schema.sql", "marketplace_schema.sql", "deals_schema.sql", "registration_schema.sql"):
            c.executescript((schemas / name).read_text())
        c.executescript("""
          INSERT INTO vehicles(id,owner_user_id,vehicle_registration_country_code,vehicle_type,body_type,make,model,license_plate,payload_tons,cargo_volume_m3)
            VALUES('v1','driver','KZ','truck','tent','M','M','A123',20,90),
                  ('v2','other','KZ','truck','tent','M','M','B456',20,90);
          INSERT INTO trips(id,driver_id,from_city,to_city,vehicle_id,departure,status)
            VALUES('t1','driver','Иу','Алматы','v1','2099-10-01','active'),
                  ('t2','other','А','Б','v2','2099-10-01','active');
          INSERT INTO cargos(id,owner_id,from_city,to_city,cargo_desc,pickup_date)
            VALUES('c1','shipper','Иу','Алматы','Товар','2099-10-01'),
                  ('c2','other-shipper','А','Б','Товар','2099-10-01');
          INSERT INTO deals(id,cargo_id,trip_id,bid_id,shipper_id,driver_id,vehicle_id,vehicle_plate_snapshot,from_city,to_city,amount)
            VALUES('d1','c1','t1','b1','shipper','driver','v1','A123','Иу','Алматы',9000),
                  ('d2','c2','t2','b2','other-shipper','other','v2','B456','А','Б',1000);
        """)
    legacy.init_expenses_schema()
    ws.init_workspace_schema()
    app = FastAPI()
    app.include_router(ws.router, prefix="/workspace")
    app.include_router(legacy.router, prefix="/legacy")

    def user(x_user: str = Header(default=None), x_role: str = Header(default="driver"), x_level: int = Header(default=1)):
        if not x_user:
            raise HTTPException(401)
        return {"id": x_user, "role": x_role, "verification_level": x_level}

    app.dependency_overrides[legacy.verified_user] = user
    with TestClient(app) as c:
        c.headers.update({"X-User": "driver"})
        yield c


def body(**kw):
    return {"client_id": uuid4().hex, "kind": "trip", "context_id": "t1", "amount": "12.30",
            "currency": "KZT", "category": "fuel", "spent_on": "2026-12-19", **kw}


def post(c, **kw):
    r = c.post("/workspace/entries", json=body(**kw))
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_context_privacy_and_legacy_isolation(client):
    assert [x["id"] for x in client.get("/workspace/contexts").json()["contexts"]] == ["t1"]
    assert client.get("/workspace/resolve-deal/d1").json()["context"]["id"] == "t1"
    assert client.post("/workspace/entries", json=body(context_id="t2")).status_code == 404
    assert client.post("/workspace/entries", json=body(vehicle_id="v2")).status_code == 409
    ident = post(client)
    assert client.get("/legacy").json()["total"] == 1
    client.headers.update({"X-User": "shipper", "X-Role": "client"})
    assert client.get("/legacy").status_code == 403
    assert client.get("/workspace/summary").json()["count"] == 0
    assert client.put("/workspace/entries/" + ident, json=body(version=1)).status_code == 404
    assert client.get("/workspace/entries/" + ident + "/receipt").status_code == 404
    assert client.get("/workspace/contexts").json()["contexts"][0]["id"] == "c1"
    assert client.post("/workspace/entries", json=body(kind="cargo", context_id="c1", category="customs")).status_code == 200
    client.headers.update({"X-User": "driver", "X-Role": "driver"})
    assert client.get("/workspace/summary").json()["count"] == 1
    assert client.get("/legacy").json()["total"] == 1


def test_currency_idempotency_versions_and_soft_delete(client):
    b = body()
    ident = client.post("/workspace/entries", json=b).json()["id"]
    assert client.post("/workspace/entries", json=b).json()["deduplicated"]
    assert client.post("/workspace/entries", json={**b, "amount": "15"}).status_code == 409
    post(client, amount="1.70", currency="USD")
    summary = client.get("/workspace/summary").json()
    assert summary["totals"] == [{"currency": "KZT", "amount": "12.30"}, {"currency": "USD", "amount": "1.70"}]
    assert summary["groups"][0]["count"] == 2
    assert client.put("/workspace/entries/" + ident, json={**b, "version": 1, "amount": "20"}).status_code == 200
    assert client.put("/workspace/entries/" + ident, json={**b, "version": 1}).status_code == 409
    assert client.delete("/workspace/entries/" + ident + "?version=1").status_code == 409
    assert client.delete("/workspace/entries/" + ident + "?version=2").status_code == 200
    with sqlite3.connect(config.DB_PATH) as c:
        assert c.execute("SELECT deleted_at FROM driver_expenses WHERE id=?", (ident,)).fetchone()[0]


def test_receipt_private_and_validated(client):
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), "white").save(buf, format="PNG")
    png = buf.getvalue()
    data = {"mime": "image/png", "data": base64.b64encode(png).decode()}
    ident = post(client, receipt=data)
    assert client.get("/workspace/entries/" + ident + "/receipt").json() == data
    assert "no-store" in client.get("/workspace/entries/" + ident + "/receipt").headers["cache-control"]
    client.headers.update({"X-User": "other"})
    assert client.get("/workspace/entries/" + ident + "/receipt").status_code == 404
    client.headers.update({"X-User": "driver"})
    assert client.post("/workspace/entries", json=body(receipt={**data, "mime": "image/jpeg"})).status_code == 422
    assert client.post("/workspace/entries", json=body(receipt={**data, "data": "not_base64!!!"})).status_code == 422
    broken = base64.b64encode(b"\x89PNG\r\n\x1a\ninvalid image").decode()
    assert client.post("/workspace/entries", json=body(receipt={**data, "data": broken})).status_code == 422
    assert client.put("/workspace/entries/" + ident, json=body(version=1, remove_receipt=True)).status_code == 200
    assert client.get("/workspace/entries/" + ident + "/receipt").status_code == 404


def test_revenue_margin_and_mixed_currency(client):
    assert client.put("/workspace/revenue", json={"kind":"trip","context_id":"t1","amount":"100","currency":"USD"}).status_code == 200
    client.headers.update({"X-User":"shipper","X-Role":"client"})
    rev = {"kind":"cargo","context_id":"c1","amount":"100","currency":"USD"}
    assert client.put("/workspace/revenue", json=rev).status_code == 200
    assert client.get("/workspace/summary").json()["groups"][0]["margin"]["amount"] == "100.00"
    post(client, kind="cargo", context_id="c1", category="customs", currency="USD", amount="25", include_in_cost=True)
    post(client, kind="cargo", context_id="c1", category="documents", currency="KZT", include_in_cost=False, recharge=True)
    assert client.get("/workspace/summary").json()["groups"][0]["margin"]["amount"] == "75.00"
    post(client, kind="cargo", context_id="c1", category="insurance", currency="KZT")
    assert client.get("/workspace/summary").json()["groups"][0]["margin"] is None
    assert client.put("/workspace/revenue", json=rev).status_code == 409
    assert client.put("/workspace/revenue", json={**rev,"version":1}).status_code == 200


def test_partial_payments_are_idempotent_currency_bound_and_as_of_date(client):
    obligation = {"kind":"trip", "context_id":"t1", "direction":"incoming", "amount":"100.00", "currency":"USD"}
    assert client.put("/workspace/obligations", json=obligation).status_code == 200
    movement = {"client_id":uuid4().hex, **{k:v for k,v in obligation.items() if k != "amount"},
                "amount":"30.25", "movement_on":"2026-12-01", "comment":"Advance"}
    first = client.post("/workspace/movements", json=movement)
    assert first.status_code == 200, first.text
    ident = first.json()["id"]
    assert client.post("/workspace/movements", json=movement).json()["deduplicated"]
    assert client.post("/workspace/movements", json={**movement, "amount":"31"}).status_code == 409
    summary = client.get("/workspace/summary", params={"from_date":"2026-12-10", "to_date":"2026-12-19"}).json()
    assert summary["cash"]["received"] == []
    assert summary["obligations"][0]["received_or_paid"] == "30.25"
    assert summary["obligations"][0]["remaining"] == "69.75"
    assert client.get("/workspace/movements").json()["movements"][0]["id"] == ident
    assert client.post("/workspace/movements", json={**movement, "client_id":uuid4().hex, "currency":"KZT"}).status_code == 422
    # The owner explicitly requires keeping overpayments and reporting the excess separately.
    assert client.post("/workspace/movements", json={**movement, "client_id":uuid4().hex, "amount":"70"}).status_code == 200
    balance = client.get("/workspace/summary").json()["obligations"][0]
    assert balance["remaining"] == "0.00" and balance["overpaid"] == "0.25"
    client.headers.update({"X-User":"other"})
    assert client.get("/workspace/movements").json()["movements"] == []
    assert client.delete(f"/workspace/movements/{ident}?version=1").status_code == 404


def test_legacy_unassigned_and_preserve_binding_on_edit(client):
    old = {"client_id":uuid4().hex,"amount":"5","currency":"KZT","category":"food","spent_on":"2026-12-19","deal_id":"d1"}
    r = client.post("/legacy", json=old)
    assert r.status_code == 200, r.text
    ident = r.json()["expense"]["id"]
    assert client.put("/workspace/entries/" + ident, json=body(version=1, category="food")).status_code == 200
    with sqlite3.connect(config.DB_PATH) as c:
        assert c.execute("SELECT deal_id FROM driver_expenses WHERE id=?", (ident,)).fetchone()[0] == "d1"
    old["client_id"] = uuid4().hex
    old["deal_id"] = None
    unassigned = client.post("/legacy", json=old).json()["expense"]["id"]
    assert client.put("/workspace/entries/" + unassigned, json=body(kind="unassigned",context_id=None,version=1)).status_code == 200
    assert client.post("/workspace/entries", json=body(kind="unassigned",context_id=None)).status_code == 404
    ws.init_workspace_schema()
    legacy.init_expenses_schema()
    assert client.get("/workspace/summary").json()["count"] == 2


@pytest.mark.parametrize("fields", [{"amount":"0"},{"amount":"1.001"},{"currency":"XXX"},{"category":"customs"},
                                      {"spent_on":"2026-02-30"},{"recharge":True},{"context_id":"t2"}])
def test_invalid_inputs(client, fields):
    assert client.post("/workspace/entries", json=body(**fields)).status_code in (404, 422)


def test_legacy_retry_id_cannot_collide_across_roles(client):
    shared = uuid4().hex
    client.headers.update({"X-User": "driver", "X-Role": "client"})
    assert client.post("/workspace/entries", json=body(client_id=shared, kind="general", context_id=None, category="other")).status_code == 200
    client.headers.update({"X-Role": "driver"})
    legacy_body = {"client_id": shared, "amount": "1", "currency": "KZT", "category": "food", "spent_on": "2026-12-19"}
    assert client.post("/legacy", json=legacy_body).status_code == 409
    assert client.get("/legacy").json()["total"] == 0
