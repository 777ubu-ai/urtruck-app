"""Личный учёт расходов по рейсам и отправкам. Старый API водителя остаётся доступен."""
from contextlib import nullcontext
import base64
import binascii
import hashlib
import io
import warnings
import json
from datetime import date, timedelta
import re
from decimal import Decimal
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import Field
from PIL import Image, UnidentifiedImageError

from api.expense_contract import Currency, Receipt, StrictBody, actor
from api.expense_notebook import NOTEBOOK_SCHEMA, notebook_router
from database.db import get_conn, new_id
from services.upload_validation import sniff_image_mime

router = APIRouter()
FinanceMode = Literal["driver", "client", "forwarder"]
Kind = Literal["trip", "cargo", "deal", "general", "unassigned"]
DRIVER = {
    "fuel": "fuel", "border": "other", "parking": "parking", "lodging": "other",
    "food": "food", "repair": "repair", "wash": "other", "daily": "daily", "other": "other",
}
CLIENT = {
    "freight": "other", "customs": "other", "warehouse": "other", "handling": "other",
    "insurance": "other", "documents": "other", "other": "other",
}
FORWARDER = {"commission": "other", "freight": "other", "customs": "other", "warehouse": "other",
    "handling": "other", "insurance": "other", "documents": "other", "communication": "other", "other": "other"}
# Общие категории книжки сохраняются и при редактировании из Finance V2.
DRIVER["warehouse"] = "other"
for categories in (CLIENT, FORWARDER):
    categories.update({k: DRIVER[k] for k in ("fuel", "border", "repair", "parking")})
VARIABLE_COSTS = {"fuel", "border", "parking", "lodging", "food", "repair", "wash", "daily",
    "freight", "customs", "warehouse", "handling", "insurance", "documents", "commission", "communication"}
MAX_RECEIPT = 5 * 1024 * 1024


def init_workspace_schema():
    # Только добавочные изменения. Старые суммы и привязки сохраняются.
    columns = {
        "workspace_kind": "TEXT", "workspace_id": "TEXT", "workspace_label": "TEXT",
        "category_detail": "TEXT", "binding_deal_id": "TEXT", "binding_vehicle_id": "TEXT",
        "include_in_cost": "INTEGER NOT NULL DEFAULT 1", "recharge": "INTEGER NOT NULL DEFAULT 0",
        "receipt_id": "TEXT", "finance_mode": "TEXT", "settles_obligation": "INTEGER NOT NULL DEFAULT 0",
        "obligation_id": "TEXT",
    }
    with get_conn() as c:
        c.executescript(NOTEBOOK_SCHEMA)
        existing = {r["name"] for r in c.execute("PRAGMA table_info(driver_expenses)")}
        for name, definition in columns.items():
            if name not in existing:
                c.execute(f"ALTER TABLE driver_expenses ADD COLUMN {name} {definition}")
        c.execute("UPDATE driver_expenses SET finance_mode=CASE WHEN owner_role='driver' THEN 'driver' ELSE 'client' END WHERE finance_mode IS NULL")
        # Copy old obligation rows once into the mode-aware additive ledger.
        c.executescript("""
          CREATE INDEX IF NOT EXISTS idx_expense_notebook_trip
            ON driver_expenses(workspace_id,spent_on DESC,created_seq DESC)
            WHERE workspace_kind='trip' AND deleted_at IS NULL;
          CREATE INDEX IF NOT EXISTS idx_expense_workspace_owner
            ON driver_expenses(owner_user_id,owner_role,deleted_at,workspace_kind,workspace_id);
          CREATE INDEX IF NOT EXISTS idx_expense_workspace_page
            ON driver_expenses(owner_user_id,owner_role,deleted_at,spent_on DESC,created_at DESC,created_seq DESC,id DESC);
          CREATE TABLE IF NOT EXISTS expense_private_receipts (
            id TEXT PRIMARY KEY, expense_id TEXT NOT NULL, owner_id TEXT NOT NULL,
            owner_role TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE IF NOT EXISTS expense_context_revenue (
            owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, kind TEXT NOT NULL, context_id TEXT NOT NULL,
            amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), currency TEXT NOT NULL,
            direction TEXT NOT NULL DEFAULT 'incoming' CHECK(direction IN ('incoming','outgoing')),
            version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(owner_id,owner_role,kind,context_id)
          );
          CREATE TABLE IF NOT EXISTS expense_context_payable (
            owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, kind TEXT NOT NULL, context_id TEXT NOT NULL,
            amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), currency TEXT NOT NULL,
            direction TEXT NOT NULL DEFAULT 'outgoing' CHECK(direction='outgoing'),
            version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(owner_id,owner_role,kind,context_id)
          );
          CREATE TABLE IF NOT EXISTS expense_finance_movements (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_role TEXT NOT NULL,
            client_id TEXT NOT NULL, fingerprint TEXT NOT NULL, kind TEXT NOT NULL,
            context_id TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
            amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), currency TEXT NOT NULL,
            movement_on TEXT NOT NULL, comment TEXT NOT NULL DEFAULT '', receipt_id TEXT,
            category TEXT NOT NULL DEFAULT 'settlement', finance_mode TEXT,
            version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(owner_id,owner_role,client_id)
          );
          CREATE TABLE IF NOT EXISTS expense_finance_obligations (
            owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, finance_mode TEXT NOT NULL,
            kind TEXT NOT NULL, context_id TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
            amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), currency TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY(owner_id,owner_role,finance_mode,kind,context_id,direction)
          );
          CREATE TABLE IF NOT EXISTS expense_private_vehicles (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, finance_mode TEXT NOT NULL,
            country TEXT NOT NULL, license_plate TEXT NOT NULL, plate_key TEXT NOT NULL, make TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(owner_id,owner_role,finance_mode,country,plate_key)
          );
          CREATE TABLE IF NOT EXISTS expense_private_trips (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, finance_mode TEXT NOT NULL,
            client_id TEXT, fingerprint TEXT NOT NULL DEFAULT '',
            from_city TEXT NOT NULL, to_city TEXT NOT NULL, trip_on TEXT NOT NULL, vehicle_id TEXT,
            vehicle_plate TEXT NOT NULL DEFAULT '', counterparty TEXT NOT NULL DEFAULT '',
            mileage_km REAL, rate_minor INTEGER, currency TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE INDEX IF NOT EXISTS idx_expense_private_trips_owner
            ON expense_private_trips(owner_id,owner_role,finance_mode,trip_on DESC,id DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_private_trips_idem
            ON expense_private_trips(owner_id,owner_role,finance_mode,client_id);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_private_vehicle_unique
            ON expense_private_vehicles(owner_id,owner_role,country,plate_key);
          CREATE INDEX IF NOT EXISTS idx_finance_movements_owner_date
            ON expense_finance_movements(owner_id,owner_role,deleted_at,movement_on DESC,id DESC);
          CREATE INDEX IF NOT EXISTS idx_finance_movements_context
            ON expense_finance_movements(owner_id,owner_role,kind,context_id,direction,movement_on);
        """)
        columns = {r["name"] for r in c.execute("PRAGMA table_info(expense_context_revenue)")}
        if "direction" not in columns:
            c.execute("ALTER TABLE expense_context_revenue ADD COLUMN direction TEXT NOT NULL DEFAULT 'incoming'")
        movement_columns = {r["name"] for r in c.execute("PRAGMA table_info(expense_finance_movements)")}
        for name, definition in {"category": "TEXT NOT NULL DEFAULT 'settlement'", "receipt_id": "TEXT", "finance_mode": "TEXT", "obligation_id": "TEXT"}.items():
            if name not in movement_columns:
                c.execute(f"ALTER TABLE expense_finance_movements ADD COLUMN {name} {definition}")
        c.execute("UPDATE expense_finance_movements SET finance_mode=CASE WHEN owner_role='driver' THEN 'driver' ELSE 'client' END WHERE finance_mode IS NULL")
        c.execute("CREATE INDEX IF NOT EXISTS idx_finance_movements_mode_date ON expense_finance_movements(owner_id,owner_role,finance_mode,deleted_at,movement_on DESC,id DESC)")
        c.execute("""INSERT OR IGNORE INTO expense_finance_obligations
          (owner_id,owner_role,finance_mode,kind,context_id,direction,amount_minor,currency,version)
          SELECT owner_id,owner_role,CASE WHEN owner_role='driver' THEN 'driver' ELSE 'client' END,
            kind,context_id,COALESCE(direction,'incoming'),amount_minor,currency,version FROM expense_context_revenue""")
        c.execute("""INSERT OR IGNORE INTO expense_finance_obligations
          (owner_id,owner_role,finance_mode,kind,context_id,direction,amount_minor,currency,version)
          SELECT owner_id,owner_role,CASE WHEN owner_role='driver' THEN 'driver' ELSE 'client' END,
            kind,context_id,'outgoing',amount_minor,currency,version FROM expense_context_payable""")
        c.execute("CREATE INDEX IF NOT EXISTS idx_finance_obligation_owner ON expense_finance_obligations(owner_id,owner_role,finance_mode,kind,context_id)")
        c.executescript("""
          CREATE TABLE IF NOT EXISTS expense_finance_obligations_v2 (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_role TEXT NOT NULL, finance_mode TEXT NOT NULL,
            kind TEXT NOT NULL, context_id TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
            counterparty TEXT NOT NULL DEFAULT '', counterparty_key TEXT NOT NULL DEFAULT '',
            amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), currency TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            UNIQUE(owner_id,owner_role,finance_mode,kind,context_id,direction,counterparty_key)
          );
          CREATE INDEX IF NOT EXISTS idx_finance_obligations_v2_context
            ON expense_finance_obligations_v2(owner_id,owner_role,finance_mode,kind,context_id,direction);
        """)
        c.execute("""INSERT OR IGNORE INTO expense_finance_obligations_v2
          (id,owner_id,owner_role,finance_mode,kind,context_id,direction,counterparty,counterparty_key,amount_minor,currency,version)
          SELECT 'legacy:'||owner_id||':'||owner_role||':'||finance_mode||':'||kind||':'||context_id||':'||direction,
            owner_id,owner_role,finance_mode,kind,context_id,direction,'','',amount_minor,currency,version
          FROM expense_finance_obligations""")
        c.execute("""UPDATE expense_finance_movements SET obligation_id=(
          SELECT o.id FROM expense_finance_obligations_v2 o WHERE o.owner_id=expense_finance_movements.owner_id
            AND o.owner_role=expense_finance_movements.owner_role AND o.finance_mode=expense_finance_movements.finance_mode
            AND o.kind=expense_finance_movements.kind AND o.context_id=expense_finance_movements.context_id
            AND o.direction=expense_finance_movements.direction AND o.id LIKE 'legacy:%' LIMIT 1)
          WHERE obligation_id IS NULL AND deleted_at IS NULL""")
        c.execute("""UPDATE driver_expenses SET obligation_id=(
          SELECT o.id FROM expense_finance_obligations_v2 o WHERE o.owner_id=driver_expenses.owner_user_id
            AND o.owner_role=driver_expenses.owner_role AND o.finance_mode=COALESCE(driver_expenses.finance_mode,'driver')
            AND o.kind=driver_expenses.workspace_kind AND o.context_id=COALESCE(driver_expenses.workspace_id,'')
            AND o.direction='outgoing' AND o.id LIKE 'legacy:%' LIMIT 1)
          WHERE settles_obligation=1 AND obligation_id IS NULL AND deleted_at IS NULL""")


def _mode(role, requested=None):
    return requested or ("driver" if role == "driver" else "client")


class FinanceVehicleBody(StrictBody):
    country: str = Field(min_length=2, max_length=3)
    license_plate: str = Field(min_length=1, max_length=32)
    make: str = Field(default="", max_length=80)
    finance_mode: Optional[FinanceMode] = None


class PrivateTripBody(StrictBody):
    client_id: str = Field(min_length=8, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    from_city: str = Field(min_length=1, max_length=120)
    to_city: str = Field(min_length=1, max_length=120)
    trip_on: str = Field(min_length=10, max_length=10)
    vehicle_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    counterparty: str = Field(default="", max_length=120)
    mileage_km: Optional[Decimal] = Field(default=None, gt=0, le=Decimal("999999.9"), max_digits=9, decimal_places=1)
    amount: Optional[Decimal] = Field(default=None, gt=0, le=Decimal("999999999.99"), max_digits=11, decimal_places=2)
    currency: Optional[Currency] = None
    finance_mode: Optional[FinanceMode] = None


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
    finance_mode: Optional[FinanceMode] = None
    settles_obligation: bool = False
    obligation_id: Optional[str] = Field(default=None, min_length=1, max_length=200)
    version: Optional[int] = Field(default=None, ge=1)


class Revenue(StrictBody):
    kind: Literal["trip", "cargo", "deal"]
    context_id: str = Field(min_length=1, max_length=100)
    amount: Decimal = Field(gt=0, le=Decimal("999999999.99"), max_digits=11, decimal_places=2)
    currency: Currency
    version: Optional[int] = Field(default=None, ge=1)
    finance_mode: Optional[FinanceMode] = None


class Obligation(Revenue):
    direction: Literal["incoming", "outgoing"] = "incoming"
    id: Optional[str] = Field(default=None, min_length=1, max_length=200)
    counterparty: str = Field(default="", max_length=120)


class Movement(StrictBody):
    client_id: str = Field(min_length=8, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    kind: Literal["trip", "cargo", "deal", "general"]
    context_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    direction: Literal["incoming", "outgoing"]
    amount: Decimal = Field(gt=0, le=Decimal("999999999.99"), max_digits=11, decimal_places=2)
    currency: Currency
    movement_on: str = Field(min_length=10, max_length=10)
    comment: str = Field(default="", max_length=500)
    category: str = Field(default="settlement", min_length=1, max_length=30)
    receipt: Optional[Receipt] = None
    remove_receipt: bool = False
    finance_mode: Optional[FinanceMode] = None
    obligation_id: Optional[str] = Field(default=None, min_length=1, max_length=200)


class MovementUpdate(Movement):
    version: int = Field(ge=1)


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


def _minor(amount):
    return int(amount * 100)


def _rows(c, sql, args):
    return [dict(r) for r in c.execute(sql, args)]


def _catalog(c, owner, role, finance_mode=None, *, include_cities=False):
    # Все связи берутся с сервера. У грузоотправителя машина может появиться через сделку.
    contexts, aliases = {}, {}
    vehicles = {}
    if role == "driver":
        vehicles = {r["id"]: r["license_plate"] for r in _rows(c,
            "SELECT id,license_plate FROM vehicles WHERE owner_user_id=?", (owner,))}
    finance_mode = _mode(role, finance_mode)
    for row in _rows(c, """SELECT id,license_plate FROM expense_private_vehicles
      WHERE owner_id=? AND owner_role=?""", (owner, role)):
        vehicles[row["id"]] = row["license_plate"]

    def add(kind, r, date_key, vehicle_id=None, plate=""):
        key = (kind, r["id"])
        contexts[key] = {"kind": kind, "id": r["id"],
            "label": " → ".join(filter(None, [r.get("from_city"), r.get("to_city")])),
            "date": r.get(date_key) or r.get("created_at") or "", "status": r.get("status") or "",
            "vehicles": ([{"id": vehicle_id, "plate": plate or ""}] if vehicle_id else [])}
        if include_cities:
            contexts[key].update(from_city=r.get("from_city"), to_city=r.get("to_city"))
        return key

    if role == "driver":
        for r in _rows(c, "SELECT id,from_city,to_city,vehicle_id,departure,created_at,status FROM trips WHERE driver_id=?", (owner,)):
            v = r.get("vehicle_id")
            add("trip", r, "departure", v if v in vehicles else None, vehicles.get(v, ""))
    else:
        for r in _rows(c, "SELECT id,from_city,to_city,pickup_date,created_at,status FROM cargos WHERE owner_id=?", (owner,)):
            add("cargo", r, "pickup_date")
    for row in _rows(c, """SELECT id,from_city,to_city,trip_on,created_at,vehicle_id,vehicle_plate,
        counterparty,mileage_km,rate_minor,currency FROM expense_private_trips
        WHERE owner_id=? AND owner_role=? AND finance_mode=?""", (owner, role, finance_mode)):
        add("trip", {**row, "departure": row["trip_on"], "status": "private"}, "departure",
            row.get("vehicle_id"), row.get("vehicle_plate") or "")
        if not contexts[("trip", row["id"])]["label"]:
            contexts[("trip", row["id"])]["label"] = row["vehicle_plate"]
        contexts[("trip", row["id"])].update({"private": True, "counterparty": row["counterparty"],
            "mileage_km": row["mileage_km"],
            "rate": (_money(row["rate_minor"]) if row["rate_minor"] is not None else None),
            "currency": row["currency"]})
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
    mode = row.get("finance_mode") or ("driver" if role == "driver" else "client")
    mapping = {"driver": DRIVER, "client": CLIENT, "forwarder": FORWARDER}.get(mode, CLIENT)
    detail = row.get("category_detail")
    if detail in mapping and mapping[detail] == row["category"]:
        return detail
    return row["category"] if role == "driver" and row["category"] in DRIVER else "other"


def _public(row, key, contexts, role):
    ctx = _context(key, contexts, row)
    return {"id": row["id"], "kind": key[0], "context_id": key[1], "context": ctx,
        "vehicle_id": row.get("vehicle_id"), "vehicle_plate": row.get("vehicle_plate") or "",
        "amount": _money(row["amount_minor"]), "currency": row["currency"],
        "category": _category(row, role), "finance_mode": row.get("finance_mode") or role,
        "description": row["description"], "spent_on": row["spent_on"],
        "has_receipt": bool(row.get("receipt_id")), "include_in_cost": bool(row["include_in_cost"]),
        "recharge": bool(row["recharge"]), "settles_obligation": bool(row.get("settles_obligation")),
        "obligation_id": row.get("obligation_id"), "version": row["version"]}


def _owned(c, owner, role, from_date=None, to_date=None, currency=None):
    where = "owner_user_id=? AND owner_role=? AND deleted_at IS NULL"
    args = [owner, role]
    if from_date:
        where += " AND spent_on>=?"; args.append(from_date)
    if to_date:
        where += " AND spent_on<=?"; args.append(to_date)
    if currency:
        where += " AND currency=?"; args.append(currency)
    return _rows(c, f"SELECT * FROM driver_expenses WHERE {where} ORDER BY spent_on DESC,created_at DESC,created_seq DESC,id DESC", args)


def _one(c, ident, owner, role):
    row = c.execute("""SELECT * FROM driver_expenses WHERE id=? AND owner_user_id=?
        AND owner_role=? AND deleted_at IS NULL""", (ident, owner, role)).fetchone()
    if not row:
        raise HTTPException(404, "expense_not_found")
    return dict(row)


@router.get("/contexts")
def contexts(q: str = Query(default="", max_length=100), offset: int = Query(default=0, ge=0),
             limit: int = Query(default=50, ge=1, le=100), mode: FinanceMode = Query(default=None), who=Depends(actor)):
    owner, role = who
    finance_mode = _mode(role, mode)
    with get_conn() as c:
        catalog, _ = _catalog(c, owner, role, finance_mode)
    search = q.strip().casefold()
    values = [x for x in catalog.values() if not search or search in
        " ".join([x["label"], x["id"], *[v["plate"] for v in x["vehicles"]]]).casefold()]
    values.sort(key=lambda x: (x["status"] not in ("completed", "cancelled", "unpublished", "delivered", "expired"),
                               x["date"], x["id"]), reverse=True)
    return {"contexts": values[offset:offset + limit],
        "next_offset": offset + limit if len(values) > offset + limit else None}


@router.get("/vehicles")
def finance_vehicles(mode: FinanceMode = Query(default=None), who=Depends(actor)):
    owner, role = who
    finance_mode = _mode(role, mode)
    with get_conn() as c:
        values = []
        if role == "driver":
            values.extend({"id": row["id"], "country": row.get("vehicle_registration_country_code") or "",
                "plate": row["license_plate"], "make": row.get("make") or "", "private": False}
                for row in _rows(c, """SELECT id,vehicle_registration_country_code,license_plate,make FROM vehicles
                  WHERE owner_user_id=? ORDER BY updated_at DESC,created_at DESC""", (owner,)))
        values.extend({"id": row["id"], "country": row["country"], "plate": row["license_plate"],
            "make": row["make"], "private": True}
            for row in _rows(c, """SELECT id,country,license_plate,make FROM expense_private_vehicles
              WHERE owner_id=? AND owner_role=? ORDER BY created_at DESC,id DESC""", (owner, role)))
    return {"vehicles": values}


@router.post("/vehicles")
def add_finance_vehicle(body: FinanceVehicleBody, who=Depends(actor)):
    owner, role = who
    finance_mode = _mode(role, body.finance_mode)
    country = body.country.strip().upper()
    plate = " ".join(body.license_plate.strip().upper().split())
    plate_key = re.sub(r"\s+", "", plate).casefold()
    if not re.fullmatch(r"[A-Z]{2,3}", country) or not plate_key:
        raise HTTPException(422, "expense_vehicle_invalid")
    if role == "driver":
        with get_conn() as c:
            existing = _rows(c, """SELECT id,vehicle_registration_country_code,license_plate,make FROM vehicles
              WHERE owner_user_id=?""", (owner,))
        match = next((row for row in existing if (row.get("vehicle_registration_country_code") or "").upper() == country
            and re.sub(r"\s+", "", row["license_plate"]).casefold() == plate_key), None)
        if match:
            return {"ok": True, "vehicle": {"id": match["id"], "country": country,
                "plate": match["license_plate"], "make": match.get("make") or "", "private": False}, "existing": True}
    ident = new_id()
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        try:
            c.execute("""INSERT INTO expense_private_vehicles
              (id,owner_id,owner_role,finance_mode,country,license_plate,plate_key,make)
              VALUES(?,?,?,?,?,?,?,?)""", (ident, owner, role, finance_mode, country, plate, plate_key, body.make.strip()))
        except Exception as exc:
            if "UNIQUE" in str(exc).upper():
                raise HTTPException(409, "expense_vehicle_duplicate") from None
            raise
    return {"ok": True, "vehicle": {"id": ident, "country": country, "plate": plate,
        "make": body.make.strip(), "private": True}}


@router.post("/private-trips")
def add_private_trip(body: PrivateTripBody, who=Depends(actor)):
    owner, role = who
    finance_mode = _mode(role, body.finance_mode)
    _date(body.trip_on)
    if bool(body.amount) != bool(body.currency):
        raise HTTPException(422, "expense_private_trip_rate_invalid")
    from_city, to_city = body.from_city.strip(), body.to_city.strip()
    if not from_city or not to_city:
        raise HTTPException(422, "expense_context_invalid")
    plate = ""
    if body.vehicle_id:
        with get_conn() as c:
            private = c.execute("""SELECT license_plate FROM expense_private_vehicles
              WHERE id=? AND owner_id=? AND owner_role=?""", (body.vehicle_id, owner, role)).fetchone()
            public = c.execute("SELECT license_plate FROM vehicles WHERE id=? AND owner_user_id=?",
                (body.vehicle_id, owner)).fetchone() if role == "driver" else None
        vehicle = private or public
        if not vehicle:
            raise HTTPException(409, "expense_vehicle_mismatch")
        plate = vehicle["license_plate"]
    ident = "finance-" + new_id()
    counterparty = body.counterparty.strip()
    canonical = body.model_dump(mode="json", exclude={"client_id"})
    canonical["from_city"], canonical["to_city"] = from_city, to_city
    canonical["counterparty"] = counterparty
    fingerprint = hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        existing = c.execute("""SELECT id,fingerprint FROM expense_private_trips WHERE owner_id=? AND owner_role=?
          AND finance_mode=? AND client_id=?""", (owner, role, finance_mode, body.client_id)).fetchone()
        if existing:
            if existing["fingerprint"] != fingerprint:
                raise HTTPException(409, "expense_retry_conflict")
            catalog, _ = _catalog(c, owner, role, finance_mode)
            key = ("trip", existing["id"])
            obligation = c.execute("""SELECT id FROM expense_finance_obligations_v2
              WHERE owner_id=? AND owner_role=? AND finance_mode=? AND kind='trip' AND context_id=?
                AND direction=? ORDER BY id LIMIT 1""", (owner, role, finance_mode, existing["id"],
                "incoming" if role == "driver" else "outgoing")).fetchone()
            return {"ok": True, "context": catalog[key], "obligation_id": obligation["id"] if obligation else None,
                "deduplicated": True}
        c.execute("""INSERT INTO expense_private_trips
          (id,owner_id,owner_role,finance_mode,client_id,fingerprint,from_city,to_city,trip_on,vehicle_id,vehicle_plate,counterparty,mileage_km,rate_minor,currency)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (ident, owner, role, finance_mode, body.client_id, fingerprint, from_city, to_city, body.trip_on,
          body.vehicle_id, plate, counterparty, float(body.mileage_km) if body.mileage_km else None,
          _minor(body.amount) if body.amount else None, body.currency))
        obligation_id = None
        if body.amount:
            obligation_id = new_id()
            direction = "incoming" if role == "driver" else "outgoing"
            c.execute("""INSERT INTO expense_finance_obligations_v2
              (id,owner_id,owner_role,finance_mode,kind,context_id,direction,counterparty,counterparty_key,amount_minor,currency)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)""", (obligation_id, owner, role, finance_mode, "trip", ident, direction,
              counterparty, " ".join(counterparty.casefold().split()), _minor(body.amount), body.currency))
        catalog, _ = _catalog(c, owner, role, finance_mode)
    return {"ok": True, "context": catalog[("trip", ident)], "obligation_id": obligation_id}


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
def summary(from_date: Optional[str] = Query(default=None), to_date: Optional[str] = Query(default=None),
            currency: Optional[Currency] = Query(default=None),
            kind: Optional[Literal["trip", "cargo", "deal", "general", "unassigned"]] = None,
            context_id: Optional[str] = Query(default=None, max_length=100),
            mode: FinanceMode = Query(default=None), who=Depends(actor)):
    if from_date:
        _date(from_date)
    if to_date:
        _date(to_date)
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "expense_period_invalid")
    owner, role = who
    finance_mode = _mode(role, mode)
    with get_conn() as c:
        catalog, aliases = _catalog(c, owner, role, finance_mode)
        selected_key = None
        if kind or context_id:
            if kind in ("general", "unassigned") and not context_id:
                selected_key = (kind, None)
            elif kind and context_id and (kind, context_id) in catalog:
                selected_key = (kind, context_id)
            else:
                raise HTTPException(422, "expense_context_invalid")
        legacy_mode = "driver" if role == "driver" else "client"
        expense_where = "owner_user_id=? AND owner_role=? AND (finance_mode=? OR (finance_mode IS NULL AND ?=?)) AND deleted_at IS NULL"
        expense_args = [owner, role, finance_mode, finance_mode, legacy_mode]
        if from_date:
            expense_where += " AND spent_on>=?"; expense_args.append(from_date)
        if to_date:
            expense_where += " AND spent_on<=?"; expense_args.append(to_date)
        if currency:
            expense_where += " AND currency=?"; expense_args.append(currency)
        # Summary returns grouped facts only; never materialize or return the journal.
        expense_aggregates = _rows(c, f"""SELECT workspace_kind,workspace_id,workspace_label,
          binding_deal_id,binding_vehicle_id,deal_id,deal_label,vehicle_id,vehicle_plate,
          currency,category,category_detail,include_in_cost,SUM(amount_minor) amount_minor,
          COUNT(*) item_count,SUM(CASE WHEN receipt_id IS NOT NULL THEN 1 ELSE 0 END) receipt_count
          FROM driver_expenses WHERE {expense_where}
          GROUP BY workspace_kind,workspace_id,binding_deal_id,binding_vehicle_id,deal_id,vehicle_id,
            currency,category,category_detail,include_in_cost""", expense_args)
        grouped = {}
        category_totals = {}
        variable_costs = {}
        unclassified_costs = {}
        expense_totals = {}
        vehicle_totals = {}
        expense_count = 0
        receipt_count = 0
        for aggregate in expense_aggregates:
            key = _effective(aggregate, catalog, aliases)
            if selected_key and key != selected_key:
                continue
            group = grouped.setdefault(key, {"count": 0, "receipt_count": 0, "totals": {}, "included": {}})
            group["count"] += aggregate["item_count"]
            group["receipt_count"] += aggregate["receipt_count"]
            curr, amount = aggregate["currency"], aggregate["amount_minor"]
            group["totals"][curr] = group["totals"].get(curr, 0) + amount
            if aggregate["include_in_cost"]:
                group["included"][curr] = group["included"].get(curr, 0) + amount
            expense_totals[curr] = expense_totals.get(curr, 0) + amount
            category = aggregate["category_detail"] or aggregate["category"]
            category_key = (category, curr)
            category_totals[category_key] = category_totals.get(category_key, 0) + amount
            target_cost = variable_costs if category in VARIABLE_COSTS else unclassified_costs
            target_cost[curr] = target_cost.get(curr, 0) + amount
            if aggregate["vehicle_id"]:
                vehicle_key = (aggregate["vehicle_id"], aggregate["vehicle_plate"] or "", curr)
                vehicle_totals[vehicle_key] = vehicle_totals.get(vehicle_key, 0) + amount
            expense_count += aggregate["item_count"]
            receipt_count += aggregate["receipt_count"]
        all_obligations = _rows(c, "SELECT * FROM expense_finance_obligations_v2 WHERE owner_id=? AND owner_role=? AND finance_mode=?",
            (owner, role, finance_mode))
        revenues = {}
        for row in all_obligations:
            if row["direction"] == "incoming":
                revenues.setdefault((row["kind"], row["context_id"]), row)
        if selected_key:
            revenues = {key: row for key, row in revenues.items() if key == selected_key}
        obligation_rows = [r for r in all_obligations if not currency or r["currency"] == currency]
        if selected_key:
            obligation_rows = [row for row in obligation_rows if (row["kind"], row["context_id"]) == selected_key]
        movement_sql = """SELECT * FROM expense_finance_movements
          WHERE owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL
            AND (? IS NULL OR movement_on>=?) AND (? IS NULL OR movement_on<=?)
            AND (? IS NULL OR currency=?)"""
        movement_args = [owner, role, finance_mode, from_date, from_date, to_date, to_date, currency, currency]
        if selected_key:
            movement_sql += " AND kind=? AND context_id=?"
            movement_args.extend([selected_key[0], selected_key[1] or ""])
        movement_sql += " ORDER BY movement_on DESC,id DESC"
        movements = _rows(c, movement_sql, movement_args)
        # Balances are as-of the selected end date; prior movements reduce the obligation,
        # while only movements inside the selected period count as period cash flow.
        paid_sql = """SELECT obligation_id,kind,context_id,direction,currency,SUM(amount_minor) AS amount_minor
          FROM expense_finance_movements WHERE owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL
            AND (? IS NULL OR movement_on<=?)"""
        paid_args = [owner, role, finance_mode, to_date, to_date]
        if selected_key:
            paid_sql += " AND kind=? AND context_id=?"
            paid_args.extend([selected_key[0], selected_key[1] or ""])
        paid_sql += " GROUP BY obligation_id,kind,context_id,direction,currency"
        paid_before_or_at_cutoff = _rows(c, paid_sql, paid_args)
        expense_paid_sql = """SELECT obligation_id,SUM(amount_minor) amount_minor FROM driver_expenses
          WHERE owner_user_id=? AND owner_role=? AND (finance_mode=? OR (finance_mode IS NULL AND ?=?))
            AND deleted_at IS NULL AND settles_obligation=1 AND obligation_id IS NOT NULL AND (? IS NULL OR spent_on<=?)
          GROUP BY obligation_id"""
        expense_paid = _rows(c, expense_paid_sql, [owner, role, finance_mode, finance_mode, legacy_mode, to_date, to_date])
        comparison = None
        if from_date and to_date:
            period_days = (date.fromisoformat(to_date) - date.fromisoformat(from_date)).days + 1
            previous_to = date.fromisoformat(from_date) - timedelta(days=1)
            previous_from = previous_to - timedelta(days=period_days - 1)
            previous_start, previous_end = previous_from.isoformat(), previous_to.isoformat()
            previous_expense_where = "owner_user_id=? AND owner_role=? AND (finance_mode=? OR (finance_mode IS NULL AND ?=?)) AND deleted_at IS NULL AND spent_on>=? AND spent_on<=?"
            previous_expense_args = [owner, role, finance_mode, finance_mode, legacy_mode, previous_start, previous_end]
            previous_movement_where = "owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL AND movement_on>=? AND movement_on<=?"
            previous_movement_args = [owner, role, finance_mode, previous_start, previous_end]
            if currency:
                previous_expense_where += " AND currency=?"; previous_expense_args.append(currency)
                previous_movement_where += " AND currency=?"; previous_movement_args.append(currency)
            if selected_key:
                if selected_key[0] == "general":
                    previous_expense_where += " AND workspace_kind='general'"
                    previous_movement_where += " AND kind='general'"
                elif selected_key[0] == "unassigned":
                    linked = sorted(aliases)
                    previous_expense_where += " AND (workspace_kind='unassigned' OR (workspace_kind IS NULL AND " + (
                        "(deal_id IS NULL OR deal_id NOT IN (" + ",".join("?" for _ in linked) + "))" if linked else "deal_id IS NULL") + "))"
                    previous_expense_args.extend(linked)
                    previous_movement_where += " AND kind='unassigned'"
                else:
                    previous_expense_where += " AND ((workspace_kind=? AND workspace_id=? AND (binding_deal_id IS NULL OR binding_deal_id=deal_id) AND (binding_vehicle_id IS NULL OR binding_vehicle_id=vehicle_id))"
                    previous_expense_args.extend([selected_key[0], selected_key[1]])
                    linked = [deal_id for deal_id, target in aliases.items() if target == selected_key]
                    if linked:
                        previous_expense_where += " OR deal_id IN (" + ",".join("?" for _ in linked) + "))"
                        previous_expense_args.extend(linked)
                    else:
                        previous_expense_where += ")"
                    previous_movement_where += " AND kind=? AND context_id=?"
                    previous_movement_args.extend([selected_key[0], selected_key[1] or ""])
            previous_expenses = _rows(c, f"SELECT currency,SUM(amount_minor) amount_minor FROM driver_expenses WHERE {previous_expense_where} GROUP BY currency", previous_expense_args)
            previous_movements = _rows(c, f"SELECT direction,currency,SUM(amount_minor) amount_minor FROM expense_finance_movements WHERE {previous_movement_where} GROUP BY direction,currency", previous_movement_args)
            previous_received = {}
            previous_paid = {row["currency"]: row["amount_minor"] for row in previous_expenses}
            for row in previous_movements:
                target = previous_received if row["direction"] == "incoming" else previous_paid
                target[row["currency"]] = target.get(row["currency"], 0) + row["amount_minor"]
            comparison = {"from_date": previous_start, "to_date": previous_end,
                "cash": {"received": [{"currency": curr, "amount": _money(value)} for curr, value in sorted(previous_received.items())],
                    "paid": [{"currency": curr, "amount": _money(value)} for curr, value in sorted(previous_paid.items())],
                    "net": [{"currency": curr, "amount": _money(previous_received.get(curr, 0) - previous_paid.get(curr, 0))}
                        for curr in sorted(set(previous_received) | set(previous_paid))]}}
    paid_map = {r["obligation_id"]: r["amount_minor"] for r in paid_before_or_at_cutoff if r["obligation_id"]}
    for row in expense_paid:
        paid_map[row["obligation_id"]] = paid_map.get(row["obligation_id"], 0) + row["amount_minor"]
    period_in = {}
    period_out = dict(expense_totals)  # Legacy expense entries are actual paid costs.
    context_cash = {}
    for movement in movements:
        target = period_in if movement["direction"] == "incoming" else period_out
        target[movement["currency"]] = target.get(movement["currency"], 0) + movement["amount_minor"]
        mkey = (movement["kind"], movement["context_id"] or None)
        by_direction = context_cash.setdefault(mkey, {"received": {}, "paid": {}})
        ledger = by_direction["received" if movement["direction"] == "incoming" else "paid"]
        ledger[movement["currency"]] = ledger.get(movement["currency"], 0) + movement["amount_minor"]
        grouped.setdefault(mkey, {"count": 0, "receipt_count": 0, "totals": {}, "included": {}})
        category_key = (movement.get("category") or "settlement", movement["currency"])
        category_totals[category_key] = category_totals.get(category_key, 0) + movement["amount_minor"]
    obligations = []
    for obligation in obligation_rows:
        key = (obligation["kind"], obligation["context_id"])
        if key not in catalog or (currency and obligation["currency"] != currency):
            continue
        paid = paid_map.get(obligation["id"], 0)
        obligations.append({"id": obligation["id"], "counterparty": obligation["counterparty"],
            "context": _context(key, catalog), "direction": obligation["direction"],
            "agreed": _money(obligation["amount_minor"]), "received_or_paid": _money(paid),
            "remaining": _money(max(0, obligation["amount_minor"] - paid)),
            "overpaid": _money(max(0, paid - obligation["amount_minor"])),
            "currency": obligation["currency"], "version": obligation["version"]})
    for key in revenues:
        if key in catalog and (not selected_key or key == selected_key):
            grouped.setdefault(key, {"count": 0, "receipt_count": 0, "totals": {}, "included": {}})
    groups = []
    for key, context in catalog.items():
        if context.get("private") and (not selected_key or key == selected_key):
            grouped.setdefault(key, {"count": 0, "receipt_count": 0, "totals": {}, "included": {}})
    for key, items in grouped.items():
        rev = revenues.get(key)
        margin = None
        if role == "client" and rev:
            cost = items["included"].get(rev["currency"], 0)
            other_currency = any(curr != rev["currency"] and value for curr, value in items["included"].items())
            margin = None if other_currency else {"currency": rev["currency"],
                "amount": _money(rev["amount_minor"] - cost)}
        groups.append({"context": _context(key, catalog), "count": items["count"],
            "receipt_count": items["receipt_count"], "totals": [{"currency": curr, "amount": _money(value)}
                for curr, value in sorted(items["totals"].items())],
            "cash": {direction: [{"currency": curr, "amount": _money(value)} for curr, value in sorted(amounts.items())]
                for direction, amounts in context_cash.get(key, {"received": {}, "paid": {}}).items()},
            "revenue": ({"id": rev["id"], "counterparty": rev["counterparty"],
                "amount": _money(rev["amount_minor"]), "currency": rev["currency"], "version": rev["version"],
                "direction": rev["direction"]} if rev else None),
            "margin": margin})
    return {"groups": groups, "totals": [{"currency": curr, "amount": _money(value)} for curr, value in sorted(expense_totals.items())],
            "count": expense_count,
            "receipt_count": receipt_count,
            "cash": {"received": [{"currency": k, "amount": _money(v)} for k, v in sorted(period_in.items())],
                     "paid": [{"currency": k, "amount": _money(v)} for k, v in sorted(period_out.items())],
                     "net": [{"currency": k, "amount": _money(period_in.get(k, 0) - period_out.get(k, 0))}
                             for k in sorted(set(period_in) | set(period_out))]},
            "comparison": comparison,
            "cost_behavior": {"fixed": [], "variable": [{"currency": k, "amount": _money(v)} for k, v in sorted(variable_costs.items())],
                "unclassified": [{"currency": k, "amount": _money(v)} for k, v in sorted(unclassified_costs.items())]},
            "obligations": obligations, "movement_count": len(movements),
            "categories": [{"category": category, "currency": curr, "amount": _money(value)}
                           for (category, curr), value in sorted(category_totals.items())],
            "vehicles": [{"vehicle_id": vehicle_id, "plate": plate, "currency": curr, "amount": _money(value)}
                         for (vehicle_id, plate, curr), value in sorted(vehicle_totals.items())]}


@router.get("/entries")
def entries(kind: Literal["trip", "cargo", "deal", "general", "unassigned"],
            context_id: Optional[str] = Query(default=None, max_length=100),
            offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100),
            from_date: Optional[str] = Query(default=None), to_date: Optional[str] = Query(default=None),
            currency: Optional[Currency] = None,
            mode: FinanceMode = Query(default=None),
            who=Depends(actor)):
    owner, role = who
    if from_date: _date(from_date)
    if to_date: _date(to_date)
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "expense_period_invalid")
    finance_mode = _mode(role, mode)
    with get_conn() as c:
        catalog, aliases = _catalog(c, owner, role, finance_mode)
        key = (kind, context_id or None)
        if kind not in ("general", "unassigned") and key not in catalog:
            raise HTTPException(404, "expense_context_not_found")
        legacy_mode = "driver" if role == "driver" else "client"
        where = "owner_user_id=? AND owner_role=? AND (finance_mode=? OR (finance_mode IS NULL AND ?=?)) AND deleted_at IS NULL"
        args = [owner, role, finance_mode, finance_mode, legacy_mode]
        if from_date: where += " AND spent_on>=?"; args.append(from_date)
        if to_date: where += " AND spent_on<=?"; args.append(to_date)
        if currency: where += " AND currency=?"; args.append(currency)
        if kind == "general":
            where += " AND workspace_kind='general'"
        elif kind == "unassigned":
            linked = sorted(aliases)
            where += " AND (workspace_kind='unassigned' OR (workspace_kind IS NULL AND " + (
                "(deal_id IS NULL OR deal_id NOT IN (" + ",".join("?" for _ in linked) + "))" if linked else "deal_id IS NULL") + "))"
            args.extend(linked)
        else:
            where += " AND ((workspace_kind=? AND workspace_id=? AND " \
                "(binding_deal_id IS NULL OR binding_deal_id=deal_id) AND " \
                "(binding_vehicle_id IS NULL OR binding_vehicle_id=vehicle_id))"
            args.extend([kind, context_id])
            linked = [deal_id for deal_id, target in aliases.items() if target == key]
            if linked:
                where += " OR deal_id IN (" + ",".join("?" for _ in linked) + "))"
                args.extend(linked)
            else:
                where += ")"
        selected = _rows(c, f"SELECT * FROM driver_expenses WHERE {where} ORDER BY spent_on DESC,created_at DESC,created_seq DESC,id DESC LIMIT ? OFFSET ?",
                         [*args, limit + 1, offset])
        page = [_public(r, key, catalog, role) for r in selected[:limit]]
    return {"expenses": page, "next_offset": offset + limit if len(selected) > limit else None}


def _write_values(c, body, owner, role, catalog, previous=None, aliases=None):
    mode = body.finance_mode or ("driver" if role == "driver" else "client")
    mapping = {"driver": DRIVER, "client": CLIENT, "forwarder": FORWARDER}[mode]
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
    obligation_id = None
    if body.settles_obligation:
        args = [owner, role, mode, key[0], key[1] or "", "outgoing"]
        sql = """SELECT id,currency FROM expense_finance_obligations_v2
          WHERE owner_id=? AND owner_role=? AND finance_mode=? AND kind=? AND context_id=? AND direction=?"""
        if body.obligation_id:
            sql += " AND id=?"; args.append(body.obligation_id)
        matches = _rows(c, sql, args)
        if not matches:
            raise HTTPException(422, "expense_outgoing_obligation_required")
        if len(matches) > 1:
            raise HTTPException(422, "expense_obligation_required")
        obligation_id = matches[0]["id"]
        if matches[0]["currency"] != body.currency:
            raise HTTPException(422, "expense_movement_obligation_mismatch")
    elif body.obligation_id:
        raise HTTPException(422, "expense_obligation_invalid")
    return key, ctx, vehicle_id, plate, deal_id, mapping[body.category], obligation_id


@router.post("/entries")
def create(body: Expense, who=Depends(actor)):
    return _create(body, who)


def _create(body, who, connection=None):
    owner, role = who
    receipt = _receipt_data(body.receipt)
    canonical = body.model_dump(mode="json", exclude={"client_id", "version", "receipt"})
    canonical["amount"] = format(body.amount, ".2f")
    canonical["receipt"] = hashlib.sha256(receipt[1]).hexdigest() if receipt else None
    fingerprint = hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()
    with (nullcontext(connection) if connection is not None else get_conn()) as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        previous = c.execute("SELECT * FROM driver_expenses WHERE owner_user_id=? AND client_id=?",
                             (owner, body.client_id)).fetchone()
        if previous:
            if previous["owner_role"] != role or previous["deleted_at"] or previous["create_fingerprint"] != fingerprint:
                raise HTTPException(409, "expense_retry_conflict")
            return {"ok": True, "id": previous["id"], "deduplicated": True}
        catalog, aliases = _catalog(c, owner, role, body.finance_mode)
        key, ctx, vehicle, plate, deal, category, obligation_id = _write_values(c, body, owner, role, catalog, aliases=aliases)
        ident = new_id()
        seq = c.execute("SELECT COALESCE(MAX(created_seq),0)+1 FROM driver_expenses").fetchone()[0]
        receipt_id = new_id() if receipt else None
        c.execute("""INSERT INTO driver_expenses
          (id,owner_user_id,owner_role,client_id,create_fingerprint,deal_id,vehicle_id,vehicle_plate,deal_label,
           amount_minor,currency,category,description,spent_on,created_seq,workspace_kind,workspace_id,
           workspace_label,category_detail,binding_deal_id,binding_vehicle_id,include_in_cost,recharge,receipt_id,finance_mode,settles_obligation,obligation_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
          (ident, owner, role, body.client_id, fingerprint, deal, vehicle, plate, ctx["label"],
        int(body.amount * 100), body.currency, category, body.description.strip(), body.spent_on, seq,
           key[0], key[1], ctx["label"], body.category, deal, vehicle, int(body.include_in_cost if role == "client" else True),
           int(body.recharge if role == "client" else False), receipt_id, _mode(role, body.finance_mode), int(body.settles_obligation), obligation_id))
        if receipt:
            c.execute("INSERT INTO expense_private_receipts(id,expense_id,owner_id,owner_role,mime,content) VALUES(?,?,?,?,?,?)",
                      (receipt_id, ident, owner, role, receipt[0], receipt[1]))
    return {"ok": True, "id": ident}


@router.put("/entries/{ident}")
def update(ident: str, body: Expense, who=Depends(actor)):
    return _update(ident, body, who)


def _update(ident, body, who, connection=None, *, preserve_context=False):
    owner, role = who
    if body.version is None:
        raise HTTPException(422, "expense_version_required")
    receipt = _receipt_data(body.receipt)
    with (nullcontext(connection) if connection is not None else get_conn()) as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        old = _one(c, ident, owner, role)
        if old["version"] != body.version:
            raise HTTPException(409, "expense_changed")
        catalog, aliases = _catalog(c, owner, role, body.finance_mode)
        key, ctx, vehicle, plate, deal, category, obligation_id = _write_values(c, body, owner, role, catalog, old, aliases)
        rid = None if body.remove_receipt else old.get("receipt_id")
        if receipt:
            rid = new_id()
            c.execute("INSERT INTO expense_private_receipts(id,expense_id,owner_id,owner_role,mime,content) VALUES(?,?,?,?,?,?)",
                      (rid, ident, owner, role, receipt[0], receipt[1]))
        if preserve_context:
            # В книжке можно изменить только поля короткой формы. Не обновляем
            # снимок номера, маршрута, флаги и привязки из текущего каталога.
            if (key != _effective(old, catalog, aliases) or old["settles_obligation"] or old["obligation_id"]
                    or (old["finance_mode"] or role) != _mode(role, body.finance_mode)):
                raise HTTPException(409, "expense_changed")
            c.execute("""UPDATE driver_expenses SET amount_minor=?,currency=?,category=?,description=?,
              spent_on=?,category_detail=?,receipt_id=?,version=version+1,updated_at=CURRENT_TIMESTAMP
              WHERE id=? AND owner_user_id=? AND owner_role=?""",
              (int(body.amount * 100), body.currency, category, body.description.strip(),
               body.spent_on, body.category, rid, ident, owner, role))
            return {"ok": True, "id": ident}
        c.execute("""UPDATE driver_expenses SET deal_id=?,vehicle_id=?,vehicle_plate=?,deal_label=?,
          amount_minor=?,currency=?,category=?,description=?,spent_on=?,workspace_kind=?,workspace_id=?,
          workspace_label=?,category_detail=?,binding_deal_id=?,binding_vehicle_id=?,include_in_cost=?,recharge=?,
          receipt_id=?,finance_mode=?,settles_obligation=?,obligation_id=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=? AND owner_role=?""",
          (deal, vehicle, plate, ctx["label"], int(body.amount * 100), body.currency, category,
           body.description.strip(), body.spent_on, key[0], key[1], ctx["label"], body.category, deal, vehicle,
           int(body.include_in_cost if role == "client" else True), int(body.recharge if role == "client" else False),
           rid, _mode(role, body.finance_mode), int(body.settles_obligation), obligation_id, ident, owner, role))
    return {"ok": True, "id": ident}


@router.delete("/entries/{ident}")
def remove(ident: str, version: int = Query(ge=1), who=Depends(actor)):
    return _remove(ident, version, who)


def _remove(ident, version, who, connection=None):
    owner, role = who
    with (nullcontext(connection) if connection is not None else get_conn()) as c:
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
    return _receipt(ident, who)


def _receipt(ident, who, connection=None):
    owner, role = who
    with (nullcontext(connection) if connection is not None else get_conn()) as c:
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
    return _save_obligation(Obligation(**body.model_dump(), direction="incoming"), who)


def _save_obligation(body: Obligation, who):
    owner, role = who
    finance_mode = _mode(role, body.finance_mode)
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        catalog, _ = _catalog(c, owner, role, finance_mode)
        key, _ = _resolve(body.kind, body.context_id, catalog)
        counterparty = body.counterparty.strip()
        counterparty_key = " ".join(counterparty.casefold().split())
        old = None
        if body.id:
            old = c.execute("""SELECT * FROM expense_finance_obligations_v2 WHERE id=? AND owner_id=? AND owner_role=?
              AND finance_mode=? AND kind=? AND context_id=? AND direction=?""", (body.id, owner, role, finance_mode, *key, body.direction)).fetchone()
            if not old:
                raise HTTPException(404, "expense_obligation_not_found")
        else:
            old = c.execute("""SELECT * FROM expense_finance_obligations_v2 WHERE owner_id=? AND owner_role=?
              AND finance_mode=? AND kind=? AND context_id=? AND direction=? AND counterparty_key=?""", (owner, role, finance_mode, *key, body.direction, counterparty_key)).fetchone()
        if old and old["currency"] != body.currency and (c.execute("""SELECT 1 FROM expense_finance_movements
           WHERE obligation_id=? AND deleted_at IS NULL LIMIT 1""", (old["id"],)).fetchone()
           or c.execute("SELECT 1 FROM driver_expenses WHERE obligation_id=? AND deleted_at IS NULL LIMIT 1", (old["id"],)).fetchone()):
            raise HTTPException(409, "expense_movement_obligation_mismatch")
        if (old and old["version"] != body.version) or (not old and body.version is not None):
            raise HTTPException(409, "expense_changed")
        if old:
            obligation_id = old["id"]
            try:
                c.execute("""UPDATE expense_finance_obligations_v2 SET counterparty=?,counterparty_key=?,amount_minor=?,currency=?,version=version+1
                  WHERE id=? AND owner_id=? AND owner_role=? AND finance_mode=?""",
                  (counterparty, counterparty_key, _minor(body.amount), body.currency, obligation_id, owner, role, finance_mode))
            except Exception as exc:
                if "UNIQUE" in str(exc).upper():
                    raise HTTPException(409, "expense_obligation_duplicate") from None
                raise
        else:
            obligation_id = new_id()
            try:
                c.execute("""INSERT INTO expense_finance_obligations_v2
                  (id,owner_id,owner_role,finance_mode,kind,context_id,direction,counterparty,counterparty_key,amount_minor,currency)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                  (obligation_id, owner, role, finance_mode, *key, body.direction, counterparty, counterparty_key,
                   _minor(body.amount), body.currency))
            except Exception as exc:
                if "UNIQUE" in str(exc).upper():
                    raise HTTPException(409, "expense_obligation_duplicate") from None
                raise
        if not counterparty_key:
            c.execute("""INSERT INTO expense_finance_obligations
              (owner_id,owner_role,finance_mode,kind,context_id,direction,amount_minor,currency,version)
              VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(owner_id,owner_role,finance_mode,kind,context_id,direction)
              DO UPDATE SET amount_minor=excluded.amount_minor,currency=excluded.currency,version=expense_finance_obligations.version+1""",
              (owner, role, finance_mode, *key, body.direction, _minor(body.amount), body.currency))
    return {"ok": True, "id": obligation_id}


@router.put("/obligations")
def obligation(body: Obligation, who=Depends(actor)):
    return _save_obligation(body, who)


def _movement_public(row, context):
    return {"id": row["id"], "kind": row["kind"], "context_id": row["context_id"] or None,
        "context": context, "direction": row["direction"], "amount": _money(row["amount_minor"]),
        "currency": row["currency"], "movement_on": row["movement_on"],
        "comment": row["comment"], "category": row.get("category") or "settlement",
        "has_receipt": bool(row.get("receipt_id")), "version": row["version"],
        "obligation_id": row.get("obligation_id")}


@router.get("/movements")
def list_movements(offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100),
                   kind: Optional[Literal["trip", "cargo", "deal", "general", "unassigned"]] = None,
                   context_id: Optional[str] = Query(default=None, max_length=100),
                   from_date: Optional[str] = Query(default=None), to_date: Optional[str] = Query(default=None),
                   currency: Optional[Currency] = None,
                   mode: FinanceMode = Query(default=None),
                   who=Depends(actor)):
    owner, role = who
    if from_date:
        _date(from_date)
    if to_date:
        _date(to_date)
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "expense_period_invalid")
    with get_conn() as c:
        finance_mode = _mode(role, mode)
        catalog, _ = _catalog(c, owner, role, finance_mode)
        where = "owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL"
        args = [owner, role, finance_mode]
        if kind:
            where += " AND kind=?"; args.append(kind)
        if context_id:
            where += " AND context_id=?"; args.append(context_id)
        if from_date:
            where += " AND movement_on>=?"; args.append(from_date)
        if to_date:
            where += " AND movement_on<=?"; args.append(to_date)
        if currency:
            where += " AND currency=?"; args.append(currency)
        selected = _rows(c, f"SELECT * FROM expense_finance_movements WHERE {where} ORDER BY movement_on DESC,id DESC LIMIT ? OFFSET ?",
                         [*args, limit + 1, offset])
    visible = [r for r in selected if r["kind"] == "general" or (r["kind"], r["context_id"]) in catalog]
    return {"movements": [_movement_public(r, _context((r["kind"], r["context_id"] or None), catalog)) for r in visible[:limit]],
            "next_offset": offset + limit if len(selected) > limit else None}


@router.get("/journal")
def journal(offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100),
            kind: Optional[Literal["trip", "cargo", "deal", "general", "unassigned"]] = None,
            context_id: Optional[str] = Query(default=None, max_length=100),
            from_date: Optional[str] = Query(default=None), to_date: Optional[str] = Query(default=None),
            currency: Optional[Currency] = None, mode: FinanceMode = Query(default=None),
            who=Depends(actor)):
    """Общий журнал расходов и денежных движений с ограниченными SQL-страницами."""
    owner, role = who
    if from_date: _date(from_date)
    if to_date: _date(to_date)
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "expense_period_invalid")
    finance_mode = _mode(role, mode)
    legacy_mode = "driver" if role == "driver" else "client"
    with get_conn() as c:
        catalog, aliases = _catalog(c, owner, role, finance_mode)
        expenses_where = "owner_user_id=? AND owner_role=? AND (finance_mode=? OR (finance_mode IS NULL AND ?=?)) AND deleted_at IS NULL"
        expenses_args = [owner, role, finance_mode, finance_mode, legacy_mode]
        movement_where = "owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL"
        movement_args = [owner, role, finance_mode]
        if from_date:
            expenses_where += " AND spent_on>=?"; expenses_args.append(from_date)
            movement_where += " AND movement_on>=?"; movement_args.append(from_date)
        if to_date:
            expenses_where += " AND spent_on<=?"; expenses_args.append(to_date)
            movement_where += " AND movement_on<=?"; movement_args.append(to_date)
        if currency:
            expenses_where += " AND currency=?"; expenses_args.append(currency)
            movement_where += " AND currency=?"; movement_args.append(currency)
        if kind:
            if kind == "unassigned":
                linked = sorted(aliases)
                expenses_where += " AND (workspace_kind='unassigned' OR (workspace_kind IS NULL AND " + (
                    "(deal_id IS NULL OR deal_id NOT IN (" + ",".join("?" for _ in linked) + "))" if linked else "deal_id IS NULL") + "))"
                expenses_args.extend(linked)
                movement_where += " AND kind='unassigned'"
            elif kind == "general":
                expenses_where += " AND workspace_kind='general'"
                movement_where += " AND kind='general'"
            elif context_id:
                expenses_where += " AND ((workspace_kind=? AND workspace_id=? AND (binding_deal_id IS NULL OR binding_deal_id=deal_id) AND (binding_vehicle_id IS NULL OR binding_vehicle_id=vehicle_id))"
                expenses_args.extend([kind, context_id])
                linked = [deal_id for deal_id, target in aliases.items() if target == (kind, context_id)]
                if linked:
                    expenses_where += " OR deal_id IN (" + ",".join("?" for _ in linked) + "))"
                    expenses_args.extend(linked)
                else:
                    expenses_where += ")"
                movement_where += " AND kind=? AND context_id=?"; movement_args.extend([kind, context_id])
            else:
                expenses_where += " AND workspace_kind=?"; expenses_args.append(kind)
                movement_where += " AND kind=?"; movement_args.append(kind)
        elif context_id:
            expenses_where += " AND workspace_id=?"; expenses_args.append(context_id)
            movement_where += " AND context_id=?"; movement_args.append(context_id)
        # Pull at most the requested prefix from each source, merge by date and
        # stable id, then apply the global offset. No full history is materialized.
        take = offset + limit + 1
        expenses = _rows(c, f"SELECT * FROM driver_expenses WHERE {expenses_where} ORDER BY spent_on DESC,created_at DESC,id DESC LIMIT ?", [*expenses_args, take])
        movements = _rows(c, f"SELECT * FROM expense_finance_movements WHERE {movement_where} ORDER BY movement_on DESC,id DESC LIMIT ?", [*movement_args, take])
    rows = []
    for row in expenses:
        key = _effective(row, catalog, aliases)
        if key and (key[0] == "general" or key in catalog or key[0] == "unassigned"):
            item = _public(row, key, catalog, role)
            rows.append({**item, "type": "expense", "direction": "outgoing", "date": item["spent_on"],
                         "comment": item.get("description", "")})
    for row in movements:
        context = _context((row["kind"], row["context_id"] or None), catalog)
        if row["kind"] == "general" or (row["kind"], row["context_id"]) in catalog:
            item = _movement_public(row, context)
            rows.append({**item, "type": "movement", "date": item["movement_on"]})
    rows.sort(key=lambda item: (item["date"], item["id"]), reverse=True)
    page = rows[offset:offset + limit]
    return {"journal": page, "next_offset": offset + limit if len(rows) > offset + limit else None}


@router.get("/movements/{ident}/receipt")
def movement_receipt(ident: str, mode: FinanceMode = Query(default=None), who=Depends(actor)):
    owner, role = who
    finance_mode = _mode(role, mode)
    with get_conn() as c:
        movement = c.execute("SELECT receipt_id FROM expense_finance_movements WHERE id=? AND owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL",
                             (ident, owner, role, finance_mode)).fetchone()
        if not movement:
            raise HTTPException(404, "expense_movement_not_found")
        receipt = c.execute("SELECT mime,content FROM expense_private_receipts WHERE id=? AND expense_id=? AND owner_id=? AND owner_role=?",
                            (movement["receipt_id"], ident, owner, role)).fetchone()
        if not receipt:
            raise HTTPException(404, "expense_receipt_not_found")
    return JSONResponse({"mime": receipt["mime"], "data": base64.b64encode(receipt["content"]).decode()},
                        headers={"Cache-Control": "no-store, private"})


def _validate_movement(c, body, owner, role, exclude_id=None):
    _date(body.movement_on)
    catalog, _ = _catalog(c, owner, role, _mode(role, body.finance_mode))
    if body.kind == "general":
        # Старая SQLite-схема требует context_id NOT NULL: общий доход
        # хранится с пустым техническим значением, а наружу ID не показывается.
        key, ctx = ("general", ""), _context(("general", None), catalog)
    else:
        key, ctx = _resolve(body.kind, body.context_id, catalog)
    categories = {"income", "advance", "partial", "additional", "other", "settlement"} if body.direction == "incoming" else {"settlement", "other"}
    if body.category not in categories or (body.direction == "outgoing" and body.category not in {"settlement", "other"}):
        raise HTTPException(422, "expense_category_invalid")
    finance_mode = _mode(role, body.finance_mode)
    sql = """SELECT id,currency FROM expense_finance_obligations_v2
      WHERE owner_id=? AND owner_role=? AND finance_mode=? AND kind=? AND context_id=? AND direction=?"""
    args = [owner, role, finance_mode, *key, body.direction]
    if body.obligation_id:
        sql += " AND id=?"; args.append(body.obligation_id)
    obligation_rows = _rows(c, sql, args)
    if body.obligation_id and not obligation_rows:
        raise HTTPException(422, "expense_obligation_invalid")
    if len(obligation_rows) > 1:
        raise HTTPException(422, "expense_obligation_required")
    # Доход может быть самостоятельным и не создавать обязательство. Если
    # обязательство уже есть, валюта должна совпасть, тогда платёж погашает его.
    if obligation_rows and obligation_rows[0]["currency"] != body.currency:
        raise HTTPException(422, "expense_movement_obligation_mismatch")
    # Overpayments are valid money movements. Preserve the actual amount and
    # expose excess separately from outstanding debt in the summary.
    return key, ctx, obligation_rows[0]["id"] if obligation_rows else None


def _save_movement(body: Movement, who, ident=None):
    owner, role = who
    finance_mode = _mode(role, body.finance_mode)
    receipt = _receipt_data(body.receipt)
    canonical = body.model_dump(mode="json", exclude={"client_id", "version", "receipt"})
    canonical["receipt"] = hashlib.sha256(receipt[1]).hexdigest() if receipt else None
    fingerprint = hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        if ident:
            old = c.execute("SELECT * FROM expense_finance_movements WHERE id=? AND owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL",
                            (ident, owner, role, finance_mode)).fetchone()
            if not old:
                raise HTTPException(404, "expense_movement_not_found")
            if old["version"] != body.version:
                raise HTTPException(409, "expense_changed")
            duplicate = c.execute("""SELECT 1 FROM expense_finance_movements
              WHERE owner_id=? AND owner_role=? AND client_id=? AND id<>?""",
              (owner, role, body.client_id, ident)).fetchone()
            if duplicate:
                raise HTTPException(409, "expense_retry_conflict")
            key, ctx, obligation_id = _validate_movement(c, body, owner, role, ident)
            old = dict(old)
            rid = None if body.remove_receipt else old.get("receipt_id")
            if receipt:
                rid = new_id()
                c.execute("INSERT INTO expense_private_receipts(id,expense_id,owner_id,owner_role,mime,content) VALUES(?,?,?,?,?,?)",
                          (rid, ident, owner, role, receipt[0], receipt[1]))
            c.execute("""UPDATE expense_finance_movements SET kind=?,context_id=?,direction=?,amount_minor=?,currency=?,
              movement_on=?,comment=?,category=?,receipt_id=?,finance_mode=?,fingerprint=?,obligation_id=?,version=version+1 WHERE id=? AND owner_id=? AND owner_role=?""",
              (*key, body.direction, _minor(body.amount), body.currency, body.movement_on, body.comment.strip(), body.category,
               rid, finance_mode, fingerprint, obligation_id, ident, owner, role))
        else:
            old = c.execute("SELECT * FROM expense_finance_movements WHERE owner_id=? AND owner_role=? AND client_id=?",
                            (owner, role, body.client_id)).fetchone()
            if old:
                if old["deleted_at"] or old["fingerprint"] != fingerprint:
                    raise HTTPException(409, "expense_retry_conflict")
                return {"ok": True, "id": old["id"], "deduplicated": True}
            key, ctx, obligation_id = _validate_movement(c, body, owner, role)
            ident = new_id()
            receipt_id = new_id() if receipt else None
            c.execute("""INSERT INTO expense_finance_movements
              (id,owner_id,owner_role,client_id,fingerprint,kind,context_id,direction,amount_minor,currency,movement_on,comment,category,receipt_id,finance_mode,obligation_id)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
              (ident, owner, role, body.client_id, fingerprint, *key, body.direction, _minor(body.amount),
               body.currency, body.movement_on, body.comment.strip(), body.category, receipt_id, finance_mode, obligation_id))
            if receipt:
                c.execute("INSERT INTO expense_private_receipts(id,expense_id,owner_id,owner_role,mime,content) VALUES(?,?,?,?,?,?)",
                          (receipt_id, ident, owner, role, receipt[0], receipt[1]))
    return {"ok": True, "id": ident}


@router.post("/movements")
def create_movement(body: Movement, who=Depends(actor)):
    return _save_movement(body, who)


@router.put("/movements/{ident}")
def update_movement(ident: str, body: MovementUpdate, who=Depends(actor)):
    return _save_movement(body, who, ident)


@router.delete("/movements/{ident}")
def delete_movement(ident: str, version: int = Query(ge=1), mode: FinanceMode = Query(default=None), who=Depends(actor)):
    owner, role = who
    finance_mode = _mode(role, mode)
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        old = c.execute("SELECT version FROM expense_finance_movements WHERE id=? AND owner_id=? AND owner_role=? AND finance_mode=? AND deleted_at IS NULL",
                        (ident, owner, role, finance_mode)).fetchone()
        if not old:
            raise HTTPException(404, "expense_movement_not_found")
        if old["version"] != version:
            raise HTTPException(409, "expense_changed")
        c.execute("UPDATE expense_finance_movements SET deleted_at=CURRENT_TIMESTAMP,version=version+1 WHERE id=? AND owner_id=? AND owner_role=? AND finance_mode=?",
                  (ident, owner, role, finance_mode))
    return {"ok": True}


router.include_router(notebook_router)
