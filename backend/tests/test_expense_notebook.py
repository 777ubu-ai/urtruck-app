"""Изолированная матрица прав, совместимости, версий и файлов."""
import base64
import io
import sqlite3
import zipfile
from uuid import uuid4
from xml.etree import ElementTree

from PIL import Image
import config
from api import expense_workspace as ws
from tests.test_expense_workspace import client

ROOT = "/workspace/notebook"
LABELS = {k: k for k in "records date category amount currency receipt comment total".split()}


def login(api, user="driver", role="driver"):
    api.params = {"profile": user, "platform_role": role}
    api.headers.update({"X-User": user, "X-Role": role})


def trip(**fields):
    return dict(client_id=uuid4().hex, title="КамАЗ", vehicle_type="tractor",
                trip_on="2026-12-21", currency="KZT", **fields)


def entry(**fields):
    return {"client_id": uuid4().hex, "amount_minor": 1001, "category": "warehouse",
            "spent_on": "2026-12-21", "currency": "KZT", **fields}


def photo():
    buf = io.BytesIO()
    Image.new("RGB", (5, 3)).save(buf, format="PNG")
    return {"mime": "image/png", "data": base64.b64encode(buf.getvalue()).decode()}


def profiles():
    # Только синтетические существующие профили. Все права выдаются через API.
    with sqlite3.connect(config.DB_PATH) as c:
        for ident, role, level, account in [
            ("boss", "client", 1, "boss"), ("driver", "driver", 1, "driver"),
            ("acc", "client", 1, "acc"), ("desk", "client", 1, "desk"),
            ("fw", "client", 1, "fw"), ("outside", "driver", 1, "outside"),
            ("other", "client", 1, "other"), ("second", "driver", 1, "boss"),
            ("guest", "client", 0, "guest")]:
            c.execute("INSERT INTO drivers_registration(id,role,verification_level,full_name) VALUES(?,?,?,?)",
                      (ident, role, level, "Иван" if ident == "driver" else ident))
            c.execute("INSERT INTO account_profiles(account_id,profile_id) VALUES(?,?)", (account, ident))


def invite(client, target, position):
    return client.post(ROOT + "/fleet/invitations", json={"target_id": target, "position": position})


def join(client, target, position):
    login(client, "boss", "client")
    code = invite(client, target, position).json()["code"]
    login(client, target, "driver" if position == "driver" else "client")
    assert client.post(ROOT + "/fleet/accept", json={"code": code}).json()["position"] == position


def grant(client):
    profiles()
    login(client, "boss", "client")
    assert client.post(ROOT + "/fleet").is_success
    join(client, "driver", "driver")
    join(client, "acc", "accountant")


def test_personal_owner_total_before_creating_fleet(client):
    profiles()
    login(client, "boss", "client")
    ids = [client.post(ROOT, json=trip()).json()["id"] for _ in range(2)]
    books = client.get(ROOT).json()["trips"]
    assert {b["id"] for b in books} == set(ids)
    assert all(b["aggregate"] for b in books)
    login(client, "driver", "driver")
    driver_books = client.get(ROOT).json()["trips"]
    assert not set(ids).intersection(b["id"] for b in driver_books)
    assert all(not b["aggregate"] for b in driver_books)


def test_isolation_and_revocation(client):
    grant(client)
    login(client, "boss", "client")
    assert client.get(ROOT).json()["drivers"] == [{"id": "driver", "label": "Иван"}]
    assert client.post(ROOT, json=trip(driver_id="outside")).status_code == 403
    ident = client.post(ROOT, json=trip(driver_id="driver")).json()["id"]
    path = ROOT + "/" + ident
    add = path + "/entries"
    secret = client.post(add, json=entry(receipt=photo())).json()["id"]
    login(client)
    assert client.get(ROOT).json()["trips"][0]["entries"] == []
    assert client.post(add, json=entry(category="fuel")).status_code == 200
    book = client.get(ROOT).json()["trips"][0]
    assert len(book["entries"]) == 1 and not book["aggregate"] and "margin" not in str(book)
    assert client.get(add + "/" + secret + "/receipt").status_code == 404
    assert client.delete(add + "/" + secret + "?version=1").status_code == 404
    assert client.put(add + "/" + secret, json=entry(version=1)).status_code == 404
    assert client.get("/workspace/entries/" + secret + "/receipt").status_code == 404
    assert client.get("/workspace/summary?mode=forwarder").json()["count"] == 0
    assert client.put(path + "/archive?archived=true").status_code == 403
    for user, role in [("acc", "driver"), ("outside", "driver"), ("other", "client"), ("driver", "client")]:
        login(client, user, role)
        assert not client.get(ROOT).json()["trips"]
        assert client.post(add, json=entry()).status_code == 404
        assert client.post(path + "/report/pdf", json={"labels": LABELS, "versions": {}}).status_code == 404
    login(client, "acc", "client")
    book = client.get(ROOT).json()["trips"][0]
    assert book["aggregate"] and len(book["entries"]) == 2
    login(client, "boss", "client")
    for target in ("driver", "acc"):
        assert client.delete(ROOT + "/fleet/members/" + target).is_success
    login(client, "acc", "client")
    assert not client.get(ROOT).json()["trips"]
    login(client)
    assert client.post(add, json=entry()).status_code == 404
    client.params = {"profile": "other", "platform_role": "driver"}
    assert client.post(ROOT, json=trip()).status_code == 403


def test_retry_archive_migration_and_files(client):
    login(client)
    t = trip(waybill="ТТН-1")
    ident = client.post(ROOT, json=t).json()["id"]
    assert client.post(ROOT, json=t).json()["id"] == ident
    assert client.post(ROOT, json={**t, "title": "A"}).status_code == 409
    path = ROOT + "/" + ident
    add = path + "/entries"
    b = entry(receipt=photo(), description="=1+1")
    first = client.post(add, json=b).json()["id"]
    assert client.post(add, json=b).json()["deduplicated"]
    assert client.post(add, json={**b, "amount_minor": 1}).status_code == 409
    assert client.post(add, json=entry(amount_minor=1.5)).status_code == 422
    second = client.post(add, json=entry(currency="USD", amount_minor=1)).json()["id"]
    ws.init_workspace_schema()
    ws.init_workspace_schema()
    assert client.get("/workspace/summary").json()["count"] == 2
    item = add + "/" + first
    assert client.get(item + "/receipt").json() == b["receipt"]
    assert client.put(item, json=entry(version=1, description="=1+1")).status_code == 200
    assert client.put(item, json=entry(version=1)).status_code == 409
    r = client.get(ROOT)
    assert "no-store" in r.headers["cache-control"]
    assert r.json()["trips"][0]["waybill"] == "ТТН-1"
    report = {"labels": LABELS, "versions": {first: 2, second: 1}}
    xlsx = client.post(path + "/report/xlsx", json=report)
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(xlsx.json()["data"]))) as z:
        xml = z.read("xl/worksheets/sheet1.xml")
        ElementTree.fromstring(xml)
        assert b"<f>" not in xml and b"=1+1" in xml and b"10.01" in xml and b"0.01" in xml
    pdf = client.post(path + "/report/pdf", json=report)
    assert base64.b64decode(pdf.json()["data"]).startswith(b"%PDF")
    assert client.put(path + "/archive?archived=true").is_success
    assert client.post(add, json=entry()).status_code == 409
    assert client.get(ROOT).json()["trips"][0]["archived"]
    client.put(path + "/archive?archived=false")
    assert client.delete(item + "?version=2").is_success
    assert client.post(path + "/report/xlsx", json=report).status_code == 409
    assert len(client.get(ROOT).json()["trips"][0]["entries"]) == 1


def test_dispatcher_fleet_and_personal_book_never_mix(client):
    login(client, "desk", "client")
    private = client.post(ROOT, json=trip()).json()["id"]
    grant(client)
    join(client, "fw", "forwarder")
    join(client, "desk", "dispatcher")
    assigned = client.post(ROOT, json=trip(fleet_id="boss", driver_id="driver")).json()["id"]
    assert client.put(f"{ROOT}/{assigned}/archive?archived=true").is_success
    login(client, "fw", "client")
    assert not client.get(ROOT).json()["trips"]
    for member in ("boss", "acc"):
        login(client, member, "client")
        books = client.get(ROOT).json()["trips"]
        assert [t["id"] for t in books] == [assigned]
        assert books[0]["aggregate"] and books[0]["archived"]
        assert client.post(f"{ROOT}/{private}/entries", json=entry()).status_code == 404
    login(client, "desk", "client")
    assert all(not t["aggregate"] for t in client.get(ROOT).json()["trips"])
    login(client, "boss", "client")
    assert client.delete(ROOT + "/fleet/members/desk").is_success
    login(client, "desk", "client")
    assert [t["id"] for t in client.get(ROOT).json()["trips"]] == [private]
    assert client.put(f"{ROOT}/{assigned}/archive?archived=false").status_code == 404
    assert assigned not in client.get("/workspace/contexts").text
    assert client.post(ROOT, json=trip(fleet_id="boss")).status_code == 403


def test_pre_notebook_finance_backup_survives_upgrade(client, tmp_path, monkeypatch):
    from tests.test_expense_workspace import post

    old = client.post("/workspace/private-trips", json={"client_id": uuid4().hex,
        "from_city": "Иу", "to_city": "Алматы", "trip_on": "2026-12-21",
        "amount": "100", "currency": "USD"}).json()
    ident = old["context"]["id"]
    expense_id = post(client, context_id=ident, receipt=photo())
    r = client.post("/workspace/movements", json={"client_id": uuid4().hex, "kind": "trip",
        "context_id": ident, "direction": "incoming", "amount": "50", "currency": "USD",
        "movement_on": "2026-12-21", "obligation_id": old["obligation_id"]})
    assert r.is_success
    tables = ["driver_expenses", "expense_private_receipts", "expense_private_trips",
              "expense_finance_movements", "expense_finance_obligations_v2"]
    def snapshot(db):
        return {name: db.execute(f"SELECT * FROM {name}").fetchall() for name in tables}

    # Копия прежней схемы собирается из синтетической базы без таблиц книжки.
    path = tmp_path / "upgrade.sqlite"
    with sqlite3.connect(config.DB_PATH) as source, sqlite3.connect(path) as target:
        before = snapshot(source)
        assert all(before.values())
        target.executescript("\n".join(line for line in source.iterdump()
            if "expense_notebook" not in line and "expense_fleet" not in line))
    monkeypatch.setattr(config, "DB_PATH", str(path))
    ws.init_workspace_schema()
    ws.init_workspace_schema()
    with sqlite3.connect(path) as upgraded:
        assert before == snapshot(upgraded)
    login(client)
    assert client.get(ROOT).json()["trips"][0]["entries"][0]["id"] == expense_id
    assert client.get(f"{ROOT}/{ident}/entries/{expense_id}/receipt").json() == photo()


def test_bound_single_use_invitation_and_revocation(client, monkeypatch):
    import hashlib
    from api import expense_fleet

    profiles()
    path = ROOT + "/fleet"
    login(client)
    assert client.post(path).status_code == 403
    login(client, "boss", "client")
    assert not client.get(ROOT).json()["fleet"]["owner"]
    assert invite(client, "driver", "driver").status_code == 403
    assert client.post(path).is_success
    assert client.post(path).is_success
    for target, position in [("second", "driver"), ("boss", "dispatcher"), ("driver", "accountant"),
                             ("guest", "accountant"), ("unknown", "driver")]:
        assert invite(client, target, position).status_code == 403
    assert invite(client, "acc", "owner").status_code == 422
    old = invite(client, "acc", "accountant").json()["code"]
    response = invite(client, "acc", "accountant")
    assert "no-store" in response.headers["cache-control"]
    code = response.json()["code"]
    assert old != code and len(code) >= 40
    assert code not in client.get(ROOT).text
    with sqlite3.connect(config.DB_PATH) as c:
        assert code not in "\n".join(c.iterdump())
        assert c.execute("SELECT 1 FROM expense_fleet_invitations WHERE digest=?",
                         (hashlib.sha256(code.encode()).hexdigest(),)).fetchone()

    def accept(token, **extra):
        return client.post(path + "/accept", json={"code": token, **extra})

    login(client, "other", "client")
    assert accept(code).status_code == 403
    login(client, "acc", "client")
    assert accept(old).status_code == 403
    assert accept(code, position="owner").status_code == 422
    assert accept(code).is_success
    assert accept(code).status_code == 403
    assert invite(client, "fw", "dispatcher").status_code == 403
    assert client.delete(path + "/members/driver").status_code == 403
    login(client, "boss", "client")
    assert invite(client, "acc", "forwarder").status_code == 409
    assert client.delete(path + "/members/acc").is_success
    login(client, "acc", "client")
    assert accept(code).status_code == 403
    login(client, "boss", "client")
    pending = invite(client, "driver", "driver").json()["code"]
    assert client.delete(path + "/members/driver").is_success
    expiring = invite(client, "driver", "driver").json()
    login(client)
    assert accept(pending).status_code == 403
    with monkeypatch.context() as mp:
        mp.setattr(expense_fleet.time, "time", lambda: expiring["expires_at"])
        assert accept(expiring["code"]).status_code == 403


def test_active_profile_rechecked_at_acceptance_and_assignment(client):
    grant(client)
    login(client, "boss", "client")
    token = invite(client, "fw", "forwarder").json()["code"]
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE drivers_registration SET verification_level=0 WHERE id IN ('fw','driver')")
    assert not client.get(ROOT).json()["drivers"]
    assert client.post(ROOT, json=trip(driver_id="driver")).status_code == 403
    login(client, "fw", "client")
    assert client.post(ROOT + "/fleet/accept", json={"code": token}).status_code == 403


def test_session_role_atomic_accept_and_preservation(client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from api.driver_expenses import verified_user
    from database import registration_dal
    from services import presence_service

    # Настоящие локальные сессии. Обращения к внешнему Redis отключены.
    monkeypatch.delitem(client.app.dependency_overrides, verified_user)
    monkeypatch.setattr(presence_service, "touch_authenticated", lambda _: None)
    profiles()
    tokens = {p: registration_dal.create_session(p) for p in ("boss", "driver", "other")}
    path = ROOT + "/fleet"

    def switch(profile, role):
        client.params = {"profile": profile, "platform_role": role}
        client.headers["Authorization"] = "Bearer " + tokens[profile]

    assert client.post(path).status_code == 401
    switch("boss", "client")
    assert client.post(path).is_success
    personal = client.post(ROOT, json=trip(fleet_id=None)).json()["id"]
    token = invite(client, "driver", "driver").json()["code"]
    ws.init_workspace_schema()
    switch("driver", "driver")
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda _: client.post(path + "/accept", json={"code": token}).status_code,
                                 range(2)))
    assert sorted(outcomes) == [200, 403]
    switch("boss", "client")
    assert client.get(ROOT).json()["drivers"] == [{"id": "driver", "label": "Иван"}]
    t = trip(driver_id="driver", fleet_id="boss")
    assigned = client.post(ROOT, json=t).json()["id"]
    assert assigned == client.post(ROOT, json=t).json()["id"]
    switch("driver", "driver")
    assert personal not in client.get(ROOT).text
    add = f"{ROOT}/{assigned}/entries"
    body = entry(receipt=photo())
    ident = client.post(add, json=body).json()["id"]
    assert client.post(add, json=body).json()["deduplicated"]
    switch("boss", "client")
    assert client.delete(path + "/members/driver").is_success
    assert client.delete(path + "/members/driver").is_success
    assert client.get(f"{add}/{ident}/receipt").json() == body["receipt"]
    switch("driver", "driver")
    assert client.get(f"{add}/{ident}/receipt").status_code == 404
    assert client.post(add, json=body).status_code == 404
    assert [t["id"] for t in client.get(ROOT).json()["trips"]] == ["trip:t1"]
    switch("boss", "client")
    with registration_dal.get_conn() as c:
        registration_dal._migrate_account_profiles(c)
    operation = registration_dal.issue_profile_switch_operation(tokens["boss"], "second", "local-test")
    assert operation
    rotated = registration_dal.activate_session_profile(tokens["boss"], "second", operation, "local-test")
    assert client.get(ROOT).status_code == 401
    client.headers["Authorization"] = "Bearer " + rotated["token"]
    assert client.get(ROOT).status_code == 403
    client.params = {"profile": "second", "platform_role": "driver"}
    assert client.get(ROOT).json()["trips"] == []
    assert client.post(path).status_code == 403


def test_change_access_requires_new_invite_and_is_fleet_scoped(client):
    grant(client)
    login(client, "boss", "client")
    fleet_trip = client.post(ROOT, json=trip()).json()["id"]
    personal = client.post(ROOT, json=trip(fleet_id=None)).json()["id"]
    login(client, "other", "client")
    assert client.post(ROOT + "/fleet").is_success
    foreign = client.post(ROOT, json=trip()).json()["id"]
    login(client, "acc", "client")
    assert [t["id"] for t in client.get(ROOT).json()["trips"]] == [fleet_trip]
    assert personal not in client.get(ROOT).text and foreign not in client.get(ROOT).text
    login(client, "boss", "client")
    client.delete(ROOT + "/fleet/members/acc")
    join(client, "acc", "forwarder")
    assert not client.get(ROOT).json()["trips"]
    own = client.post(ROOT, json=trip(fleet_id="boss")).json()["id"]
    assert client.put(f"{ROOT}/{own}/archive?archived=true").is_success
    assert client.post(ROOT, json=trip(fleet_id="other")).status_code == 403
    assert [t["id"] for t in client.get(ROOT).json()["trips"]] == [own]
    login(client, "boss", "client")
    assert own in client.get(ROOT).text


def test_public_trip_legacy_alias_and_private_are_distinct(client):
    from tests.test_expense_workspace import post

    login(client)
    private_id = client.post(ROOT, json=trip()).json()["id"]
    private_row = post(client, context_id=private_id)
    special = post(client, category="lodging", receipt=photo())
    general = post(client, kind="general", context_id=None)
    old = {"client_id": uuid4().hex, "amount": "1.02", "currency": "KZT", "category": "food",
           "spent_on": "2026-12-19", "deal_id": "d1"}
    legacy = client.post("/legacy", json=old).json()["expense"]["id"]
    loose = client.post("/legacy", json={**old, "client_id": uuid4().hex, "deal_id": None}).json()["expense"]["id"]

    def snapshot():
        with sqlite3.connect(config.DB_PATH) as c:
            return {table: c.execute("SELECT * FROM " + table).fetchall() for table in (
                "driver_expenses", "expense_private_trips", "expense_private_receipts", "expense_notebooks",
                "trips", "deals", "cargos", "expense_notebook_authors")}

    before = snapshot()
    books = client.get(ROOT).json()["trips"]
    assert snapshot() == before
    assert len(books) == 2 and {t["id"] for t in books} == {private_id, "trip:t1"}
    assert [e["id"] for t in books for e in t["entries"] if e["id"] == private_row] == [private_row]
    public = next(t for t in books if t["id"] == "trip:t1")
    assert (public["title"], public["from_city"], public["to_city"]) == ("A123", "Иу", "Алматы")
    assert public["kind"] == "trip" and public["context_id"] == "t1" and not public["aggregate"]
    assert len(public["entries"]) == 2
    assert {e["id"]: e["category"] for e in public["entries"]} == {legacy: "food", special: "lodging"}
    assert all(not e["editable"] and e["advanced_mode"] == "driver" for e in public["entries"])
    assert not {general, loose} & {e["id"] for t in books for e in t["entries"]}
    add = ROOT + "/trip:t1/entries"
    assert client.get(f"{add}/{special}/receipt").json() == photo()
    assert client.put(f"{add}/{special}", json=entry(version=1)).status_code == 404
    assert client.delete(f"{add}/{legacy}?version=1").status_code == 404
    assert client.put(f"{add}/{private_row}", json=entry(version=1)).status_code == 404
    assert client.put(f"{ROOT}/trip:t1/archive?archived=true").status_code == 403
    assert snapshot() == before
    b = entry(receipt=photo(), category="parking")
    created = client.post(add, json=b).json()["id"]
    assert client.post(add, json=b).json()["deduplicated"]
    assert client.post(f"{ROOT}/{private_id}/entries", json=b).status_code == 409
    assert client.post(ROOT + "/deal:d1/entries", json=entry()).status_code == 404
    assert client.post(ROOT + "/trip:t2/entries", json=entry()).status_code == 404
    rows = client.get("/workspace/entries?kind=trip&context_id=t1").json()["expenses"]
    assert len(rows) == 3 and {r["id"] for r in rows} == {legacy, special, created}
    current = next(r for r in rows if r["id"] == created)
    assert current["vehicle_id"] == "v1" and current["kind"] == "trip" and current["context_id"] == "t1"
    assert client.post(ROOT + "/trip:t1/report/xlsx", json={
        "labels": LABELS, "versions": {r["id"]: 1 for r in rows}}).is_success
    login(client, "other", "driver")
    assert [t["id"] for t in client.get(ROOT).json()["trips"]] == ["trip:t2"]
    assert client.get(f"{add}/{created}/receipt").status_code == 404
    assert client.put(f"{add}/{created}", json=entry(version=1)).status_code == 404
    assert client.delete(f"{add}/{created}?version=1").status_code == 404
    assert client.post(ROOT + "/trip:t1/report/pdf", json={"labels": LABELS, "versions": {}}).status_code == 404


def test_cargo_deal_vehicle_scope_edit_retains_financial_fields(client):
    from tests.test_expense_workspace import post

    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("INSERT INTO cargos(id,owner_id,from_city,to_city,cargo_desc) VALUES('bare','shipper','А','Б','Я')")
        for ident, vehicle in [("c1", "v1"), ("bare", None)]:
            c.execute("""INSERT INTO deals(id,bid_id,shipper_id,driver_id,vehicle_id,vehicle_plate_snapshot,
                from_city,to_city,amount) VALUES(?,?,'shipper','driver',?,'A123','Алматы','Астана',1)""",
                (ident, "bid-" + ident, vehicle))
    login(client, "shipper", "client")
    for kind in ("deal", "cargo"):
        post(client, kind=kind, context_id="bare", category="customs")
        assert client.post(f"{ROOT}/{kind}:bare/entries", json=entry()).status_code == 404
    old = post(client, kind="cargo", context_id="c1", category="warehouse", recharge=True,
               include_in_cost=False, receipt=photo(), finance_mode="forwarder")
    standalone = post(client, kind="deal", context_id="c1", category="insurance")
    books = client.get(ROOT).json()["trips"]
    assert len(books) == 2
    assert {t["id"]: [e["id"] for e in t["entries"]] for t in books} == {
        "cargo:c1": [old], "deal:c1": [standalone]}
    assert client.post(ROOT + "/cargo:c2/entries", json=entry()).status_code == 404
    for kind in ("cargo", "deal"):
        url = f"{ROOT}/{kind}:c1/entries"
        b = entry(category="fuel")
        ident = client.post(url, json=b).json()["id"]
        assert client.post(url, json=b).json()["deduplicated"]
        with sqlite3.connect(config.DB_PATH) as c:
            assert c.execute("""SELECT workspace_kind,workspace_id,vehicle_id,deal_id FROM driver_expenses
                WHERE id=?""", (ident,)).fetchone() == (kind, "c1", "v1", "c1" if kind == "deal" else None)
    assert client.put(f"{ROOT}/deal:c1/entries/{old}", json=entry(version=1)).status_code == 404
    path = f"{ROOT}/cargo:c1/entries/{old}"
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE deals SET vehicle_plate_snapshot='A999' WHERE id='d1'")
        c.execute("UPDATE cargos SET from_city='Другой город' WHERE id='c1'")
        c.row_factory = sqlite3.Row
        def row():
            return dict(c.execute("SELECT * FROM driver_expenses WHERE id=?", (old,)).fetchone())
        prior = row()
        c.commit()
        assert client.put(path, json=entry(version=1, amount_minor=100)).is_success
        assert client.put(path, json=entry(version=1)).status_code == 409
        after = row()
        assert after["version"] == 2 and after["amount_minor"] == 100
        assert {k for k in prior if prior[k] != after[k]} <= {"version", "amount_minor", "spent_on", "updated_at"}
    assert client.get(path + "/receipt").json() == photo()
    login(client)
    assert client.get(path + "/receipt").status_code == 404
    assert old not in client.get(ROOT).text and standalone not in client.get(ROOT).text


def test_settlement_and_special_modes_are_read_only_in_book(client):
    from tests.test_expense_workspace import post

    login(client)
    assert client.put("/workspace/obligations", json={"kind": "trip", "context_id": "t1",
        "direction": "outgoing", "amount": "100", "currency": "KZT", "finance_mode": "forwarder"}).is_success
    paid = post(client, category="fuel", finance_mode="forwarder", settles_obligation=True, receipt=photo())
    commission = post(client, category="commission", finance_mode="forwarder")
    before = client.get("/workspace/summary?mode=forwarder").json()["obligations"]
    assert before[0]["received_or_paid"] == "12.30"
    book = client.get(ROOT).json()["trips"][0]
    assert {e["id"]: e["category"] for e in book["entries"]} == {commission: "commission", paid: "fuel"}
    for e in book["entries"]:
        assert not e["editable"] and e["advanced_mode"] == "forwarder"
        assert e["settles_obligation"] == (e["id"] == paid)
        path = f"{ROOT}/trip:t1/entries/{e['id']}"
        assert client.put(path, json=entry(version=1)).status_code == 404
        assert client.delete(path + "?version=1").status_code == 404
    ws.init_workspace_schema()
    assert client.get("/workspace/summary?mode=forwarder").json()["obligations"] == before
    assert client.get(f"{ROOT}/trip:t1/entries/{paid}/receipt").json() == photo()
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE trips SET status='delivered' WHERE id='t1'")
    assert client.get(ROOT).json()["trips"][0]["archived"]
    assert client.post(ROOT + "/trip:t1/entries", json=entry()).status_code == 409


def test_deal_later_linked_to_trip_is_shown_once_without_rebinding(client):
    login(client)
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE deals SET trip_id=NULL WHERE id='d1'")
    url = ROOT + "/deal:d1/entries"
    b = entry(category="fuel", receipt=photo())
    ident = client.post(url, json=b).json()["id"]
    with sqlite3.connect(config.DB_PATH) as c:
        prior = c.execute("SELECT * FROM driver_expenses WHERE id=?", (ident,)).fetchone()
        c.execute("UPDATE deals SET trip_id='t1' WHERE id='d1'")
    books = client.get(ROOT).json()["trips"]
    assert [t["id"] for t in books] == ["trip:t1"]
    assert [e["id"] for e in books[0]["entries"]] == [ident]
    item = books[0]["entries"][0]
    assert item["client_id"] == b["client_id"] and not item["editable"]
    assert client.post(url, json=b).status_code == 404
    current = ROOT + "/trip:t1/entries"
    assert client.post(current, json=b).status_code == 409
    assert client.get(f"{current}/{ident}/receipt").json() == photo()
    assert client.put(f"{current}/{ident}", json=entry(version=1)).status_code == 404
    with sqlite3.connect(config.DB_PATH) as c:
        assert c.execute("SELECT * FROM driver_expenses").fetchall() == [prior]
        c.execute("UPDATE trips SET driver_id='other' WHERE id='t1'")
        c.execute("UPDATE deals SET driver_id='other' WHERE id='d1'")
    assert client.get(ROOT).json()["trips"] == []
    assert client.get(f"{current}/{ident}/receipt").status_code == 404
    assert client.post(current, json=entry()).status_code == 404
    login(client, "other", "driver")
    assert ident not in client.get(ROOT).text
    assert client.get(f"{current}/{ident}/receipt").status_code == 404


def second_vehicle():
    # Та же пара рейс/груз, ещё одна машина и две сделки по ней.
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("""INSERT INTO vehicles(id,owner_user_id,vehicle_registration_country_code,vehicle_type,
            body_type,make,model,license_plate,payload_tons,cargo_volume_m3)
            VALUES('v3','driver','KZ','truck','tent','M','M','C333',20,90)""")
        for deal in ("d3", "d4"):
            c.execute("""INSERT INTO deals(id,cargo_id,trip_id,bid_id,shipper_id,driver_id,vehicle_id,
                vehicle_plate_snapshot,from_city,to_city,amount)
                VALUES(?,'c1','t1',?,'shipper','driver','v3','C333','Иу','Алматы',7000)""", (deal, "b" + deal))


def test_vehicle_cards_scope_retries_and_totals(client):
    from tests.test_expense_workspace import post

    login(client)
    second_vehicle()
    first = post(client, vehicle_id="v1", amount="10.01", receipt=photo())
    second = post(client, vehicle_id="v3", amount="20.02")
    assert client.put("/workspace/obligations", json={"kind": "trip", "context_id": "t1",
        "direction": "outgoing", "amount": "100", "currency": "KZT"}).is_success
    loose = post(client, amount="30.03", settles_obligation=True, receipt=photo())
    before = client.get("/workspace/summary").json()["obligations"]

    def snapshot():
        with sqlite3.connect(config.DB_PATH) as c:
            return (c.execute("SELECT * FROM driver_expenses WHERE id IN (?,?,?) ORDER BY id",
                              (first, second, loose)).fetchall(),
                    c.execute("SELECT * FROM expense_private_receipts ORDER BY id").fetchall(),
                    c.execute("SELECT * FROM expense_finance_obligations_v2").fetchall())

    def cards():
        books = client.get(ROOT).json()["trips"]
        assert len(books) == len({t["id"] for t in books}) == 3
        assert all((t["kind"], t["context_id"]) == ("trip", "t1") for t in books)
        return {t["vehicle_id"]: t for t in books}

    old = snapshot()
    books = cards()
    assert books["v1"]["title"] == "A123" and books["v3"]["title"] == "C333"
    assert books[None]["unplaced"] and not books[None]["entries"][0]["editable"]
    assert {k: [e["id"] for e in t["entries"]] for k, t in books.items()} == {
        "v1": [first], "v3": [second], None: [loose]}
    a, b, u = (ROOT + "/" + books[k]["id"] + "/entries" for k in ("v1", "v3", None))
    assert client.get(f"{a}/{first}/receipt").json() == photo()
    assert client.get(f"{u}/{loose}/receipt").json() == photo()
    assert client.get(f"{b}/{first}/receipt").status_code == 404
    assert client.get(f"{u}/{first}/receipt").status_code == 404
    assert client.get(f"{a}/{loose}/receipt").status_code == 404
    assert client.delete(f"{b}/{first}?version=1").status_code == 404
    assert client.post(u, json=entry()).status_code == 409
    assert client.put(f"{u}/{loose}", json=entry(version=1)).status_code == 409
    assert client.post(ROOT + "/trip:t1/entries", json=entry()).status_code == 404
    assert client.post(ROOT + "/trip:t1/entries", json=entry(vehicle_id="v2")).status_code == 404
    for wrong in ("v1", "v2", "missing"):
        assert client.post(b, json=entry(vehicle_id=wrong)).status_code == 409
        assert client.put(f"{b}/{second}", json=entry(vehicle_id=wrong, version=1)).status_code == 409
    body = entry(vehicle_id="v3", amount_minor=404)
    created = client.post(b, json=body).json()["id"]
    assert client.post(b, json=body).json() == {"ok": True, "id": created, "deduplicated": True}
    assert client.post(a, json={**body, "vehicle_id": "v1"}).status_code == 409
    assert client.put(f"{a}/{created}", json=entry(vehicle_id="v1", version=1)).status_code == 404
    update = entry(vehicle_id="v3", version=1, amount_minor=505)
    assert client.put(f"{b}/{created}", json=update).is_success
    assert client.put(f"{b}/{created}", json=update).status_code == 409
    with sqlite3.connect(config.DB_PATH) as c:
        assert c.execute("""SELECT workspace_kind,workspace_id,vehicle_id,binding_vehicle_id,vehicle_plate
            FROM driver_expenses WHERE id=?""", (created,)).fetchone() == ("trip", "t1", "v3", "v3", "C333")
    books = cards()
    assert {k: sum(e["amount_minor"] for e in t["entries"]) for k, t in books.items()} == {
        "v1": 1001, "v3": 2507, None: 3003}
    assert sorted(e["id"] for t in books.values() for e in t["entries"]) == sorted([first, second, loose, created])
    assert client.get("/workspace/summary").json()["totals"] == [{"amount": "65.11", "currency": "KZT"}]
    assert client.get("/workspace/summary").json()["obligations"] == before
    assert snapshot() == old
    for k, expected in [("v1", "10.01"), ("v3", "25.07"), (None, "30.03")]:
        t = books[k]
        url = f"{ROOT}/{t['id']}/report/xlsx"
        versions = {e["id"]: e["version"] for e in t["entries"]}
        payload = {"labels": {**LABELS, "noVehicle": "Машина не выбрана"}, "versions": versions}
        data = client.post(url, json=payload).json()["data"]
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(data))) as z:
            xml = ElementTree.fromstring(z.read("xl/worksheets/sheet1.xml"))
            assert xml.findall(".//{*}v")[-1].text == expected
            assert xml.find(".//{*}t").text == (t["title"] if k else "Машина не выбрана")
        assert client.post(url, json={**payload, "versions": {first: 1, loose: 1}}).status_code == 409
    login(client, "other", "driver")
    assert client.post(b, json=body).status_code == 404
    assert client.get(f"{a}/{first}/receipt").status_code == 404


def test_cargo_multiple_vehicles_single_compatibility_and_stale_binding(client):
    from tests.test_expense_workspace import post

    login(client, "shipper", "client")
    base = ROOT + "/cargo:c1/entries"
    old = entry(category="fuel")
    assert client.post(base, json=old).is_success
    assert client.post(base, json=old).json()["deduplicated"]
    queued = entry(vehicle_id="v1")
    assert client.post(base, json=queued).is_success
    second_vehicle()
    books = {t["vehicle_id"]: t for t in client.get(ROOT).json()["trips"]}
    assert set(books) == {"v1", "v3"}
    assert client.post(base, json=queued).json()["deduplicated"]
    assert client.post(f"{ROOT}/{books['v1']['id']}/entries", json=queued).json()["deduplicated"]
    url = f"{ROOT}/{books['v3']['id']}/entries"
    assert client.post(url, json=entry(vehicle_id="v2")).status_code == 409
    created = client.post(url, json=entry(vehicle_id="v3")).json()["id"]
    assert client.put(f"{url}/{created}", json=entry(version=1, vehicle_id="v3")).is_success
    loose = post(client, kind="cargo", context_id="c1", category="warehouse")
    with sqlite3.connect(config.DB_PATH) as c:
        assert c.execute("SELECT workspace_kind,workspace_id,vehicle_id FROM driver_expenses WHERE id=?",
                         (created,)).fetchone() == ("cargo", "c1", "v3")
        c.execute("UPDATE deals SET vehicle_id=NULL WHERE id IN ('d3','d4')")
    assert client.post(url, json=entry(vehicle_id="v3")).status_code == 404
    assert client.post(base, json=entry(vehicle_id="v3")).status_code == 404
    assert client.post(base, json=queued).json()["deduplicated"]
    books = {t["vehicle_id"]: t for t in client.get(ROOT).json()["trips"]}
    assert set(books) == {"v1", None}
    assert books["v1"]["id"] == "cargo:c1" and len(books["v1"]["entries"]) == 2
    assert books[None]["unplaced"] and {e["id"] for e in books[None]["entries"]} == {loose, created}
    assert not any(e["editable"] for e in books[None]["entries"])


def test_five_vehicle_cargo_deduplicates_by_id_and_keeps_keys_after_plate_change(client):
    login(client, "shipper", "client")
    second_vehicle()
    with sqlite3.connect(config.DB_PATH) as c:
        for i in (4, 5, 6):
            c.execute("""INSERT INTO vehicles(id,owner_user_id,vehicle_registration_country_code,vehicle_type,
                body_type,make,model,license_plate,payload_tons,cargo_volume_m3)
                VALUES(?,?,'KZ','truck','tent','M','M',?,20,90)""", (f"v{i}", f"driver{i}", f"X00{i}"))
            c.execute("""INSERT INTO deals(id,cargo_id,bid_id,shipper_id,driver_id,vehicle_id,
                vehicle_plate_snapshot,from_city,to_city,amount)
                VALUES(?,'c1',?,'shipper',?,?,'A123','Иу','Алматы',7000)""",
                (f"extra{i}", f"bid{i}", f"driver{i}", f"v{i}"))
    books = client.get(ROOT).json()["trips"]
    assert len(books) == len({t["title"] for t in books}) == 5
    keys = {t["vehicle_id"]: t["id"] for t in books}
    assert set(keys) == {"v1", "v3", "v4", "v5", "v6"}
    bodies = {v: entry(vehicle_id=v, amount_minor=i) for i, v in enumerate(keys, 1)}
    for v, key in keys.items():
        assert client.post(f"{ROOT}/{key}/entries", json=bodies[v]).is_success
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE deals SET vehicle_plate_snapshot='Z987' WHERE vehicle_id='v6'")
    assert client.post(f"{ROOT}/{keys['v6']}/entries", json=bodies["v6"]).json()["deduplicated"]
    refreshed = client.get(ROOT).json()["trips"]
    assert {t["vehicle_id"]: t["id"] for t in refreshed} == keys
    assert all(len(t["entries"]) == 1 for t in refreshed)
    assert sum(t["entries"][0]["amount_minor"] for t in refreshed) == 15
    assert client.get("/workspace/summary").json()["totals"] == [{"amount": "0.15", "currency": "KZT"}]


def test_public_route_without_vehicle_can_record_expenses(client):
    login(client)
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE trips SET vehicle_id=NULL WHERE id='t1'")
        c.execute("UPDATE deals SET vehicle_id=NULL,vehicle_plate_snapshot='' WHERE trip_id='t1'")
    book = next(t for t in client.get(ROOT).json()["trips"] if t["id"] == "trip:t1")
    assert not book["unplaced"] and book["vehicle_id"] is None
    body = entry(vehicle_id=None, receipt=photo())
    path = ROOT + "/trip:t1/entries"
    ident = client.post(path, json=body).json()["id"]
    assert client.post(path, json=body).json()["deduplicated"]
    assert client.put(f"{path}/{ident}", json=entry(vehicle_id=None, version=1)).is_success
    book = next(t for t in client.get(ROOT).json()["trips"] if t["id"] == "trip:t1")
    assert len(book["entries"]) == 1 and book["entries"][0]["editable"]
    # Изменение маршрута после постановки в очередь не назначает новую машину молча.
    with sqlite3.connect(config.DB_PATH) as c:
        c.execute("UPDATE trips SET vehicle_id='v1' WHERE id='t1'")
        c.execute("UPDATE deals SET vehicle_id='v1' WHERE id='d1'")
    assert client.post(path, json=entry(vehicle_id=None)).status_code == 409


def test_report_refuses_missing_glyphs(monkeypatch):
    from services import expense_report
    class Mask:
        def __init__(self, value):
            self.value = value
            self.size = (1, 1)
        def __bytes__(self):
            return self.value
    class Font:
        def getmask(self, ch):
            return Mask(b"x" if ord(ch) > 127 else b"a")
    monkeypatch.setattr(expense_report.ImageFont, "truetype", lambda *args: Font())
    import pytest
    with pytest.raises(ValueError, match="report_font_unavailable"):
        expense_report._report_font([["中文"]])
    assert isinstance(expense_report._report_font([["ABC"]]), Font)
