"""Read-only customer directory for authenticated control-center administrators."""
import os
import json
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from api.admin import check_admin
from database.db import get_conn

router = APIRouter()

def _phone(value):
    value = (value or "").strip()
    return value if 7 <= sum(c.isdigit() for c in value) <= 15 and all(c in "+0123456789 ()-" for c in value) else None

def _mask(value):
    return value[:3] + "••••" + value[-3:] if value else None

def _email(value):
    value = (value or "").strip()
    return value if "@" in value else None

def _audit(actor, client_id):
    path = os.environ.get("URTRUCK_CONTACT_AUDIT_PATH")
    if not path:
        raise HTTPException(503, "Журнал доступа к контактам не настроен")
    try:
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as f:
            f.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(), "actor": actor, "client_id": client_id, "action": "contact_view"}) + "\n")
            f.flush()
            os.fsync(f.fileno())
    except OSError:
        raise HTTPException(503, "Журнал доступа недоступен")

@router.get("/directory")
def directory(_admin=Depends(check_admin), role: str = "", q: str = Query("", max_length=120), limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)):
    if role not in ("", "driver", "client"):
        raise HTTPException(400, "Недопустимая роль")
    where = "role IN ('driver','client')"
    args = []
    if role:
        where += " AND role=?"
        args.append(role)
    if q.strip():
        where += " AND (instr(lower(coalesce(full_name,'')),lower(?))>0 OR instr(lower(coalesce(phone,'')),lower(?))>0 OR instr(lower(coalesce(email,'')),lower(?))>0 OR instr(lower(coalesce(contact_email,'')),lower(?))>0)"
        args.extend([q.strip()]*4)
    with get_conn() as c:
        total = c.execute("SELECT count(*) FROM drivers_registration WHERE "+where,args).fetchone()[0]
        rows = c.execute("SELECT id,role,full_name,phone,email,contact_email,status,basic_onboarding_completed,created_at,updated_at FROM drivers_registration WHERE "+where+" ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",args+[limit,offset]).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        phone = _phone(item.pop("phone", None))
        email = _email(item.pop("email", None))
        contact = _email(item.pop("contact_email", None))
        item.update(phone_masked=_mask(phone), has_email=bool(email or contact))
        result.append(item)
    return {"users":result,"total":total,"limit":limit,"offset":offset}

@router.get("/directory/{client_id}/contacts")
def contacts(client_id: str, admin=Depends(check_admin)):
    with get_conn() as c:
        row = c.execute("SELECT phone,email,contact_email FROM drivers_registration WHERE id=? AND role IN ('driver','client')",(client_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Клиент не найден")
    _audit(admin, client_id)
    return {"phone":_phone(row["phone"]),"login_email":_email(row["email"]),"contact_email":_email(row["contact_email"])}
