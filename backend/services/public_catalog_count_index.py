"""Инкрементальный индекс публичного каталога.

Установка схемы выполняется явно оператором. Обычный запуск API её не меняет.
Триггеры отмечают изменившиеся объявления, сделки и владельцев. Фоновый процесс
обрабатывает ограниченные пачки и хранит итог отдельно от пользовательских полей.
"""
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import os
import sqlite3
import sys
import time

import config

RULE_VERSION = 1
BATCH = 50
MAX_SECONDS = 90
KINDS = {
    "cargo": ("cargos", "owner_id", "taken_by", "cargo_desc", "cargo_type"),
    "trip": ("trips", "driver_id", "booked_by", "driver_name", "truck_type"),
}


def _environment():
    return "production" if config.IS_PRODUCTION else "nonproduction"


def _tables(conn):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _period_tables(tables):
    return {"owned_publication_policy", "owned_publication_periods"} <= tables


def _trigger(conn, name, event, table, statements, condition=""):
    when = f" WHEN {condition}" if condition else ""
    conn.execute(f"CREATE TRIGGER IF NOT EXISTS {name} AFTER {event} ON {table}{when} BEGIN {statements} END")


def _dirty(kind, value):
    return (f"INSERT OR IGNORE INTO public_catalog_count_dirty(kind,listing_id) "
            f"SELECT '{kind}', {value} WHERE {value} IS NOT NULL; ")


def _dirty_pair(kind_column, id_column):
    return (f"INSERT OR IGNORE INTO public_catalog_count_dirty(kind,listing_id) "
            f"SELECT {kind_column}, {id_column} WHERE {kind_column} IN ('cargo','trip') "
            f"AND {id_column} IS NOT NULL; ")


def _owner(value):
    # UPDATE сохраняет сброс курсора даже внутри внешнего INSERT OR IGNORE.
    return (f"UPDATE public_catalog_count_owners SET cargo_after=NULL,trip_after=NULL,"
            f"cargo_done=0,trip_done=0 WHERE owner_id={value}; "
            f"INSERT OR IGNORE INTO public_catalog_count_owners(owner_id) "
            f"SELECT {value} WHERE {value} IS NOT NULL AND {value} != ''; ")


def _expected_triggers(periods):
    names = {f"pc_count_{kind}_{event}" for kind in KINDS for event in ("insert", "update", "delete")}
    names.update(f"pc_count_{kind}_{event}" for kind in ("deal", "owner")
                 for event in ("insert", "update", "delete"))
    if periods:
        names.update(f"pc_count_{kind}_{event}" for kind in ("period", "policy")
                     for event in ("insert", "update", "delete"))
    return names


def _installed_triggers(conn):
    return {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'pc_count_%'")}

def initialize(conn):
    """Создать служебные таблицы и триггеры. Вызывающий управляет транзакцией."""
    tables = _tables(conn)
    required = {"cargos", "trips", "deals", "drivers_registration"}
    if not required <= tables:
        raise RuntimeError("public_catalog_source_schema_missing")
    for kind, (table, owner, occupied, description, category) in KINDS.items():
        columns = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        if not {"id", owner, occupied, description, category, "from_city", "to_city",
                "status", "published_at", "created_at"} <= columns:
            raise RuntimeError("public_catalog_source_columns_missing:" + table)
    periods = _period_tables(tables)
    if ("owned_publication_policy" in tables) != ("owned_publication_periods" in tables):
        raise RuntimeError("public_catalog_period_schema_incomplete")
    for sql in (
        """CREATE TABLE IF NOT EXISTS public_catalog_count_state(
            id INTEGER PRIMARY KEY CHECK(id=1), rules INTEGER NOT NULL, environment TEXT NOT NULL,
            periods INTEGER NOT NULL, cargo_after TEXT, trip_after TEXT,
            cargo_done INTEGER NOT NULL DEFAULT 0, trip_done INTEGER NOT NULL DEFAULT 0)""",
        """CREATE TABLE IF NOT EXISTS public_catalog_count_entries(
            kind TEXT NOT NULL, listing_id TEXT NOT NULL, recheck_at TEXT,
            PRIMARY KEY(kind,listing_id)) WITHOUT ROWID""",
        """CREATE INDEX IF NOT EXISTS idx_public_catalog_count_due
            ON public_catalog_count_entries(recheck_at) WHERE recheck_at IS NOT NULL""",
        """CREATE TABLE IF NOT EXISTS public_catalog_count_totals(
            kind TEXT PRIMARY KEY, value INTEGER NOT NULL CHECK(value>=0)) WITHOUT ROWID""",
        """CREATE TABLE IF NOT EXISTS public_catalog_count_dirty(
            kind TEXT NOT NULL, listing_id TEXT NOT NULL,
            PRIMARY KEY(kind,listing_id)) WITHOUT ROWID""",
        """CREATE TABLE IF NOT EXISTS public_catalog_count_owners(
            owner_id TEXT PRIMARY KEY, cargo_after TEXT, trip_after TEXT,
            cargo_done INTEGER NOT NULL DEFAULT 0, trip_done INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID""",
        "CREATE INDEX IF NOT EXISTS idx_public_catalog_cargo_owner ON cargos(owner_id,id)",
        "CREATE INDEX IF NOT EXISTS idx_public_catalog_trip_owner ON trips(driver_id,id)",
        "CREATE INDEX IF NOT EXISTS idx_public_catalog_deal_trip ON deals(trip_id)",
    ):
        conn.execute(sql)
    env = _environment()
    state = conn.execute("SELECT rules,environment,periods FROM public_catalog_count_state WHERE id=1").fetchone()
    if (not state or tuple(state) != (RULE_VERSION, env, int(periods))
            or not _expected_triggers(periods) <= _installed_triggers(conn)):
        # Перестроение выполняется только явной миграцией.
        for name in sorted(_expected_triggers(True)):
            conn.execute(f"DROP TRIGGER IF EXISTS {name}")
        for table in ("public_catalog_count_entries", "public_catalog_count_dirty",
                      "public_catalog_count_owners", "public_catalog_count_totals",
                      "public_catalog_count_state"):
            conn.execute(f"DELETE FROM {table}")
        conn.execute("INSERT INTO public_catalog_count_state(id,rules,environment,periods) VALUES(1,?,?,?)",
                     (RULE_VERSION, env, int(periods)))
        conn.executemany("INSERT INTO public_catalog_count_totals(kind,value) VALUES(?,0)",
                         [(kind,) for kind in KINDS])
    for kind, (table, owner, occupied, description, category) in KINDS.items():
        fields = f"id,{owner},{occupied},{description},{category},from_city,to_city,status,published_at,created_at"
        _trigger(conn, f"pc_count_{kind}_insert", "INSERT", table, _dirty(kind, "NEW.id"))
        _trigger(conn, f"pc_count_{kind}_delete", "DELETE", table, _dirty(kind, "OLD.id"))
        _trigger(conn, f"pc_count_{kind}_update", f"UPDATE OF {fields}", table,
                 _dirty(kind, "OLD.id") + _dirty(kind, "NEW.id"))
    def deal_fields(prefix):
        return (_dirty("cargo", prefix + ".cargo_id") +
                _dirty("trip", prefix + ".trip_id"))
    _trigger(conn, "pc_count_deal_insert", "INSERT", "deals", deal_fields("NEW"))
    _trigger(conn, "pc_count_deal_delete", "DELETE", "deals", deal_fields("OLD"))
    _trigger(conn, "pc_count_deal_update", "UPDATE OF cargo_id,trip_id,status", "deals",
             deal_fields("OLD") + deal_fields("NEW"))
    _trigger(conn, "pc_count_owner_insert", "INSERT", "drivers_registration", _owner("NEW.id"))
    _trigger(conn, "pc_count_owner_delete", "DELETE", "drivers_registration", _owner("OLD.id"))
    _trigger(conn, "pc_count_owner_update", "UPDATE OF id,role,status", "drivers_registration",
             _owner("OLD.id") + _owner("NEW.id"),
             "OLD.id IS NOT NEW.id OR OLD.role IS NOT NEW.role OR OLD.status IS NOT NEW.status")
    if periods:
        for event, prefix in (("INSERT", "NEW"), ("DELETE", "OLD")):
            _trigger(conn, "pc_count_period_" + event.lower(), event, "owned_publication_periods",
                     _dirty_pair(prefix + ".kind", prefix + ".listing_id"))
        _trigger(conn, "pc_count_period_update", "UPDATE", "owned_publication_periods",
                 _dirty_pair("OLD.kind", "OLD.listing_id") + _dirty_pair("NEW.kind", "NEW.listing_id"))
        reset = ("UPDATE public_catalog_count_state SET cargo_after=NULL,trip_after=NULL,"
                 "cargo_done=0,trip_done=0 WHERE id=1; ")
        for event in ("INSERT", "UPDATE", "DELETE"):
            _trigger(conn, "pc_count_policy_" + event.lower(), event, "owned_publication_policy", reset)


def _state(conn):
    tables = _tables(conn)
    if "public_catalog_count_state" not in tables:
        raise RuntimeError("public_catalog_count_index_not_initialized")
    row = conn.execute("SELECT * FROM public_catalog_count_state WHERE id=1").fetchone()
    indexes = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index' "
        "AND name IN ('idx_public_catalog_cargo_owner','idx_public_catalog_trip_owner',"
        "'idx_public_catalog_deal_trip','idx_public_catalog_count_due')")}
    if (len(indexes) != 4 or not row or row["rules"] != RULE_VERSION or row["environment"] != _environment()
            or bool(row["periods"]) != _period_tables(tables)
            or not _expected_triggers(bool(row["periods"])) <= _installed_triggers(conn)):
        raise RuntimeError("public_catalog_count_index_migration_required")
    return row


def _stamp(value):
    return value.isoformat(timespec="microseconds") + "Z"


def _seed(conn, state, kind):
    if state[kind + "_done"]:
        return
    table = KINDS[kind][0]
    after = state[kind + "_after"]
    where, args = ("WHERE id > ?", (after, BATCH)) if after is not None else ("WHERE id IS NOT NULL", (BATCH,))
    rows = conn.execute(f"SELECT id FROM {table} {where} ORDER BY id LIMIT ?", args).fetchall()
    conn.executemany("INSERT OR IGNORE INTO public_catalog_count_dirty VALUES(?,?)",
                     [(kind, r[0]) for r in rows])
    conn.execute(f"UPDATE public_catalog_count_state SET {kind}_after=?,{kind}_done=? WHERE id=1",
                 (rows[-1][0] if rows else after, int(len(rows) < BATCH)))


def _expand_owner(conn):
    row = conn.execute("SELECT * FROM public_catalog_count_owners ORDER BY owner_id LIMIT 1").fetchone()
    if not row:
        return False
    for kind, (table, owner, *_rest) in KINDS.items():
        if row[kind + "_done"]:
            continue
        after = row[kind + "_after"]
        tail = " AND id>?" if after is not None else ""
        args = (row["owner_id"], after, BATCH) if after is not None else (row["owner_id"], BATCH)
        ids = conn.execute(f"SELECT id FROM {table} WHERE {owner}=?{tail} ORDER BY id LIMIT ?", args).fetchall()
        conn.executemany("INSERT OR IGNORE INTO public_catalog_count_dirty VALUES(?,?)",
                         [(kind, r[0]) for r in ids if r[0] is not None])
        conn.execute(f"UPDATE public_catalog_count_owners SET {kind}_after=?,{kind}_done=? WHERE owner_id=?",
                     (ids[-1][0] if ids else after, int(len(ids) < BATCH), row["owner_id"]))
    conn.execute("DELETE FROM public_catalog_count_owners WHERE owner_id=? AND cargo_done=1 AND trip_done=1",
                 (row["owner_id"],))
    return True


def _evaluate(conn, kind, ids, periods_enabled, now):
    from services.public_catalog_visibility import public_availability, public_cargo_ok, public_trip_ok
    from services import owned_publication_periods as periods
    from services.bid_expiry import auto_renewing_listing, listing_deadline

    table, owner, occupied, description, category = KINDS[kind]
    conditions, params = public_availability(kind)
    if periods_enabled and periods.is_enabled(conn):
        conditions.append(periods.public_listing_deadline_clause(kind).removeprefix(" AND "))
        period_join = (f" LEFT JOIN owned_publication_periods p ON p.kind='{kind}' "
                       f"AND p.listing_id={table}.id ")
        period_column = "p.expires_at AS period_expires"
    else:
        period_join, period_column = "", "NULL AS period_expires"
    marks = ",".join("?" for _ in ids)
    # Поля квалифицированы, чтобы соединение со сроками не меняло смысл запроса.
    fields = ",".join(f"{table}.{col}" for col in
                      ("id", owner, occupied, description, category, "from_city", "to_city",
                       "status", "published_at", "created_at"))
    sql = (f"SELECT {fields},{period_column} FROM {table}{period_join} "
           f"WHERE {table}.id IN ({marks}) AND {table}.status='active' AND " + " AND ".join(conditions))
    rows = conn.execute(sql, [*ids, *params]).fetchall()
    check = public_cargo_ok if kind == "cargo" else public_trip_ok
    visible = {}
    for row in rows:
        item = dict(row)
        if not check(item, today=now, production=config.IS_PRODUCTION):
            continue
        deadlines = []
        if not auto_renewing_listing(item):
            deadline = listing_deadline(item.get("published_at"), item.get("created_at"))
            if deadline and deadline > now:
                deadlines.append(deadline)
        period_deadline = periods._parse(item.get("period_expires"))
        if period_deadline and period_deadline > now:
            deadlines.append(period_deadline)
        visible[item["id"]] = _stamp(min(deadlines)) if deadlines else None
    return visible


def _process_dirty(conn, periods_enabled, now):
    changed = False
    for kind in KINDS:
        rows = conn.execute("SELECT listing_id FROM public_catalog_count_dirty WHERE kind=? "
                            "ORDER BY listing_id LIMIT ?", (kind, BATCH)).fetchall()
        ids = [r[0] for r in rows]
        if not ids:
            continue
        changed = True
        marks = ",".join("?" for _ in ids)
        old = {r[0] for r in conn.execute(
            f"SELECT listing_id FROM public_catalog_count_entries WHERE kind=? AND listing_id IN ({marks})",
            (kind, *ids))}
        visible = _evaluate(conn, kind, ids, periods_enabled, now)
        conn.executemany("DELETE FROM public_catalog_count_entries WHERE kind=? AND listing_id=?",
                         [(kind, i) for i in old - visible.keys()])
        conn.executemany("""INSERT INTO public_catalog_count_entries(kind,listing_id,recheck_at) VALUES(?,?,?)
            ON CONFLICT(kind,listing_id) DO UPDATE SET recheck_at=excluded.recheck_at""",
                         [(kind, i, deadline) for i, deadline in visible.items()])
        delta = len(visible) - len(old)
        if delta:
            conn.execute("UPDATE public_catalog_count_totals SET value=value+? WHERE kind=?", (delta, kind))
        conn.executemany("DELETE FROM public_catalog_count_dirty WHERE kind=? AND listing_id=?",
                         [(kind, i) for i in ids])
    return changed


def refresh_index(*, max_seconds=MAX_SECONDS):
    """Обработать только изменения и наступившие сроки. При отставании итог не выдаётся."""
    path = Path(config.DB_PATH).resolve()
    started = time.monotonic()
    _environment()
    with closing(sqlite3.connect(path, timeout=2, isolation_level=None)) as conn:
        conn.row_factory = sqlite3.Row
        while time.monotonic() - started < max_seconds:
            conn.execute("BEGIN IMMEDIATE")
            try:
                state = _state(conn)
                now = datetime.utcnow()
                conn.execute("""INSERT OR IGNORE INTO public_catalog_count_dirty(kind,listing_id)
                    SELECT kind,listing_id FROM public_catalog_count_entries
                    WHERE recheck_at IS NOT NULL AND recheck_at<=? ORDER BY recheck_at LIMIT ?""",
                             (_stamp(now), BATCH))
                for kind in KINDS:
                    _seed(conn, state, kind)
                _expand_owner(conn)
                _process_dirty(conn, bool(state["periods"]), now)
                state = _state(conn)
                pending = (not state["cargo_done"] or not state["trip_done"]
                           or conn.execute("SELECT 1 FROM public_catalog_count_dirty LIMIT 1").fetchone()
                           or conn.execute("SELECT 1 FROM public_catalog_count_owners LIMIT 1").fetchone()
                           or conn.execute("SELECT 1 FROM public_catalog_count_entries WHERE recheck_at IS NOT NULL "
                                           "AND recheck_at<=? LIMIT 1", (_stamp(now),)).fetchone())
                if not pending:
                    counts = dict(conn.execute("SELECT kind,value FROM public_catalog_count_totals"))
                    if set(counts) != set(KINDS):
                        raise RuntimeError("public_catalog_count_totals_missing")
                    conn.execute("COMMIT")
                    return {"counts": counts, "as_of": now.replace(tzinfo=timezone.utc).isoformat()}
                conn.execute("COMMIT")
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
            # Короткие транзакции дают другим писателям возможность продолжить работу.
            time.sleep(0.005)
    raise RuntimeError("public_catalog_count_index_backlog")


if __name__ == "__main__":
    if sys.argv[1:] != ["--initialize"]:
        raise SystemExit("Использование: python -m services.public_catalog_count_index --initialize")
    # Явная миграция. Перед запуском на рабочей базе нужны резервная копия и допуск владельца.
    with closing(sqlite3.connect(config.DB_PATH, timeout=5)) as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            initialize(db)
            db.commit()
        except BaseException:
            db.rollback()
            raise
    print("Схема индекса публичного каталога подготовлена")
