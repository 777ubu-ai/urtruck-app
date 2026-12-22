"""Серверная область доступа к личным рейсам Finance V2 и расходам экипажа."""
import hashlib
from collections import Counter
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field

from api.expense_contract import Currency, Receipt, StrictBody, scope
from api.expense_fleet import FLEET_SCHEMA, MEMBERS, fleet_state, router as fleet_router
from database.db import get_conn, new_id


NOTEBOOK_SCHEMA = FLEET_SCHEMA + """
CREATE TABLE IF NOT EXISTS expense_fleet_members (
    owner_id TEXT NOT NULL, member_id TEXT NOT NULL, label TEXT NOT NULL,
    position TEXT NOT NULL CHECK(position IN ('owner','accountant','driver','dispatcher','forwarder')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    PRIMARY KEY(owner_id,member_id),
    CHECK((position='owner') = (owner_id=member_id))
);
CREATE INDEX IF NOT EXISTS expense_fleet_member ON expense_fleet_members(member_id,active);
CREATE TABLE IF NOT EXISTS expense_notebooks (
    trip_id TEXT PRIMARY KEY, fleet_id TEXT, title TEXT NOT NULL, vehicle_type TEXT NOT NULL,
    waybill TEXT NOT NULL, driver_id TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS expense_notebook_driver ON expense_notebooks(driver_id);
CREATE TABLE IF NOT EXISTS expense_notebook_authors (
    expense_id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL,
    request_id TEXT NOT NULL, UNIQUE(user_id,role,request_id)
);
"""


notebook_router = APIRouter(prefix="/notebook")
notebook_router.include_router(fleet_router)


class TripOrVehicle(StrictBody):
    client_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,100}$")
    title: str = Field(min_length=1, max_length=80)
    vehicle_type: Literal["tractor", "combination", "truck", "gazelle", "trailer"]
    from_city: str = Field(default="", max_length=120)
    to_city: str = Field(default="", max_length=120)
    waybill: str = Field(default="", max_length=80)
    currency: Currency
    trip_on: str = Field(min_length=10, max_length=10)
    fleet_id: str | None = Field(default=None, min_length=1, max_length=100)
    driver_id: str | None = Field(default=None, max_length=100)


class ExpenseEntry(StrictBody):
    vehicle_id: str | None = Field(default=None, min_length=1, max_length=100)
    client_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,100}$")
    amount_minor: int = Field(strict=True, gt=0, le=99999999999)
    currency: Currency
    category: Literal["fuel", "border", "repair", "warehouse", "parking", "other"]
    description: str = Field(default="", max_length=250)
    spent_on: str = Field(min_length=10, max_length=10)
    receipt: Receipt | None = None
    remove_receipt: bool = False
    version: int | None = Field(default=None, ge=1)


def _trips(c, who, trip_id=None, *, entries=False):
    from api import expense_workspace as ws

    # Личная книга владельца доступна для собственного итога до создания парка.
    # У диспетчера и экспедитора общий итог остаётся выключенным.
    personal_total = who[1] == "client" and not c.execute(
        MEMBERS + "SELECT 1 FROM members WHERE member_id=? AND position IN ('dispatcher','forwarder') LIMIT 1",
        (who[0],),
    ).fetchone()

    # Старые личные рейсы открываются только их владельцу. Для чужого парка
    # одновременно нужны действующий владелец, членство и явная связь с книжкой.
    rows = ws._rows(c, MEMBERS + """SELECT t.id,t.owner_id,t.owner_role,t.finance_mode,t.from_city,t.to_city,
        t.vehicle_plate,t.currency,t.trip_on,n.title,n.vehicle_type,n.waybill,n.driver_id,n.archived,
        n.fleet_id IS NOT NULL AS fleet,m.position FROM expense_private_trips t LEFT JOIN expense_notebooks n ON n.trip_id=t.id
        LEFT JOIN members m ON m.owner_id=n.fleet_id AND m.member_id=? AND t.owner_role='client'
        LEFT JOIN expense_notebook_managers manager ON manager.trip_id=t.id
        WHERE (? IS NULL OR t.id=?) AND (
            (t.owner_id=? AND t.owner_role=?) OR (n.trip_id IS NOT NULL AND (
            (m.position IN ('owner','accountant') AND ?='client') OR
            (m.position IN ('dispatcher','forwarder') AND ?='client' AND manager.manager_id=m.member_id) OR
            (m.position='driver' AND ?='driver' AND n.driver_id=m.member_id))))
        ORDER BY t.trip_on DESC,t.created_at DESC,t.rowid DESC""",
        (who[0], trip_id, trip_id, *who, who[1], who[1], who[1]))
    for t in rows:
        t["own"] = (t["owner_id"], t["owner_role"]) == who or t["position"] in ("dispatcher", "forwarder")
        t["restricted"] = not t["own"] and who[1] == "driver"
        personal = not t["fleet"] and (t["owner_id"], t["owner_role"]) == who and personal_total
        t["aggregate"] = who[1] == "client" and bool(t["title"]) and (
            personal or t["position"] in ("owner", "accountant"))
        t.update(kind="trip", context_id=t["id"], entries=[])
    trips = {t["id"]: t for t in rows}
    if entries:
        _private_entries(c, trips, who)
    if trip_id is None or (not trips and trip_id.startswith(("trip:", "cargo:", "deal:", "vehicle:", "unplaced:"))):
        _linked(c, who, trips, trip_id, entries)
    return trips


def _vehicle_key(context, vehicle_id):
    # Стабильный ключ для очереди вне зависимости от порядка машин и их номеров.
    return "vehicle:" + hashlib.sha256(repr((context, vehicle_id)).encode()).hexdigest()


def _linked(c, who, trips, trip_id, entries):
    from api import expense_workspace as ws

    # Доступ определяет только каталог профиля. По ключу из URL нельзя
    # ни получить произвольную машину, ни расширить права на рейс.
    catalog, aliases = ws._catalog(c, *who, include_cities=True)
    linked = {}
    for (kind, ident), ctx in catalog.items():
        if ctx.get("private") or (kind != "trip" and not ctx["vehicles"]):
            continue
        context = f"{kind}:{ident}"
        vehicles = {v["id"]: v["plate"] for v in ctx["vehicles"]}
        archived = ctx["status"] in ("completed", "delivered", "cancelled", "expired", "unpublished", "archived")
        counts = Counter(vehicles.values())
        cards = {}
        for vehicle_id, plate in [*vehicles.items(), (None, "")]:
            if vehicle_id is None:
                key = f"unplaced:{context}" if vehicles else context
            else:
                stable = _vehicle_key(context, vehicle_id)
                # Старый адрес для одной машины. При изменении состава рейса
                # повтор из очереди с явным vehicle_id использует стабильный ключ.
                key = context if len(vehicles) == 1 and trip_id != stable else stable
            if (trip_id is not None and key != trip_id) or key in trips:
                continue
            title = plate or vehicle_id or ident
            if plate and counts[plate] > 1:
                title = f"{plate} · {vehicle_id}"
            cards[vehicle_id] = {
                "id": key, "kind": kind, "context_id": ident, "owner_id": who[0], "owner_role": who[1],
                "finance_mode": who[1], "own": True, "fleet": False, "aggregate": False,
                "title": title, "vehicle_plate": plate, "vehicle_type": None,
                "vehicle_id": vehicle_id, "unplaced": vehicle_id is None and bool(vehicles),
                "from_city": ctx["from_city"], "to_city": ctx["to_city"], "waybill": "",
                "trip_on": ctx["date"][:10], "currency": None, "archived": archived, "entries": [],
            }
        if cards:
            linked[kind, ident] = (vehicles, cards)

    if entries and linked:
        requests = dict(c.execute("""SELECT expense_id,request_id FROM expense_notebook_authors
            WHERE user_id=? AND role=?""", who))
        for row in ws._owned(c, *who):
            source = ws._effective(row, catalog, aliases)
            target = aliases.get(source[1], source) if source[0] == "deal" else source
            if target not in linked:
                continue
            vehicles, cards = linked[target]
            # Проверяем по всем машинам контекста даже при чтении одной карточки.
            # Соседние расходы не должны попадать в отчёт «без машины».
            vehicle = row["vehicle_id"] if row["vehicle_id"] in vehicles else None
            card = cards.get(vehicle)
            if card:
                _append(card, row, requests.get(row["id"]), (vehicle is not None or not vehicles) and source == target)
    for vehicles, cards in linked.values():
        for card in cards.values():
            if not card["unplaced"] or card["entries"] or not vehicles or not entries:
                trips[card["id"]] = card


def _trip(c, who, trip_id, write=False, *, entries=False):
    trip = _trips(c, who, trip_id, entries=entries).get(trip_id)
    if not trip:
        raise HTTPException(404, "trip_not_found")
    if write and trip.get("unplaced"):
        raise HTTPException(409, "expense_vehicle_required")
    if write and trip["archived"]:
        raise HTTPException(409, "trip_archived")
    return trip


def _private_entries(c, trips, who):
    from api import expense_workspace as ws

    ids = list(trips)
    for offset in range(0, len(ids), 400):
        batch = ids[offset:offset + 400]
        marks = ",".join("?" for _ in batch)
        for r in ws._rows(c, f"""SELECT e.*,a.user_id AS author,a.role AS author_role,a.request_id
            FROM driver_expenses e JOIN expense_private_trips t ON t.id=e.workspace_id
             AND t.owner_id=e.owner_user_id AND t.owner_role=e.owner_role AND t.finance_mode=e.finance_mode
            LEFT JOIN expense_notebook_authors a ON a.expense_id=e.id AND a.trip_id=t.id
            WHERE e.workspace_kind='trip' AND e.workspace_id IN ({marks}) AND e.deleted_at IS NULL
             AND e.binding_deal_id IS e.deal_id AND e.binding_vehicle_id IS e.vehicle_id
            ORDER BY e.spent_on DESC,e.created_seq DESC""", batch):
            t = trips[r["workspace_id"]]
            mine = (r["author"], r["author_role"]) == who
            if t["restricted"] and not mine:
                continue
            owner = (t["owner_id"], t["owner_role"]) == who
            _append(t, r, r["request_id"] if mine else None, owner or bool(r["author"]))


def _append(t, row, request_id, can_edit):
    from api import expense_workspace as ws

    canonical = ws._category(row, t["owner_role"])
    detail = row["category_detail"]
    category = (detail or row["category"]) if canonical == "other" else canonical
    # Для правки нужна устойчивая привязка V2. Старые ссылки только через
    # deal_id, погашения и расширенные категории доступны для просмотра.
    bound = ((row["workspace_kind"], row["workspace_id"]) == (t["kind"], t["context_id"])
             and row["binding_deal_id"] == row["deal_id"] and row["binding_vehicle_id"] == row["vehicle_id"])
    editable = (can_edit and bound and not t["archived"] and not row["settles_obligation"]
                and not row["obligation_id"] and category == detail == canonical
                and category in ("fuel", "border", "repair", "warehouse", "parking", "other")
                and len(row["description"]) <= 250)
    t["entries"].append({
        "id": row["id"], "version": row["version"], "client_id": request_id,
        "category": category, "currency": row["currency"], "amount_minor": row["amount_minor"],
        "description": row["description"], "spent_on": row["spent_on"], "has_receipt": bool(row["receipt_id"]),
        "editable": editable, "settles_obligation": bool(row["settles_obligation"]),
        "advanced_mode": (row["finance_mode"] or t["owner_role"]) if not editable and t["own"]
            and t.get("position") not in ("dispatcher", "forwarder") else None,
    })


@notebook_router.get("")
def list_trips(who=Depends(scope)):
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN")
        trips = _trips(c, who, entries=True)
        for t in trips.values():
            t["title"] = t["title"] or t["vehicle_plate"] or t["trip_on"]
            for field in ("position", "owner_id", "owner_role", "finance_mode", "restricted", "driver_id"):
                t.pop(field, None)
        fleet = fleet_state(c, who)
        drivers = next((p["drivers"] for p in fleet["positions"] if p["position"] == "owner"), [])
        return {"trips": list(trips.values()), "fleet": fleet, "drivers": drivers}


@notebook_router.post("")
def create_trip(body: TripOrVehicle, who=Depends(scope)):
    from api import expense_workspace as ws

    if not body.title.strip():
        raise HTTPException(422, "invalid_title")
    ws._date(body.trip_on)
    payload = body.model_dump_json(exclude={"fleet_id"} if "fleet_id" not in body.model_fields_set else set())
    fingerprint = hashlib.sha256(payload.encode()).hexdigest()
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        fleet = fleet_state(c, who)
        # Участие в чужом парке само по себе не передаёт ему личную книгу.
        fleet_id = body.fleet_id
        if "fleet_id" not in body.model_fields_set and fleet["owner"]:
            fleet_id = who[0]
        selected = next((m for m in fleet["positions"] if m["id"] == fleet_id and "drivers" in m), None)
        if fleet_id and not selected:
            raise HTTPException(403, "fleet_access_denied")
        if body.driver_id and (not selected or body.driver_id not in {x["id"] for x in selected["drivers"]}):
            raise HTTPException(403, "driver_unavailable")
        # Владелец финансовой строки — парк. После отзыва диспетчер не сможет
        # обойти проверку членства через прежние личные методы Finance V2.
        owner = fleet_id or who[0]
        delegated = owner != who[0]
        key = ("manager_" + hashlib.sha256(repr((who, body.client_id)).encode()).hexdigest()
               if delegated else body.client_id)
        previous = c.execute("""SELECT id,fingerprint FROM expense_private_trips
            WHERE owner_id=? AND owner_role=? AND finance_mode=? AND client_id=?""",
            (owner, who[1], who[1], key)).fetchone()
        if previous:
            if previous["fingerprint"] != fingerprint:
                raise HTTPException(409, "expense_retry_conflict")
            return {"id": previous["id"]}
        ident = "finance-" + new_id()
        c.execute("""INSERT INTO expense_private_trips
            (id,owner_id,owner_role,finance_mode,client_id,fingerprint,from_city,to_city,trip_on,vehicle_plate,currency)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)""", (ident, owner, who[1], who[1], key, fingerprint,
            body.from_city.strip(), body.to_city.strip(), body.trip_on, body.title.strip(), body.currency))
        # Членство, выданное позднее, не должно раскрывать прежние личные книги.
        c.execute("""INSERT INTO expense_notebooks(trip_id,fleet_id,title,vehicle_type,waybill,driver_id)
            VALUES(?,?,?,?,?,?)""", (ident, fleet_id, body.title.strip(), body.vehicle_type,
                                    body.waybill.strip(), body.driver_id or who[0]))
        if delegated:
            c.execute("INSERT INTO expense_notebook_managers VALUES(?,?)", (ident, who[0]))
        return {"id": ident}


@notebook_router.put("/{trip_id}/archive")
def archive(trip_id: str, archived: bool, who=Depends(scope)):
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        t = _trip(c, who, trip_id)
        if not t["own"] or not t["vehicle_type"]:
            raise HTTPException(403, "archive_denied")
        c.execute("UPDATE expense_notebooks SET archived=? WHERE trip_id=?", (archived, trip_id))
        return {"id": trip_id}


def _entry(t, ident, write=False):
    if not any(e["id"] == ident and (not write or e["editable"]) for e in t["entries"]):
        raise HTTPException(404, "expense_not_found")


@notebook_router.get("/{trip_id}/entries/{ident}/receipt")
def receipt(trip_id: str, ident: str, who=Depends(scope)):
    from api import expense_workspace as ws

    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN")
        t = _trip(c, who, trip_id, entries=True)
        _entry(t, ident)
        return ws._receipt(ident, (t["owner_id"], t["owner_role"]), c)


@notebook_router.delete("/{trip_id}/entries/{ident}")
def remove(trip_id: str, ident: str, version: int, who=Depends(scope)):
    from api import expense_workspace as ws

    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        t = _trip(c, who, trip_id, True, entries=True)
        _entry(t, ident, True)
        return ws._remove(ident, version, (t["owner_id"], t["owner_role"]), c)


@notebook_router.post("/{trip_id}/entries")
def create_entry(trip_id: str, body: ExpenseEntry, who=Depends(scope)):
    return _save(trip_id, body, who)


@notebook_router.put("/{trip_id}/entries/{ident}")
def edit_entry(trip_id: str, ident: str, body: ExpenseEntry, who=Depends(scope)):
    return _save(trip_id, body, who, ident)


def _save(trip_id, body, who, ident=None):
    from api import expense_workspace as ws

    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        if body.vehicle_id and trip_id.startswith(("trip:", "cargo:", "deal:")):
            trip_id = _vehicle_key(trip_id, body.vehicle_id)
        t = _trip(c, who, trip_id, True, entries=bool(ident))
        if (body.vehicle_id is not None and body.vehicle_id != t.get("vehicle_id")) or (
            "vehicle_id" in body.model_fields_set and body.vehicle_id is None and t.get("vehicle_id") is not None
        ):
            raise HTTPException(409, "expense_vehicle_mismatch")
        owner = (t["owner_id"], t["owner_role"])
        request = "book_" + hashlib.sha256(repr((*who, body.client_id)).encode()).hexdigest()
        fields = body.model_dump(exclude={"amount_minor", "client_id"})
        mode = t["finance_mode"]
        if trip_id.startswith("vehicle:"):
            fields["vehicle_id"] = t["vehicle_id"]
        if ident:
            _entry(t, ident, True)
            old = ws._one(c, ident, *owner)
            mode = old["finance_mode"] or mode
            fields.update(include_in_cost=bool(old["include_in_cost"]), recharge=bool(old["recharge"]),
                          vehicle_id=old["vehicle_id"])
        expense = ws.Expense(**fields, client_id=request, amount=ws._money(body.amount_minor),
                             kind=t["kind"], context_id=t["context_id"], finance_mode=mode)
        if ident:
            return ws._update(ident, expense, owner, c, preserve_context=True)
        previous = c.execute("""SELECT expense_id,trip_id FROM expense_notebook_authors
            WHERE user_id=? AND role=? AND request_id=?""", (*who, body.client_id)).fetchone()
        if previous and previous["trip_id"] != trip_id:
            raise HTTPException(409, "expense_retry_conflict")
        result = ws._create(expense, owner, c)
        if result.get("deduplicated"):
            if not previous or previous["expense_id"] != result["id"]:
                raise HTTPException(409, "expense_retry_conflict")
        else:
            c.execute("INSERT INTO expense_notebook_authors VALUES(?,?,?,?,?)",
                      (result["id"], trip_id, *who, body.client_id))
        return result


class Export(StrictBody):
    labels: dict[str, str] = Field(max_length=40)
    versions: dict[str, int]


@notebook_router.post("/{trip_id}/report/{kind}")
def export(trip_id: str, kind: Literal["xlsx", "pdf"], body: Export, who=Depends(scope)):
    import base64
    from services.expense_report import render_report

    if (not {"records", "date", "category", "amount", "currency", "receipt", "comment", "total"} <= body.labels.keys()
            or any(len(v) > 80 for v in body.labels.values())):
        raise HTTPException(422, "invalid_labels")
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN")
        t = _trip(c, who, trip_id, entries=True)
        if not t["entries"] or {e["id"]: e["version"] for e in t["entries"]} != body.versions:
            raise HTTPException(409, "expense_changed")
    if t.get("unplaced"):
        t["title"] = body.labels.get("noVehicle") or "—"
    try:
        return {"data": base64.b64encode(render_report(t, body.labels, kind)).decode()}
    except ValueError as error:
        raise HTTPException(422, "report_unavailable") from error
