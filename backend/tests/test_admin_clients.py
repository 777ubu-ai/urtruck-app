import sqlite3
from contextlib import contextmanager
import pytest
from fastapi import HTTPException
from api import admin_clients as clients

@pytest.fixture
def database(monkeypatch, tmp_path):
    db=sqlite3.connect(":memory:")
    db.row_factory=sqlite3.Row
    db.execute("CREATE TABLE drivers_registration(id TEXT,role TEXT,full_name TEXT,phone TEXT,email TEXT,contact_email TEXT,status TEXT,basic_onboarding_completed INTEGER,created_at TEXT,updated_at TEXT)")
    db.executemany("INSERT INTO drivers_registration VALUES(?,?,?,?,?,?,?,?,?,?)",[
        ("1","driver","Test Driver","+77001234567","driver@example.com",None,"basic",1,"2026-01-01","2026-01-01"),
        ("2","client","Test Client","+77007654321","client@example.com","office@example.com","pending",0,"2026-01-02","2026-01-02"),
        ("3","guest","Guest","guest_123",None,None,"pending",0,"2026-01-03","2026-01-03")])
    @contextmanager
    def connection():
        yield db
    monkeypatch.setattr(clients,"get_conn",connection)
    monkeypatch.setenv("URTRUCK_CONTACT_AUDIT_PATH",str(tmp_path/"audit.log"))
    yield tmp_path
    db.close()

def test_directory_filters_and_masks(database):
    result=clients.directory("admin",role="driver",q="",limit=50,offset=0)
    assert result["total"]==1
    assert "phone" not in result["users"][0]
    assert "email" not in result["users"][0]
    assert clients.directory("admin",role="",q="office@example.com",limit=50,offset=0)["total"]==1

def test_reveal_audited_and_guest_excluded(database,monkeypatch):
    assert clients.contacts("1","admin")["phone"]=="+77001234567"
    assert '"client_id": "1"' in (database/"audit.log").read_text()
    with pytest.raises(HTTPException):
        clients.contacts("3","admin")
    monkeypatch.delenv("URTRUCK_CONTACT_AUDIT_PATH")
    with pytest.raises(HTTPException) as exc:
        clients.contacts("1","admin")
    assert exc.value.status_code==503

def test_placeholder_is_not_phone():
    assert clients._phone("guest_123456789") is None
    assert clients._phone("auth_123456789") is None
