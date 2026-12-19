"""Личный учёт расходов по рейсам и отправкам. Старый API водителя остаётся доступен."""
import base64
import binascii
import hashlib
import io
import warnings
import json
from decimal import Decimal
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from PIL import Image, UnidentifiedImageError

from api.driver_expenses import verified_user
from database.db import get_conn, new_id
from services.upload_validation import sniff_image_mime

router = APIRouter()
Currency = Literal["KZT", "USD", "CNY", "RUB", "EUR", "KGS", "UZS", "BYN"]
Kind = Literal["trip", "cargo", "deal", "general", "unassigned"]
DRIVER = {
    "fuel": "fuel", "border": "other", "parking": "parking", "lodging": "other",
    "food": "food", "repair": "repair", "wash": "other", "daily": "daily", "other": "other",
}
CLIENT = {
    "freight": "other", "customs": "other", "warehouse": "other", "handling": "other",
    "insurance": "other", "documents": "other", "other": "other",
}
MAX_RECEIPT = 5 * 1024 * 1024


def init_workspace_schema():
    # Только добавочные изменения. Старые суммы и привязки сохраняются.
    columns = {
        "workspace_kind": "TEXT", "workspace_id": "TEXT", "workspace_label": "TEXT",
        "category_detail": "TEXT", "binding_deal_id": "TEXT", "binding_vehicle_id": "TEXT",
        "include_in_cost": "INTEGER NOT NULL DEFAULT 1", "recharge": "INTEGER NOT NULL DEFAULT 0",
        "receipt_id": "TEXT",
    }
    with get_conn() as c:
        existing = {r["name"] for r in c.execute("PRAGMA table_info(driver_expenses)")}
        for name, definition in columns.items():
            if name not in existing:
                c.execute(f"ALTER TABLE driver_expenses ADD COLUMN {name} {definition}")
        c.executescript("""
          CREATE INDEX IF NOT EXISTS idx_expense_workspace_owner
            ON driver_expenses(owner_user_id,owner_role,deleted_at,workspace_kind,workspace_id);
          CREATE TABLE IF NOT EXISTS expense_private_receipts (
            id TEXT PRIMARY KEY, expense_id TEXT NOT NULL, owner_id TEXT NOT NULL,
            owner_role TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE IF NOT EXISTS expense_context_revenue (
            owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, kind TEXT NOT NULL, context_id TEXT NOT NULL,
            amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), currency TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(owner_id,owner_role,kind,context_id)
          );
        """)


def actor(user=Depends(verified_user)):
    role = user.get("role")
    if role not in ("driver", "client") or int(user.get("verification_level") or 0) < 1:
        raise HTTPException(403, "expense_account_required")
    return user["id"], role


class StrictBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Receipt(StrictBody):
    mime: Literal["image/jpeg", "image/png"]
    data: str = Field(min_length=12, max_length=6990508)


class Expense(StrictBody):
    client_id: str = Field(min_length=8, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    kind: Kind
    context_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    vehicle_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    amount: Decimal = Field(gt=0, le=Decimal("999999999.99"), max_digits=11, decimal_places=2)
    currency: Currency
    category: str = Field(min_length=1, max_length=30)
    spent_on: str = Field(min_length=10, max_length=10)
    description: str = Field(default="", max_length=500)
    include_in_cost: bool = True
    recharge: bool = False
    receipt: Optional[Receipt] = None
    remove_receipt: bool = False
    version: Optional[int] = Field(default=None, ge=1)


class Revenue(StrictBody):
    kind: Literal["trip", "cargo", "deal"]
    context_id: str = Field(min_length=1, max_length=100)
    amount: Decimal = Field(gt=0, le=Decimal("999999999.99"), max_digits=11, decimal_places=2)
    currency: Currency
    version: Optional[int] = Field(default=None, ge=1)


def _date(value):
    from datetime import date
    try:
        d = date.fromisoformat(value)
        if d.isoformat() != value or not date(2000, 1, 1) <= d <= date(2100, 12, 31):
            raise ValueError()
    except ValueError:
        raise HTTPException(422, "expense_date_invalid") from None
    return value


def _money(minor):
    return format(Decimal(minor) / 100, ".2f")


def _rows(c, sql, args):
    return [dict(r) for r in c.execute(sql, args)]


def _catalog(c, owner, role):
    # Все связи берутся с сервера. У грузоотправителя машина может появиться через сделку.
    contexts, aliases = {}, {}
    vehicles = {}
    if role == "driver":
        vehicles = {r["id"]: r["license_plate"] for r in _rows(c,
            "SELECT id,license_plate FROM vehicles WHERE owner_user_id=?", (owner,))}

    def add(kind, r, date_key, vehicle_id=None, plate=""):
        key = (kind, r["id"])
        contexts[key] = {"kind": kind, "id": r["id"],
            "label": " → ".join(filter(None, [r.get("from_city"), r.get("to_city")])),
            "date": r.get(date_key) or r.get("created_at") or "", "status": r.get("status") or "",
            "vehicles": ([{"id": vehicle_id, "plate": plate or ""}] if vehicle_id else [])}
        return key

    if role == "driver":
        for r in _rows(c, "SELECT id,from_city,to_city,vehicle_id,departure,created_at,status FROM trips WHERE driver_id=?", (owner,)):
            v = r.get("vehicle_id")
            add("trip", r, "departure", v if v in vehicles else None, vehicles.get(v, ""))
    else:
        for r in _rows(c, "SELECT id,from_city,to_city,pickup_date,created_at,status FROM cargos WHERE owner_id=?", (owner,)):
            add("cargo", r, "pickup_date")
    field = "driver_id" if role == "driver" else "shipper_id"
    for r in _rows(c, f"SELECT id,trip_id,cargo_id,from_city,to_city,vehicle_id,vehicle_plate_snapshot,created_at,status FROM deals WHERE {field}=?", (owner,)):
        target = ("trip", r.get("trip_id")) if role == "driver" else ("cargo", r.get("cargo_id"))
        if target not in contexts:
            target = add("deal", r, "created_at", r.get("vehicle_id"), r.get("vehicle_plate_snapshot") or "")
        elif r.get("vehicle_id"):
            v = {"id": r["vehicle_id"], "plate": r.get("vehicle_plate_snapshot") or vehicles.get(r["vehicle_id"], "")}
            if not any(x["id"] == v["id"] for x in contexts[target]["vehicles"]):
                contexts[target]["vehicles"].append(v)
        aliases[r["id"]] = target
    return contexts, aliases


def _effective(row, contexts, aliases):
    if (row.get("workspace_kind") and row.get("binding_deal_id") == row.get("deal_id")
            and row.get("binding_vehicle_id") == row.get("vehicle_id")):
        return (row["workspace_kind"], row.get("workspace_id"))
    deal = row.get("deal_id")
    if deal in aliases:
        return aliases[deal]
    return ("unassigned", None)


def _context(key, contexts, row=None):
    kind, ident = key
    if key in contexts:
        return contexts[key]
    return {"kind": kind, "id": ident, "label": (row or {}).get("workspace_label") or (row or {}).get("deal_label") or "",
        "date": "", "status": "", "vehicles": ([{"id": row["vehicle_id"], "plate": row.get("vehicle_plate") or ""}]
            if row and row.get("vehicle_id") else [])}


def _resolve(kind, ident, contexts):
    if kind == "general":
        if ident:
            raise HTTPException(422, "expense_context_invalid")
        return ("general", None), _context(("general", None), contexts)
    key = (kind, ident)
    if not ident or key not in contexts:
        raise HTTPException(404, "expense_context_not_found")
    return key, contexts[key]


def _receipt_data(value):
    if value is None:
        return None
    try:
        data = base64.b64decode(value.data, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(422, "expense_receipt_invalid") from None
    if not data or len(data) > MAX_RECEIPT or sniff_image_mime(data) != value.mime:
        raise HTTPException(422, "expense_receipt_invalid")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format not in ("JPEG", "PNG") or image.width * image.height > 20_000_000:
                    raise ValueError("image dimensions")
                image.verify()
            with Image.open(io.BytesIO(data)) as image:
                image.load()
    except (ValueError, OSError, SyntaxError, UnidentifiedImageError, Image.DecompressionBombError,
            Image.DecompressionBombWarning):
        raise HTTPException(422, "expense_receipt_invalid") from None
    return value.mime, data


def _category(row, role):
    mapping = DRIVER if role == "driver" else CLIENT
    detail = row.get("category_detail")
    if detail in mapping and mapping[detail] == row["category"]:
        return detail
    return row["category"] if role == "driver" and row["category"] in DRIVER else "other"


def _public(row, key, contexts, role):
    ctx = _context(key, contexts, row)
    return {"id": row["id"], "kind": key[0], "context_id": key[1], "context": ctx,
        "vehicle_id": row.get("vehicle_id"), "vehicle_plate": row.get("vehicle_plate") or "",
        "amount": _money(row["amount_minor"]), "currency": row["currency"],
        "category": _category(row, role), "description": row["description"], "spent_on": row["spent_on"],
        "has_receipt": bool(row.get("receipt_id")), "include_in_cost": bool(row["include_in_cost"]),
        "recharge": bool(row["recharge"]), "version": row["version"]}


def _owned(c, owner, role):
    return _rows(c, """SELECT * FROM driver_expenses WHERE owner_user_id=? AND owner_role=?
        AND deleted_at IS NULL ORDER BY spent_on DESC,created_at DESC,created_seq DESC,id DESC""", (owner, role))


def _one(c, ident, owner, role):
    row = c.execute("""SELECT * FROM driver_expenses WHERE id=? AND owner_user_id=?
        AND owner_role=? AND deleted_at IS NULL""", (ident, owner, role)).fetchone()
    if not row:
        raise HTTPException(404, "expense_not_found")
    return dict(row)


@router.get("/contexts")
def contexts(q: str = Query(default="", max_length=100), offset: int = Query(default=0, ge=0),
             limit: int = Query(default=50, ge=1, le=100), who=Depends(actor)):
    owner, role = who
    with get_conn() as c:
        catalog, _ = _catalog(c, owner, role)
    search = q.strip().casefold()
    values = [x for x in catalog.values() if not search or search in
        " ".join([x["label"], x["id"], *[v["plate"] for v in x["vehicles"]]]).casefold()]
    values.sort(key=lambda x: (x["status"] not in ("completed", "cancelled", "unpublished", "delivered", "expired"),
                               x["date"], x["id"]), reverse=True)
    return {"contexts": values[offset:offset + limit],
        "next_offset": offset + limit if len(values) > offset + limit else None}


@router.get("/resolve-deal/{deal_id}")
def resolve_deal(deal_id: str, who=Depends(actor)):
    owner, role = who
    with get_conn() as c:
        catalog, aliases = _catalog(c, owner, role)
        key = aliases.get(deal_id)
        if not key:
            raise HTTPException(404, "expense_context_not_found")
        return {"context": catalog[key]}


def _totals(rows):
    sums = {}
    for row in rows:
        sums[row["currency"]] = sums.get(row["currency"], 0) + row["amount_minor"]
    return [{"currency": k, "amount": _money(v)} for k, v in sorted(sums.items())]


def _margin(rows, revenue):
    if not revenue:
        return None
    included = [r for r in rows if r["include_in_cost"]]
    if any(r["currency"] != revenue["currency"] for r in included):
        return None
    return {"currency": revenue["currency"],
        "amount": _money(revenue["amount_minor"] - sum(r["amount_minor"] for r in included))}


@router.get("/summary")
def summary(who=Depends(actor)):
    owner, role = who
    with get_conn() as c:
        catalog, aliases = _catalog(c, owner, role)
        rows = _owned(c, owner, role)
        grouped = {}
        for row in rows:
            grouped.setdefault(_effective(row, catalog, aliases), []).append(row)
        revenues = {(r["kind"], r["context_id"]): r for r in _rows(c,
            "SELECT * FROM expense_context_revenue WHERE owner_id=? AND owner_role=?", (owner, role))}
    for key in revenues:
        if key in catalog:
            grouped.setdefault(key, [])
    groups = []
    for key, items in grouped.items():
        rev = revenues.get(key)
        groups.append({"context": _context(key, catalog, items[0] if items else None), "count": len(items),
            "receipt_count": sum(bool(r.get("receipt_id")) for r in items), "totals": _totals(items),
            "revenue": ({"amount": _money(rev["amount_minor"]), "currency": rev["currency"], "version": rev["version"]} if rev else None),
            "margin": _margin(items, rev) if role == "client" else None})
    return {"groups": groups, "totals": _totals(rows), "count": len(rows),
            "receipt_count": sum(bool(r.get("receipt_id")) for r in rows)}


@router.get("/entries")
def entries(kind: Literal["trip", "cargo", "deal", "general", "unassigned"],
            context_id: Optional[str] = Query(default=None, max_length=100),
            offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100),
            who=Depends(actor)):
    owner, role = who
    with get_conn() as c:
        catalog, aliases = _catalog(c, owner, role)
        selected = [r for r in _owned(c, owner, role) if _effective(r, catalog, aliases) == (kind, context_id or None)]
        page = [_public(r, (kind, context_id or None), catalog, role) for r in selected[offset:offset + limit]]
    return {"expenses": page, "next_offset": offset + limit if len(selected) > offset + limit else None}


def _write_values(c, body, owner, role, catalog, previous=None, aliases=None):
    mapping = DRIVER if role == "driver" else CLIENT
    if body.category not in mapping or (role == "driver" and body.recharge):
        raise HTTPException(422, "expense_category_invalid")
    _date(body.spent_on)
    if body.receipt and body.remove_receipt:
        raise HTTPException(422, "expense_receipt_invalid")
    requested = (body.kind, body.context_id)
    previous_key = _effective(previous, catalog, aliases or {}) if previous else None
    if previous and requested == previous_key and requested not in catalog and body.kind != "general":
        key, ctx = requested, _context(requested, catalog, previous)
    else:
        key, ctx = _resolve(body.kind, body.context_id, catalog)
    vehicles = ctx["vehicles"]
    vehicle = None
    if body.vehicle_id:
        vehicle = next((v for v in vehicles if v["id"] == body.vehicle_id), None)
        if not vehicle:
            raise HTTPException(409, "expense_vehicle_mismatch")
    elif len(vehicles) == 1:
        vehicle = vehicles[0]
    vehicle_id = vehicle["id"] if vehicle else None
    plate = vehicle["plate"] if vehicle else ""
    deal_id = key[1] if key[0] == "deal" else None
    if previous and requested == previous_key:
        deal_id = previous.get("deal_id") or deal_id
        if not vehicle_id and not body.vehicle_id:
            vehicle_id = previous.get("vehicle_id")
            plate = previous.get("vehicle_plate") or ""
    return key, ctx, vehicle_id, plate, deal_id, mapping[body.category]


@router.post("/entries")
def create(body: Expense, who=Depends(actor)):
    owner, role = who
    receipt = _receipt_data(body.receipt)
    canonical = body.model_dump(mode="json", exclude={"client_id", "version", "receipt"})
    canonical["amount"] = format(body.amount, ".2f")
    canonical["receipt"] = hashlib.sha256(receipt[1]).hexdigest() if receipt else None
    fingerprint = hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        previous = c.execute("SELECT * FROM driver_expenses WHERE owner_user_id=? AND client_id=?",
                             (owner, body.client_id)).fetchone()
        if previous:
            if previous["owner_role"] != role or previous["deleted_at"] or previous["create_fingerprint"] != fingerprint:
                raise HTTPException(409, "expense_retry_conflict")
            return {"ok": True, "id": previous["id"], "deduplicated": True}
        catalog, _ = _catalog(c, owner, role)
        key, ctx, vehicle, plate, deal, category = _write_values(c, body, owner, role, catalog)
        ident = new_id()
        seq = c.execute("SELECT COALESCE(MAX(created_seq),0)+1 FROM driver_expenses").fetchone()[0]
        receipt_id = new_id() if receipt else None
        c.execute("""INSERT INTO driver_expenses
          (id,owner_user_id,owner_role,client_id,create_fingerprint,deal_id,vehicle_id,vehicle_plate,deal_label,
           amount_minor,currency,category,description,spent_on,created_seq,workspace_kind,workspace_id,
           workspace_label,category_detail,binding_deal_id,binding_vehicle_id,include_in_cost,recharge,receipt_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
          (ident, owner, role, body.client_id, fingerprint, deal, vehicle, plate, ctx["label"],
           int(body.amount * 100), body.currency, category, body.description.strip(), body.spent_on, seq,
           key[0], key[1], ctx["label"], body.category, deal, vehicle, int(body.include_in_cost if role == "client" else True),
           int(body.recharge if role == "client" else False), receipt_id))
        if receipt:
            c.execute("INSERT INTO expense_private_receipts(id,expense_id,owner_id,owner_role,mime,content) VALUES(?,?,?,?,?,?)",
                      (receipt_id, ident, owner, role, receipt[0], receipt[1]))
    return {"ok": True, "id": ident}


@router.put("/entries/{ident}")
def update(ident: str, body: Expense, who=Depends(actor)):
    owner, role = who
    if body.version is None:
        raise HTTPException(422, "expense_version_required")
    receipt = _receipt_data(body.receipt)
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        old = _one(c, ident, owner, role)
        if old["version"] != body.version:
            raise HTTPException(409, "expense_changed")
        catalog, aliases = _catalog(c, owner, role)
        key, ctx, vehicle, plate, deal, category = _write_values(c, body, owner, role, catalog, old, aliases)
        rid = None if body.remove_receipt else old.get("receipt_id")
        if receipt:
            rid = new_id()
            c.execute("INSERT INTO expense_private_receipts(id,expense_id,owner_id,owner_role,mime,content) VALUES(?,?,?,?,?,?)",
                      (rid, ident, owner, role, receipt[0], receipt[1]))
        c.execute("""UPDATE driver_expenses SET deal_id=?,vehicle_id=?,vehicle_plate=?,deal_label=?,
          amount_minor=?,currency=?,category=?,description=?,spent_on=?,workspace_kind=?,workspace_id=?,
          workspace_label=?,category_detail=?,binding_deal_id=?,binding_vehicle_id=?,include_in_cost=?,recharge=?,
          receipt_id=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=? AND owner_role=?""",
          (deal, vehicle, plate, ctx["label"], int(body.amount * 100), body.currency, category,
           body.description.strip(), body.spent_on, key[0], key[1], ctx["label"], body.category, deal, vehicle,
           int(body.include_in_cost if role == "client" else True), int(body.recharge if role == "client" else False),
           rid, ident, owner, role))
    return {"ok": True, "id": ident}


@router.delete("/entries/{ident}")
def remove(ident: str, version: int = Query(ge=1), who=Depends(actor)):
    owner, role = who
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        old = _one(c, ident, owner, role)
        if old["version"] != version:
            raise HTTPException(409, "expense_changed")
        c.execute("""UPDATE driver_expenses SET deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP,
          version=version+1 WHERE id=? AND owner_user_id=? AND owner_role=?""", (ident, owner, role))
    return {"ok": True}


@router.get("/entries/{ident}/receipt")
def receipt(ident: str, who=Depends(actor)):
    owner, role = who
    with get_conn() as c:
        item = _one(c, ident, owner, role)
        row = c.execute("""SELECT mime,content FROM expense_private_receipts
          WHERE id=? AND expense_id=? AND owner_id=? AND owner_role=?""",
          (item.get("receipt_id"), ident, owner, role)).fetchone()
        if not row:
            raise HTTPException(404, "expense_receipt_not_found")
    return JSONResponse({"mime": row["mime"], "data": base64.b64encode(row["content"]).decode()},
                        headers={"Cache-Control": "no-store, private"})


@router.put("/revenue")
def revenue(body: Revenue, who=Depends(actor)):
    owner, role = who
    if role != "client":
        raise HTTPException(403, "expense_account_required")
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        catalog, _ = _catalog(c, owner, role)
        key, _ = _resolve(body.kind, body.context_id, catalog)
        old = c.execute("""SELECT version FROM expense_context_revenue
          WHERE owner_id=? AND owner_role=? AND kind=? AND context_id=?""", (owner, role, *key)).fetchone()
        if (old and old["version"] != body.version) or (not old and body.version is not None):
            raise HTTPException(409, "expense_changed")
        if old:
            c.execute("""UPDATE expense_context_revenue SET amount_minor=?,currency=?,version=version+1
              WHERE owner_id=? AND owner_role=? AND kind=? AND context_id=?""",
              (int(body.amount * 100), body.currency, owner, role, *key))
        else:
            c.execute("""INSERT INTO expense_context_revenue(owner_id,owner_role,kind,context_id,amount_minor,currency)
              VALUES(?,?,?,?,?,?)""", (owner, role, *key, int(body.amount * 100), body.currency))
    return {"ok": True}
