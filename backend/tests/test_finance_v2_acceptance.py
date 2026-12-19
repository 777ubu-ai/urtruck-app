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


def test_large_ledger_first_page_and_summary(client):
    import sqlite3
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
            start = perf_counter()
            response = summary(client)
            summary_ms = (perf_counter()-start)*1000
            start = perf_counter()
            page = client.get("/workspace/entries", params={"kind":"trip", "context_id":"t1", "limit":50}).json()
            page_ms = (perf_counter()-start)*1000
            next_page = client.get("/workspace/entries", params={"kind":"trip", "context_id":"t1", "limit":50, "offset":50}).json()
            assert response["count"] == size
            assert response["cash"]["net"] == [{"currency": "USD", "amount": f"{-size:.2f}"}]
            assert len(page["expenses"]) == 50
            assert page["next_offset"] == 50
            assert not ({x["id"] for x in page["expenses"]} & {x["id"] for x in next_page["expenses"]})
            print(f"FINANCE_QA rows={size} summary_ms={summary_ms:.1f} first_page_ms={page_ms:.1f}", flush=True)
