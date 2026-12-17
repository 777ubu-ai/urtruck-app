"""Pagination through the real role gate with synthetic sessions and isolated feeds."""
from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import external_freight
from database import db, external_freight_dal as dal, registration_dal
from services.carrier_directory import publish_contacts


@pytest.mark.parametrize("role,kind,offers,contacts", [
    ("driver", "cargo", 32, 31),
    ("client", "vehicle", 32, 0),
    ("client", "vehicle", 30, 31),
    ("client", "vehicle", 2, 59),
])
def test_role_feed_pages(monkeypatch, tmp_path, role, kind, offers, contacts):
    monkeypatch.setattr(db.config, "DB_PATH", str(tmp_path / "accounts.sqlite3"))
    db.init_db()
    registration_dal.init_registration_schema()
    catalog = tmp_path / "catalog.sqlite3"
    monkeypatch.setenv("EXTERNAL_FREIGHT_FEED_ENABLED", "true")
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    monkeypatch.setenv("EXTERNAL_CARRIER_DIRECTORY_DB", str(catalog))
    dal.init_schema()
    now = datetime.now(timezone.utc).isoformat()
    records = [{
        "source_id": "synthetic", "source_message_id": str(i), "segment_id": "0",
        "kind": kind, "source_published_at": now, "original_text": "Synthetic",
        "contacts": ["+7 777 000 00 00"], "origin": "Алматы" if i < 2 else "Астана",
        "destination": "Ташкент", "classification_status": "approved", "status": "active",
    } for i in range(offers)]
    for start in range(0, offers, dal.MAX_BATCH):
        dal.import_records(records[start:start + dal.MAX_BATCH])
    if contacts:
        publish_contacts([{
            "id": f"carrier_{i:020x}", "name": "Synthetic", "record_type": "carrier",
            "phones": ["+77000000001"], "emails": [], "availability": "unknown",
            "publication_status": "ready_for_directory_import", "provenance": [],
        } for i in range(contacts)], catalog)

    url = "/api/v1/external-freight"
    app = FastAPI()
    app.include_router(external_freight.router, prefix=url)
    client = TestClient(app)
    assert client.get(url).status_code == 401
    user = registration_dal.get_or_create_driver_by_email(f"{role}-{offers}@example.invalid")
    registration_dal.upgrade_level(user["id"], 1, role=role)
    token = registration_dal.create_session(user["id"])
    client.headers.update({"Authorization": f"Bearer {token}"})

    def fetch(**params):
        response = client.get(url, params={"include_carriers": True, "include_price_metadata": False,
                                           "sort": "newest", "limit": 30, **params})
        assert response.status_code == 200
        page = response.json()
        assert all(item["kind"] in {kind, "carrier_contact"} for item in page["items"])
        return page

    filtered = fetch(origin="Алматы")
    assert len(filtered["items"]) == 2 and filtered["next_cursor"] is None
    small = fetch(limit=2)
    assert len(small["items"]) == 2 and small["next_cursor"]
    total = offers + (contacts if role == "client" else 0)
    items = []
    page = fetch()
    for offset in range(0, total, 30):
        assert len(page["items"]) == min(30, total - offset)
        items.extend(page["items"])
        cursor = page["next_cursor"]
        if offset + 30 < total:
            assert cursor
            page = fetch(cursor=cursor)
            assert fetch(cursor=cursor)["items"] == page["items"]
        else:
            assert cursor is None
    assert len({item["id"] for item in items}) == total
    assert [item["kind"] for item in items] == [kind] * offers + ["carrier_contact"] * (total - offers)
