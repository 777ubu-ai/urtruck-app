"""Owner V2 acceptance cases on the existing isolated fixture."""
from uuid import uuid4
from tests.test_expense_workspace import client, post


def agreed(client, direction, amount, version=None):
    payload = {"kind": "trip", "context_id": "t1", "direction": direction,
               "amount": amount, "currency": "USD"}
    if version is not None:
        payload["version"] = version
    return client.put("/workspace/obligations", json=payload)


def movement(client, direction, amount):
    return client.post("/workspace/movements", json={
        "client_id": uuid4().hex, "kind": "trip", "context_id": "t1",
        "direction": direction, "amount": amount, "currency": "USD",
        "movement_on": "2026-12-19"})


def summary(client):
    return client.get("/workspace/summary", params={"from_date": "2026-12-19",
        "to_date": "2026-12-19", "currency": "USD"}).json()


def test_real_expense_reduces_cash_result(client):
    assert agreed(client, "incoming", "5000").status_code == 200
    assert movement(client, "incoming", "3000").status_code == 200
    post(client, amount="1500", currency="USD", category="fuel")
    cash = summary(client)["cash"]
    assert cash["net"] == [{"currency": "USD", "amount": "1500.00"}]
    assert summary(client)["vehicles"] == [{"vehicle_id":"v1","plate":"A123","currency":"USD","amount":"1500.00"}]


def test_incoming_and_outgoing_obligations_coexist(client):
    assert agreed(client, "incoming", "6000").status_code == 200
    assert agreed(client, "outgoing", "4800").status_code == 200
    assert movement(client, "incoming", "4000").status_code == 200
    assert movement(client, "outgoing", "3000").status_code == 200
    rows = {r["direction"]: r for r in summary(client)["obligations"]}
    assert rows["incoming"]["remaining"] == "2000.00"
    assert rows["outgoing"]["remaining"] == "1800.00"


def test_overpayment_is_retained_and_not_negative_debt(client):
    assert agreed(client, "incoming", "100").status_code == 200
    assert movement(client, "incoming", "110").status_code == 200
    row = summary(client)["obligations"][0]
    assert row["remaining"] == "0.00"
    assert row["overpaid"] == "10.00"


def test_direct_income_needs_no_obligation_and_is_editable_once(client):
    body = {"client_id": uuid4().hex, "kind": "general", "context_id": None,
            "direction": "incoming", "amount": "75.25", "currency": "KZT",
            "movement_on": "2026-12-19", "category": "additional", "comment": "Доставка"}
    created = client.post("/workspace/movements", json=body)
    assert created.status_code == 200
    assert client.post("/workspace/movements", json=body).json()["id"] == created.json()["id"]
    rows = client.get("/workspace/movements", params={"currency": "KZT"}).json()["movements"]
    assert len(rows) == 1 and rows[0]["category"] == "additional" and rows[0]["context"]["kind"] == "general"
    cash = client.get("/workspace/summary", params={"currency": "KZT"}).json()["cash"]
    assert cash["received"] == [{"currency": "KZT", "amount": "75.25"}]
    assert cash["net"] == [{"currency": "KZT", "amount": "75.25"}]
    changed = client.put("/workspace/movements/" + created.json()["id"], json={
        **body, "version": 1, "amount": "80.00", "category": "additional"})
    assert changed.status_code == 200
    assert client.get("/workspace/summary", params={"currency": "KZT"}).json()["cash"]["received"] == [
        {"currency": "KZT", "amount": "80.00"}]
    assert client.delete("/workspace/movements/" + created.json()["id"], params={"version": 2}).status_code == 200
    assert client.get("/workspace/summary", params={"currency": "KZT"}).json()["cash"]["received"] == []


def test_finance_modes_partition_books_without_changing_platform_role(client):
    post(client, amount="10", currency="USD", category="fuel", finance_mode="driver")
    forwarder = client.post("/workspace/entries", json={
        "client_id": uuid4().hex, "kind": "trip", "context_id": "t1", "amount": "20",
        "currency": "USD", "category": "commission", "spent_on": "2026-12-19", "finance_mode": "forwarder"})
    assert forwarder.status_code == 200
    assert client.get("/workspace/summary", params={"mode": "driver", "currency": "USD"}).json()["totals"] == [
        {"currency": "USD", "amount": "10.00"}]
    assert client.get("/workspace/summary", params={"mode": "forwarder", "currency": "USD"}).json()["totals"] == [
        {"currency": "USD", "amount": "20.00"}]
    assert client.put("/workspace/obligations", json={"kind":"trip","context_id":"t1",
        "direction":"incoming","amount":"90","currency":"USD","finance_mode":"client"}).status_code == 200
    incoming = client.get("/workspace/summary", params={"mode": "client", "currency": "USD"}).json()
    assert incoming["count"] == 0
    assert incoming["obligations"][0]["agreed"] == "90.00"


def test_expense_can_settle_outgoing_obligation_without_second_payment(client):
    assert client.put("/workspace/obligations", json={"kind":"trip","context_id":"t1",
        "direction":"outgoing","amount":"100","currency":"USD","finance_mode":"forwarder"}).status_code == 200
    expense = client.post("/workspace/entries", json={"client_id":uuid4().hex,"kind":"trip","context_id":"t1",
        "amount":"45","currency":"USD","category":"commission","spent_on":"2026-12-19",
        "finance_mode":"forwarder","settles_obligation":True})
    assert expense.status_code == 200, expense.text
    result = client.get("/workspace/summary", params={"mode":"forwarder","currency":"USD"}).json()
    assert result["obligations"][0]["received_or_paid"] == "45.00"
    assert result["obligations"][0]["remaining"] == "55.00"
    assert result["cash"]["paid"] == [{"currency":"USD","amount":"45.00"}]


def test_multiple_counterparty_obligations_require_exact_settlement_link(client):
    first = client.put("/workspace/obligations", json={"kind":"trip","context_id":"t1","direction":"incoming",
        "counterparty":"Alpha Logistics","amount":"100","currency":"USD"})
    second = client.put("/workspace/obligations", json={"kind":"trip","context_id":"t1","direction":"incoming",
        "counterparty":"Beta Cargo","amount":"200","currency":"USD"})
    assert first.status_code == second.status_code == 200
    a, b = first.json()["id"], second.json()["id"]
    assert a != b
    payment = {"client_id":uuid4().hex,"kind":"trip","context_id":"t1","direction":"incoming",
        "amount":"30","currency":"USD","movement_on":"2026-12-19"}
    assert client.post("/workspace/movements", json=payment).status_code == 422
    assert client.post("/workspace/movements", json={**payment,"obligation_id":a}).status_code == 200
    assert client.post("/workspace/movements", json={**payment,"client_id":uuid4().hex,"amount":"20","obligation_id":b}).status_code == 200
    rows = {row["counterparty"]:row for row in client.get("/workspace/summary").json()["obligations"]}
    assert rows["Alpha Logistics"]["remaining"] == "70.00"
    assert rows["Beta Cargo"]["remaining"] == "180.00"
    assert rows["Alpha Logistics"]["id"] == a


def test_renaming_obligation_to_existing_counterparty_is_conflict(client):
    first = client.put("/workspace/obligations", json={"kind":"trip","context_id":"t1","direction":"incoming",
        "counterparty":"Alpha","amount":"100","currency":"USD"}).json()
    client.put("/workspace/obligations", json={"kind":"trip","context_id":"t1","direction":"incoming",
        "counterparty":"Beta","amount":"200","currency":"USD"})
    duplicate = client.put("/workspace/obligations", json={"id":first["id"],"version":1,"kind":"trip","context_id":"t1",
        "direction":"incoming","counterparty":" beta ","amount":"100","currency":"USD"})
    assert duplicate.status_code == 409 and duplicate.json()["detail"] == "expense_obligation_duplicate"


def test_private_finance_trip_and_unique_private_vehicle_never_publish_to_market(client):
    same = client.post("/workspace/vehicles", json={"country":"kz","license_plate":" a123 ","finance_mode":"forwarder"})
    assert same.status_code == 200 and same.json()["existing"] is True and same.json()["vehicle"]["id"] == "v1"
    vehicle = client.post("/workspace/vehicles", json={"country":"kz","license_plate":" zz 999 ","make":"Volvo",
        "finance_mode":"forwarder"})
    assert vehicle.status_code == 200 and vehicle.json()["vehicle"]["private"] is True
    assert client.post("/workspace/vehicles", json={"country":"KZ","license_plate":"ZZ999","finance_mode":"forwarder"}).status_code == 409
    trip_body = {"client_id":uuid4().hex,"from_city":"Иу","to_city":"Астана","trip_on":"2026-12-20",
        "vehicle_id":vehicle.json()["vehicle"]["id"],"counterparty":"Transit Co","mileage_km":"1200.5",
        "amount":"2400","currency":"USD","finance_mode":"forwarder"}
    created = client.post("/workspace/private-trips", json=trip_body)
    assert created.status_code == 200, created.text
    ident = created.json()["context"]["id"]
    assert created.json()["context"]["private"] is True
    assert created.json()["context"]["vehicles"][0]["plate"] == "ZZ 999"
    assert client.post("/workspace/private-trips", json=trip_body).json()["context"]["id"] == ident
    another_book = client.post("/workspace/private-trips", json={**trip_body,"client_id":uuid4().hex,
        "finance_mode":"driver","from_city":"Бишкек","to_city":"Тараз"})
    assert another_book.status_code == 200 and another_book.json()["context"]["vehicles"][0]["id"] == vehicle.json()["vehicle"]["id"]
    with __import__("sqlite3").connect(__import__("config").DB_PATH) as db:
        assert db.execute("SELECT count(*) FROM trips").fetchone()[0] == 2
    listing = client.get("/workspace/contexts", params={"mode":"forwarder"}).json()["contexts"]
    assert any(row["id"] == ident and row["private"] for row in listing)
    assert ident not in [row["id"] for row in client.get("/workspace/contexts", params={"mode":"driver"}).json()["contexts"]]
    expense = client.post("/workspace/entries", json={"client_id":uuid4().hex,"kind":"trip","context_id":ident,
        "vehicle_id":vehicle.json()["vehicle"]["id"],"amount":"100","currency":"USD","category":"commission",
        "spent_on":"2026-12-20","finance_mode":"forwarder"})
    assert expense.status_code == 200, expense.text
    summary = client.get("/workspace/summary", params={"mode":"forwarder","kind":"trip","context_id":ident}).json()
    assert summary["totals"] == [{"currency":"USD","amount":"100.00"}]
    client.headers.update({"X-User":"intruder"})
    assert ident not in [row["id"] for row in client.get("/workspace/contexts", params={"mode":"forwarder"}).json()["contexts"]]


def test_report_compares_equal_length_dates_per_currency_and_classifies_only_known_costs(client):
    post(client, amount="10", currency="USD", category="fuel", spent_on="2026-12-18")
    post(client, amount="12", currency="USD", category="other", spent_on="2026-12-19")
    client.post("/workspace/movements", json={"client_id":uuid4().hex,"kind":"trip","context_id":"t1",
        "direction":"incoming","amount":"20","currency":"USD","movement_on":"2026-12-18"})
    client.post("/workspace/movements", json={"client_id":uuid4().hex,"kind":"trip","context_id":"t1",
        "direction":"incoming","amount":"30","currency":"USD","movement_on":"2026-12-19"})
    result = client.get("/workspace/summary", params={"from_date":"2026-12-19","to_date":"2026-12-19","currency":"USD"}).json()
    assert result["comparison"]["from_date"] == result["comparison"]["to_date"] == "2026-12-18"
    assert result["comparison"]["cash"]["net"] == [{"currency":"USD","amount":"10.00"}]
    assert result["cash"]["net"] == [{"currency":"USD","amount":"18.00"}]
    assert result["cost_behavior"]["variable"] == []
    assert result["cost_behavior"]["unclassified"] == [{"currency":"USD","amount":"12.00"}]


def test_additive_migration_keeps_legacy_obligation_and_links_old_movement(client):
    import sqlite3
    import config
    with sqlite3.connect(config.DB_PATH) as db:
        db.execute("""INSERT INTO expense_context_revenue(owner_id,owner_role,kind,context_id,amount_minor,currency,direction)
          VALUES('driver','driver','trip','t1',500000,'USD','incoming')""")
        db.execute("""INSERT INTO expense_finance_movements
          (id,owner_id,owner_role,client_id,fingerprint,kind,context_id,direction,amount_minor,currency,movement_on,comment,category,finance_mode)
          VALUES('legacy-payment','driver','driver','legacy-client','old','trip','t1','incoming',300000,'USD','2026-12-18','','settlement','driver')""")
        db.commit()
    from api import expense_workspace
    expense_workspace.init_workspace_schema()
    result = client.get("/workspace/summary", params={"from_date":"2026-12-19","to_date":"2026-12-19","currency":"USD"}).json()
    obligation = result["obligations"][0]
    assert obligation["agreed"] == "5000.00" and obligation["received_or_paid"] == "3000.00"
    assert obligation["remaining"] == "2000.00"
    with sqlite3.connect(config.DB_PATH) as db:
        assert db.execute("SELECT count(*) FROM expense_context_revenue WHERE owner_id='driver'").fetchone()[0] == 1
        assert db.execute("SELECT obligation_id FROM expense_finance_movements WHERE id='legacy-payment'").fetchone()[0] == obligation["id"]


def test_movement_idor_is_denied_for_other_driver_and_shipper(client):
    for owner, role, kind, context_id in (("driver", "driver", "trip", "t1"),
                                           ("shipper", "client", "cargo", "c1")):
        client.headers.update({"X-User": owner, "X-Role": role})
        body = {"client_id":uuid4().hex,"kind":kind,"context_id":context_id,"direction":"incoming",
            "amount":"5","currency":"KZT","movement_on":"2026-12-19","category":"additional"}
        created = client.post("/workspace/movements", json=body)
        assert created.status_code == 200
        client.headers.update({"X-User":"intruder", "X-Role":role})
        assert client.get("/workspace/movements").json()["movements"] == []
        assert client.put("/workspace/movements/"+created.json()["id"], json={**body,"version":1}).status_code == 404
        assert client.delete("/workspace/movements/"+created.json()["id"], params={"version":1}).status_code == 404


def test_private_trip_and_movement_receipt_are_owner_and_role_scoped(client):
    from base64 import b64encode
    from io import BytesIO
    from PIL import Image

    vehicle = client.post("/workspace/vehicles", json={"country":"KZ", "license_plate":"SEC 101"}).json()["vehicle"]
    trip = client.post("/workspace/private-trips", json={"client_id":uuid4().hex, "from_city":"A", "to_city":"B",
        "trip_on":"2026-12-19", "vehicle_id":vehicle["id"], "finance_mode":"driver"}).json()["context"]
    assert client.get("/workspace/contexts", params={"mode":"driver"}).json()["contexts"][-1]["id"] == trip["id"]

    image = BytesIO()
    Image.new("RGB", (1, 1), "white").save(image, format="PNG")
    receipt = {"mime":"image/png", "data":b64encode(image.getvalue()).decode()}
    payment = client.post("/workspace/movements", json={"client_id":uuid4().hex, "kind":"trip", "context_id":trip["id"],
        "direction":"incoming", "amount":"1.25", "currency":"KZT", "movement_on":"2026-12-19", "receipt":receipt,
        "finance_mode":"driver"})
    assert payment.status_code == 200, payment.text
    ident = payment.json()["id"]
    assert client.get(f"/workspace/movements/{ident}/receipt", params={"mode":"driver"}).json() == receipt

    client.headers.update({"X-User":"intruder", "X-Role":"driver"})
    assert client.get("/workspace/contexts", params={"mode":"driver"}).json()["contexts"] == []
    assert client.get(f"/workspace/movements/{ident}/receipt", params={"mode":"driver"}).status_code == 404
    client.headers.update({"X-User":"driver", "X-Role":"driver"})
    assert trip["id"] not in [row["id"] for row in client.get("/workspace/contexts", params={"mode":"client"}).json()["contexts"]]
    assert client.get(f"/workspace/movements/{ident}/receipt", params={"mode":"client"}).status_code == 404


def test_journal_merges_expenses_and_movements_with_filters_and_private_scope(client):
    post(client, amount="12.00", currency="USD", category="fuel", spent_on="2026-12-18")
    newest = movement(client, "incoming", "30.00").json()["id"]
    older = client.post("/workspace/movements", json={"client_id":uuid4().hex,"kind":"trip","context_id":"t1",
        "direction":"outgoing","amount":"4.00","currency":"USD","movement_on":"2026-12-17"}).json()["id"]
    first = client.get("/workspace/journal", params={"limit":1,"currency":"USD"}).json()
    second = client.get("/workspace/journal", params={"offset":1,"limit":1,"currency":"USD"}).json()
    assert first["journal"][0]["id"] == newest and first["journal"][0]["type"] == "movement"
    assert first["next_offset"] == 1
    assert second["journal"][0]["type"] == "expense" and second["journal"][0]["date"] == "2026-12-18"
    third = client.get("/workspace/journal", params={"offset":2,"limit":1,"currency":"USD","kind":"trip","context_id":"t1"}).json()
    assert third["journal"][0]["id"] == older
    client.headers.update({"X-User":"intruder"})
    assert client.get("/workspace/journal").json()["journal"] == []


def test_large_ledger_first_page_and_summary(client):
    import sqlite3
    from statistics import median
    from time import perf_counter
    import config
    post(client, amount="1", currency="USD", category="fuel")
    with sqlite3.connect(config.DB_PATH) as c:
        c.row_factory = sqlite3.Row
        template = dict(c.execute("SELECT * FROM driver_expenses").fetchone())
        columns = list(template)
        insert = "INSERT INTO driver_expenses (" + ",".join(columns) + ") VALUES (" + ",".join(["?"]*len(columns)) + ")"
        current = 1
        for size in (100, 1000, 10000):
            data = []
            for seq in range(current+1, size+1):
                row = {**template, "id": f"finance-qa-{seq}", "client_id": f"finance-qa-{seq}", "created_seq": seq}
                data.append([row[key] for key in columns])
            c.executemany(insert, data)
            c.commit()
            current = size
            summary_samples = []
            page_samples = []
            journal_samples = []
            for _ in range(9):
                start = perf_counter()
                response = summary(client)
                summary_samples.append((perf_counter()-start)*1000)
                start = perf_counter()
                page_response = client.get("/workspace/entries", params={"kind":"trip", "context_id":"t1", "limit":50})
                page_samples.append((perf_counter()-start)*1000)
                page = page_response.json()
                start = perf_counter()
                journal_response = client.get("/workspace/journal", params={"limit":50,"currency":"USD"})
                journal_samples.append((perf_counter()-start)*1000)
                journal_page = journal_response.json()
            def percentile(samples, fraction):
                ordered = sorted(samples)
                return ordered[max(0, int((len(ordered) * fraction + 0.999999)) - 1)]
            next_page = client.get("/workspace/entries", params={"kind":"trip", "context_id":"t1", "limit":50, "offset":50}).json()
            assert response["count"] == size
            assert response["cash"]["net"] == [{"currency": "USD", "amount": f"{-size:.2f}"}]
            assert len(page["expenses"]) == 50
            assert page["next_offset"] == 50
            assert not ({x["id"] for x in page["expenses"]} & {x["id"] for x in next_page["expenses"]})
            assert len(journal_page["journal"]) == 50 and journal_page["next_offset"] == 50
            assert all(a["date"] >= b["date"] for a,b in zip(journal_page["journal"],journal_page["journal"][1:]))
            print(f"FINANCE_QA rows={size} summary_ms_p50={median(summary_samples):.1f} summary_ms_p95={percentile(summary_samples, .95):.1f} "
                  f"page_ms_p50={median(page_samples):.1f} page_ms_p95={percentile(page_samples, .95):.1f} "
                  f"journal_ms_p50={median(journal_samples):.1f} journal_ms_p95={percentile(journal_samples, .95):.1f}", flush=True)
