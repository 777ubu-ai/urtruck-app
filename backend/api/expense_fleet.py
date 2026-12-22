"""Парк книжки. Только владелец приглашает, принимает только указанный профиль."""
import hashlib
import secrets
import time
from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field

from api.expense_contract import StrictBody, scope
from database.db import get_conn

router = APIRouter(prefix="/fleet")
FLEET_SCHEMA = """
CREATE TABLE IF NOT EXISTS expense_fleet_invitations (
    digest TEXT PRIMARY KEY, owner_id TEXT NOT NULL, target_id TEXT NOT NULL,
    target_account TEXT NOT NULL, position TEXT NOT NULL,
    expires_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER,
    CHECK (owner_id <> target_id)
);
CREATE INDEX IF NOT EXISTS expense_fleet_invitee ON expense_fleet_invitations(owner_id,target_id);
CREATE TABLE IF NOT EXISTS expense_notebook_managers (
    trip_id TEXT PRIMARY KEY, manager_id TEXT NOT NULL
);
"""
# Повторная проверка статуса обоих профилей при каждом обращении к парку.
MEMBERS = """
WITH verified AS (
    SELECT d.id,d.role,a.account_id,COALESCE(NULLIF(trim(d.full_name),''),d.id) AS label
    FROM drivers_registration d JOIN account_profiles a ON a.profile_id=d.id
    WHERE d.verification_level>=1 AND d.role IN ('driver','client')
        AND d.status IN ('pending','approved','under_review','manual_review')
), members AS (
    SELECT m.* FROM expense_fleet_members m
    JOIN verified boss ON boss.id=m.owner_id AND boss.role='client'
    JOIN verified person ON person.id=m.member_id
        AND person.role=CASE WHEN m.position='driver' THEN 'driver' ELSE 'client' END
    JOIN expense_fleet_members owner ON owner.member_id=m.owner_id AND owner.owner_id=m.owner_id
        AND owner.active=1 AND owner.position='owner'
    WHERE m.active=1 AND (m.position='owner' OR boss.account_id<>person.account_id)
)
"""


class Invite(StrictBody):
    target_id: str = Field(min_length=1, max_length=100)
    position: Literal["driver", "accountant", "dispatcher", "forwarder"]


class Acceptance(StrictBody):
    code: str


@contextmanager
def _write():
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        yield c


def _verified(c, who):
    person = c.execute(MEMBERS + "SELECT * FROM verified WHERE id=? AND role=?", who).fetchone()
    if not person:
        raise HTTPException(403, "fleet_profile_required")
    return person


def _owner(c, who):
    if who[1] != "client" or not c.execute(MEMBERS + """
            SELECT 1 FROM members WHERE owner_id=? AND position='owner'""", (who[0],)).fetchone():
        raise HTTPException(403, "fleet_owner_required")


def _cancel(c, owner, target, now):
    c.execute("""UPDATE expense_fleet_invitations SET revoked_at=? WHERE owner_id=? AND target_id=?
        AND revoked_at IS NULL AND used_at IS NULL""", (now, owner, target))


def _digest(code):
    return hashlib.sha256(code.encode()).hexdigest()


@router.post("")
def start_fleet(who=Depends(scope)):
    with _write() as c:
        if who[1] != "client":
            raise HTTPException(403, "fleet_client_required")
        person = _verified(c, who)
        c.execute("""INSERT OR IGNORE INTO expense_fleet_members(owner_id,member_id,label,position)
            VALUES(?,?,?,'owner')""", (who[0], who[0], person["label"]))
        _owner(c, who)
        return {"owner_id": who[0]}


@router.post("/invitations")
def invite(body: Invite, who=Depends(scope)):
    with _write() as c:
        _owner(c, who)
        owner = _verified(c, who)
        role = "driver" if body.position == "driver" else "client"
        target = _verified(c, (body.target_id, role))
        if target["account_id"] == owner["account_id"]:
            raise HTTPException(403, "fleet_profile_required")
        if c.execute("""SELECT 1 FROM expense_fleet_members WHERE owner_id=? AND member_id=?
                AND active=1""", (who[0], body.target_id)).fetchone():
            raise HTTPException(409, "fleet_already_active")
        now = int(time.time())
        _cancel(c, who[0], body.target_id, now)
        code = secrets.token_urlsafe(32)
        expires = now + 86400
        c.execute("""INSERT INTO expense_fleet_invitations
            (digest,owner_id,target_id,target_account,position,expires_at) VALUES (?,?,?,?,?,?)""",
            (_digest(code), who[0], body.target_id, target["account_id"], body.position, expires))
        return {"code": code, "expires_at": expires}


@router.post("/accept")
def accept(body: Acceptance, who=Depends(scope)):
    with _write() as c:
        person = _verified(c, who)
        now = int(time.time())
        row = c.execute("""SELECT * FROM expense_fleet_invitations WHERE digest=?
            AND target_id=? AND target_account=? AND expires_at>? AND used_at IS NULL AND revoked_at IS NULL""",
            (_digest(body.code.strip()), who[0], person["account_id"], now)).fetchone()
        if not row or who[1] != ("driver" if row["position"] == "driver" else "client"):
            raise HTTPException(403, "fleet_invite_invalid")
        owner = (row["owner_id"], "client")
        _owner(c, owner)
        if _verified(c, owner)["account_id"] == person["account_id"]:
            raise HTTPException(403, "fleet_invite_invalid")
        changed = c.execute("""INSERT INTO expense_fleet_members(owner_id,member_id,label,position)
            VALUES(?,?,?,?) ON CONFLICT(owner_id,member_id) DO UPDATE
            SET label=excluded.label,position=excluded.position,active=1 WHERE active=0""",
            (owner[0], who[0], person["label"], row["position"]))
        if not changed.rowcount:
            raise HTTPException(409, "fleet_already_active")
        c.execute("UPDATE expense_fleet_invitations SET used_at=? WHERE digest=?", (now, row["digest"]))
        return {"position": row["position"]}


@router.delete("/members/{target}")
def revoke(target: str, who=Depends(scope)):
    with _write() as c:
        _owner(c, who)
        if target == who[0]:
            raise HTTPException(403, "fleet_owner_required")
        _cancel(c, who[0], target, int(time.time()))
        c.execute("""UPDATE expense_fleet_members SET active=0
            WHERE owner_id=? AND member_id=? AND position<>'owner'""", (who[0], target))
        return {"revoked": True}


def fleet_state(c, who):
    positions = [dict(r) for r in c.execute(MEMBERS + """
        SELECT m.owner_id AS id,b.label,m.position FROM members m JOIN members b
            ON b.owner_id=m.owner_id AND b.position='owner'
        WHERE m.member_id=? AND CASE WHEN m.position='driver' THEN 'driver' ELSE 'client' END=?
        ORDER BY b.label,m.owner_id""", who)]
    owner = any(m["position"] == "owner" for m in positions)
    staff = []
    if owner:
        staff = [dict(r) for r in c.execute("""SELECT member_id AS id,label,position,0 AS pending
            FROM expense_fleet_members WHERE owner_id=? AND active=1 AND position<>'owner'
            UNION ALL SELECT target_id,target_id,position,1 FROM expense_fleet_invitations
            WHERE owner_id=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?""",
            (who[0], who[0], int(time.time())))]
    for item in positions:
        if item["position"] in ("owner", "dispatcher", "forwarder"):
            item["drivers"] = [dict(r) for r in c.execute(MEMBERS + """
                SELECT member_id AS id,label FROM members WHERE position='driver' AND owner_id=?
                ORDER BY label,member_id""", (item["id"],))]
    return {"owner": owner, "positions": positions, "staff": staff}
