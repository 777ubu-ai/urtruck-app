"""Marketplace API — грузы, рейсы, ставки. Серверное хранение.

Это ЯДРО приложения. Без этого юзеры не видят друг друга.
"""
import sys
import base64
import hashlib
import json
import re
import time
import math
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import APIRouter, HTTPException, Depends, Query, Header, UploadFile, File
from pydantic import BaseModel, Field, field_validator
from typing import Optional, List, Literal

from database.db import get_conn, new_id
from database import publication_operations
from api.verification_gate import require_level, require_active_level, require_driver_trip_publication, get_user, _extract_driver
from api.push import send_to_user
from services import file_signing as _cargo_file_signing
from services import storage_service as _cargo_storage
from services.geo_normalize import normalize_country, is_international_route
from services import push_gateway
from services import route_country_clarification
from services import push_i18n
from config import IS_PRODUCTION


def _reject_negative_price(value):
    if value is None:
        return value
    if value < 0:
        raise ValueError("price_must_not_be_negative")
    return value


def _sign_cargo_photos(photos):
    """Фото груза хранятся как storage-ключи; отдаём ПОДПИСАННЫЕ ссылки, чтобы
    их видел не только автор (раньше сохранялся локальный blob:/file: uri
    устройства — у другого он пустой). Уже-URL/подписанные оставляем как есть."""
    out = []
    for p in (photos or []):
        if not isinstance(p, str) or not p:
            continue
        owned_url, category = _cargo_storage.own_supabase_object_url(p)
        if owned_url and category != 'cargo_photos':
            continue
        if (p.startswith('supabase://') or _cargo_file_signing.is_local_storage_path(p)) and not _cargo_storage.ref_has_purpose(p, {'cargo_photos'}):
            continue
        if p.startswith(('http://', 'https://', 'data:', 'blob:', 'file:', '/security/storage/', '/storage/')):
            out.append(p)
        else:
            out.append(_cargo_file_signing.sign(p) or p)
    return out

mp_router = APIRouter()


def _driver_verified(driver: dict | None) -> bool:
    """Marketplace trust badge requires the canonical approved state."""
    return bool(driver and driver.get("status") == "approved")


def _maybe_user(authorization: Optional[str]) -> Optional[dict]:
    """Optional auth: return user dict if the caller passed a valid bearer
    token, otherwise None. Never raises. Used by endpoints that have both
    a public/anonymous read path AND an owner-only enriched path — e.g.
    `/market/bids` (D12: owner of cargo must see all bids, including
    QA/agent bidders that the public dirty-filter hides)."""
    if not authorization:
        return None
    try:
        return _extract_driver(authorization)
    except HTTPException:
        return None


def _can_view_non_public_listing(c, *, table: str, listing_id: str, row: dict,
                                 owner_field: str, caller: Optional[dict]) -> bool:
    """Fail closed for direct IDs while preserving owner/deal access.

    Public detail URLs may expose only active, feed-eligible listings. Owners
    and participants of an existing deal may still open their historical
    record, including after unpublish/completion. A stranger never gets a
    confirmation that a private ID exists.
    """
    caller_id = caller.get("id") if caller else None
    # Owners must always be able to reopen their own listing, including an
    # active QA-marked record intentionally excluded from the public feed.
    # Public hygiene is an audience filter, not an ownership access rule.
    if caller_id and caller_id == row.get(owner_field):
        return True

    from services.bid_expiry import owner_is_deleted
    is_public = (str(row.get("status") or "") == "active"
                 and not owner_is_deleted(c, row.get(owner_field))
                 and not row.get("taken_by") and not row.get("booked_by")
                 and not _active_deal_exists(c, **{table[:-1] + "_id": listing_id}))
    if is_public:
        from services import owned_publication_periods as periods
        if periods.is_due(c, kind='cargo' if table == 'cargos' else 'trip', listing_id=listing_id, now=datetime.utcnow()):
            is_public = False
    if is_public:
        feed_visible = _public_cargo_ok(row) if table == "cargos" else _public_trip_ok(row)
        if feed_visible:
            return True
        # Скрытое из ленты объявление остаётся доступным его участникам.

    caller_id = caller.get("id") if caller else None
    if not caller_id:
        return False
    if caller_id == row.get(owner_field):
        return True
    deal = c.execute(
        f"SELECT 1 FROM deals WHERE {table[:-1]}_id = ? "
        "AND (shipper_id = ? OR driver_id = ?) "
        "AND status <> 'cancelled' LIMIT 1",
        (listing_id, caller_id, caller_id),
    ).fetchone()
    if deal:
        return True
    # A bidder must be able to reopen their own archived offer after the
    # listing becomes taken/closed. DealsScreen deliberately keeps rejected
    # bids in Archive; without this participant grant, tapping that row hit
    # the non-public listing guard and rendered a misleading not-found screen.
    # This reveals no extra contact data: get_cargo/get_trip still strip owner
    # phone/contact fields for every non-owner caller. Strangers remain 404.
    bid = c.execute(
        f"SELECT 1 FROM bids WHERE {table[:-1]}_id = ? AND bidder_id = ? LIMIT 1",
        (listing_id, caller_id),
    ).fetchone()
    return bool(bid)
    try:
        return _extract_driver(authorization)
    except HTTPException:
        return None


# ═══ Public-feed hygiene ═══
#
# Tokens we never want surfacing in the public cargos/trips list. Pre-pilot
# data accumulated test artefacts (Тестер, Баке, "трусы", QA, demo, mock).
# Filter is applied AFTER the SQL fetch so the admin endpoints / DB queries
# can still see everything for moderation. Owner ALWAYS sees own listings via
# /market/my regardless of these filters.
DIRTY_TOKENS = (
    "test", "demo", "seed", "mock", "qa", "playwright",
    "тест", "тестер", "автотест",
    # Только явно тестовые слова; реальные имена (серик, boris и т.д.)
    # убраны — они скрывали настоящих пользователей из ленты (P1 bug).
)
# Публичная публикация активного груза или рейса живёт 30 дней с публикации.
PUBLIC_LISTING_DAYS = 30
# QA2 E2E records are intentionally visible on non-production environments
# so the real driver feed can exercise the full cargo -> bid -> deal path.
# Production keeps the existing hygiene rule and hides every QA marker.
QA_RECORD_MARKERS = ("[ar-", "qa2p_", "qa2-e2e-", "qa2 push e2e ")


def _parse_iso_date(s):
    """Try several common shapes ('YYYY-MM-DD', 'DD.MM.YYYY', ISO timestamp).

    Earlier this function sliced the input via `s[:len(fmt.replace('%','')) + 4]`,
    which silently truncated 'YYYY-MM-DD' to 9 chars and dropped the second
    digit of the day. A cargo with pickup '2026-05-25' parsed as date(2026,5,2)
    and was hidden from the public feed as "stale". The fix below feeds each
    format the full string; the trailing regex fallback still handles ISO
    timestamps that carry extra characters past the date.
    """
    if not s:
        return None
    s = str(s).strip()
    if not s:
        return None
    fmts = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d", "%d.%m.%Y")
    for fmt in fmts:
        try:
            return datetime.strptime(s, fmt).date()
        except Exception:
            continue
    # Fallback: extract a YYYY-MM-DD prefix from longer ISO timestamps
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
        except Exception:
            return None
    return None


def _validate_future_date(value, field_name: str):
    """Stage 52 / P1-8: запрещаем создавать грузы/рейсы с датой в прошлом.

    Принимаем те же форматы что _parse_iso_date (ISO, DD.MM.YYYY).
    - None / пустая строка → разрешено (поле опциональное на схеме).
    - невалидный формат → 400.
    - дата строго раньше сегодняшнего дня → 400.

    Возвращаем распарсенную date или None — это не используется вызывающим
    кодом сейчас (поле сохраняется as-is, чтобы старые клиенты могли
    обратно прочитать тот же формат), но пригодится если будем
    нормализовать в ISO позже.
    """
    if value is None or str(value).strip() == "":
        return None
    parsed = _parse_iso_date(value)
    if parsed is None:
        raise HTTPException(status_code=400, detail=f"Неверный формат даты ({field_name})")
    # QA-аудит P1-5: было datetime.now() (локальное время сервера), а БД и
    # остальные проверки в этом файле — UTC. На сервере в UTC при клиенте
    # из UTC+5..+8 валидная «сегодняшняя» дата отбивалась. Сравниваем с
    # UTC-датой минус сутки запаса — покрывает любой клиентский пояс,
    # при этом реально прошедшие даты всё равно отсекаются.
    if parsed < (datetime.utcnow().date() - timedelta(days=1)):
        raise HTTPException(status_code=400, detail=f"{field_name}: дата в прошлом недопустима")
    return parsed


_ALLOWED_POINT_TYPES = ("city", "border", "terminal", "hub")


_COUNTRY_ALIASES = {
    "KAZ": "KZ", "CHN": "CN", "RUS": "RU", "UZB": "UZ", "KGZ": "KG",
    "TJK": "TJ", "BLR": "BY", "TUR": "TR", "IRN": "IR", "AFG": "AF",
    "PAK": "PK", "MNG": "MN", "GEO": "GE", "AZE": "AZ", "ARM": "AM",
    "TKM": "TM", "UKR": "UA",
}

def _norm_route_triple(country, point_type, point_name):
    """Normalise the structured route triple. Country is an ISO-2 code
    (upper-case); type is one of the allowed shapes, otherwise dropped;
    name is trimmed. Any field may be None — we never invent values
    that the picker did not provide. The result is what gets stored
    in `from_country / from_point_type / from_point_name` (or the `to_*`
    counterpart) so old serialisers that don't know about these
    columns simply see NULL.
    """
    c = (country or "").strip().upper() or None
    if c is not None and (len(c) > 4 or not c.isalpha()):
        c = None
    if c is not None and len(c) == 3:
        c = _COUNTRY_ALIASES.get(c, c)
    pt = (point_type or "").strip().lower() or None
    if pt is not None and pt not in _ALLOWED_POINT_TYPES:
        pt = None
    pn = (point_name or "").strip()[:200] or None
    return c, pt, pn


def _deal_country_guard(cur_status: str, new_status: str, from_country: Optional[str], to_country: Optional[str]):
    """Серверная проверка маршрута для перехода из in_progress (приказ
    владельца 03.08.2026, ужесточено аудитом Блок 4 / P0-3): фронту нельзя
    доверять — статус сделки описывает реальную логистику. Домашний рейс
    (страны совпадают) не проходит границу; международный (страны разные) не
    может доставиться, минуя границу; неизвестный/неуказанный маршрут не
    двигается дальше без уточнения. Страны сравниваются через единый канон
    `services.geo_normalize` (ISO-2 + известные RU/EN названия и ISO-3) —
    раньше здесь была грубая эвристика `len<=4 and isalpha()`, пропускавшая
    любой алфавитный мусор ("XX"/"ZZ") как «международный». Действует только
    на in_progress → {at_border, delivered} — cancelled и остальные переходы
    существующей state machine не трогает.
    """
    if cur_status != "in_progress" or new_status not in ("at_border", "delivered"):
        return
    intl, code = is_international_route(from_country, to_country)
    if intl is None:
        detail = {
            "error": code,  # ROUTE_COUNTRY_UNKNOWN | ROUTE_REQUIRES_CLARIFICATION
            "message": "Не удалось определить страну маршрута — уточните маршрут перед продолжением"
                       if code == "ROUTE_COUNTRY_UNKNOWN"
                       else "Укажите страну отправления и назначения перед этим статусом",
        }
        raise HTTPException(status_code=409, detail=detail)
    if not intl and new_status == "at_border":
        raise HTTPException(status_code=409, detail={
            "error": "ROUTE_NOT_INTERNATIONAL",
            "message": "Внутренний рейс не проходит через границу",
        })
    if intl and new_status == "delivered":
        raise HTTPException(status_code=409, detail={
            "error": "ROUTE_REQUIRES_BORDER_STEP",
            "message": "Международный рейс должен пройти этап «На границе»",
        })


def _is_dirty_text(*fields) -> bool:
    """Cheap substring match for moderation tokens. Case-insensitive, RU+EN.

    QA records use either "[ar-<runid>]" or the mobile "QA2P_" prefix.
    On a non-production backend they must remain visible during a run;
    production still treats them as dirty even though they contain "qa".
    """
    blob = " ".join(str(f or "") for f in fields).lower()
    # QA fixtures are visible only on a non-production backend. Production
    # keeps them hidden even when their text contains an allowed QA marker.
    if any(marker in blob for marker in QA_RECORD_MARKERS):
        return bool(IS_PRODUCTION)
    return any(tok in blob for tok in DIRTY_TOKENS)


def _public_cargo_ok(row: dict, today=None) -> bool:
    """Decide whether a row should appear in the *public* cargo feed.

    Hides:
      - dirty tokens in cargo_desc/from_city/to_city/cargo_type
      - архивные/закрытые объявления исключаются SQL-фильтром статуса
    Активный собственный груз продлевается циклами 30 суток. Never deletes;
    inactive/deal listings are already excluded by the public SQL query.
    """
    if _is_dirty_text(row.get("cargo_desc"), row.get("from_city"),
                      row.get("to_city"), row.get("cargo_type")):
        return False

    return _within_publication_window(row, today=today)


def _within_publication_window(row: dict, today=None) -> bool:
    """Активные собственные грузы и рейсы продлеваются автоматически каждые 30 суток UTC."""
    from services.bid_expiry import listing_deadline, _utc_naive, auto_renewing_listing
    if auto_renewing_listing(dict(row)):
        return True
    now = today if today is not None else datetime.utcnow()
    if now is not None and not isinstance(now, datetime):
        now = datetime.combine(now, datetime.min.time())
    deadline = listing_deadline(row.get("published_at"), row.get("created_at"))
    return deadline is None or _utc_naive(now) < deadline


def _public_trip_ok(row: dict, today=None) -> bool:
    """Активный собственный рейс остаётся в выдаче при продлении цикла."""
    if _is_dirty_text(row.get("driver_name"), row.get("from_city"),
                      row.get("to_city"), row.get("truck_type")):
        return False
    return _within_publication_window(row, today=today)


def _public_count_visible(kind, show_demo, now):
    """Тот же фильтр, что у карточек, для агрегата без загрузки выдачи."""
    def visible(description, origin, destination, category, published, created, owner, status):
        row = {"from_city": origin, "to_city": destination, "published_at": published,
               "created_at": created, "status": status}
        if kind == "cargo":
            row.update(cargo_desc=description, cargo_type=category, owner_id=owner)
            check = _public_cargo_ok
        else:
            row.update(driver_name=description, truck_type=category, driver_id=owner)
            check = _public_trip_ok
        return int(_within_publication_window(row, today=now) if show_demo else check(row, today=now))
    return visible


def _init():
    base = Path(__file__).resolve().parent.parent / "database"
    with get_conn() as c:
        c.execute('''CREATE TABLE IF NOT EXISTS cargo_photo_upload_receipts (
            storage_ref TEXT PRIMARY KEY,
            uploader_id TEXT NOT NULL,
            cargo_id TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )''')
    for name in ["marketplace_schema.sql", "deals_schema.sql"]:
        schema = base / name
        if schema.exists():
            with get_conn() as c:
                c.executescript(schema.read_text(encoding="utf-8"))
                c.commit()
    # Предрелизный аудит 28.08.2026 (defense-in-depth): БД-гард «одна сделка
    # на ставку». Приложение и так возвращает 409 на повторный accept (два
    # слоя), но UNIQUE-индекс закрывает гонку на уровне SQLite окончательно.
    # Guarded: если в проде вдруг есть исторические дубли — НЕ создаём индекс
    # и НЕ роняем boot, только логируем (чинить дубли отдельно). Идемпотентно.
    try:
        with get_conn() as c:
            cols = {row["name"] for row in c.execute("PRAGMA table_info(trips)").fetchall()}
            if "vehicle_id" not in cols:
                c.execute("ALTER TABLE trips ADD COLUMN vehicle_id TEXT")
            bid_cols = {row["name"] for row in c.execute("PRAGMA table_info(bids)").fetchall()}
            if "vehicle_id" not in bid_cols:
                c.execute("ALTER TABLE bids ADD COLUMN vehicle_id TEXT")
            deal_cols = {row["name"] for row in c.execute("PRAGMA table_info(deals)").fetchall()}
            for _name in ("vehicle_id", "vehicle_plate_snapshot", "vehicle_country_snapshot",
                          "vehicle_make_snapshot", "vehicle_model_snapshot", "currency_snapshot"):
                if _name not in deal_cols:
                    c.execute(f"ALTER TABLE deals ADD COLUMN {_name} TEXT")
            c.commit()
            dup = c.execute(
                "SELECT bid_id, COUNT(*) n FROM deals WHERE bid_id IS NOT NULL "
                "GROUP BY bid_id HAVING n > 1 LIMIT 1"
            ).fetchone()
            if dup:
                print(f"[startup] deals.bid_id UNIQUE index SKIPPED — "
                      f"есть дубли (bid_id={dup['bid_id']}), чинить отдельно", flush=True)
            else:
                c.execute("CREATE UNIQUE INDEX IF NOT EXISTS "
                          "idx_deals_bid_unique ON deals(bid_id)")
                c.commit()
    except Exception as e:
        print(f"[startup] deals.bid_id UNIQUE index migration skipped: {e}", flush=True)
    # P0 (аудит 2026-09-10): defense-in-depth — «одна АКТИВНАЯ сделка на
    # груз/рейс». Приложенческий guard (conditional UPDATE + rowcount в
    # _finalize_accept_inline и во всех bid-мутирующих эндпоинтах, см. правки
    # той же даты) уже закрывает известный TOCTOU-путь ко второй deals-записи
    # на тот же cargo_id/trip_id, но, в отличие от deals.bid_id (у которого
    # одна ставка физически не может породить два разных deal.id при верном
    # guard), у cargo_id/trip_id НЕТ отдельной естественной уникальности —
    # это ДВЕ разные ставки на один груз, и только бизнес-инвариант
    # «активная сделка одна» делает вторую недопустимой. Partial UNIQUE
    # индекс — не по всем статусам, а только по нетерминальным ('completed'
    # и 'cancelled' исключены: завершённая/отменённая сделка не блокирует
    # повторную продажу того же груза, ровно как остальной код это уже
    # трактует, см. active-deal проверки в unpublish_cargo/unpublish_trip).
    # Тот же fail-closed паттерн: если в истории УЖЕ есть дубли — НЕ создаём
    # индекс и НЕ роняем boot, только логируем (продовые данные не трогаем,
    # чинить отдельно). Идемпотентно — безопасно перезапускать на каждом
    # старте и на уже существующей БД.
    for _col, _idx_name in (("cargo_id", "idx_deals_active_cargo_unique"),
                             ("trip_id", "idx_deals_active_trip_unique")):
        try:
            with get_conn() as c:
                dup = c.execute(
                    f"SELECT {_col}, COUNT(*) n FROM deals "
                    f"WHERE {_col} IS NOT NULL AND status NOT IN ('completed', 'cancelled') "
                    f"GROUP BY {_col} HAVING n > 1 LIMIT 1"
                ).fetchone()
                if dup:
                    print(f"[startup] deals.{_col} active-UNIQUE index SKIPPED — "
                          f"есть дубли активных сделок ({_col}={dup[_col]}), чинить отдельно", flush=True)
                else:
                    c.execute(
                        f"CREATE UNIQUE INDEX IF NOT EXISTS {_idx_name} ON deals({_col}) "
                        f"WHERE {_col} IS NOT NULL AND status NOT IN ('completed', 'cancelled')"
                    )
                    c.commit()
        except Exception as e:
            print(f"[startup] deals.{_col} active-UNIQUE index migration skipped: {e}", flush=True)

    # P1 (2026-09-19): ровно одна активная ставка одного перевозчика на
    # один груз/рейс. Старые версии могли оставить несколько pending/countered
    # строк (например, после повторного запроса при плохой сети). Сохраняем
    # самую новую строку, старые переводим в terminal cancelled, затем
    # закрываем гонку partial UNIQUE-индексом на уровне SQLite.
    for _listing_col, _idx_name in (
        ("cargo_id", "idx_bids_active_cargo_bidder_unique"),
        ("trip_id", "idx_bids_active_trip_bidder_unique"),
    ):
        try:
            with get_conn() as c:
                c.execute(f"""
                    UPDATE bids
                    SET status='cancelled', updated_at=CURRENT_TIMESTAMP
                    WHERE {_listing_col} IS NOT NULL
                      AND status IN ('pending','countered')
                      AND EXISTS (
                        SELECT 1 FROM bids newer
                        WHERE newer.{_listing_col}=bids.{_listing_col}
                          AND newer.bidder_id=bids.bidder_id
                          AND newer.status IN ('pending','countered')
                          AND (
                            COALESCE(NULLIF(newer.updated_at,''), newer.created_at) >
                              COALESCE(NULLIF(bids.updated_at,''), bids.created_at)
                            OR (
                              COALESCE(NULLIF(newer.updated_at,''), newer.created_at) =
                                COALESCE(NULLIF(bids.updated_at,''), bids.created_at)
                              AND newer.id > bids.id
                            )
                          )
                      )
                """)
                c.execute(
                    f"CREATE UNIQUE INDEX IF NOT EXISTS {_idx_name} "
                    f"ON bids({_listing_col}, bidder_id) "
                    f"WHERE {_listing_col} IS NOT NULL "
                    f"AND status IN ('pending','countered')"
                )
                c.commit()
        except Exception as e:
            print(f"[startup] bids.{_listing_col} active-UNIQUE migration skipped: {e}", flush=True)

    # Часть 3 (история цены): таблица price_events. Колонка
    # chat_messages.event_id принадлежит миграции схемы чата, которая
    # выполняется после создания таблицы. Здесь её не мигрируем: при холодном
    # старте main.py импортирует marketplace раньше chat.
    with get_conn() as c:
        c.execute("""
            CREATE TABLE IF NOT EXISTS price_events (
                id TEXT PRIMARY KEY,
                bid_id TEXT NOT NULL,
                actor_id TEXT,
                actor_role TEXT,               -- owner | bidder
                amount INTEGER,
                kind TEXT NOT NULL,            -- proposed|updated|countered|accepted|rejected
                comment TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        c.execute("CREATE INDEX IF NOT EXISTS idx_price_events_bid ON price_events(bid_id, created_at)")
        c.commit()

    # Idempotent migration: ensure newer columns exist on legacy DBs.
    # SQLite doesn't support `ALTER TABLE ADD COLUMN IF NOT EXISTS`, so we
    # check pragma_table_info and only add when missing.
    with get_conn() as c:
        cols = {r["name"] for r in c.execute("PRAGMA table_info(bids)").fetchall()}
        if "updated_at" not in cols:
            c.execute("ALTER TABLE bids ADD COLUMN updated_at TEXT")
            c.execute("UPDATE bids SET updated_at = created_at WHERE updated_at IS NULL")
        for col, ddl in [
            ("counter_amount",  "ALTER TABLE bids ADD COLUMN counter_amount INTEGER"),
            ("counter_message", "ALTER TABLE bids ADD COLUMN counter_message TEXT"),
            ("counter_by",      "ALTER TABLE bids ADD COLUMN counter_by TEXT"),
            ("counter_at",      "ALTER TABLE bids ADD COLUMN counter_at TEXT"),
        ]:
            if col not in cols:
                c.execute(ddl)
        # Currency on trips/cargos: USD by default, never NULL.
        # Stage 8: add structured route columns on top of the legacy
        # from_city/to_city strings so the registry-aware picker can
        # store country / type / name without losing backward
        # compatibility (the old columns stay populated for any client
        # that hasn't been updated yet).
        ROUTE_COLS = [
            ("from_country",     "TEXT"),
            ("from_point_type",  "TEXT"),
            ("from_point_name",  "TEXT"),
            ("to_country",       "TEXT"),
            ("to_point_type",    "TEXT"),
            ("to_point_name",    "TEXT"),
        ]
        for table in ("trips", "cargos"):
            tcols = {r["name"] for r in c.execute(f"PRAGMA table_info({table})").fetchall()}
            if "currency" not in tcols:
                c.execute(f"ALTER TABLE {table} ADD COLUMN currency TEXT DEFAULT 'USD'")
                c.execute(f"UPDATE {table} SET currency = 'USD' WHERE currency IS NULL")
            for col, ddl_type in ROUTE_COLS:
                if col not in tcols:
                    c.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl_type}")
            # PR2 (03.08): published_at — момент публикации, обновляется при
            # republish. Идемпотентно: добавляем колонку и backfill'им только
            # NULL-строки (безопасно перезапускать на каждом старте сервера).
            if "published_at" not in tcols:
                c.execute(f"ALTER TABLE {table} ADD COLUMN published_at TEXT")
            c.execute(f"UPDATE {table} SET published_at = created_at WHERE published_at IS NULL")
            # Для старых записей исходный момент может быть утрачен при продлении.
            # Не выводим его из created_at или текущего published_at догадкой.
            if "original_published_at" not in tcols:
                c.execute(f"ALTER TABLE {table} ADD COLUMN original_published_at TEXT")
            c.execute(f"CREATE INDEX IF NOT EXISTS idx_{table}_original_publication "
                      f"ON {table}(status, original_published_at DESC, id DESC)")
        # 3.8: тип оплаты груза (cash|cashless|any) — важный параметр решения
        # водителя. Колонка на cargos; NULL = не указан.
        ccols = {r["name"] for r in c.execute("PRAGMA table_info(cargos)").fetchall()}
        if "payment_type" not in ccols:
            c.execute("ALTER TABLE cargos ADD COLUMN payment_type TEXT")
        # Задача B: живая гео-позиция машины по сделке (последняя точка).
        c.execute("""
            CREATE TABLE IF NOT EXISTS deal_locations (
                deal_id    TEXT PRIMARY KEY,
                lat        REAL NOT NULL,
                lng        REAL NOT NULL,
                heading    REAL,
                speed      REAL,
                captured_at_ms INTEGER,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        # GPS — это не автоматическая функция сделки. Грузоотправитель
        # запрашивает отслеживание, водитель явно подтверждает его, и только
        # тогда приложение имеет право посылать координаты. Одна строка на
        # сделку сохраняет последнее решение и не оставляет согласие только в
        # клиентском AsyncStorage.
        location_cols = {r["name"] for r in c.execute("PRAGMA table_info(deal_locations)").fetchall()}
        if "captured_at_ms" not in location_cols:
            c.execute("ALTER TABLE deal_locations ADD COLUMN captured_at_ms INTEGER")

        # Журнал подтверждённых измерений: повтор после потерянного HTTP-ответа
        # не создаёт дубль, а старая FIFO-точка сохраняется без отката маркера.
        c.execute("""CREATE TABLE IF NOT EXISTS deal_location_samples (
            deal_id TEXT NOT NULL, sample_id TEXT NOT NULL,
            captured_at_ms INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
            heading REAL, speed REAL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (deal_id, sample_id)
        )""")
        c.execute("CREATE INDEX IF NOT EXISTS idx_location_samples_capture ON deal_location_samples(deal_id,captured_at_ms)")

        c.execute("""
            CREATE TABLE IF NOT EXISTS deal_tracking (
                deal_id      TEXT PRIMARY KEY,
                status       TEXT NOT NULL DEFAULT 'pending',
                requested_by TEXT NOT NULL,
                requested_at TEXT DEFAULT CURRENT_TIMESTAMP,
                responded_at TEXT,
                stopped_at   TEXT,
                locked_at    TEXT,
                completed_at TEXT,
                last_signal_at TEXT,
                capture_mode TEXT NOT NULL DEFAULT 'continuous' CHECK (capture_mode IN ('continuous', 'snapshot')),
                updated_at   TEXT DEFAULT CURRENT_TIMESTAMP,
                CHECK (status IN ('pending', 'active', 'declined', 'stopped'))
            )
        """)
        # Existing production SQLite databases already have deal_tracking.
        # Add the evidence/lock fields without rebuilding or dropping a table.
        tracking_cols = {r["name"] for r in c.execute("PRAGMA table_info(deal_tracking)").fetchall()}
        for col, ddl in [
            ("locked_at", "ALTER TABLE deal_tracking ADD COLUMN locked_at TEXT"),
            ("completed_at", "ALTER TABLE deal_tracking ADD COLUMN completed_at TEXT"),
            ("last_signal_at", "ALTER TABLE deal_tracking ADD COLUMN last_signal_at TEXT"),
            ("capture_mode", "ALTER TABLE deal_tracking ADD COLUMN capture_mode TEXT NOT NULL DEFAULT 'continuous' CHECK (capture_mode IN ('continuous', 'snapshot'))"),
        ]:
            if col not in tracking_cols:
                c.execute(ddl)
        # State changes are append-only evidence. Coordinates remain in the
        # protected last-point table; this audit trail proves consent and lock.
        c.execute("""
            CREATE TABLE IF NOT EXISTS deal_tracking_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                deal_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                actor_id TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        c.execute("CREATE INDEX IF NOT EXISTS idx_deal_tracking_events_deal ON deal_tracking_events(deal_id, created_at)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_deal_tracking_status ON deal_tracking(status, updated_at)")
        publication_operations.init_schema(c)
        c.commit()
    with get_conn() as c:
        route_country_clarification.init_schema(c)
    # One-time migration: picked_up → in_progress (status removed from code).
    with get_conn() as c:
        c.execute("UPDATE deals SET status = 'in_progress' WHERE status = 'picked_up'")
        c.commit()

_init()


# ═══ Models ═══

class CargoIn(BaseModel):
    client_id: Optional[str] = Field(default=None, min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    from_city: str
    to_city: str
    cargo_desc: str  # max 500 chars, strip
    cargo_type: Optional[str] = "tent"
    weight_tons: Optional[float] = 0
    volume_m3: Optional[float] = 0
    price: Optional[int] = 0
    currency: Optional[str] = "USD"
    payment_type: Optional[str] = None   # cash | cashless | any
    pickup_date: Optional[str] = None
    photos: Optional[List[str]] = None
    # Stage 8: structured route fields. The legacy `from_city` /
    # `to_city` strings stay populated for back-compat; the picker
    # additionally forwards the country/type/name triple so we can
    # filter feed by country or by point type later.
    from_country: Optional[str] = None       # ISO-2 code: 'KZ', 'CN', …
    from_point_type: Optional[str] = None    # 'city' | 'border' | 'terminal'
    from_point_name: Optional[str] = None
    to_country: Optional[str] = None
    to_point_type: Optional[str] = None
    to_point_name: Optional[str] = None

    @field_validator("price")
    @classmethod
    def _validate_price(cls, value):
        return _reject_negative_price(value)

    def __init__(self, **data):
        if 'cargo_desc' in data and data['cargo_desc']:
            data['cargo_desc'] = data['cargo_desc'].strip()[:500]
        if 'from_city' in data and data['from_city']:
            data['from_city'] = data['from_city'].strip()
        if 'to_city' in data and data['to_city']:
            data['to_city'] = data['to_city'].strip()
        super().__init__(**data)


class TripIn(BaseModel):
    client_id: Optional[str] = Field(default=None, min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    from_city: str
    to_city: str
    transit: Optional[str] = None
    truck_type: Optional[str] = "tent"
    vehicle_id: Optional[str] = None
    # Stage 7: stop sending fake 20/82 defaults from the publish flow —
    # accept None and let the column default kick in if the user left
    # the field blank.
    capacity_tons: Optional[float] = None
    available_m3: Optional[float] = None
    price: Optional[int] = 0
    currency: Optional[str] = "USD"
    departure: Optional[str] = None
    arrival: Optional[str] = None
    from_country: Optional[str] = None
    from_point_type: Optional[str] = None
    from_point_name: Optional[str] = None
    to_country: Optional[str] = None
    to_point_type: Optional[str] = None
    to_point_name: Optional[str] = None

    @field_validator("price")
    @classmethod
    def _validate_price(cls, value):
        return _reject_negative_price(value)


class TripPatchIn(BaseModel):
    """Partial update of an own active trip — every field is optional;
    null/None means 'do not touch'. Currency defaults stay USD."""
    from_city: Optional[str] = None
    to_city: Optional[str] = None
    transit: Optional[str] = None
    truck_type: Optional[str] = None
    capacity_tons: Optional[float] = None
    available_m3: Optional[float] = None
    price: Optional[int] = None
    currency: Optional[str] = None
    departure: Optional[str] = None
    arrival: Optional[str] = None
    from_country: Optional[str] = None
    from_point_type: Optional[str] = None
    from_point_name: Optional[str] = None
    to_country: Optional[str] = None
    to_point_type: Optional[str] = None
    to_point_name: Optional[str] = None

    @field_validator("price")
    @classmethod
    def _validate_price(cls, value):
        return _reject_negative_price(value)


class BidIn(BaseModel):
    cargo_id: Optional[str] = None
    trip_id: Optional[str] = None
    vehicle_id: Optional[str] = None
    amount: int
    message: Optional[str] = None


class BidUpdateIn(BaseModel):
    amount: Optional[int] = None
    message: Optional[str] = None


class BidCounterIn(BaseModel):
    amount: int
    message: Optional[str] = None


# ═══ Cargos ═══

@mp_router.post("/cargos")
def create_cargo(body: CargoIn, user=Depends(require_active_level(1))):
    # Track B (2026-09-10): a cargo listing is a client/shipper action —
    # server-side role enforcement (see _require_role above), not just a UI
    # affordance. Confirmed gap: a driver-role account could previously
    # publish a client cargo listing directly via the API.
    _require_role(user, ("client",), "разместить груз")
    if not body.from_city or not body.to_city:
        raise HTTPException(status_code=400, detail="Укажите откуда и куда")
    if not body.cargo_desc:
        raise HTTPException(status_code=400, detail="Укажите что везти")
    # Stage 52 / P1-8: дата погрузки не может быть в прошлом.
    # Pilot currency whitelist (Stage 5 / rev. 3): RUB / USD / KZT / CNY.
    # UZS / KGS / EUR / AED removed from publish flows. A typo or removed
    # currency code falls back to USD so the cargos.currency column never
    # ends up NULL/empty. Old rows already in DB with a removed code keep
    # their value (read paths stay permissive).
    currency = (body.currency or "USD").upper()
    if currency not in ("USD", "KZT", "RUB", "CNY"):
        currency = "USD"
    cid = new_id()
    # Stage 8: persist structured route alongside the legacy free-text
    # columns. Country code normalised to upper-case; missing fields
    # stay NULL — `_route_for_row` reads both legacy and structured
    # fields when serialising the row back to clients.
    fc, fpt, fpn = _norm_route_triple(body.from_country, body.from_point_type, body.from_point_name)
    tc, tpt, tpn = _norm_route_triple(body.to_country, body.to_point_type, body.to_point_name)
    with get_conn() as c:
        previous = publication_operations.replay(c, user['id'], 'cargo', body)
        if previous is not None:
            return previous
        own_refs = set()
        for ref in body.photos or []:
            if not isinstance(ref, str):
                raise HTTPException(status_code=400, detail='Некорректная ссылка на фото')
            if _cargo_storage.own_supabase_object_url(ref)[0]:
                raise HTTPException(status_code=403, detail='Фото требуется загрузить повторно')
            if (ref.startswith('supabase://') or _cargo_file_signing.is_local_storage_path(ref)
                    or _cargo_storage.ref_has_purpose(ref, {'cargo_photos'})):
                if not _cargo_storage.ref_has_purpose(ref, {'cargo_photos'}):
                    raise HTTPException(status_code=400, detail='Некорректная ссылка на фото')
                receipt = c.execute('SELECT uploader_id,cargo_id FROM cargo_photo_upload_receipts WHERE storage_ref=?', (ref,)).fetchone()
                if not receipt or receipt['uploader_id'] != user['id'] or receipt['cargo_id'] is not None:
                    raise HTTPException(status_code=403, detail='Фото требуется загрузить повторно')
                own_refs.add(ref)
        _validate_future_date(body.pickup_date, "pickup_date")
        pay = body.payment_type if body.payment_type in ("cash", "cashless", "any") else None
        c.execute("""
            INSERT INTO cargos (id, owner_id, owner_phone, owner_name,
              from_city, to_city, cargo_desc, cargo_type,
              weight_tons, volume_m3, price, currency, payment_type, pickup_date, photos,
              from_country, from_point_type, from_point_name,
              to_country, to_point_type, to_point_name, published_at, original_published_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
        """, (cid, user["id"], user.get("phone"), user.get("full_name"),
              body.from_city, body.to_city, body.cargo_desc, body.cargo_type,
              body.weight_tons, body.volume_m3, body.price, currency, pay,
              body.pickup_date,
              json.dumps(body.photos or [], ensure_ascii=False),
              fc, fpt, fpn, tc, tpt, tpn))
        for ref in own_refs:
            claimed = c.execute('UPDATE cargo_photo_upload_receipts SET cargo_id=? WHERE storage_ref=? AND uploader_id=? AND cargo_id IS NULL', (cid, ref, user['id']))
            if claimed.rowcount != 1:
                raise HTTPException(status_code=403, detail='Фото требуется загрузить повторно')
        publication_operations.record(c, user['id'], 'cargo', body, {'id': cid, 'ok': True})

    # Push подписчикам маршрута
    try:
        from api.saved_searches import notify_matching_users
        notify_matching_users(body.from_city, body.to_city, body.cargo_desc, cargo_id=cid)
    except Exception:
        pass

    return {"id": cid, "ok": True}


@mp_router.get("/cargos")
def list_cargos(
    status: str = "active",
    from_city: str = "",
    to_city: str = "",
    cargo_type: str = "",
    # Stage 8: optional structured filters. Direction filter on the
    # client stays simple; these run alongside it for callers that
    # know about the registry shape (admin tools, advanced UI).
    from_country: str = "",
    to_country: str = "",
    from_point_type: str = "",
    to_point_type: str = "",
    show_demo: bool = False,
    limit: int = 50,
    offset: int = 0,
    cursor: Optional[str] = None,
    date_from: str = "",
    date_to: str = "",
    min_price: Optional[float] = None,
    max_price: Optional[float] = None,
    currency: str = "",
    sort_by: str = "newest",
    saved_only: bool = False,
    include_count: bool = True,
    authorization: Optional[str] = Header(None),
):
    """Публичный список грузов. Demo-контент скрыт по умолчанию."""
    _require_public_listing_status(status)
    # Cap пагинации: без верхней границы limit=10**9 заставляет SQLite
    # материализовать всю таблицу (DoS-вектор аудита C1.4).
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    where = ["status = ?"]
    params = [status]
    if from_city:
        where.append("from_city LIKE ?")
        params.append(f"%{from_city}%")
    if to_city:
        where.append("to_city LIKE ?")
        params.append(f"%{to_city}%")
    if cargo_type:
        where.append("cargo_type = ?")
        params.append(cargo_type)
    if from_country:
        where.append("UPPER(from_country) = ?")
        params.append(from_country.upper())
    if to_country:
        where.append("UPPER(to_country) = ?")
        params.append(to_country.upper())
    if from_point_type:
        where.append("from_point_type = ?")
        params.append(from_point_type.lower())
    if to_point_type:
        where.append("to_point_type = ?")
        params.append(to_point_type.lower())

    search_where, search_params, order_sql = _public_search_filters(
        table="cargos", date_column="pickup_date", item_type="cargo",
        date_from=date_from, date_to=date_to, min_price=min_price,
        max_price=max_price, currency=currency, sort_by=sort_by,
        saved_only=saved_only, authorization=authorization,
    )
    where.extend(search_where)
    params.extend(search_params)

    where.append("NOT EXISTS (SELECT 1 FROM drivers_registration deleted_owner WHERE "
                 "deleted_owner.id=cargos.owner_id AND "
                 "(lower(deleted_owner.status)='deleted' OR lower(deleted_owner.role)='deleted'))")
    # Проверяем занятость до LIMIT: legacy active не делает груз свободным.
    where.append("COALESCE(taken_by, '') = ''")
    deal_placeholders = ",".join("?" for _ in _ACTIVE_DEAL_STATUSES)
    where.append(f"NOT EXISTS (SELECT 1 FROM deals occupied_deal WHERE "
                 f"occupied_deal.cargo_id=cargos.id AND occupied_deal.status IN ({deal_placeholders}))")
    params.extend(_ACTIVE_DEAL_STATUSES)
    where_sql = " AND ".join(where)
    with get_conn() as c:
        from services import owned_publication_periods as periods
        if periods.is_enabled(c):
            where_sql += periods.public_listing_deadline_clause('cargo')
        now = datetime.utcnow()
        c.create_function("public_listing_visible", 8, _public_count_visible("cargo", show_demo, now))
        total = None
        if include_count:
            total = c.execute(f"SELECT COUNT(*) FROM cargos WHERE {where_sql} AND "
                              "public_listing_visible(cargo_desc,from_city,to_city,cargo_type,published_at,created_at,owner_id,status)", params).fetchone()[0]
        page_where, page_params, snapshot, fingerprint = _public_cursor_filter(
            c, 'cargos', where_sql, params, sort_by, cursor, show_demo)
        rows = c.execute(f"""
            SELECT id, owner_id, from_city, to_city, cargo_desc, cargo_type,
                   weight_tons, volume_m3, price, currency, payment_type, pickup_date, photos,
                   bids_count, status, created_at, published_at, original_published_at,
                   from_country, from_point_type, from_point_name,
                   to_country, to_point_type, to_point_name
            FROM cargos WHERE {page_where}
            ORDER BY {order_sql} LIMIT ? OFFSET ?
        """, (*page_params, limit + 1, 0 if cursor is not None else offset)).fetchall()
        next_cursor = _public_next_cursor(rows, limit, snapshot, fingerprint)

    # Следующая страница определяется ДО hygiene/expiry-фильтров.
    # Иначе неполная/пустая видимая страница скрывает оставшиеся записи.
    next_offset = offset + limit if len(rows) > limit else None
    rows = rows[:limit]

    result = []
    today = now
    for r in rows:
        d = dict(r)
        try:
            d["photos"] = _sign_cargo_photos(json.loads(d.get("photos") or "[]"))
        except Exception:
            # QA-аудит P2-6: раньше битый JSON в photos молча превращался в
            # [] — фото груза «исчезали» без следа. Логируем, чтобы порча
            # данных была видна в логах (поведение для клиента не меняем).
            print(f"[market] bad photos JSON for cargo {d.get('id')}: {d.get('photos')!r}", flush=True)
            d["photos"] = []
        # НЕ отдаём owner_phone — контакт закрыт гейтом
        d.pop("owner_phone", None)
        # Public-feed hygiene (skipped only when caller explicitly asks for it,
        # e.g. an admin tool passing show_demo=true)
        if not _within_publication_window(d, today=today):
            continue
        if not show_demo and not _public_cargo_ok(d, today=today):
            continue
        result.append(d)
    # Общий итог использует те же правила видимости, что и страницы.
    return {
        "cargos": result, "total": total, "next_offset": next_offset, "next_cursor": next_cursor,
        "cursor_contract": 1,
        "page_count": len(result), "has_more": next_offset is not None,
        "search_contract": 1,
    }


@mp_router.post("/cargos/photo")
async def upload_cargo_photo(file: UploadFile = File(...), user=Depends(require_active_level(1))):
    """Фото груза → storage, возвращаем КЛЮЧ (как у /chat/photo). Ключ кладётся
    в cargos.photos; на выдаче подписывается (_sign_cargo_photos). Раньше фронт
    сохранял локальный uri устройства — у других он не открывался."""
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Пустой файл")
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Файл слишком большой")
    key = _cargo_storage.save_image(data, "cargo_photos")
    with get_conn() as c:
        c.execute('INSERT INTO cargo_photo_upload_receipts(storage_ref,uploader_id) VALUES (?,?)', (key, user['id']))
    return {"photo_key": key}


@mp_router.get("/cargos/{cargo_id}")
def get_cargo(cargo_id: str, authorization: Optional[str] = Header(None), bid_id: Optional[str] = None):
    with get_conn() as c:
        row = c.execute("SELECT * FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Груз не найден")
    d = dict(row)
    caller = _maybe_user(authorization)
    with get_conn() as c:
        if not _can_view_non_public_listing(c, table="cargos", listing_id=cargo_id,
                                            row=d, owner_field="owner_id", caller=caller):
            raise HTTPException(status_code=404, detail="Груз не найден")
    try:
        d["photos"] = _sign_cargo_photos(json.loads(d.get("photos") or "[]"))
    except Exception:
        d["photos"] = []
    # Security (B2): контакт закрыт гейтом. owner_phone отдаём ТОЛЬКО владельцу
    # листинга. Раньше detail-эндпоинт делал SELECT * и возвращал телефон всем —
    # аноним перебором id мог собрать базу телефонов грузовладельцев. Список
    # /cargos телефон уже вырезал (:462), теперь и карточка тоже.
    if not (caller and caller.get("id") == d.get("owner_id")):
        d.pop("owner_phone", None)
    # Блок 5 аудита (P1-2): пользователь реально открыл карточку груза —
    # гасим уведомления, которые вели именно сюда (новая ставка/принято/
    # отклонено и т.п.), не трогая чужие.
    if caller and caller.get("id"):
        try:
            from api.notifications import mark_notifications_read_by_urls
            mark_notifications_read_by_urls(caller["id"], [f"/cargos/{cargo_id}"], bid_id=bid_id)
        except Exception:
            pass
    # Инфо о грузоотправителе (доверие: водитель видит, кому ставит ставку) —
    # имя, статус верификации, рейтинг, число отзывов. Без телефона.
    try:
        from database import reviews_dal
        owner_id = d.get("owner_id")
        if owner_id:
            with get_conn() as c2:
                orow = c2.execute(
                    "SELECT full_name, phone, status FROM drivers_registration WHERE id = ?",
                    (owner_id,),
                ).fetchone()
            if orow:
                # 27.07: не показываем «Аноним». Цепочка: имя → хвост телефона
                # (+XXXX) → «Пользователь UrTruck». Пустое full_name бывает у
                # клиентов, вошедших по OTP без ввода имени.
                _nm = (orow["full_name"] or "").strip()
                if not _nm:
                    _ph = "".join(ch for ch in (orow["phone"] or "") if ch.isdigit())
                    _nm = f"+{_ph[-4:]}" if len(_ph) >= 4 else "Пользователь UrTruck"
                d["owner_name"] = _nm
                d["owner_verified"] = _driver_verified(dict(orow))
            summary = reviews_dal.get_rating_summary(owner_id)
            d["owner_rating"] = summary.get("average", 0) or 0
            d["owner_reviews_count"] = summary.get("count", 0) or 0
    except Exception:
        pass
    return d


# Track B (2026-09-10): confirmed gap (Block 2 audit) -- list_cargos()/
# list_trips() took `status` as a free-form, UNAUTHENTICATED query param
# with no whitelist. Anyone could request status=unpublished/cancelled/
# taken/completed/expired and enumerate every user's non-active listings
# (price, description, route, owner_id) -- the official app client only
# ever requests status=active (own listings by any status are served
# separately, through the authenticated /market/my endpoint). Shared by
# both list_cargos and list_trips so the same public-vs-private boundary
# can't drift between the two symmetric endpoints.
_PUBLIC_LISTING_STATUSES = frozenset({"active"})


def _require_public_listing_status(status: str) -> None:
    if status not in _PUBLIC_LISTING_STATUSES:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "STATUS_NOT_PUBLIC",
                "message": "Публичный список доступен только для активных объявлений",
                "allowed": sorted(_PUBLIC_LISTING_STATUSES),
            },
        )


_PUBLIC_SORTS = frozenset({"newest", "price_asc", "price_desc"})
_PUBLIC_CURRENCIES = frozenset({"USD", "KZT", "RUB", "CNY"})


def _public_search_filters(
    *, table: str, date_column: str, item_type: str, date_from: str,
    date_to: str, min_price: Optional[float], max_price: Optional[float],
    currency: str, sort_by: str, saved_only: bool, authorization: Optional[str],
):
    """Build bound SQL predicates for filters that must precede page slicing.

    `table`, `date_column`, and `item_type` are selected only by the two
    public-list handlers; all user values remain SQL parameters. Price order
    has no authoritative FX source in this API, so a price query is scoped to
    one explicitly selected currency rather than comparing unlike amounts.
    """
    if sort_by not in _PUBLIC_SORTS:
        raise HTTPException(status_code=422, detail="sort_by must be newest, price_asc, or price_desc")
    where = []
    params = []

    def normalized_date(value: str, label: str):
        if not value:
            return None
        parsed = _parse_iso_date(value)
        if parsed is None:
            raise HTTPException(status_code=422, detail=f"{label} must be an ISO date or DD.MM.YYYY")
        return parsed.isoformat()

    start = normalized_date(date_from, "date_from")
    end = normalized_date(date_to, "date_to")
    if start and end and start > end:
        raise HTTPException(status_code=422, detail="date_from must not be after date_to")

    if min_price is not None and (not math.isfinite(min_price) or min_price < 0):
        raise HTTPException(status_code=422, detail="min_price must be non-negative")
    if max_price is not None and (not math.isfinite(max_price) or max_price < 0):
        raise HTTPException(status_code=422, detail="max_price must be non-negative")
    if min_price is not None and max_price is not None and min_price > max_price:
        raise HTTPException(status_code=422, detail="min_price must not exceed max_price")

    currency_code = (currency or "").strip().upper()
    price_query = sort_by != "newest" or min_price is not None or max_price is not None
    if price_query:
        if currency_code not in _PUBLIC_CURRENCIES:
            raise HTTPException(status_code=422, detail="price sort/filter requires currency USD, KZT, RUB, or CNY")
        where.append("UPPER(COALESCE(NULLIF(currency, ''), 'USD')) = ?")
        params.append(currency_code)

    normalized_sql_date = (
        f"CASE WHEN {date_column} GLOB '[0-9][0-9].[0-9][0-9].[0-9][0-9][0-9][0-9]' "
        f"THEN substr({date_column}, 7, 4) || '-' || substr({date_column}, 4, 2) || '-' || substr({date_column}, 1, 2) "
        f"ELSE date({date_column}) END"
    )
    if start:
        where.append(f"{normalized_sql_date} >= date(?)")
        params.append(start)
    if end:
        where.append(f"{normalized_sql_date} <= date(?)")
        params.append(end)
    if min_price is not None:
        where.append("COALESCE(price, 0) >= ?")
        params.append(min_price)
    if max_price is not None:
        where.append("COALESCE(price, 0) <= ?")
        params.append(max_price)
    if saved_only:
        caller = _maybe_user(authorization)
        if not caller or not caller.get("id"):
            raise HTTPException(status_code=401, detail="Authentication is required for saved_only")
        where.append(
            "EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = ? "
            "AND f.item_type = ? AND f.item_id = " + table + ".id)"
        )
        params.extend((caller["id"], item_type))

    if sort_by == "price_asc":
        order_sql = "COALESCE(price, 0) ASC, original_published_at DESC, id DESC"
    elif sort_by == "price_desc":
        order_sql = "COALESCE(price, 0) DESC, original_published_at DESC, id DESC"
    else:
        order_sql = "original_published_at DESC, id DESC"
    return where, params, order_sql


def _public_cursor_filter(conn, table, where_sql, params, sort_by, cursor, show_demo):
    """Снимок rowid и ключ выдачи: новые строки не сдвигают уже начатую ленту."""
    if cursor is None:
        return where_sql, list(params), None, None
    fingerprint = hashlib.sha256(json.dumps([table, where_sql, params, sort_by, show_demo],
                                             ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    if cursor == 'start':
        snapshot = conn.execute(f"SELECT COALESCE(MAX(rowid),0) FROM {table}").fetchone()[0]
        data = None
    else:
        try:
            if len(cursor) > 2048:
                raise ValueError
            data = json.loads(base64.urlsafe_b64decode(cursor + '=' * (-len(cursor) % 4)).decode())
            if (data['fingerprint'] != fingerprint or not isinstance(data['snapshot'], int)
                    or not isinstance(data['id'], str) or not data['id']
                    or (data['date'] is not None and not isinstance(data['date'], str))):
                raise ValueError
            if sort_by != 'newest' and not isinstance(data['price'], (int, float)):
                raise ValueError
            snapshot = data['snapshot']
        except (KeyError, TypeError, ValueError, UnicodeError):
            raise HTTPException(status_code=422, detail='invalid_cursor') from None
    clauses = [where_sql, f'{table}.rowid<=?']
    values = [*params, snapshot]
    if data:
        if data['date'] is None:
            after_date = '(original_published_at IS NULL AND id<?)'
            date_values = [data['id']]
        else:
            after_date = '(original_published_at<? OR (original_published_at=? AND id<?) OR original_published_at IS NULL)'
            date_values = [data['date'], data['date'], data['id']]
        if sort_by == 'newest':
            clauses.append(after_date)
            values.extend(date_values)
        else:
            operator = '>' if sort_by == 'price_asc' else '<'
            clauses.append(f'(COALESCE(price,0){operator}? OR (COALESCE(price,0)=? AND {after_date}))')
            values.extend([data['price'], data['price'], *date_values])
    return ' AND '.join(clauses), values, snapshot, fingerprint


def _public_next_cursor(rows, limit, snapshot, fingerprint):
    if snapshot is None or len(rows) <= limit:
        return None
    row = rows[limit - 1]
    payload = {'snapshot': snapshot, 'fingerprint': fingerprint, 'id': row['id'],
               'date': row['original_published_at'], 'price': row['price'] or 0}
    return base64.urlsafe_b64encode(json.dumps(payload, separators=(',', ':')).encode()).decode().rstrip('=')


# Track B (2026-09-10): shared "is there still a live delivery in progress
# for this listing" check. Previously hand-copied as an identical literal
# tuple into delete_cargo/unpublish_cargo/unpublish_trip (and missing
# entirely from the legacy update_trip_status, the confirmed gap this
# track closes) -- factored out once so a future active-deal guard doesn't
# risk drifting from this list. Deliberately NOT reused by update_cargo/
# update_trip, which enforce a DIFFERENT, stricter invariant
# (`status NOT IN ('cancelled')` -- also blocks editing a *completed*
# deal's listing, not just an in-progress one); that's an intentional
# product distinction, not duplication to clean up.
_ACTIVE_DEAL_STATUSES = (
    "accepted", "in_progress", "at_border", "awaiting_confirmation", "delivered", "received",
)


def _active_deal_exists(c, *, cargo_id: str = None, trip_id: str = None) -> bool:
    placeholders = ",".join("?" for _ in _ACTIVE_DEAL_STATUSES)
    if cargo_id:
        row = c.execute(
            f"SELECT id FROM deals WHERE cargo_id = ? AND status IN ({placeholders}) LIMIT 1",
            (cargo_id, *_ACTIVE_DEAL_STATUSES),
        ).fetchone()
        return bool(row)
    if trip_id:
        row = c.execute(
            f"SELECT id FROM deals WHERE trip_id = ? AND status IN ({placeholders}) LIMIT 1",
            (trip_id, *_ACTIVE_DEAL_STATUSES),
        ).fetchone()
        return bool(row)
    return False


# Track B (2026-09-10): server-side role enforcement for the marketplace's
# two directions (a cargo listing/bid is a client-side action; a trip
# listing/bid is a driver-side action). Previously enforced ONLY by the UI
# (dealActionResolver.js et al) -- create_cargo/create_trip/create_bid had
# no user["role"] check at all, so a client account could publish a driver
# trip (or bid on another client's cargo) directly via the API, and
# vice versa. `role` is normalized the same way api/profile.py already
# does when a user sets it (bare "shipper" -> "client"; drivers_registration
# itself never stores literal "shipper") -- matched here in case an older
# token/row predates that normalization.
def _require_role(user: dict, allowed: tuple, action: str) -> None:
    role = (user.get("role") or "").strip().lower()
    if role == "shipper":
        role = "client"
    if role not in allowed:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "ROLE_NOT_ALLOWED",
                "message": f"Действие «{action}» недоступно для вашей роли",
                "your_role": role or "not_set",
                "allowed_roles": list(allowed),
            },
        )


@mp_router.delete("/cargos/{cargo_id}")
def delete_cargo(cargo_id: str, user=Depends(require_active_level(1))):
    with get_conn() as c:
        row = c.execute("SELECT owner_id FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404)
        if row["owner_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно удалять только свои грузы")
        # P0 (аудит 2026-09-10): unpublish_cargo уже блокирует снятие груза с
        # публикации, если по нему есть активная (незавершённая) сделка —
        # delete_cargo той же проверки не имело и молча ставило status=
        # 'cancelled' на груз, у которого перевозка уже шла (accepted и
        # дальше). Тот же canonical active-deal guard, что и в unpublish
        # (Track B: теперь общий _active_deal_exists() helper).
        if _active_deal_exists(c, cargo_id=cargo_id):
            raise HTTPException(status_code=409, detail="Нельзя удалить: перевозка уже началась")
        c.execute("UPDATE cargos SET status = 'cancelled' WHERE id = ?", (cargo_id,))
        # Ревизия 26.07: живые ставки удалённого груза отменяем каскадом —
        # иначе у водителей вечно висели «мёртвые» предложения без груза.
        c.execute(
            "UPDATE bids SET status = 'cancelled' WHERE cargo_id = ? AND status IN ('pending', 'countered')",
            (cargo_id,),
        )
    return {"ok": True}


@mp_router.patch("/cargos/{cargo_id}/unpublish")
def unpublish_cargo(cargo_id: str, user=Depends(require_active_level(1))):
    """Снять груз с публикации. Ставит status=unpublished, отклоняет pending-ставки."""
    with get_conn() as c:
        row = c.execute("SELECT owner_id, status FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Груз не найден")
        if row["owner_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно снять только свой груз")
        if row["status"] not in (None, "active", "draft", "expired"):
            raise HTTPException(status_code=409, detail="Груз уже не активен")
        if _active_deal_exists(c, cargo_id=cargo_id):
            raise HTTPException(status_code=409, detail="Нельзя снять с публикации: перевозка уже началась")
        cancelled_bids = c.execute(
            "SELECT id, bidder_id FROM bids WHERE cargo_id = ? AND status IN ('pending', 'countered')",
            (cargo_id,)).fetchall()
        c.execute("UPDATE cargos SET status = 'unpublished', updated_at = CURRENT_TIMESTAMP WHERE id = ?", (cargo_id,))
        c.execute(
            "UPDATE bids SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP "
            "WHERE cargo_id = ? AND status IN ('pending', 'countered')", (cargo_id,)
        )
    try:
        from api.notifications import create_notification
        for bid in cancelled_bids:
            event_key = f"bid:{bid['id']}:withdrawn"
            loc = push_gateway.get_recipient_locale(bid["bidder_id"])
            title, text = push_i18n.push_text("bid_withdrawn", loc)
            send_to_user(bid["bidder_id"], title, text, url=f"/cargos/{cargo_id}",
                         kind="bid", data={"event_key": event_key, "event": "bid.withdrawn",
                                            "bid_id": bid["id"], "i18n_event": "bid_withdrawn", "i18n_params": {}})
            create_notification(bid["bidder_id"], "bid_cancelled",
                                "Груз снят с публикации", "Грузовладелец снял груз с публикации", "📋")
    except Exception:
        pass
    return {"ok": True, "status": "unpublished"}


class CargoPatchIn(BaseModel):
    cargo_desc: Optional[str] = None
    cargo_type: Optional[str] = None
    weight_tons: Optional[float] = None
    volume_m3: Optional[float] = None
    price: Optional[int] = None
    currency: Optional[str] = None
    pickup_date: Optional[str] = None
    payment_type: Optional[str] = None

    @field_validator("price")
    @classmethod
    def _validate_price(cls, value):
        return _reject_negative_price(value)


@mp_router.patch("/cargos/{cargo_id}")
def update_cargo(cargo_id: str, body: CargoPatchIn, user=Depends(require_active_level(1))):
    """Частичное обновление СВОЕГО активного груза (задача A): цена/описание/
    вес/объём/тип/дата. 403 — не владелец; 404 — нет груза; 409 — груз уже
    не active или есть принятая (не отменённая) сделка."""
    with get_conn() as c:
        row = c.execute("SELECT * FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Груз не найден")
        cargo = dict(row)
        if cargo["owner_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно редактировать только свой груз")
        if (cargo.get("status") or "active") != "active":
            raise HTTPException(status_code=409, detail=f"Груз нельзя редактировать в статусе {cargo.get('status')}")
        deal = c.execute(
            "SELECT id FROM deals WHERE cargo_id = ? AND status NOT IN ('cancelled') LIMIT 1",
            (cargo_id,),
        ).fetchone()
        if deal:
            raise HTTPException(status_code=409, detail="Нельзя редактировать — есть принятая сделка")

        updates, params = [], []
        if body.cargo_desc is not None:
            d = body.cargo_desc.strip()[:500]
            if not d:
                raise HTTPException(status_code=400, detail="Описание не может быть пустым")
            updates.append("cargo_desc = ?"); params.append(d)
        if body.cargo_type is not None:
            updates.append("cargo_type = ?"); params.append(body.cargo_type)
        if body.weight_tons is not None:
            if body.weight_tons < 0:
                raise HTTPException(status_code=400, detail="weight_tons должен быть >= 0")
            updates.append("weight_tons = ?"); params.append(body.weight_tons)
        if body.volume_m3 is not None:
            if body.volume_m3 < 0:
                raise HTTPException(status_code=400, detail="volume_m3 должен быть >= 0")
            updates.append("volume_m3 = ?"); params.append(body.volume_m3)
        if body.price is not None:
            if body.price < 0:
                raise HTTPException(status_code=400, detail="price должен быть >= 0")
            updates.append("price = ?"); params.append(body.price)
        if body.currency is not None:
            cur = (body.currency or "USD").upper()
            if cur not in ("USD", "KZT", "RUB", "CNY"):
                raise HTTPException(status_code=400, detail="currency: USD/KZT/RUB/CNY")
            updates.append("currency = ?"); params.append(cur)
        if body.pickup_date is not None:
            updates.append("pickup_date = ?"); params.append(body.pickup_date)
        if body.payment_type is not None:
            pay = body.payment_type if body.payment_type in ("cash", "cashless", "any") else None
            updates.append("payment_type = ?"); params.append(pay)

        if not updates:
            raise HTTPException(status_code=400, detail="Нечего обновлять")
        params.append(cargo_id)
        c.execute(f"UPDATE cargos SET {', '.join(updates)} WHERE id = ?", params)
        updated = dict(c.execute("SELECT * FROM cargos WHERE id = ?", (cargo_id,)).fetchone())
    return {"ok": True, "cargo": updated}


# ── Накладная (waybill/CMR) ──────────────────────────────────────────────
# По завершении/в ходе сделки стороны получают печатную транспортную
# накладную из данных заказа. Ссылка подписана HMAC (без auth-заголовка —
# открывается в браузере), TTL 7 дней. Секрет — как у file_signing.
import hmac as _wb_hmac
import hashlib as _wb_hashlib
import time as _wb_time
from html import escape as _wb_escape
from fastapi.responses import HTMLResponse
from services import file_signing as _wb_file_signing


def _wb_secret() -> bytes:
    # Waybill links are private documents too. They deliberately use the
    # dedicated file-signing key and never fall back to a generic API secret.
    return _wb_file_signing._secret()


def _wb_sig(deal_id: str, exp: int) -> str:
    return _wb_hmac.new(_wb_secret(), f"waybill|{deal_id}|{exp}".encode(), _wb_hashlib.sha256).hexdigest()


def _party_contact(c, uid, deal):
    """Возвращает (имя, телефон) участника сделки по его user id.

    Раньше телефон искали ТОЛЬКО в drivers_registration — но клиент
    (грузоотправитель) там не хранится (он авторизуется через Supabase OTP),
    поэтому контрагент-клиент отдавался без телефона: кнопка «Позвонить»
    не показывалась и WhatsApp не открывался. Телефон клиента лежит в
    cargos.owner_phone / bids.bidder_phone. Проверяем все источники по
    порядку: регистрация водителя → владелец груза → владелец рейса →
    ставка. Технические placeholder-телефоны (guest_/deleted_) не отдаём."""
    name = None
    phone = None
    r = c.execute(
        "SELECT full_name, phone FROM drivers_registration WHERE id = ?", (uid,)
    ).fetchone()
    if r:
        name = r["full_name"]
        phone = r["phone"]
    if not phone and deal.get("cargo_id"):
        r2 = c.execute(
            "SELECT owner_name, owner_phone FROM cargos WHERE id = ? AND owner_id = ?",
            (deal["cargo_id"], uid),
        ).fetchone()
        if r2:
            name = name or r2["owner_name"]
            phone = phone or r2["owner_phone"]
    if not phone and deal.get("trip_id"):
        r3 = c.execute(
            "SELECT driver_name, driver_phone FROM trips WHERE id = ? AND driver_id = ?",
            (deal["trip_id"], uid),
        ).fetchone()
        if r3:
            name = name or r3["driver_name"]
            phone = phone or r3["driver_phone"]
    if not phone and deal.get("bid_id"):
        r4 = c.execute(
            "SELECT bidder_name, bidder_phone FROM bids WHERE id = ? AND bidder_id = ?",
            (deal["bid_id"], uid),
        ).fetchone()
        if r4:
            name = name or r4["bidder_name"]
            phone = phone or r4["bidder_phone"]
    if phone and str(phone).startswith(("guest_", "deleted_")):
        phone = None
    return name, phone


@mp_router.post("/deals/{deal_id}/waybill-link")
def waybill_link(deal_id: str, user=Depends(require_level(1))):
    """Подписанная ссылка на накладную — только участнику сделки."""
    with get_conn() as c:
        d = c.execute("SELECT shipper_id, driver_id, status FROM deals WHERE id = ?", (deal_id,)).fetchone()
    if not d:
        raise HTTPException(status_code=404, detail="Сделка не найдена")
    if user["id"] not in (d["shipper_id"], d["driver_id"]):
        raise HTTPException(status_code=403)
    # PR#187 reconciliation (security): накладная недоступна по отменённой/
    # отклонённой сделке (документы только по активной/успешной сделке).
    if d["status"] in ("cancelled", "rejected"):
        raise HTTPException(status_code=409, detail="Документы недоступны для отменённой сделки")
    exp = int(_wb_time.time()) + 7 * 24 * 3600
    try:
        sig = _wb_sig(deal_id, exp)
    except _wb_file_signing.FileSigningConfigurationError:
        raise HTTPException(status_code=503, detail="Подпись документов не настроена")
    return {"exp": exp, "sig": sig}


@mp_router.get("/deals/{deal_id}/waybill")
def waybill_html(deal_id: str, exp: int = 0, sig: str = ""):
    """Печатная накладная (HTML). Доступ по подписи exp+sig (TTL)."""
    try:
        signature_valid = bool(exp) and _wb_hmac.compare_digest(sig or "", _wb_sig(deal_id, exp))
    except _wb_file_signing.FileSigningConfigurationError:
        raise HTTPException(status_code=503, detail="Подпись документов не настроена")
    if not exp or exp < _wb_time.time() or not signature_valid:
        raise HTTPException(status_code=403, detail="Ссылка недействительна или истекла")
    with get_conn() as c:
        d = c.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not d:
            raise HTTPException(status_code=404)
        d = dict(d)
        # PR#187: не рендерим накладную по отменённой/отклонённой сделке.
        if d.get("status") in ("cancelled", "rejected"):
            raise HTTPException(status_code=409, detail="Документы недоступны для отменённой сделки")
        cargo = {}
        if d.get("cargo_id"):
            r = c.execute("SELECT cargo_desc, cargo_type, weight_tons, volume_m3, currency, pickup_date FROM cargos WHERE id = ?", (d["cargo_id"],)).fetchone()
            cargo = dict(r) if r else {}
        plate = None
        if d.get("trip_id"):
            tr = c.execute("SELECT driver_id FROM trips WHERE id = ?", (d["trip_id"],)).fetchone()
            if tr and tr["driver_id"]:
                vp = c.execute("SELECT vehicle_plate FROM drivers_registration WHERE id = ?", (tr["driver_id"],)).fetchone()
                plate = vp["vehicle_plate"] if vp else None
        def person(uid):
            # Ищем телефон во всех источниках (регистрация/груз/рейс/ставка),
            # чтобы в накладной был контакт и клиента, и водителя.
            nm, ph = _party_contact(c, uid, d)
            return (nm or "—"), (ph or "—")
        sh_name, sh_phone = person(d["shipper_id"])
        dr_name, dr_phone = person(d["driver_id"])
    cur = (d.get("currency") or cargo.get("currency") or "USD")
    status_ru = {"accepted": "Принят", "in_progress": "В пути", "at_border": "На границе",
                 "delivered": "Доставлен", "cancelled": "Отменён"}.get(d.get("status"), d.get("status") or "—")
    def safe(value):
        return _wb_escape(str(value or '—'), quote=True)
    def row(label, value):
        return f"<tr><td>{safe(label)}</td><td><b>{safe(value)}</b></td></tr>"
    document_number = safe(deal_id[:8].upper())
    document_date = _wb_escape(str(d.get('created_at') or '')[:10], quote=True)
    html = f"""<!doctype html><html lang=ru><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>Накладная UrTruck № {document_number}</title>
<style>body{{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#111}}
h1{{font-size:20px}}h2{{font-size:14px;color:#666;font-weight:600;margin:18px 0 6px;text-transform:uppercase;letter-spacing:.5px}}
table{{width:100%;border-collapse:collapse}}td{{padding:7px 10px;border-bottom:1px solid #eee;font-size:14px}}
td:first-child{{color:#666;width:42%}}.head{{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #FF8400;padding-bottom:10px}}
.logo{{font-weight:900;font-size:22px}}.logo span{{color:#FF8400}}.muted{{color:#888;font-size:12px}}
@media print{{.noprint{{display:none}}}}
.printbtn{{background:#FF8400;color:#111;border:none;border-radius:10px;padding:10px 18px;font-weight:800;font-size:14px;margin:16px 0;cursor:pointer}}</style></head><body>
<div class=head><div class=logo>Ur<span>Truck</span></div><div class=muted>Транспортная накладная<br>№ {document_number} · {document_date}</div></div>
<h2>Маршрут</h2><table>{row('Откуда', d.get('from_city'))}{row('Куда', d.get('to_city'))}{row('Статус', status_ru)}</table>
<h2>Груз</h2><table>{row('Описание', cargo.get('cargo_desc'))}{row('Тип кузова', cargo.get('cargo_type'))}{row('Вес, т', cargo.get('weight_tons'))}{row('Объём, м³', cargo.get('volume_m3'))}{row('Дата загрузки', cargo.get('pickup_date'))}</table>
<h2>Стороны</h2><table>{row('Грузоотправитель', sh_name)}{row('Телефон', sh_phone)}{row('Перевозчик (водитель)', dr_name)}{row('Телефон', dr_phone)}{row('Госномер тягача', plate)}</table>
<h2>Оплата</h2><table>{row('Сумма сделки', f"{d.get('amount')} {cur}")}</table>
<button class="printbtn noprint" onclick="window.print()">🖨 Печать / Сохранить PDF</button>
<p class=muted>Сформировано автоматически платформой UrTruck (urtruck.kz) по данным сделки. Подписи сторон ставятся при загрузке/выгрузке.</p>
</body></html>"""
    return HTMLResponse(html, headers={'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'})


class PublicationRenewIn(BaseModel):
    period_id: str = Field(min_length=1, max_length=80)


def _publication_action(kind: str, listing_id: str, user: dict, action: str, period_id: str = ''):
    from services import owned_publication_periods as periods
    try:
        with get_conn() as c:
            c.execute('BEGIN IMMEDIATE')
            if action == 'renew':
                return periods.renew(c, kind=kind, listing_id=listing_id, owner_id=user['id'],
                                     expected_period_id=period_id, now=datetime.utcnow())
            return periods.disposition(c, kind=kind, listing_id=listing_id, owner_id=user['id'], action=action)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail='Доступно только владельцу') from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail='Действие недоступно для текущего объявления') from exc


@mp_router.post('/{kind}/{listing_id}/publication/renew')
def renew_owned_publication(kind: Literal['cargos', 'trips'], listing_id: str, body: PublicationRenewIn,
                            user=Depends(require_active_level(1))):
    return _publication_action('cargo' if kind == 'cargos' else 'trip', listing_id, user, 'renew', body.period_id)


@mp_router.post('/{kind}/{listing_id}/publication/archive')
def archive_owned_publication(kind: Literal['cargos', 'trips'], listing_id: str,
                              user=Depends(require_active_level(1))):
    return _publication_action('cargo' if kind == 'cargos' else 'trip', listing_id, user, 'archive')


@mp_router.post('/{kind}/{listing_id}/publication/hide')
def hide_owned_publication(kind: Literal['cargos', 'trips'], listing_id: str,
                           user=Depends(require_active_level(1))):
    return _publication_action('cargo' if kind == 'cargos' else 'trip', listing_id, user, 'hide')


# ── Продление одним тапом (Модель А): «Ещё актуально» ────────────────────
# Дата загрузки/выезда сбрасывается на сегодня → публикация снова живёт
# 3 дня и возвращается в общую ленту. Без ручного ввода даты.
@mp_router.post("/cargos/{cargo_id}/extend")
def extend_cargo(cargo_id: str, user=Depends(require_active_level(1))):
    new_date = datetime.utcnow().date().isoformat()
    with get_conn() as c:
        row = c.execute("SELECT owner_id, status FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Груз не найден")
        if row["owner_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно продлить только свой груз")
        if (row["status"] or "active") != "active":
            raise HTTPException(status_code=409, detail="Груз не активен")
        c.execute("UPDATE cargos SET pickup_date = ? WHERE id = ?", (new_date, cargo_id))
    return {"ok": True, "pickup_date": new_date}


@mp_router.post("/trips/{trip_id}/extend")
def extend_trip(trip_id: str, user=Depends(require_active_level(1))):
    new_date = datetime.utcnow().date().isoformat()
    with get_conn() as c:
        row = c.execute("SELECT driver_id, status FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Рейс не найден")
        if row["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно продлить только свой рейс")
        if (row["status"] or "active") != "active":
            raise HTTPException(status_code=409, detail="Рейс не активен")
        c.execute("UPDATE trips SET departure = ? WHERE id = ?", (new_date, trip_id))
    return {"ok": True, "departure": new_date}


@mp_router.patch("/trips/{trip_id}/unpublish")
def unpublish_trip(trip_id: str, user=Depends(require_active_level(1))):
    """Снять рейс с публикации. Ставит status=unpublished, отклоняет pending-ставки."""
    with get_conn() as c:
        row = c.execute("SELECT driver_id, status FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Рейс не найден")
        if row["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно снять только свой рейс")
        if row["status"] not in (None, "active", "draft", "expired"):
            raise HTTPException(status_code=409, detail="Рейс уже не активен")
        active_deal = c.execute(
            "SELECT id FROM deals WHERE trip_id = ? AND status IN ('accepted','in_progress','at_border','awaiting_confirmation','delivered','received') LIMIT 1",
            (trip_id,)).fetchone()
        if active_deal:
            raise HTTPException(status_code=409, detail="Нельзя снять с публикации: перевозка уже началась")
        cancelled_bids = c.execute(
            "SELECT id, bidder_id, cargo_id FROM bids WHERE trip_id = ? AND status IN ('pending', 'countered')",
            (trip_id,)).fetchall()
        c.execute("UPDATE trips SET status = 'unpublished', updated_at = CURRENT_TIMESTAMP WHERE id = ?", (trip_id,))
        c.execute(
            "UPDATE bids SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP "
            "WHERE trip_id = ? AND status IN ('pending', 'countered')", (trip_id,)
        )
    try:
        from api.notifications import create_notification
        for bid in cancelled_bids:
            event_key = f"bid:{bid['id']}:withdrawn"
            loc = push_gateway.get_recipient_locale(bid["bidder_id"])
            title, text = push_i18n.push_text("bid_withdrawn", loc)
            send_to_user(bid["bidder_id"], title, text, url=f"/trips/{trip_id}",
                         kind="bid", data={"event_key": event_key, "event": "bid.withdrawn",
                                            "bid_id": bid["id"], "i18n_event": "bid_withdrawn", "i18n_params": {}})
            create_notification(bid["bidder_id"], "bid_cancelled",
                                "Рейс снят с публикации", "Водитель снял рейс с публикации", "📋")
    except Exception:
        pass
    return {"ok": True, "status": "unpublished"}


@mp_router.patch("/trips/{trip_id}/republish")
def republish_trip(trip_id: str, user=Depends(require_driver_trip_publication)):
    """Опубликовать снова снятый рейс. Сохраняет дату выезда."""
    with get_conn() as c:
        row = c.execute("SELECT driver_id, status, departure FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Рейс не найден")
        if row["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно публиковать только свой рейс")
        if row["status"] not in ("unpublished", "expired"):
            raise HTTPException(status_code=409, detail="Рейс не в статусе unpublished/expired")
        from services import owned_publication_periods as periods
        if periods.is_enabled(c) and (row['status'] == 'expired' or
                                      periods.is_due(c, kind='trip', listing_id=trip_id, now=datetime.utcnow()) or
                                      not c.execute("SELECT 1 FROM owned_publication_periods WHERE kind='trip' AND listing_id=?", (trip_id,)).fetchone()):
            raise HTTPException(status_code=409, detail="Для продления обновите приложение")
        c.execute(
            "UPDATE trips SET status = 'active', "
            "published_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (trip_id,))
    return {"ok": True, "status": "active", "departure": row["departure"]}


@mp_router.patch("/cargos/{cargo_id}/republish")
def republish_cargo(cargo_id: str, user=Depends(require_active_level(1))):
    """Опубликовать снова снятый груз. Сохраняет дату погрузки."""
    with get_conn() as c:
        row = c.execute("SELECT owner_id, status, pickup_date FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Груз не найден")
        if row["owner_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно публиковать только свой груз")
        if row["status"] not in ("unpublished", "expired"):
            raise HTTPException(status_code=409, detail="Груз не в статусе unpublished/expired")
        from services import owned_publication_periods as periods
        if periods.is_enabled(c) and (row['status'] == 'expired' or
                                      periods.is_due(c, kind='cargo', listing_id=cargo_id, now=datetime.utcnow()) or
                                      not c.execute("SELECT 1 FROM owned_publication_periods WHERE kind='cargo' AND listing_id=?", (cargo_id,)).fetchone()):
            raise HTTPException(status_code=409, detail="Для продления обновите приложение")
        c.execute(
            "UPDATE cargos SET status = 'active', "
            "published_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (cargo_id,))
    return {"ok": True, "status": "active", "pickup_date": row["pickup_date"]}


# ═══ Trips ═══

@mp_router.post("/trips")
def create_trip(body: TripIn, user=Depends(require_driver_trip_publication)):
    # Track B (2026-09-10): symmetric to create_cargo -- a trip listing is a
    # driver action. Confirmed gap: a client-role account could previously
    # publish a driver trip listing directly via the API.
    _require_role(user, ("driver",), "разместить рейс")
    if not body.from_city or not body.to_city:
        raise HTTPException(status_code=400, detail="Укажите маршрут: откуда и куда")
    # Stage 52 / P1-8: дата выезда не может быть в прошлом.
    # Same pilot whitelist as create_cargo — see note there.
    currency = (body.currency or "USD").upper()
    if currency not in ("USD", "KZT", "RUB", "CNY"):
        currency = "USD"
    tid = new_id()
    fc, fpt, fpn = _norm_route_triple(body.from_country, body.from_point_type, body.from_point_name)
    tc, tpt, tpn = _norm_route_triple(body.to_country, body.to_point_type, body.to_point_name)
    with get_conn() as c:
        previous = publication_operations.replay(c, user['id'], 'trip', body)
        if previous is not None:
            return previous
        _validate_future_date(body.departure, "departure")
        resolved_vehicle_id = body.vehicle_id
        try:
            if resolved_vehicle_id:
                owned = c.execute(
                    "SELECT id FROM vehicles WHERE id = ? AND owner_user_id = ?",
                    (resolved_vehicle_id, user["id"]),
                ).fetchone()
                if not owned:
                    raise HTTPException(status_code=422, detail="Выберите свою сохранённую машину")
            else:
                owned_rows = c.execute(
                    "SELECT id FROM vehicles WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT 2",
                    (user["id"],),
                ).fetchall()
                if len(owned_rows) == 1:
                    resolved_vehicle_id = owned_rows[0]["id"]
                elif len(owned_rows) > 1:
                    raise HTTPException(status_code=422, detail="Выберите машину для рейса")
        except sqlite3.OperationalError:
            # Legacy DB before the vehicles table existed: keep old clients working.
            resolved_vehicle_id = body.vehicle_id
        c.execute("""
            INSERT INTO trips (id, driver_id, driver_phone, driver_name,
              from_city, to_city, transit, truck_type, vehicle_id,
              capacity_tons, available_m3, price, currency, departure, arrival,
              from_country, from_point_type, from_point_name,
              to_country, to_point_type, to_point_name, published_at, original_published_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
        """, (tid, user["id"], user.get("phone"), user.get("full_name"),
              body.from_city, body.to_city, body.transit, body.truck_type, resolved_vehicle_id,
              body.capacity_tons, body.available_m3, body.price, currency,
              body.departure, body.arrival,
              fc, fpt, fpn, tc, tpt, tpn))
        publication_operations.record(c, user['id'], 'trip', body, {'id': tid, 'ok': True})
    return {"id": tid, "ok": True}


@mp_router.patch("/trips/{trip_id}")
def update_trip(trip_id: str, body: TripPatchIn, user=Depends(require_active_level(1))):
    """Partial update of own active trip. Locked once a deal exists.

    - 403 if not owner; 404 if trip missing
    - 409 if status != 'active' or there's a non-cancelled deal on this trip
    - Validates fields the same way create_trip does (route required if
      provided, currency in whitelist, price >= 0)
    - Returns the updated row
    """
    with get_conn() as c:
        row = c.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Рейс не найден")
        trip = dict(row)
        if trip["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно редактировать только свой рейс")
        if trip["status"] != "active":
            raise HTTPException(status_code=409, detail=f"Рейс нельзя редактировать в статусе {trip['status']}")
        deal = c.execute(
            "SELECT id FROM deals WHERE trip_id = ? AND status NOT IN ('cancelled') LIMIT 1",
            (trip_id,),
        ).fetchone()
        if deal:
            raise HTTPException(status_code=409, detail="Нельзя редактировать — есть принятая сделка")

        updates = []
        params = []
        for field in ("from_city", "to_city", "transit", "truck_type", "departure", "arrival"):
            v = getattr(body, field)
            if v is not None:
                if field in ("from_city", "to_city") and isinstance(v, str) and not v.strip():
                    raise HTTPException(status_code=400, detail=f"{field} не может быть пустым")
                updates.append(f"{field} = ?")
                params.append(v.strip() if isinstance(v, str) else v)
        if body.capacity_tons is not None:
            if body.capacity_tons < 0:
                raise HTTPException(status_code=400, detail="capacity_tons должен быть >= 0")
            updates.append("capacity_tons = ?"); params.append(body.capacity_tons)
        if body.available_m3 is not None:
            if body.available_m3 < 0:
                raise HTTPException(status_code=400, detail="available_m3 должен быть >= 0")
            updates.append("available_m3 = ?"); params.append(body.available_m3)
        if body.price is not None:
            if body.price < 0:
                raise HTTPException(status_code=400, detail="price должен быть >= 0")
            updates.append("price = ?"); params.append(body.price)
        if body.currency is not None:
            cur = (body.currency or "USD").upper()
            if cur not in ("USD", "KZT", "RUB", "CNY"):
                raise HTTPException(status_code=400, detail="currency: USD/KZT/RUB/CNY")
            updates.append("currency = ?"); params.append(cur)
        # Stage 8: update structured route fields when the patch
        # includes them. We normalise via the same helper used on
        # POST so an invalid type/country drops to NULL instead of
        # corrupting the row.
        if any(getattr(body, f) is not None for f in (
            "from_country", "from_point_type", "from_point_name")):
            fc, fpt, fpn = _norm_route_triple(body.from_country, body.from_point_type, body.from_point_name)
            updates.append("from_country = ?"); params.append(fc)
            updates.append("from_point_type = ?"); params.append(fpt)
            updates.append("from_point_name = ?"); params.append(fpn)
        if any(getattr(body, f) is not None for f in (
            "to_country", "to_point_type", "to_point_name")):
            tc, tpt, tpn = _norm_route_triple(body.to_country, body.to_point_type, body.to_point_name)
            updates.append("to_country = ?"); params.append(tc)
            updates.append("to_point_type = ?"); params.append(tpt)
            updates.append("to_point_name = ?"); params.append(tpn)

        if not updates:
            raise HTTPException(status_code=400, detail="Нечего обновлять")

        updates.append("updated_at = CURRENT_TIMESTAMP")
        params.append(trip_id)
        c.execute(f"UPDATE trips SET {', '.join(updates)} WHERE id = ?", params)
        updated = dict(c.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone())

    return {"ok": True, "trip": updated}


@mp_router.get("/trips")
def list_trips(
    status: str = "active",
    from_city: str = "",
    to_city: str = "",
    truck_type: str = "",
    from_country: str = "",
    to_country: str = "",
    from_point_type: str = "",
    to_point_type: str = "",
    show_demo: bool = False,
    limit: int = 50,
    offset: int = 0,
    cursor: Optional[str] = None,
    date_from: str = "",
    date_to: str = "",
    min_price: Optional[float] = None,
    max_price: Optional[float] = None,
    currency: str = "",
    sort_by: str = "newest",
    saved_only: bool = False,
    include_count: bool = True,
    authorization: Optional[str] = Header(None),
):
    _require_public_listing_status(status)
    # Cap пагинации — та же защита, что в list_cargos (аудит C1.4).
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    where = ["status = ?"]
    params = [status]
    if from_city:
        where.append("from_city LIKE ?")
        params.append(f"%{from_city}%")
    if to_city:
        where.append("to_city LIKE ?")
        params.append(f"%{to_city}%")
    if truck_type:
        where.append("truck_type = ?")
        params.append(truck_type)
    if from_country:
        where.append("UPPER(from_country) = ?")
        params.append(from_country.upper())
    if to_country:
        where.append("UPPER(to_country) = ?")
        params.append(to_country.upper())
    if from_point_type:
        where.append("from_point_type = ?")
        params.append(from_point_type.lower())
    if to_point_type:
        where.append("to_point_type = ?")
        params.append(to_point_type.lower())

    search_where, search_params, order_sql = _public_search_filters(
        table="trips", date_column="departure", item_type="trip",
        date_from=date_from, date_to=date_to, min_price=min_price,
        max_price=max_price, currency=currency, sort_by=sort_by,
        saved_only=saved_only, authorization=authorization,
    )
    where.extend(search_where)
    params.extend(search_params)

    where.append("NOT EXISTS (SELECT 1 FROM drivers_registration deleted_owner WHERE "
                 "deleted_owner.id=trips.driver_id AND "
                 "(lower(deleted_owner.status)='deleted' OR lower(deleted_owner.role)='deleted'))")
    where.append("COALESCE(booked_by, '') = ''")
    deal_placeholders = ",".join("?" for _ in _ACTIVE_DEAL_STATUSES)
    where.append(f"NOT EXISTS (SELECT 1 FROM deals occupied_deal WHERE "
                 f"occupied_deal.trip_id=trips.id AND occupied_deal.status IN ({deal_placeholders}))")
    params.extend(_ACTIVE_DEAL_STATUSES)
    where_sql = " AND ".join(where)
    with get_conn() as c:
        from services import owned_publication_periods as periods
        if periods.is_enabled(c):
            where_sql += periods.public_listing_deadline_clause('trip')
        now = datetime.utcnow()
        c.create_function("public_listing_visible", 8, _public_count_visible("trip", show_demo, now))
        total = None
        if include_count:
            total = c.execute(f"SELECT COUNT(*) FROM trips WHERE {where_sql} AND "
                              "public_listing_visible(driver_name,from_city,to_city,truck_type,published_at,created_at,driver_id,status)", params).fetchone()[0]
        page_where, page_params, snapshot, fingerprint = _public_cursor_filter(
            c, 'trips', where_sql, params, sort_by, cursor, show_demo)
        rows = c.execute(f"""
            SELECT id, driver_id, driver_name, from_city, to_city, transit,
                   truck_type, capacity_tons, available_m3, price, currency,
                   departure, arrival, status, created_at, published_at, original_published_at,
                   from_country, from_point_type, from_point_name,
                   to_country, to_point_type, to_point_name
            FROM trips WHERE {page_where}
            ORDER BY {order_sql} LIMIT ? OFFSET ?
        """, (*page_params, limit + 1, 0 if cursor is not None else offset)).fetchall()
        next_cursor = _public_next_cursor(rows, limit, snapshot, fingerprint)

    # Следующая страница определяется ДО hygiene/expiry-фильтров.
    # Иначе неполная/пустая видимая страница скрывает оставшиеся записи.
    next_offset = offset + limit if len(rows) > limit else None
    rows = rows[:limit]

    trips = [dict(r) for r in rows]
    trips = [t for t in trips if _within_publication_window(t, today=now)]
    if not show_demo:
        # Дата отправления описывает рейс. Срок публикации считается от
        # published_at; активные собственные грузы/рейсы продлеваются циклами 30 суток.
        trips = [t for t in trips if _public_trip_ok(t, today=now)]
    # Обогащаем каждый рейс РЕАЛЬНЫМИ данными водителя (статус верификации +
    # рейтинг/число отзывов), чтобы фронт не выдумывал «★5.0 · Проверен».
    # Обогащение не должно ронять ленту — при любом сбое отдаём дефолты.
    try:
        from database import reviews_dal
        driver_ids = list(dict.fromkeys(t.get("driver_id") for t in trips if t.get("driver_id")))
        verified_by_id = {}
        with get_conn() as c2:
            if driver_ids:
                placeholders = ",".join("?" for _ in driver_ids)
                verified_rows = c2.execute(
                    f"SELECT id, status FROM drivers_registration WHERE id IN ({placeholders})",
                    driver_ids,
                ).fetchall()
                verified_by_id = {row["id"]: _driver_verified(dict(row)) for row in verified_rows}
        summaries = reviews_dal.get_rating_summaries(driver_ids)
        for t in trips:
            did = t.get("driver_id")
            t["driver_verified"] = verified_by_id.get(did, False)
            summary = summaries.get(did, {}) if did else {}
            t["driver_rating"] = summary.get("average", 0) or 0
            t["driver_reviews_count"] = summary.get("count", 0) or 0
    except Exception:
        for t in trips:
            t.setdefault("driver_verified", False)
            t.setdefault("driver_rating", 0)
            t.setdefault("driver_reviews_count", 0)
    return {
        "trips": trips, "total": total, "next_offset": next_offset, "next_cursor": next_cursor,
        "cursor_contract": 1,
        "page_count": len(trips), "has_more": next_offset is not None,
        "search_contract": 1,
    }


@mp_router.get("/trips/{trip_id}")
def get_trip(trip_id: str, authorization: Optional[str] = Header(None), bid_id: Optional[str] = None):
    with get_conn() as c:
        row = c.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404)
    d = dict(row)
    caller = _maybe_user(authorization)
    with get_conn() as c:
        if not _can_view_non_public_listing(c, table="trips", listing_id=trip_id,
                                            row=d, owner_field="driver_id", caller=caller):
            raise HTTPException(status_code=404)
    # Security (B2): driver_phone — только владельцу рейса. Аноним/чужой по id
    # телефон водителя не получает (сбор базы контактов перебором).
    if not (caller and caller.get("id") == d.get("driver_id")):
        d.pop("driver_phone", None)
    # Блок 5 аудита (P1-2): аналогично get_cargo — гасим уведомления,
    # которые вели именно на этот рейс.
    if caller and caller.get("id"):
        try:
            from api.notifications import mark_notifications_read_by_urls
            mark_notifications_read_by_urls(caller["id"], [f"/trips/{trip_id}"], bid_id=bid_id)
        except Exception:
            pass
    # Инфо о водителе (доверие: клиент видит, кому доверяет груз) — имя,
    # статус верификации, рейтинг, число отзывов. Зеркально get_cargo:
    # owner_* → driver_*. Без телефона (гейт выше).
    try:
        from database import reviews_dal
        drv_id = d.get("driver_id")
        if drv_id:
            with get_conn() as c2:
                drow = c2.execute(
                    "SELECT full_name, phone, status FROM drivers_registration WHERE id = ?",
                    (drv_id,),
                ).fetchone()
            if drow:
                _nm = (drow["full_name"] or "").strip()
                if not _nm:
                    _ph = "".join(ch for ch in (drow["phone"] or "") if ch.isdigit())
                    _nm = f"+{_ph[-4:]}" if len(_ph) >= 4 else "Пользователь UrTruck"
                d["driver_display_name"] = _nm
                d["driver_verified"] = _driver_verified(dict(drow))
            summary = reviews_dal.get_rating_summary(drv_id)
            d["driver_rating"] = summary.get("average", 0) or 0
            d["driver_reviews_count"] = summary.get("count", 0) or 0
    except Exception:
        pass
    return d


# ═══ Bids ═══

def _require_current_bid_listing(row, conn=None):
    """Собственный груз/рейс продлевается; TTL самой ставки проверяется отдельно."""
    from services.bid_expiry import listing_deadline, auto_renewing_listing, owner_is_deleted

    value = dict(row)
    if conn is not None and owner_is_deleted(conn, value.get("owner_id") or value.get("driver_id")):
        raise HTTPException(status_code=409, detail="Объявление владельца больше недоступно")
    occupied = bool(value.get("taken_by") or value.get("booked_by"))
    if conn is not None and value.get("id"):
        link = {"cargo_id" if "owner_id" in value else "trip_id": value["id"]}
        occupied = occupied or _active_deal_exists(conn, **link)
    if occupied:
        raise HTTPException(status_code=409, detail="Объявление уже занято и недоступно для предложений")
    if conn is not None:
        from services import owned_publication_periods as periods
        kind = 'cargo' if 'owner_id' in value else 'trip'
        if periods.is_due(conn, kind=kind, listing_id=value.get('id'), now=datetime.utcnow()):
            raise HTTPException(status_code=409, detail="Срок публикации объявления истёк")
    if auto_renewing_listing(value):
        return
    deadline = listing_deadline(value.get("published_at"), value.get("created_at"))
    if deadline is not None and deadline <= datetime.utcnow():
        raise HTTPException(status_code=409, detail="Срок публикации объявления истёк")


def _require_actionable_bid(c, bid):
    """Проверка срока не зависит от запуска фоновой очистки."""
    from services.bid_expiry import bid_deadline
    deadline = bid_deadline(bid.get("updated_at"), bid.get("created_at"))
    if deadline is not None and deadline <= datetime.utcnow():
        raise HTTPException(status_code=409, detail="Срок предложения истёк")
    for key, table in (("cargo_id", "cargos"), ("trip_id", "trips")):
        if bid.get(key):
            owner_column = "owner_id" if table == "cargos" else "driver_id"
            occupied_column = "taken_by" if table == "cargos" else "booked_by"
            row = c.execute(f"SELECT id,status,published_at,created_at,{owner_column},{occupied_column} FROM {table} WHERE id=?", (bid[key],)).fetchone()
            if not row or row["status"] != "active":
                raise HTTPException(status_code=409, detail="Объявление больше не доступно для предложений")
            _require_current_bid_listing(row, c)


# Символы валют для человеко-читаемых строк (push/уведомления). Зеркало
# фронтового CURRENCY_SYMBOLS (src/utils/normalizers.js) — чтобы пуш про ставку
# показывал «420000 ₸», а не хардкод «$420000». Сумма ставки = валюта груза/рейса.
_CURRENCY_SYMBOLS = {"USD": "$", "KZT": "₸", "RUB": "₽", "CNY": "¥", "UZS": "сўм"}


def _money(amount, currency):
    cur = (currency or "USD").upper()
    sym = _CURRENCY_SYMBOLS.get(cur, "$")
    return f"{amount} {sym}" if cur == "UZS" else f"{sym}{amount}"


def _dedupe_active_bid_rows(rows):
    """Return at most one active bid per bidder/listing.

    Accepted wins over pending/countered because it is authoritative deal
    truth. Otherwise the most recently updated row wins. Terminal history is
    preserved unchanged. This also protects reads while a legacy database is
    still waiting for the startup cleanup/UNIQUE migration.
    """
    active = {"pending", "countered", "accepted"}
    chosen = {}

    def _key(row):
        if row.get("cargo_id"):
            return "cargo", row.get("cargo_id"), row.get("bidder_id")
        if row.get("trip_id"):
            return "trip", row.get("trip_id"), row.get("bidder_id")
        return None

    def _rank(row):
        accepted = 1 if row.get("status") == "accepted" else 0
        changed = row.get("updated_at") or row.get("created_at") or ""
        return accepted, changed, row.get("id") or ""

    for row in rows:
        if row.get("status") not in active or not row.get("bidder_id"):
            continue
        key = _key(row)
        if key is None:
            continue
        current = chosen.get(key)
        if current is None or _rank(row) > _rank(current):
            chosen[key] = row

    return [
        row for row in rows
        if row.get("status") not in active
        or not row.get("bidder_id")
        or _key(row) is None
        or chosen.get(_key(row), {}).get("id") == row.get("id")
    ]


def _bid_currency(c, bid) -> str:
    """Валюта родителя ставки (груз/рейс) — чтобы пуши/уведомления показывали
    сумму в валюте листинга, а не хардкодным '$'. Fallback USD."""
    r = None
    if bid.get("cargo_id"):
        r = c.execute("SELECT currency FROM cargos WHERE id = ?", (bid["cargo_id"],)).fetchone()
    elif bid.get("trip_id"):
        r = c.execute("SELECT currency FROM trips WHERE id = ?", (bid["trip_id"],)).fetchone()
    return ((dict(r).get("currency") if r else None) or "USD")


def _record_price_event(c, bid_id, actor_id, actor_role, amount, kind, comment=None):
    """Часть 3: записать событие цены в открытой транзакции c. Возвращает
    event_id (для связи chat_messages.event_id) или None при сбое. Fail-tolerant —
    сбой истории не должен ломать сам торг."""
    try:
        eid = new_id()
        c.execute(
            "INSERT INTO price_events (id, bid_id, actor_id, actor_role, amount, kind, comment) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (eid, bid_id, actor_id, actor_role, amount, kind, comment),
        )
        return eid
    except Exception as e:
        print(f"[price_event] write failed (continuing): {e}", flush=True)
        return None


@mp_router.post("/bids")
def create_bid(body: BidIn, user=Depends(require_active_level(1))):
    # cargo_id или trip_id — хотя бы один (для серверных грузов)
    # Если оба null — разрешаем (для demo/local грузов), ставка просто без привязки

    # Track B (2026-09-10): bid direction enforcement. A bid ON a cargo is
    # only meaningful coming from a driver (offering to carry it); a bid ON
    # a trip is only meaningful coming from a client (offering cargo for
    # that driver's route). Confirmed gap: neither direction was enforced
    # server-side -- a client could bid on another client's cargo, and
    # symmetrically a driver on another driver's trip. Only checked when
    # the bid is actually bound to a listing -- an unbound bid (both IDs
    # null, the pre-existing "demo/local cargo" case above) has no
    # direction to validate against, and can never be accepted anyway
    # (see _finalize_accept_inline's own fail-closed check on that case).
    if body.cargo_id:
        _require_role(user, ("driver",), "сделать ставку на груз")
    elif body.trip_id:
        _require_role(user, ("client",), "сделать ставку на рейс")

    # PR-B (P0-E): hard 400 на невалидный amount. Раньше backend принимал
    # 0 / отрицательные значения, защищён был только frontend (BidModal:61-64).
    # Через REST API напрямую (или скомпрометированный клиент) можно было
    # засорить таблицу bids нулевыми ставками. Тип int в pydantic ловит
    # non-numeric, но не <= 0.
    if body.amount is None or body.amount <= 0:
        raise HTTPException(status_code=400, detail="amount должен быть > 0")

    bid_id = new_id()
    # PR-B: собираем «post-commit» нотификации в локальные переменные.
    # Раньше create_notification вызывался ВНУТРИ `with get_conn() as c:` —
    # это второе SQLite connection в момент когда первое держит транзакцию.
    # На прод-БД с WAL это могло проходить случайно, на тестах падало в
    # silent try/except → пользователи жалуются "уведомлений нет".
    # accept_bid / reject_bid / update_bid этот баг не имели потому что
    # create_notification у них уже ВНЕ with-блока. Делаем то же тут.
    post_notifs: list = []  # каждый элемент: (recipient_id, title, body, icon, url, push)

    with get_conn() as c:
        # Сериализуем создание ставки с резервированием её объявления.
        c.execute("BEGIN IMMEDIATE")
        resolved_bid_vehicle_id = body.vehicle_id
        if body.cargo_id:
            try:
                if resolved_bid_vehicle_id:
                    owned = c.execute(
                        "SELECT id FROM vehicles WHERE id = ? AND owner_user_id = ?",
                        (resolved_bid_vehicle_id, user["id"]),
                    ).fetchone()
                    if not owned:
                        raise HTTPException(status_code=422, detail="Выберите свою сохранённую машину")
                else:
                    owned_rows = c.execute(
                        "SELECT id FROM vehicles WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT 2",
                        (user["id"],),
                    ).fetchall()
                    if len(owned_rows) == 1:
                        resolved_bid_vehicle_id = owned_rows[0]["id"]
                    elif len(owned_rows) > 1:
                        raise HTTPException(status_code=422, detail="Выберите машину для предложения")
            except sqlite3.OperationalError:
                resolved_bid_vehicle_id = body.vehicle_id

        # Ставки разрешены только на существующее активное объявление.
        if body.cargo_id:
            cg = c.execute("SELECT id, status, owner_id, taken_by, pickup_date, published_at, created_at FROM cargos WHERE id = ?", (body.cargo_id,)).fetchone()
            if not cg:
                raise HTTPException(status_code=404, detail="Груз не найден")
            if cg["status"] != "active":
                raise HTTPException(status_code=409, detail="Груз больше не доступен для ставок")
            # Предрелизный аудит 28.08.2026 (P1): ставка на СОБСТВЕННЫЙ груз
            # запрещена — иначе владелец сам себе принимал ставку и проходил
            # всю FSM сделки в одиночку (shipper_id == driver_id): фиктивные
            # сделки, накрутка рейтинга. Проверка владельца в accept это не
            # ловила — там owner_id == user["id"] тождественно истинно.
            if cg and cg["owner_id"] == user["id"]:
                raise HTTPException(status_code=403, detail={
                    "error": "self_bid_forbidden",
                    "message": "Нельзя ставить на собственный груз",
                })
            if cg:
                _require_current_bid_listing(cg, c)
        if body.trip_id:
            tr = c.execute("SELECT id, status, driver_id, booked_by, departure, published_at, created_at FROM trips WHERE id = ?", (body.trip_id,)).fetchone()
            if not tr:
                raise HTTPException(status_code=404, detail="Рейс не найден")
            if tr["status"] != "active":
                raise HTTPException(status_code=409, detail="Рейс больше не доступен для ставок")
            # Симметрично: водитель не может ставить на собственный рейс.
            if tr and tr["driver_id"] == user["id"]:
                raise HTTPException(status_code=403, detail={
                    "error": "self_bid_forbidden",
                    "message": "Нельзя ставить на собственный рейс",
                })
            if tr:
                _require_current_bid_listing(tr, c)
        # M1: дедуп — у одного автора не должно быть двух активных ставок на
        # тот же груз/рейс (для изменения цены есть PATCH /bids/{id}).
        # Возвращаем id/сумму/сообщение старой ставки в теле 409 — фронт
        # переключит модалку в режим edit и подставит текущие значения
        # вместо тупика «измените её, но кнопка серая».
        dup = c.execute(
            "SELECT id, amount, message FROM bids WHERE bidder_id = ? "
            "AND status IN ('pending','countered') "
            "AND ((cargo_id IS NOT NULL AND cargo_id = ?) OR (trip_id IS NOT NULL AND trip_id = ?)) "
            "ORDER BY COALESCE(NULLIF(updated_at,''), created_at) DESC, id DESC LIMIT 1",
            (user["id"], body.cargo_id, body.trip_id),
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail={
                "error": "duplicate_bid",
                "message": "У вас уже есть активная ставка — измените её",
                "existing_bid_id": dup["id"],
                "existing_amount": dup["amount"],
                "existing_message": dup["message"],
            })

        try:
            c.execute("""
                INSERT INTO bids (id, cargo_id, trip_id, bidder_id, bidder_name, bidder_phone, vehicle_id, amount, message)
                VALUES (?,?,?,?,?,?,?,?,?)
            """, (bid_id, body.cargo_id, body.trip_id, user["id"],
                  user.get("full_name"), user.get("phone"), resolved_bid_vehicle_id, body.amount, body.message))
        except sqlite3.IntegrityError as exc:
            # DB-level active-bid UNIQUE guard won a concurrent create race.
            # Return the same actionable 409 contract as the pre-insert check,
            # never leak a raw SQLite 500 to the mobile client.
            existing = c.execute(
                "SELECT id, amount, message FROM bids WHERE bidder_id = ? "
                "AND status IN ('pending','countered') "
                "AND ((cargo_id IS NOT NULL AND cargo_id = ?) OR "
                "(trip_id IS NOT NULL AND trip_id = ?)) "
                "ORDER BY COALESCE(NULLIF(updated_at,''), created_at) DESC, id DESC LIMIT 1",
                (user["id"], body.cargo_id, body.trip_id),
            ).fetchone()
            if existing:
                raise HTTPException(status_code=409, detail={
                    "error": "duplicate_bid",
                    "message": "У вас уже есть активная ставка — измените её",
                    "existing_bid_id": existing["id"],
                    "existing_amount": existing["amount"],
                    "existing_message": existing["message"],
                }) from exc
            raise
        # Часть 3: событие цены — предложение (автор ставки = bidder).
        _record_price_event(c, bid_id, user["id"], "bidder", body.amount, "proposed", body.message)

        # Обновляем счётчик
        if body.cargo_id:
            c.execute("UPDATE cargos SET bids_count = bids_count + 1 WHERE id = ?", (body.cargo_id,))
            row = c.execute("SELECT owner_id, from_city, to_city, currency FROM cargos WHERE id = ?", (body.cargo_id,)).fetchone()
            if row:
                money = _money(body.amount, row["currency"])
                bid_url = f"/cargos/{body.cargo_id}?bid={bid_id}"
                route = f"{row['from_city']}→{row['to_city']}"
                post_notifs.append((row["owner_id"], money, route, "💰", bid_url, True))

        if body.trip_id:
            row = c.execute("SELECT driver_id, from_city, to_city, currency FROM trips WHERE id = ?", (body.trip_id,)).fetchone()
            if row:
                money = _money(body.amount, row["currency"])
                bid_url = f"/trips/{body.trip_id}?bid={bid_id}"
                route = f"{row['from_city']}→{row['to_city']}"
                post_notifs.append((row["driver_id"], money, route, "💰", bid_url, True))

    # PR-B: post-commit notifications — connection с bid INSERT уже закрыт,
    # create_notification открывает свой conn без conflict'а с транзакцией.
    # Раздельные try/except: push и InApp независимы — failure одного не
    # должен подавлять другое.
    # Push-closure track: stable event_key = bid:{bid_id}:created — a bid is
    # created exactly once, so this can never legitimately repeat; a retried
    # request that somehow reached here twice would be deduped, not double-
    # sent. Localized via push_i18n (recipient's push_devices.locale).
    for recipient, amount, route, icon, url, want_push in post_notifs:
        loc = push_gateway.get_recipient_locale(recipient)
        title, text = push_i18n.push_text("bid_created", loc, amount=amount, route=route)
        event_key = f"bid:{bid_id}:created"
        if want_push:
            try:
                send_to_user(recipient, title, text, url=url, kind="bid",
                             data={"event_key": event_key, "event": "bid.created", "bid_id": bid_id,
                                   "i18n_event": "bid_created", "i18n_params": {"amount": amount, "route": route}})
            except Exception:
                pass
        try:
            from api.notifications import create_notification
            create_notification(recipient, "bid_created", title, text, icon, url=url, event_key=event_key)
        except Exception:
            pass

    return {"id": bid_id, "ok": True}


@mp_router.get("/bids")
def list_bids(
    cargo_id: str = "",
    trip_id: str = "",
    user_id: str = "",
    show_demo: bool = False,
    authorization: Optional[str] = Header(None),
):
    where = []
    params = []
    if cargo_id:
        where.append("b.cargo_id = ?")
        params.append(cargo_id)
    if trip_id:
        where.append("b.trip_id = ?")
        params.append(trip_id)
    if user_id:
        where.append("b.bidder_id = ?")
        params.append(user_id)
    if not where:
        raise HTTPException(status_code=400, detail="Укажите cargo_id, trip_id или user_id")

    with get_conn() as c:
        # currency родителя (груз ИЛИ рейс) на каждой ставке, чтобы фронт рисовал
        # сумму в валюте листинга, а не хардкодным «$». COALESCE: ставка может
        # быть на cargo или на trip. bids.currency колонки нет → имя свободно.
        rows = c.execute(f"""
            SELECT b.*, COALESCE(c.currency, t.currency) AS currency
            FROM bids b
            LEFT JOIN cargos c ON b.cargo_id = c.id
            LEFT JOIN trips t ON b.trip_id = t.id
            WHERE {' AND '.join(where)}
            ORDER BY b.created_at DESC LIMIT 100
        """, params).fetchall()
    # Legacy/race safety: one authoritative active row per bidder/listing.
    # Dedupe before count, my_bid and visibility filters so every caller sees
    # the same price and the counter is not inflated by stale active rows.
    bids = _dedupe_active_bid_rows([dict(r) for r in rows])
    # Часть 1: сырой список ДО dirty-фильтра — из него честно считаем число
    # предложений и находим собственную ставку вызывающего (dirty-фильтр по
    # prefix 'agent-'/'guest-' иначе прячет и его собственную ставку в QA).
    _raw_bids = list(bids)

    # D12 (Maestro P1): owner of the cargo/trip must see every active bid on
    # their own listing, including bids from QA/agent accounts that the
    # dirty-bidder filter hides from public callers. Without this branch,
    # the marketplace loop is broken end-to-end: a real shipper looking at
    # their own cargo's bid list would never see bids submitted by accounts
    # whose id happens to start with one of the `DIRTY_BIDDER_PREFIXES`
    # tokens — that includes the entire QA actor set (`agent-serik`, etc.),
    # and also any future namespaced internal accounts. Public anonymous and
    # non-owner callers still get the filtered list — no QA data leaks out.
    caller = _maybe_user(authorization)
    is_owner = False
    if caller:
        with get_conn() as c:
            if cargo_id:
                row = c.execute("SELECT owner_id FROM cargos WHERE id = ?", (cargo_id,)).fetchone()
                if row and row["owner_id"] == caller["id"]:
                    is_owner = True
            elif trip_id:
                row = c.execute("SELECT driver_id FROM trips WHERE id = ?", (trip_id,)).fetchone()
                if row and row["driver_id"] == caller["id"]:
                    is_owner = True

    # Hide dirty/test bidders from public bid listings (Тестер, Баке, etc.).
    # Also drop cancelled/rejected bids from public counters so a clean cargo's
    # detail screen doesn't carry stale rejected proposals from pre-pilot data.
    #
    # Stage 52 / P0-6: TestFlight build 1 показывал в cargo detail ставки от
    # `guest_<uuid>` и `agent-<id>`/`Bid Serik [ar-...]`. Текущий _is_dirty_text
    # смотрел только bidder_name + bidder_phone, поэтому guest-/agent-id
    # проходил, если name был пустой или без триггерных токенов. Добавляем
    # явный prefix-фильтр на bidder_id и расширяем скрытые статусы до
    # ('cancelled', 'rejected') — rejected bids не должны забивать public list.
    DIRTY_BIDDER_PREFIXES = ("guest_", "agent-", "test_", "qa_")
    if not show_demo and not is_owner:
        bids = [
            b for b in bids
            # Принятую (accepted) ставку показываем ВСЕГДА, даже если биддер —
            # guest_/agent_ (иначе на принятом грузе CargoDetail видел «0
            # предложений / Будьте первым», хотя сделка уже создана).
            if b.get("status") == "accepted"
            or (
                not (b.get("bidder_id") or "").lower().startswith(DIRTY_BIDDER_PREFIXES)
                and not _is_dirty_text(b.get("bidder_name"), b.get("bidder_phone"))
                and b.get("status") not in ("cancelled", "rejected")
            )
        ]
    elif is_owner and not show_demo:
        # Owner gets the full active-bid set, including dirty/QA bidders.
        # Cancelled / rejected bids stay hidden — they're stale UI noise on
        # the active-bids list. Owner can still inspect those through the
        # /market/my dashboard if needed.
        bids = [b for b in bids if b.get("status") not in ("cancelled", "rejected")]
    # Часть 1 (конфиденциальные ставки, модель InDriver — решение владельца):
    # не-владелец НЕ видит ЧУЖИЕ суммы. Отдаём количество предложений + ТОЛЬКО
    # свою ставку. Принятая (accepted) ставка видна ВСЕМ (сделка заключена).
    # Владелец листинга видит всё как раньше (список/суммы/контр/принять).
    _active = ("pending", "countered", "accepted")
    # count/my_bid — из СЫРОГО списка (до dirty-фильтра), иначе своя QA-ставка
    # (agent-) не попадёт. Реального юзера dirty-фильтр не трогает.
    proposals_count = sum(1 for b in _raw_bids if b.get("status") in _active)
    my_bid = None
    if caller:
        for b in _raw_bids:
            if b.get("bidder_id") == caller["id"] and b.get("status") in _active:
                my_bid = b
                break
    # Конфиденциальный режим (BIDS_CONFIDENTIAL) — под будущую монетизацию.
    # По умолчанию FALSE: ставки открыты для всех, не-владелец видит полный
    # список с суммами (как до фичи). При TRUE — не-владельцу отдаём только
    # принятые (публичные) + собственную ставку, чужие суммы скрыты.
    try:
        import config as _cfg
        _bids_confidential = bool(getattr(_cfg, "BIDS_CONFIDENTIAL", False))
    except Exception:
        _bids_confidential = False
    if _bids_confidential and not is_owner:
        # Only accepted bids stay public in confidential mode.
        bids = [b for b in bids if b.get("status") == "accepted"]
    # A caller must always see their own active bid. Public anti-QA/guest
    # filtering may hide namespaced bidder IDs from other users, but it must
    # never hide the row from its author (in either open or confidential mode).
    if my_bid and not any(b.get("id") == my_bid.get("id") for b in bids):
        bids.append(my_bid)
    # Security (B2): bidder_phone виден ТОЛЬКО владельцу листинга (он ведёт
    # переговоры). Публичным/чужим вызовам /bids телефон оферента не отдаём —
    # раньше SELECT b.* возвращал bidder_phone любому, кто знает cargo_id.
    if not is_owner:
        for b in bids:
            b.pop("bidder_phone", None)
    # Обогащаем ставки РЕАЛЬНЫМИ данными оферента (статус верификации +
    # рейтинг + число отзывов), чтобы клиент не принимал ставку вслепую
    # (раньше на карточке был rating:0 хардкод). Сбой не ломает список.
    try:
        from database import reviews_dal
        with get_conn() as c3:
            for b in bids:
                did = b.get("bidder_id")
                drow = c3.execute(
                    "SELECT status FROM drivers_registration WHERE id = ?",
                    (did,),
                ).fetchone() if did else None
                b["bidder_verified"] = _driver_verified(dict(drow) if drow else None)
        for b in bids:
            did = b.get("bidder_id")
            summary = reviews_dal.get_rating_summary(did) if did else {}
            b["bidder_rating"] = summary.get("average", 0) or 0
            b["bidder_reviews_count"] = summary.get("count", 0) or 0
    except Exception:
        for b in bids:
            b.setdefault("bidder_verified", False)
            b.setdefault("bidder_rating", 0)
            b.setdefault("bidder_reviews_count", 0)
    # count = число предложений (видно всем); my_bid — своя ставка (для не-
    # владельца это единственная сумма, которую он видит); is_owner — фронту
    # решать. confidential — ЯВНЫЙ сигнал режима: True только когда сервер
    # реально прячет чужие суммы от этого вызывающего (BIDS_CONFIDENTIAL=true
    # И не владелец). Фронт полагается на него, а не на длину списка — иначе
    # dirty-фильтр QA-ставок (agent-*) в открытом режиме ложно выглядел бы как
    # конфиденциальность.
    return {
        "bids": bids,
        "count": proposals_count,
        "my_bid": my_bid,
        "is_owner": is_owner,
        "confidential": bool(_bids_confidential and not is_owner),
    }


@mp_router.get("/bids/{bid_id}/events")
def bid_price_events(bid_id: str, user=Depends(require_level(1))):
    """Часть 3: история цены по ставке (proposed/updated/countered/accepted/
    rejected), сортировка по времени. Старые ставки без событий → пустой список
    (бэкфилл не делаем).

    Security: история содержит СУММЫ торга — при конфиденциальных ставках
    (Часть 1) её нельзя отдавать анонимно/чужим. Доступ только участникам
    торга: автору ставки (bidder) и владельцу листинга (owner)."""
    with get_conn() as c:
        bid_row = c.execute("SELECT * FROM bids WHERE id = ?", (bid_id,)).fetchone()
        if not bid_row:
            raise HTTPException(status_code=404, detail="Ставка не найдена")
        bid = dict(bid_row)
        owner_id = _cargo_or_trip_owner_id(c, bid)
        if user["id"] not in (bid.get("bidder_id"), owner_id):
            raise HTTPException(status_code=403)
        rows = c.execute(
            "SELECT id, bid_id, actor_id, actor_role, amount, kind, comment, created_at "
            "FROM price_events WHERE bid_id = ? ORDER BY created_at ASC, id ASC",
            (bid_id,),
        ).fetchall()
    return {"events": [dict(r) for r in rows]}


# Собственные объявления отдельно от dashboard/unread: фильтр до LIMIT.
# Таблицы/поля — константы; значения пользователя — SQL-параметры.
@mp_router.get("/my/listings")
def my_listings(
    kind: str = Query("cargo", pattern="^(cargo|trip)$"),
    section: str = Query("active", pattern="^(active|archive|history)$"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    listing_id: Optional[str] = None,
    user=Depends(require_level(1)),
):
    table, owner = ("cargos", "owner_id") if kind == "cargo" else ("trips", "driver_id")
    active_statuses = ("active",) if kind == "cargo" else ("active", "draft")
    statuses = ("unpublished", "cancelled", "rejected") if section == "archive" else active_statuses
    placeholders = ",".join("?" for _ in statuses)
    operator = "NOT IN" if section == "history" else "IN"
    where = f"{owner} = ? AND COALESCE(status, 'active') {operator} ({placeholders})"
    params = (user["id"], *statuses)
    if listing_id:
        where += " AND id = ?"
        params += (listing_id,)
    with get_conn() as c:
        from services import owned_publication_periods as periods
        policy_enabled = periods.is_enabled(c)
        hidden_filter = (f" AND NOT EXISTS (SELECT 1 FROM owned_publication_periods p WHERE p.kind='{kind}' AND p.listing_id={table}.id AND p.owner_id={table}.{owner} AND p.owner_hidden=1)" if periods.has_periods_table(c) else '')
        where += hidden_filter
        total = c.execute(f"SELECT COUNT(*) FROM {table} WHERE {where}", params).fetchone()[0]
        archive_total = c.execute(
            f"SELECT COUNT(*) FROM {table} WHERE {owner} = ? "
            "AND status IN ('unpublished','cancelled','rejected')" + hidden_filter, (user["id"],)
        ).fetchone()[0]
        active_placeholders = ",".join("?" for _ in active_statuses)
        history_total = c.execute(
            f"SELECT COUNT(*) FROM {table} WHERE {owner} = ? "
            f"AND COALESCE(status, 'active') NOT IN ({active_placeholders})" + hidden_filter,
            (user["id"], *active_statuses),
        ).fetchone()[0]
        items = [dict(row) for row in c.execute(
            f"SELECT * FROM {table} WHERE {where} "
            "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", (*params, limit, offset)
        ).fetchall()]
        if policy_enabled:
            for item in items:
                period = c.execute('SELECT period_id,expires_at FROM owned_publication_periods WHERE kind=? AND listing_id=? AND owner_id=?',
                                   (kind,item['id'],user['id'])).fetchone()
                if period:
                    item['publication_period_id'] = period['period_id']
                    item['publication_expires_at'] = period['expires_at']
    if kind == "cargo":
        for item in items:
            try:
                item["photos"] = _sign_cargo_photos(json.loads(item.get("photos") or "[]"))
            except Exception:
                item["photos"] = []
    next_offset = offset + len(items)
    return {
        "items": items, "total": total, "archive_total": archive_total, "history_total": history_total,
        "next_offset": next_offset if items and next_offset < total else None,
    }


# ═══ My Dashboard ═══

@mp_router.get("/my")
def my_dashboard(user=Depends(require_level(1))):
    """Всё что касается текущего юзера: мои грузы, мои рейсы, входящие/исходящие ставки."""
    uid = user["id"]
    with get_conn() as c:
        from services import owned_publication_periods as periods
        policy_enabled = periods.is_enabled(c)
        has_periods = periods.has_periods_table(c)
        cargo_hidden = " AND NOT EXISTS (SELECT 1 FROM owned_publication_periods p WHERE p.kind='cargo' AND p.listing_id=cargos.id AND p.owner_id=cargos.owner_id AND p.owner_hidden=1)" if has_periods else ''
        trip_hidden = " AND NOT EXISTS (SELECT 1 FROM owned_publication_periods p WHERE p.kind='trip' AND p.listing_id=trips.id AND p.owner_id=trips.driver_id AND p.owner_hidden=1)" if has_periods else ''
        my_cargos = [dict(r) for r in c.execute(
            "SELECT * FROM cargos WHERE owner_id = ?" + cargo_hidden + " ORDER BY created_at DESC, id DESC", (uid,)).fetchall()]
        my_trips = [dict(r) for r in c.execute(
            "SELECT * FROM trips WHERE driver_id = ?" + trip_hidden + " ORDER BY created_at DESC, id DESC", (uid,)).fetchall()]
        # Ставки которые Я сделал. currency берём у родителя (груз ИЛИ рейс) —
        # для my_bids это единственный источник: груз/рейс чужой, в payload его
        # нет, без JOIN фронт рисовал сумму хардкодным «$». COALESCE: ставка
        # может быть на cargo или на trip.
        # Маршрут ставки: для cargo-ставок — города груза, для trip-ставок —
        # города рейса (раньше trip-ставки шли без маршрута → «— → —» в UI).
        my_bids = [dict(r) for r in c.execute(
            "SELECT b.*, "
            "COALESCE(c.from_city, t.from_city) as cargo_from, "
            "COALESCE(c.to_city, t.to_city) as cargo_to, "
            "COALESCE(c.from_country, t.from_country) AS from_country, "
            "COALESCE(c.to_country, t.to_country) AS to_country, "
            "c.cargo_desc, "
            "COALESCE(c.currency, t.currency) AS currency "
            "FROM bids b LEFT JOIN cargos c ON b.cargo_id = c.id "
            "LEFT JOIN trips t ON b.trip_id = t.id "
            "WHERE b.bidder_id = ? ORDER BY b.created_at DESC", (uid,)).fetchall()]
        # Ставки на МОИ листинги (входящие): грузы (клиент) И рейсы (водитель).
        # Раньше JOIN шёл только на cargos — ставки клиентов на рейс водителя
        # не попадали в incoming_bids вообще, водитель их нигде не видел.
        # COALESCE: маршрут/валюта — от родителя (груз или рейс).
        incoming_bids = [dict(r) for r in c.execute(
            "SELECT b.*, "
            "COALESCE(c.from_city, t.from_city) as cargo_from, "
            "COALESCE(c.to_city, t.to_city) as cargo_to, "
            "COALESCE(c.from_country, t.from_country) AS from_country, "
            "COALESCE(c.to_country, t.to_country) AS to_country, "
            "c.cargo_desc, "
            "COALESCE(c.currency, t.currency) AS currency "
            "FROM bids b "
            "LEFT JOIN cargos c ON b.cargo_id = c.id "
            "LEFT JOIN trips t ON b.trip_id = t.id "
            "WHERE c.owner_id = ? OR t.driver_id = ? "
            "ORDER BY b.created_at DESC", (uid, uid)).fetchall()]
        # Мои сделки. LEFT JOIN на cargos (описание/тип кузова/дата подачи) и на
        # drivers_registration (имя водителя/грузоотправителя) — без JOIN карточка
        # сделки на клиенте «Везут»/«Доставлено» рендерилась без груза, без типа
        # кузова и без имени водителя (трекинг показывал машину без подписи).
        # LEFT JOIN, чтобы сделка не пропадала, если cargo удалён.
        my_deals = [dict(r) for r in c.execute(
            "SELECT d.*, "
            "c.cargo_desc AS cargo_desc, c.cargo_type AS cargo_type, "
            "c.currency AS currency, "
            "c.weight_tons AS weight_tons, c.volume_m3 AS volume_m3, "
            "c.pickup_date AS departure, "
            "CASE WHEN d.from_country_snapshot IS NOT NULL OR d.to_country_snapshot IS NOT NULL "
            "THEN d.from_country_snapshot ELSE COALESCE(c.from_country,t.from_country) END AS from_country, "
            "CASE WHEN d.from_country_snapshot IS NOT NULL OR d.to_country_snapshot IS NOT NULL "
            "THEN d.to_country_snapshot ELSE COALESCE(c.to_country,t.to_country) END AS to_country, "
            "t.truck_type AS truck_type, "
            "dr.full_name AS driver_name, sh.full_name AS shipper_name, "
            "dt.status AS tracking_status, "
            "CASE WHEN d.driver_id = ? AND dt.status = 'pending' THEN 1 ELSE 0 END AS tracking_action_required, "
            "(SELECT m.text FROM chat_messages m WHERE m.room_id = d.chat_room_id "
            " ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message, "
            "(SELECT m.created_at FROM chat_messages m WHERE m.room_id = d.chat_room_id "
            " ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at, "
            "(SELECT m.sender_id FROM chat_messages m WHERE m.room_id = d.chat_room_id "
            " ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_sender_id, "
            "(SELECT COUNT(*) FROM chat_messages m WHERE m.room_id = d.chat_room_id "
            " AND m.is_read = 0 AND m.sender_id != ? AND m.sender_id != 'system') AS unread_count "
            "FROM deals d "
            "LEFT JOIN cargos c ON d.cargo_id = c.id "
            "LEFT JOIN trips t ON d.trip_id = t.id "
            "LEFT JOIN drivers_registration dr ON dr.id = d.driver_id "
            "LEFT JOIN drivers_registration sh ON sh.id = d.shipper_id "
            "LEFT JOIN deal_tracking dt ON dt.deal_id = d.id "
            "WHERE d.shipper_id = ? OR d.driver_id = ? "
            "ORDER BY d.created_at DESC",
            (uid, uid, uid, uid)).fetchall()]

    for cargo in my_cargos:
        try:
            cargo["photos"] = _sign_cargo_photos(json.loads(cargo.get("photos") or "[]"))
        except Exception:
            cargo["photos"] = []

    # Для вкладки «Предложения»: к каждому грузу — количество живых ставок,
    # минимальная цена и время самой свежей ставки. Фронт группирует по cargo.
    cargo_ids = [cg["id"] for cg in my_cargos]
    active_bids_by_cargo = {}
    if cargo_ids:
        with get_conn() as c2:
            ph = ",".join("?" * len(cargo_ids))
            rows = c2.execute(
                f"SELECT cargo_id, COUNT(*) AS cnt, MIN(amount) AS min_price, "
                f"MAX(created_at) AS latest_bid_at "
                f"FROM bids WHERE cargo_id IN ({ph}) AND status IN ('pending','countered') "
                f"GROUP BY cargo_id",
                cargo_ids,
            ).fetchall()
            for r in rows:
                active_bids_by_cargo[r["cargo_id"]] = {
                    "active_bids_count": r["cnt"],
                    "min_bid_price": r["min_price"],
                    "latest_bid_at": r["latest_bid_at"],
                }
    for cargo in my_cargos:
        ab = active_bids_by_cargo.get(cargo["id"], {})
        cargo["active_bids_count"] = ab.get("active_bids_count", 0)
        cargo["min_bid_price"] = ab.get("min_bid_price")
        cargo["latest_bid_at"] = ab.get("latest_bid_at")

    return {
        "my_cargos": my_cargos,
        "my_trips": my_trips,
        "my_bids": my_bids,
        "incoming_bids": incoming_bids,
        "my_deals": my_deals,
    }


# ═══ Drivers list (approved, для клиентов) ═══

@mp_router.get("/drivers")
def list_drivers(truck_type: str = "", limit: int = 30):
    """Список одобренных водителей с авто — для раздела 'Машины'."""
    where = ["status = 'approved'", "vehicle_type IS NOT NULL"]
    params = []
    if truck_type:
        where.append("vehicle_type = ?")
        params.append(truck_type)

    with get_conn() as c:
        rows = c.execute(f"""
            SELECT id, phone, full_name, vehicle_type, vehicle_brand, vehicle_plate,
                   vehicle_year, vehicle_capacity_kg, security_score, security_color,
                   vehicle_photo_url, cabin_photo_url
            FROM drivers_registration
            WHERE {' AND '.join(where)}
            ORDER BY security_score DESC LIMIT ?
        """, (*params, limit)).fetchall()

    from database import reviews_dal
    from services import file_signing
    result = []
    for r in rows:
        d = dict(r)
        # Рейтинг
        summary = reviews_dal.get_rating_summary(d["id"])
        d["rating"] = summary.get("average", 0)
        d["reviews_count"] = summary.get("count", 0)
        # Фото фуры — клиент должен видеть машину перед сделкой. Отдаём
        # ПОДПИСАННЫЕ ссылки (не raw ключи), сырые поля убираем.
        photos = []
        for key in (d.pop("vehicle_photo_url", None), d.pop("cabin_photo_url", None)):
            signed = file_signing.sign(key)
            if signed:
                photos.append(signed)
        d["vehicle_photos"] = photos
        d.pop("phone", None)  # не отдаём контакт
        result.append(d)
    return {"drivers": result, "total": len(result)}


# ═══ Trip Status ═══

@mp_router.patch("/trips/{trip_id}/status")
def update_trip_status(trip_id: str, new_status: str, user=Depends(require_active_level(1))):
    """Обновить статус рейса: active → booked → in_transit → delivered.

    Пре-мёрдж ревью (05.08.2026, P0-БЛОКЕР, независимый adversarial review):
    раньше синхронизировал deals.status НАПРЯМУЮ blind UPDATE'ом, в ПОЛНЫЙ
    ОБХОД actor-FSM/country-guard из update_deal_status — водитель мог одним
    PATCH сюда перескочить accepted→delivered, включая международный
    маршрут БЕЗ at_border, обнуляя весь смысл P0-2/P0-3 (оба фикса живут
    только в соседнем эндпоинте, этот путь их не знал вообще). Теперь синк
    идёт через ОБЩУЮ _transition_deal() — обойти проверку через этот
    legacy-путь больше нельзя, т.к. валидация одна на оба места. Невалидный
    (по FSM/country) синк не роняет сам trip-статус (best-effort legacy-
    совместимость — фронт этот эндпоинт не вызывает, см. аудит) — просто
    пропускается, с явным логом, а не тихо.
    """
    VALID = ["active", "booked", "in_transit", "delivered", "cancelled"]
    if new_status not in VALID:
        raise HTTPException(status_code=400, detail=f"Допустимые статусы: {', '.join(VALID)}")
    deal_event_handled = False
    with get_conn() as c:
        trip = c.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if not trip:
            raise HTTPException(status_code=404)
        if trip["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Только водитель может менять статус")
        # Track B (2026-09-10): confirmed gap (found during the independent
        # P0 re-review of fix/p0-deal-bid-race-20260910) -- "active" and
        # "booked" are NOT in _TRIP_TO_DEAL below, so they never went
        # through _transition_deal()'s FSM/actor validation at all; the
        # unconditional UPDATE two lines below would let a driver silently
        # reset an already-dealt trip back to "active", re-listing it in
        # the public feed while the deal is still live. A second shipper's
        # subsequent accept_bid would then only be stopped by the raw
        # deals.trip_id UNIQUE index as an unhandled sqlite3.IntegrityError
        # (500), not a clean rejection. Same canonical active-deal guard as
        # unpublish_trip/delete_cargo/unpublish_cargo -- fail closed with a
        # real 409 before the trip status can move at all.
        if new_status in ("active", "booked") and _active_deal_exists(c, trip_id=trip_id):
            raise HTTPException(
                status_code=409,
                detail={
                    "error": "ACTIVE_DEAL_EXISTS",
                    "message": "Нельзя вернуть рейс в этот статус: сделка уже в работе",
                },
            )
        c.execute("UPDATE trips SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (new_status, trip_id))
        _TRIP_TO_DEAL = {"in_transit": "in_progress", "delivered": "delivered", "cancelled": "cancelled"}
        if new_status in _TRIP_TO_DEAL:
            deal_row = c.execute(
                "SELECT * FROM deals WHERE trip_id = ? "
                "AND (status NOT IN ('delivered','cancelled') "
                "OR (status = 'delivered' AND status = ?))",
                (trip_id, _TRIP_TO_DEAL[new_status]),
            ).fetchone()
            if deal_row:
                import uuid as _uuid2
                deal = dict(deal_row)
                request_id = _uuid2.uuid4().hex[:12]
                try:
                    _transition_deal(c, deal, _TRIP_TO_DEAL[new_status], user["id"], request_id)
                    # Canonical outbox владеет событием, включая идемпотентный повтор.
                    deal_event_handled = True
                except DealTransitionError as e:
                    print(
                        f"[deal-fsm] update_trip_status: sync SKIPPED (legacy-путь не может обойти FSM) "
                        f"trip={trip_id} deal={deal['id']} {deal.get('status')}->{_TRIP_TO_DEAL[new_status]} "
                        f"reason={e.detail}",
                        flush=True,
                    )

    # Push + InApp notification
    try:
        from api.notifications import create_notification
        labels = {"booked": "📦 Груз принят", "in_transit": "🚛 В пути", "delivered": "✅ Доставлен"}
        if not deal_event_handled and new_status in labels and trip["booked_by"]:
            _turl = f"/trips/{trip_id}"
            send_to_user(trip["booked_by"], labels[new_status], f"{trip['from_city']}→{trip['to_city']}", url=_turl)
            create_notification(trip["booked_by"], "trip_status", labels[new_status],
                                f"Рейс {trip['from_city']}→{trip['to_city']}: {new_status}", "🚛", url=_turl)
    except Exception:
        pass

    return {"ok": True, "status": new_status}


# ═══ Driver Profile (public) ═══

@mp_router.get("/driver-profile/{driver_id}")
def driver_profile(driver_id: str):
    """Публичный профиль водителя — авто, рейтинг, рейсы."""
    with get_conn() as c:
        d = c.execute("""
            SELECT id, full_name, vehicle_type, vehicle_brand, vehicle_plate, vehicle_year,
                   vehicle_capacity_kg, security_score, security_color, created_at
            FROM drivers_registration WHERE id = ? AND status = 'approved'
        """, (driver_id,)).fetchone()
    if not d:
        raise HTTPException(status_code=404, detail="Водитель не найден")

    d = dict(d)

    # Рейтинг
    from database import reviews_dal
    d["rating"] = reviews_dal.get_rating_summary(driver_id)

    # Активные рейсы
    with get_conn() as c:
        trips = c.execute(
            "SELECT id, from_city, to_city, truck_type, price, departure, status FROM trips WHERE driver_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 10",
            (driver_id,),
        ).fetchall()
    d["trips"] = [dict(t) for t in trips]

    # Последние отзывы
    d["reviews"] = reviews_dal.get_reviews_for(driver_id, limit=5)

    return d


def _ensure_chat_room_inline(c, user_a: str, user_b: str, cargo_id, trip_id, bid_id=None) -> str:
    """Variant B: КАНОНИЧЕСКАЯ комната сделки на открытом conn (в транзакции
    вызывающего, без отдельного write-lock). Ключ = deal_key (cargo/trip +
    отсортированная пара) — паритет с api.chat. user_b трактуется как владелец
    (cargo owner / driver рейса), user_a — откликнувшийся (bidder)."""
    p1, p2 = sorted([user_a, user_b])
    if cargo_id:
        dk = f"c:{cargo_id}:{p1}:{p2}"
    elif trip_id:
        dk = f"t:{trip_id}:{p1}:{p2}"
    else:
        dk = f"p:{p1}:{p2}"
    row = c.execute("SELECT id FROM chat_rooms WHERE deal_key = ?", (dk,)).fetchone()
    if row:
        if bid_id:
            c.execute("UPDATE chat_rooms SET bid_id = COALESCE(bid_id, ?) WHERE id = ?", (bid_id, row["id"]))
        return row["id"]
    rid = new_id()
    c.execute(
        "INSERT INTO chat_rooms (id, participant_1, participant_2, owner_id, bidder_id, bid_id, cargo_id, trip_id, deal_key) "
        "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(deal_key) DO NOTHING",
        (rid, p1, p2, user_b, user_a, bid_id, cargo_id, trip_id, dk),
    )
    row = c.execute("SELECT id FROM chat_rooms WHERE deal_key = ?", (dk,)).fetchone()
    return row["id"] if row else rid


def _notify_rejected_siblings(rejected_siblings):
    """Уведомить авторов перебитых ставок, что их предложение отклонено при
    accept выигравшей ставки. Раньше сайд-ставки гасились молча (auto-reject
    в _finalize_accept_inline) — биддер видел «pending», а по факту его уже
    отклонили. Вызывается ПОСЛЕ коммита accept-транзакции."""
    if not rejected_siblings:
        return
    try:
        from api.notifications import create_notification
    except Exception:
        create_notification = None
    for sib in rejected_siblings:
        try:
            with get_conn() as _cc:
                _cur = _bid_currency(_cc, sib)
            if sib.get("cargo_id"):
                url = f"/cargos/{sib['cargo_id']}"
            elif sib.get("trip_id"):
                url = f"/trips/{sib['trip_id']}"
            else:
                url = "/"
            params = {"amount": _money(sib.get("amount"), _cur)}
            title, text = push_i18n.push_text("bid_not_selected", push_gateway.get_recipient_locale(sib["bidder_id"]), **params)
            event_key = f"bid:{sib['id']}:rejected"
            if create_notification:
                try:
                    create_notification(sib["bidder_id"], "bid_rejected", title, text, "❌", url=url, event_key=event_key)
                except Exception:
                    pass
            try:
                send_to_user(sib["bidder_id"], title, text, url=url, kind="bid",
                             data={"event_key": event_key, "event": "bid.rejected", "bid_id": sib["id"],
                                   "i18n_event": "bid_not_selected", "i18n_params": params})
            except Exception:
                pass
            # P3-fix: след в чате проигравшего биддера — но только если комната
            # УЖЕ существует (торг/контр её создавали). Пустую не плодим.
            try:
                with get_conn() as _cc2:
                    owner_id = _cargo_or_trip_owner_id(_cc2, sib)
                    if owner_id:
                        _p1, _p2 = sorted([sib["bidder_id"], owner_id])
                        if sib.get("cargo_id"):
                            _dk = f"c:{sib['cargo_id']}:{_p1}:{_p2}"
                        elif sib.get("trip_id"):
                            _dk = f"t:{sib['trip_id']}:{_p1}:{_p2}"
                        else:
                            _dk = f"p:{_p1}:{_p2}"
                        _rr = _cc2.execute("SELECT id FROM chat_rooms WHERE deal_key = ?", (_dk,)).fetchone()
                        if _rr:
                            _cc2.execute(
                                "INSERT INTO chat_messages (room_id, sender_id, text) VALUES (?,?,?)",
                                (_rr["id"], "system", title),
                            )
                            _cc2.execute(
                                "UPDATE chat_rooms SET last_message = ?, last_at = CURRENT_TIMESTAMP WHERE id = ?",
                                (title[:50], _rr["id"]),
                            )
            except Exception:
                pass
        except Exception:
            pass


def _vehicle_snapshot_for_deal(c, driver_id: str, *, vehicle_id: str | None = None, trip_id: str | None = None) -> dict:
    """Resolve one canonical vehicle for the deal. Never use legacy profile.vehicle_plate.

    Priority: explicit bid vehicle -> trip.vehicle_id -> the driver's only saved vehicle.
    If multiple saved vehicles exist and none is bound, fail closed by returning empty data.
    """
    resolved = vehicle_id
    try:
        if not resolved and trip_id:
            row = c.execute("SELECT vehicle_id FROM trips WHERE id = ?", (trip_id,)).fetchone()
            resolved = row["vehicle_id"] if row else None
        if not resolved:
            rows = c.execute(
                "SELECT id FROM vehicles WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT 2",
                (driver_id,),
            ).fetchall()
            if len(rows) == 1:
                resolved = rows[0]["id"]
        if not resolved:
            return {}
        v = c.execute(
            "SELECT id, license_plate, vehicle_registration_country_code, make, model "
            "FROM vehicles WHERE id = ? AND owner_user_id = ?",
            (resolved, driver_id),
        ).fetchone()
        if not v:
            return {}
        return dict(v)
    except sqlite3.OperationalError:
        # Unit/rollback compatibility with a pre-vehicles/pre-vehicle_id schema.
        return {}


def _finalize_accept_inline(c, user, bid: dict, final_amount, expected_status: str = "pending"):
    """Shared accept logic used by accept_bid and counter/accept.

    Runs inside an open SQLite transaction (`with get_conn() as c:`).
    Authorises the user, updates linked cargo/trip, marks the winning bid
    as accepted (auto-rejecting siblings), creates a chat_room and a deal.

    `expected_status` (P0, аудит 2026-09-10): the ONE status the caller
    itself already verified via its own precondition check just before
    calling in — accept_bid only ever calls this with a bid it just saw as
    'pending' (it explicitly 409s on 'countered' bids earlier); accept_counter
    only ever calls it with a bid it just saw as 'countered'. The write guard
    below must match that SAME precondition, not a blanket
    "pending OR countered" for both callers — that blanket guard was itself
    a race: decline_counter/cancel_counter_as_owner concurrently flipping a
    'countered' bid back to 'pending' (also fixed this same date, see their
    conditional UPDATEs) would let a racing accept_counter's write still
    match `status IN ('pending','countered')` and silently "accept" a
    counter-offer round that had just been withdrawn/declined by the other
    side — found via the concurrency regression matrix (scenario F/G), not
    the original report. Matrix scenarios F/G in
    tests/test_p0_deal_bid_race.py regression-cover exactly this.

    Returns: dict(deal_id, chat_room_id, from_city, to_city, shipper_id, driver_id)
    """
    if not c.in_transaction:
        c.execute("BEGIN IMMEDIATE")
    route_countries = None
    bid_id = bid["id"]
    if bid["bidder_id"] == user["id"]:
        raise HTTPException(status_code=403, detail="Нельзя принять собственное предложение")
    shipper_id = user["id"]
    driver_id = bid["bidder_id"]
    from_city, to_city = "", ""

    if bid["cargo_id"]:
        cargo = c.execute(
            "SELECT id, status, owner_id, taken_by, from_city, to_city, pickup_date, published_at, created_at, from_country, to_country FROM cargos WHERE id = ?", (bid["cargo_id"],)
        ).fetchone()
        if not cargo or cargo["owner_id"] != user["id"]:
            raise HTTPException(status_code=403)
        _require_current_bid_listing(cargo, c)
        route_countries = route_country_clarification.valid_route(cargo['from_country'], cargo['to_country'])
        # P0 (аудит 2026-09-10): раньше это был безусловный UPDATE — полагались
        # ИСКЛЮЧИТЕЛЬНО на то, что guarded UPDATE ниже по bids.status (и полный
        # rollback транзакции при его провале) в итоге откатит и эту запись
        # тоже. Верно для простого double-accept, но не для восстановления
        # через TOCTOU-гонку в counter_bid/cancel_bid/decline_counter/
        # cancel_counter_as_owner (P0 fix выше): та гонка могла откатить
        # bids.status обратно в 'pending'/'countered' уже ПОСЛЕ того, как
        # cargo стал 'taken' в первом accept — второй, «легитимный на вид»
        # accept_counter/accept_bid тогда проходил guarded UPDATE bids (статус
        # снова pending/countered) и пытался создать ВТОРУЮ deals-запись на
        # уже занятый груз. Явный guard на родительском статусе останавливает
        # это на первом же шаге, а не полагается на то, что где-то ниже
        # что-то ещё упадёт.
        cur = c.execute(
            "UPDATE cargos SET status = 'taken', taken_by = ? WHERE id = ? AND status = 'active'",
            (bid["bidder_id"], bid["cargo_id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Груз уже занят другой сделкой")
        from_city, to_city = cargo["from_city"], cargo["to_city"]

    if bid["trip_id"]:
        trip = c.execute(
            "SELECT id, status, driver_id, booked_by, from_city, to_city, vehicle_id, departure, published_at, created_at, from_country, to_country FROM trips WHERE id = ?", (bid["trip_id"],)
        ).fetchone()
        # P0 (аудит 2026-08-21): раньше здесь был `if trip:` без else —
        # ставка на несуществующий/удалённый рейс проваливалась мимо ВСЕЙ
        # проверки владельца и доходила до создания сделки. Отсутствие
        # объявления — это 404, а не «приму молча».
        if not trip:
            raise HTTPException(status_code=404, detail="Рейс не найден")
        from_city, to_city = trip["from_city"], trip["to_city"]
        shipper_id = bid["bidder_id"]
        driver_id = trip["driver_id"]
        if trip["driver_id"] != user["id"]:
            raise HTTPException(status_code=403)
        _require_current_bid_listing(trip, c)
        trip_countries = route_country_clarification.valid_route(trip['from_country'], trip['to_country'])
        if route_countries is None:
            route_countries = trip_countries
        # P0 (аудит 2026-09-10): тот же guard, что и для cargo выше.
        cur = c.execute(
            "UPDATE trips SET status = 'booked', booked_by = ? WHERE id = ? AND status = 'active'",
            (bid["bidder_id"], bid["trip_id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Рейс уже занят другой сделкой")

    # P0 (аудит 2026-08-21, обход авторизации): вся проверка «я владелец
    # объявления» жила ТОЛЬКО внутри двух `if` выше, а create_bid явно
    # разрешает ставку без cargo_id и без trip_id (см. комментарий там же,
    # «для demo/local грузов»). Реальный клиент такие ставки шлёт:
    # BidModal.js → cargo_id: cargoId || null, trip_id: tripId || null.
    # Итог: ЛЮБОЙ пользователь с level 1 мог принять ЧУЖУЮ непривязанную
    # ставку, стать shipper_id в сделке с её автором и получить доступ в
    # приватный чат + телефон контрагента (GET /deals/{id}.counterparty_phone).
    # Fail-closed: нет объявления — нет владельца — принимать нечего.
    if not bid.get("cargo_id") and not bid.get("trip_id"):
        raise HTTPException(
            status_code=409,
            detail="Ставку без привязки к грузу или рейсу принять нельзя",
        )

    from services.bid_expiry import bid_deadline
    deadline = bid_deadline(bid.get("updated_at"), bid.get("created_at"))
    if deadline is not None and deadline <= datetime.utcnow():
        raise HTTPException(status_code=409, detail="Срок предложения истёк")

    # QA-аудит P0 (double-accept race): раньше WHERE id=? без guard —
    # два одновременных accept (двойной тап «Принять» или параллельный
    # accept двух ставок) оба проходили read-check выше и создавали ДВЕ
    # сделки на один груз. Conditional UPDATE + rowcount закрывает гонку:
    # проигравшая транзакция получает rowcount=0 → 409 → полный rollback
    # (включая UPDATE cargos/trips выше по функции).
    # P0 (аудит 2026-09-10, найдено concurrency-матрицей, сценарий E — не из
    # исходного отчёта): accept_bid зовёт эту функцию с final_amount,
    # прочитанным ДО открытия транзакции (bid["amount"] в самом начале
    # accept_bid). Если update_bid (тоже P0-guarded теперь, но он не трогает
    # status) успевает изменить сумму МЕЖДУ тем чтением и этим UPDATE, старый
    # код тут слепо перезаписывал amount обратно на устаревшее значение —
    # ответ update_bid говорил «успех», а реально созданная сделка молча
    # фиксировала цену ДО правки автора ставки. final_amount=None — сигнал
    # «принять по текущей, а не по когда-то прочитанной цене»: guarded UPDATE
    # трогает только status (держит write lock), а сумму берём СВЕЖЕЙ SELECT
    # сразу после — это гарантированно либо строка ДО гонки (мы победили и
    # держим лок первыми), либо уже применённая чужая правка (она победила и
    # закоммитилась раньше нас). Для accept_counter final_amount всегда
    # конкретное число (согласованная сумма контроффера) — там семантика
    # другая: контроффер — не редактируемое пользователем поле, его пишем
    # как раньше.
    if final_amount is None:
        cur = c.execute(
            "UPDATE bids SET status = 'accepted', updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = ?",
            (bid_id, expected_status),
        )
    else:
        cur = c.execute(
            "UPDATE bids SET amount = ?, status = 'accepted', updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = ?",
            (final_amount, bid_id, expected_status),
        )
    if cur.rowcount == 0:
        raise HTTPException(status_code=409, detail="Ставка уже обработана")
    if final_amount is None:
        final_amount = c.execute("SELECT amount FROM bids WHERE id = ?", (bid_id,)).fetchone()["amount"]
    # Auto-decline siblings: anything still pending OR countered on the same parent.
    # Сначала собираем перебитые ставки (id/bidder/amount) — их авторов надо
    # уведомить после коммита (см. _notify_rejected_siblings).
    _sibs = c.execute(
        "SELECT id, bidder_id, amount, cargo_id, trip_id FROM bids "
        "WHERE (cargo_id = ? OR trip_id = ?) AND id != ? AND status IN ('pending', 'countered')",
        (bid.get("cargo_id"), bid.get("trip_id"), bid_id),
    ).fetchall()
    rejected_siblings = [dict(r) for r in _sibs]
    c.execute(
        "UPDATE bids SET status = 'rejected', updated_at = CURRENT_TIMESTAMP "
        "WHERE (cargo_id = ? OR trip_id = ?) AND id != ? AND status IN ('pending', 'countered')",
        (bid.get("cargo_id"), bid.get("trip_id"), bid_id),
    )
    # P3-fix: пишем событие в ценовой timeline каждой перебитой ставки — иначе
    # у проигравших история обрывалась на «proposed» без финала.
    for _sib in rejected_siblings:
        event_id = _record_price_event(c, _sib["id"], user["id"], "owner", _sib.get("amount"), "rejected", "other_bid_accepted")
        if event_id is None:
            raise HTTPException(status_code=503, detail="Не удалось сохранить причину отклонения предложения")

    chat_room_id = _ensure_chat_room_inline(
        c, shipper_id, driver_id, bid.get("cargo_id"), bid.get("trip_id")
    )

    vehicle_snapshot = _vehicle_snapshot_for_deal(
        c, driver_id, vehicle_id=bid.get("vehicle_id"), trip_id=bid.get("trip_id")
    )
    deal_id = new_id()
    deal_cols = {row["name"] for row in c.execute("PRAGMA table_info(deals)").fetchall()}
    if "currency_snapshot" not in deal_cols:
        # Не принимать ставку без возможности сохранить согласованную валюту.
        # Исключение откатывает также изменения объявления и ставки.
        raise HTTPException(status_code=503, detail="Сервис сделок обновляется. Повторите позже")
    snapshot_cols = {"vehicle_id", "vehicle_plate_snapshot", "vehicle_country_snapshot",
                     "vehicle_make_snapshot", "vehicle_model_snapshot"}
    if snapshot_cols.issubset(deal_cols):
        c.execute(
            """
            INSERT INTO deals (id, cargo_id, trip_id, bid_id, shipper_id, driver_id,
                               vehicle_id, vehicle_plate_snapshot, vehicle_country_snapshot,
                               vehicle_make_snapshot, vehicle_model_snapshot,
                               from_city, to_city, amount, status, chat_room_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (deal_id, bid.get("cargo_id"), bid.get("trip_id"), bid_id,
             shipper_id, driver_id, vehicle_snapshot.get("id"),
             vehicle_snapshot.get("license_plate"), vehicle_snapshot.get("vehicle_registration_country_code"),
             vehicle_snapshot.get("make"), vehicle_snapshot.get("model"),
             from_city, to_city, final_amount, "accepted", chat_room_id),
        )
    else:
        # Rolling-deploy / isolated unit-test compatibility before the migration runs.
        c.execute(
            """INSERT INTO deals (id, cargo_id, trip_id, bid_id, shipper_id, driver_id,
                                  from_city, to_city, amount, status, chat_room_id)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (deal_id, bid.get("cargo_id"), bid.get("trip_id"), bid_id, shipper_id, driver_id,
             from_city, to_city, final_amount, "accepted", chat_room_id),
        )

    # Та же транзакция, что и сумма: последующая отмена и правка объявления
    # не должны менять цену в истории уже заключённой сделки.
    c.execute("UPDATE deals SET currency_snapshot = ? WHERE id = ?",
              (_bid_currency(c, bid), deal_id))
    if route_countries is not None:
        c.execute("UPDATE deals SET from_country_snapshot=?, to_country_snapshot=? WHERE id=?",
                  (*route_countries, deal_id))

    # PR4 — immutable юридическое событие сделки. actor = текущий пользователь
    # (из auth), created_at ставит сервер. Роль actor'а: тот, кто принял ставку,
    # — владелец cargo (client) или driver рейса (driver). Локальный импорт —
    # избегаем циклов (deal_room_dal не тянет marketplace). Сбой записи
    # откатывает сделку вместе с резервированием объявления.
    from database import deal_room_dal
    actor_role = "driver" if bid.get("trip_id") else "client"
    deal_room_dal.create_deal_event(
        "deal.bid_accepted",
        actor_id=user["id"],
        actor_role=actor_role,
        conversation_id=chat_room_id,
        deal_id=deal_id,
        bid_id=bid_id,
        load_id=bid.get("cargo_id"),
        trip_id=bid.get("trip_id"),
        payload={"amount": final_amount, "from_city": from_city, "to_city": to_city},
        conn=c,   # та же открытая транзакция — иначе SQLite write-lock
    )
    # Системный маркер в чат — чтобы Deal Room сразу не был пустым (раньше до
    # первой смены статуса комната открывалась без единого сообщения).
    if chat_room_id:
        _mk = f"🤝 Сделка создана · {final_amount}"
        c.execute(
            "INSERT INTO chat_messages (room_id, sender_id, text) VALUES (?,?,?)",
            (chat_room_id, "system", _mk),
        )
        c.execute(
            "UPDATE chat_rooms SET last_message = ?, last_at = CURRENT_TIMESTAMP WHERE id = ?",
            (_mk[:50], chat_room_id),
        )
    return {
        "deal_id": deal_id,
        "chat_room_id": chat_room_id,
        "from_city": from_city,
        "to_city": to_city,
        "shipper_id": shipper_id,
        "driver_id": driver_id,
        "rejected_siblings": rejected_siblings,
        # P0: the amount actually committed to the deal -- may differ from
        # whatever the caller read before opening the transaction when
        # final_amount was passed as None (see the comment above the guarded
        # UPDATE). Callers must use THIS value for post-commit push/notification
        # text, not a pre-transaction read of bid["amount"].
        "amount": final_amount,
    }


@mp_router.post("/bids/{bid_id}/accept")
def accept_bid(bid_id: str, user=Depends(require_active_level(1))):
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        # Owner cannot accept a bid that is currently countered — driver must
        # accept the counter first.
        if bid["status"] == "countered":
            raise HTTPException(
                status_code=409,
                detail="Сначала водитель должен принять контр-оффер",
            )
        if bid["status"] != "pending":
            raise HTTPException(
                status_code=409,
                detail=f"Ставку нельзя принять в статусе {bid['status']}",
            )
        # final_amount=None: принять по актуальной (не устаревшей) сумме —
        # см. комментарий P0 внутри _finalize_accept_inline.
        result = _finalize_accept_inline(c, user, bid, None)
        # P0: используем реально закоммиченную сумму (могла отличаться от
        # bid["amount"], прочитанного ДО транзакции, если бид успел
        # обновиться гонкой с update_bid — см. _finalize_accept_inline).
        committed_amount = result["amount"]
        # Часть 3: событие — владелец принял ставку (actor=owner).
        event_id = _record_price_event(c, bid_id, user["id"], "owner", committed_amount, "accepted", None)
        if event_id is None:
            raise HTTPException(status_code=503, detail="Не удалось сохранить историю принятия предложения")
        _cur = _bid_currency(c, bid)   # валюта ставки для текста уведомления

        # Уведомления и outbox фиксируются атомарно со сделкой.
        from api.notifications import create_notification
        deal_url = (f"/cargos/{bid['cargo_id']}" if bid.get("cargo_id")
                    else f"/trips/{bid['trip_id']}")
        event_key = f"bid:{bid_id}:accepted"
        amount = _money(committed_amount, _cur)
        recipients = []
        for uid in (result["shipper_id"], result["driver_id"]):
            # То же соединение: get_conn внутри write-транзакции способен
            # запустить очистку и ждать собственную блокировку SQLite.
            locale_row = c.execute(
                "SELECT locale FROM push_devices WHERE user_id=? AND enabled=1 "
                "ORDER BY last_seen_at DESC,id DESC LIMIT 1", (uid,),
            ).fetchone()
            loc = push_i18n.normalize_locale(locale_row["locale"] if locale_row else None)
            i18n_event = "bid_accepted" if uid == bid["bidder_id"] else "bid_accept_confirmed"
            title, text = push_i18n.push_text(i18n_event, loc, amount=amount)
            data = {"event_key": event_key, "event": "bid.accepted", "bid_id": bid_id,
                    "deal_id": result["deal_id"], "i18n_event": i18n_event,
                    "i18n_params": {"amount": amount}}
            push_gateway.enqueue_event(event_key, "bid.accepted", uid,
                {"title": title, "body": text, "data": data, "url": deal_url}, conn=c)
            create_notification(uid, "bid_accepted", title, text, "✅",
                                url=deal_url, event_key=event_key, conn=c)
            recipients.append((uid, title, text, data))

    for uid, title, text, data in recipients:
        try:
            send_to_user(uid, title, text, url=deal_url, kind="bid", data=data)
        except Exception:
            # Worker доставит сохранённое событие после временного сбоя.
            pass

    # Уведомляем авторов перебитых ставок (auto-reject внутри _finalize).
    _notify_rejected_siblings(result.get("rejected_siblings"))

    return {"ok": True, "deal_id": result["deal_id"], "chat_room_id": result["chat_room_id"]}


# ═══ Bid actions: edit / cancel / reject ═══

def _load_bid_or_404(c, bid_id: str) -> dict:
    row = c.execute("SELECT * FROM bids WHERE id = ?", (bid_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Ставка не найдена")
    return dict(row)


def _cargo_or_trip_owner_id(c, bid: dict):
    """Returns the user_id allowed to reject this bid (cargo owner or trip driver)."""
    if bid.get("cargo_id"):
        row = c.execute("SELECT owner_id FROM cargos WHERE id = ?", (bid["cargo_id"],)).fetchone()
        if row:
            return row["owner_id"]
    if bid.get("trip_id"):
        row = c.execute("SELECT driver_id FROM trips WHERE id = ?", (bid["trip_id"],)).fetchone()
        if row:
            return row["driver_id"]
    return None


@mp_router.patch("/bids/{bid_id}")
def update_bid(bid_id: str, body: BidUpdateIn, user=Depends(require_active_level(1))):
    """Bidder edits their own pending bid (amount and/or message)."""
    if body.amount is None and body.message is None:
        raise HTTPException(status_code=400, detail="Укажите amount или message для обновления")
    if body.amount is not None and body.amount <= 0:
        raise HTTPException(status_code=400, detail="amount должен быть > 0")

    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        if bid["bidder_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно редактировать только свою ставку")
        if bid["status"] != "pending":
            raise HTTPException(status_code=409, detail=f"Ставку нельзя изменить в статусе {bid['status']}")

        _require_actionable_bid(c, bid)

        old_amount = bid["amount"]
        new_amount = body.amount if body.amount is not None else old_amount
        # Нижний предел скидки: нельзя ронять ставку до символической суммы
        # (в проде видели «$5333 → $1»). Разрешаем снижать не более чем на 90%
        # от исходной — глубже это ошибка/абьюз, а не торг.
        if body.amount is not None and old_amount and new_amount < old_amount * 0.1:
            raise HTTPException(
                status_code=400,
                detail="Слишком большая скидка: цену нельзя снижать более чем на 90%",
            )
        new_message = body.message if body.message is not None else bid.get("message")

        # P0 (аудит 2026-09-10, TOCTOU race): раньше это был безусловный
        # UPDATE ... WHERE id=? — читали статус отдельным SELECT'ом выше,
        # проверяли в Python, а писали без повторной проверки. Конкурентный
        # accept_bid/accept_counter/cancel_bid, прошедший гонку между тем же
        # чтением и этой записью, тихо перезаписывался — принятая (и уже
        # привязанная к deals-записи) ставка могла снова стать «pending» с
        # чужими amount/message. Conditional UPDATE + rowcount закрывает
        # гонку тем же приёмом, что уже используется в _finalize_accept_inline.
        cur = c.execute(
            "UPDATE bids SET amount = ?, message = ?, updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = 'pending'",
            (new_amount, new_message, bid_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Ставка уже изменена — обновите экран")
        # Часть 3: событие — bidder изменил свою ставку.
        _record_price_event(c, bid_id, user["id"], "bidder", new_amount, "updated", new_message)
        updated = dict(c.execute("SELECT * FROM bids WHERE id = ?", (bid_id,)).fetchone())

    # Discount notification: amount decreased → ping the cargo/trip owner.
    # Stage 52 / P1-11: текст уведомления зависит от роли получателя.
    # - bid на cargo  → owner это client → bidder это водитель.
    # - bid на trip   → owner это driver → bidder это грузовладелец.
    # Иначе на TestFlight build 1 владелец рейса получал «Водитель снизил
    # цену», хотя bidder был грузовладельцем (и наоборот).
    if body.amount is not None and new_amount < old_amount:
        try:
            owner_id = None
            _cur = "USD"
            with get_conn() as c2:
                owner_id = _cargo_or_trip_owner_id(c2, updated)
                _cur = _bid_currency(c2, updated)
            if owner_id:
                recipient_role = "client" if updated.get("cargo_id") else "driver"
                bidder_role_word = "Водитель" if recipient_role == "client" else "Грузовладелец"
                bidder_label = updated.get("bidder_name") or bidder_role_word
                title = f"💰 Скидка: {_money(old_amount, _cur)} → {_money(new_amount, _cur)}"
                text = f"{bidder_label} снизил цену на {_money(old_amount - new_amount, _cur)}"
                if updated.get("cargo_id"):
                    _disc_url = f"/cargos/{updated['cargo_id']}?bid={bid_id}"
                elif updated.get("trip_id"):
                    _disc_url = f"/trips/{updated['trip_id']}?bid={bid_id}"
                else:
                    _disc_url = "/"
                try:
                    send_to_user(owner_id, title, text, url=_disc_url)
                except Exception:
                    pass
                try:
                    from api.notifications import create_notification
                    create_notification(owner_id, "bid", title, text, "💰", url=_disc_url)
                except Exception:
                    pass
        except Exception:
            pass

    return {"ok": True, "bid": updated}


@mp_router.post("/bids/{bid_id}/cancel")
def cancel_bid(bid_id: str, user=Depends(require_active_level(1))):
    """Bidder cancels their own pending or countered bid."""
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        if bid["bidder_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Можно отменить только свою ставку")
        if bid["status"] not in ("pending", "countered"):
            raise HTTPException(status_code=409, detail=f"Ставку нельзя отменить в статусе {bid['status']}")

        _require_actionable_bid(c, bid)

        # P0 (аудит 2026-09-10, TOCTOU race): conditional UPDATE + rowcount —
        # тот же класс гонки, что и в update_bid выше: без повторной проверки
        # статуса при записи cancel_bid мог отменить уже принятую (accepted)
        # ставку, для которой уже создана deals-запись.
        cur = c.execute(
            "UPDATE bids SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status IN ('pending', 'countered')",
            (bid_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Ставка уже обработана — обновите экран")
        # P3-fix: финал в ценовом timeline — раньше отмена не оставляла события.
        cancel_event_id = _record_price_event(c, bid_id, user["id"], "bidder", bid.get("amount"), "cancelled", None)
        # Decrement bids_count safely (never below 0).
        if bid.get("cargo_id"):
            c.execute(
                "UPDATE cargos SET bids_count = MAX(0, bids_count - 1) WHERE id = ?",
                (bid["cargo_id"],),
            )

    # Уведомляем владельца груза/рейса, что биддер отозвал ставку. Раньше отмена
    # проходила молча — владелец видел прежнее число откликов и «висящую» ставку
    # в «Предложениях», не зная, что она уже снята.
    try:
        with get_conn() as _cc:
            owner_id = _cargo_or_trip_owner_id(_cc, bid)
            _cur = _bid_currency(_cc, bid)
        if owner_id:
            if bid.get("cargo_id"):
                back_url = f"/cargos/{bid['cargo_id']}"
            elif bid.get("trip_id"):
                back_url = f"/trips/{bid['trip_id']}"
            else:
                back_url = "/"
            amount = _money(bid['amount'], _cur)
            title, body_text = push_i18n.push_text("bid_cancelled", push_gateway.get_recipient_locale(owner_id), amount=amount)
            event_key = f"bid:{bid_id}:cancelled:{cancel_event_id or 'persisted'}"
            try:
                send_to_user(owner_id, title, body_text, url=back_url, kind="bid",
                             data={"event_key": event_key, "event": "bid.cancelled", "bid_id": bid_id,
                                   "i18n_event": "bid_cancelled", "i18n_params": {"amount": amount}})
            except Exception:
                pass
            try:
                from api.notifications import create_notification
                create_notification(owner_id, "bid_cancelled", title, body_text, "↩️", url=back_url)
            except Exception:
                pass
    except Exception:
        pass

    return {"ok": True, "bid_id": bid_id, "status": "cancelled"}


@mp_router.post("/bids/{bid_id}/reject")
def reject_bid(bid_id: str, user=Depends(require_active_level(1))):
    """Cargo owner or trip owner explicitly rejects a pending or countered bid."""
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        owner_id = _cargo_or_trip_owner_id(c, bid)
        if not owner_id or owner_id != user["id"]:
            raise HTTPException(status_code=403, detail="Только владелец груза/рейса может отклонить ставку")
        if bid["status"] not in ("pending", "countered"):
            raise HTTPException(status_code=409, detail=f"Ставку нельзя отклонить в статусе {bid['status']}")

        _require_actionable_bid(c, bid)

        # P0 (аудит 2026-09-10, TOCTOU race): conditional UPDATE + rowcount.
        cur = c.execute(
            "UPDATE bids SET status = 'rejected', updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status IN ('pending', 'countered')",
            (bid_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Ставка уже обработана — обновите экран")
        # Часть 3: событие — владелец отклонил (actor=owner).
        _record_price_event(c, bid_id, user["id"], "owner", bid.get("amount"), "rejected", None)
        # M2: «отклики» (bids_count) = активные ставки. cancel уже уменьшал
        # счётчик, а reject — нет, из-за чего в ленте число откликов
        # завышалось после отклонений. Симметрично уменьшаем здесь.
        if bid.get("cargo_id"):
            c.execute(
                "UPDATE cargos SET bids_count = MAX(0, bids_count - 1) WHERE id = ?",
                (bid["cargo_id"],),
            )

    # Notify the bidder. Часть 4: deeplink ведёт в чат сделки (не на лист).
    with get_conn() as _cc:
        _cur = _bid_currency(_cc, bid)
        try:
            _rr = _ensure_chat_room_inline(
                _cc, bid["bidder_id"], _cargo_or_trip_owner_id(_cc, bid),
                bid.get("cargo_id"), bid.get("trip_id"), bid_id,
            )
        except Exception:
            _rr = None
    # «Дом заказа»: биддер попадает в карточку СВОЕЙ ставки (груз/рейс),
    # а не в чат — там сразу видно, что ставка отклонена, и можно поставить
    # новую или уйти. Чат — фолбэк, если по какой-то причине нет id.
    if bid.get("cargo_id"):
        back_url = f"/cargos/{bid['cargo_id']}"
    elif bid.get("trip_id"):
        back_url = f"/trips/{bid['trip_id']}"
    elif _rr:
        back_url = f"/chats/{_rr}"
    else:
        back_url = "/"
    # Push-closure track: event_key=bid:{bid_id}:rejected — terminal
    # transition (status can only ever leave 'rejected' never re-enter it),
    # inherently unique/stable.
    loc = push_gateway.get_recipient_locale(bid["bidder_id"])
    title, body_text = push_i18n.push_text("bid_rejected", loc, amount=_money(bid['amount'], _cur))
    event_key = f"bid:{bid_id}:rejected"
    try:
        send_to_user(bid["bidder_id"], title, body_text, url=back_url, kind="bid",
                     data={"event_key": event_key, "event": "bid.rejected", "bid_id": bid_id,
                           "i18n_event": "bid_rejected", "i18n_params": {"amount": _money(bid['amount'], _cur)}})
    except Exception:
        pass
    try:
        from api.notifications import create_notification
        create_notification(bid["bidder_id"], "bid_rejected", title, body_text, "❌", url=back_url, event_key=event_key)
    except Exception:
        pass

    return {"ok": True, "bid_id": bid_id, "status": "rejected"}


# ═══ Counter-offer + chat-before-accept ═══

@mp_router.post("/bids/{bid_id}/counter")
def counter_bid(bid_id: str, body: BidCounterIn, user=Depends(require_active_level(1))):
    """Cargo/trip owner sends a counter-offer to a pending bid."""
    if body.amount is None or body.amount <= 0:
        raise HTTPException(status_code=400, detail="amount должен быть > 0")
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        owner_id = _cargo_or_trip_owner_id(c, bid)
        if not owner_id or owner_id != user["id"]:
            raise HTTPException(status_code=403, detail="Только владелец груза/рейса может отправить контр-оффер")
        if bid["status"] != "pending":
            raise HTTPException(status_code=409, detail=f"Контр-оффер нельзя отправить в статусе {bid['status']}")

        _require_actionable_bid(c, bid)

        # P0 (аудит 2026-09-10, TOCTOU race — исходная находка): раньше этот
        # UPDATE ничего не проверял при записи. Конкурентный accept_bid мог
        # принять ставку между SELECT-проверкой выше и этой записью — тогда
        # counter_bid тихо откатывал только что созданную (deal-backed)
        # accepted-ставку обратно в 'countered', а следующий accept_counter()
        # по тому же bid_id мог создать вторую deals-запись на тот же груз.
        # Conditional UPDATE + rowcount закрывает гонку: проигравший запрос
        # получает чистый 409 и не производит НИКАКИХ побочных эффектов
        # (push/notification блок ниже не выполняется, т.к. исключение
        # прерывает функцию раньше).
        cur = c.execute(
            "UPDATE bids SET status = 'countered', counter_amount = ?, counter_message = ?, "
            "counter_by = 'owner', counter_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = 'pending'",
            (body.amount, body.message, bid_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Ставка уже обработана — обновите экран")
        # Часть 3: событие — владелец прислал контр (actor=owner).
        counter_event_id = _record_price_event(c, bid_id, user["id"], "owner", body.amount, "countered", body.message)
        updated = dict(c.execute("SELECT * FROM bids WHERE id = ?", (bid_id,)).fetchone())

    # «Дом заказа»: контр-оффер ведёт биддера в карточку заказа (там сверху
    # плашка «🔁 Встречная цена X — Принять / Своя цена / Отклонить»), а не
    # сразу в чат. Чат — фолбэк.
    if bid.get("cargo_id"):
        counter_url = f"/cargos/{bid['cargo_id']}?bid={bid_id}"
    elif bid.get("trip_id"):
        counter_url = f"/trips/{bid['trip_id']}?bid={bid_id}"
    else:
        counter_url = "/"
    with get_conn() as c2:
        cur = _bid_currency(c2, bid)
    # A persisted price-event id identifies this counter round even when a
    # counter/cancel/counter cycle happens within one SQLite timestamp tick.
    loc = push_gateway.get_recipient_locale(bid["bidder_id"])
    title, text = push_i18n.push_text("bid_countered", loc, amount=_money(body.amount, cur))
    event_key = f"bid:{bid_id}:countered:{counter_event_id or updated.get('counter_at')}"
    try:
        send_to_user(bid["bidder_id"], title, text, url=counter_url, kind="bid",
                     data={"event_key": event_key, "event": "bid.countered", "bid_id": bid_id,
                           "i18n_event": "bid_countered", "i18n_params": {"amount": _money(body.amount, cur)}})
    except Exception:
        pass
    try:
        from api.notifications import create_notification
        create_notification(bid["bidder_id"], "bid_countered", title, text, "🔁", url=counter_url, event_key=event_key)
    except Exception:
        pass

    return {"ok": True, "bid": updated}


@mp_router.post("/bids/{bid_id}/counter/accept")
def accept_counter(bid_id: str, user=Depends(require_active_level(1))):
    """Bidder accepts the counter-offer; deal/chat are created."""
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        if bid["bidder_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Только автор ставки может принять контр-оффер")
        if bid["status"] != "countered":
            raise HTTPException(status_code=409, detail=f"Нет активного контр-оффера (статус {bid['status']})")
        counter = bid.get("counter_amount")
        if not counter:
            # Defensive: status='countered' without amount means data corruption.
            raise HTTPException(status_code=409, detail="Контр-оффер без суммы")

        # The owner is the user we authorise the accept *as* — load from bid context.
        owner_id = _cargo_or_trip_owner_id(c, bid)
        if not owner_id:
            raise HTTPException(status_code=409, detail="Не найден владелец груза/рейса")
        owner_user = {"id": owner_id}
        result = _finalize_accept_inline(c, owner_user, bid, counter, expected_status="countered")
        # Часть 3: событие — bidder принял контр-оффер (actor=bidder).
        event_id = _record_price_event(c, bid_id, user["id"], "bidder", counter, "accepted", None)
        if event_id is None:
            raise HTTPException(status_code=503, detail="Не удалось сохранить историю принятия предложения")

        # Сначала сохраняем обе доставки в той же транзакции, что и сделку.
        # Сбой процесса после commit не должен терять уведомления.
        agreed_word = "Водитель" if bid.get("cargo_id") else "Грузовладелец"
        if bid.get("cargo_id"):
            deal_url = f"/cargos/{bid['cargo_id']}"
        elif bid.get("trip_id"):
            deal_url = f"/trips/{bid['trip_id']}"
        else:
            deal_url = f"/deals/{result['deal_id']}"
        money = _money(counter, _bid_currency(c, bid))
        from api.notifications import create_notification
        event_key = f"bid:{bid_id}:counter_accepted:{result['deal_id']}"
        data = {"event_key": event_key, "event": "bid.counter_accepted",
                "deal_id": result["deal_id"], "kind": "deal_created", "url": deal_url}
        recipients = (
            (owner_id, "✅ Контр-оффер принят", f"{agreed_word} согласился на {money}. Сделка создана."),
            (bid["bidder_id"], "✅ Сделка создана", f"Цена: {money}"),
        )
        for uid_, title_, text_ in recipients:
            push_gateway.enqueue_event(event_key, "bid.counter_accepted", uid_,
                {"title": title_, "body": text_, "url": deal_url, "kind": "bid", "data": data},
                conn=c)
            create_notification(uid_, "deal_created", title_, text_, "✅",
                                url=deal_url, event_key=event_key, conn=c)

    for uid_, title_, text_ in recipients:
        try:
            send_to_user(uid_, title_, text_, url=deal_url, kind="bid", data=data)
        except Exception:
            # Надёжный worker повторит сохранённое событие.
            pass

    # Уведомляем авторов перебитых ставок (auto-reject внутри _finalize).
    _notify_rejected_siblings(result.get("rejected_siblings"))

    return {"ok": True, "deal_id": result["deal_id"], "chat_room_id": result["chat_room_id"], "amount": counter}


@mp_router.post("/bids/{bid_id}/counter/cancel")
def cancel_counter_as_owner(bid_id: str, user=Depends(require_active_level(1))):
    """Cargo/trip owner отменяет СВОЮ встречную цену. Ставка возвращается в
    pending — теперь owner может принять оригинал одной кнопкой. Дизайн-
    система 2026 (приказ владельца 02.08): «две кнопки: Принять и Отклонить,
    без «отменить встречную» — водитель это не поймёт». Endpoint для того,
    чтобы фронт под капотом делал cancel→accept одним нажатием «Принять $X»."""
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        owner_id = _cargo_or_trip_owner_id(c, bid)
        if not owner_id or owner_id != user["id"]:
            raise HTTPException(status_code=403, detail="Только владелец груза/рейса может отменить свою встречную")
        if bid["status"] != "countered":
            raise HTTPException(status_code=409, detail=f"Нет активной встречной (статус {bid['status']})")
        _require_actionable_bid(c, bid)

        # P0 (аудит 2026-09-10, TOCTOU race): conditional UPDATE + rowcount.
        cur = c.execute(
            "UPDATE bids SET status = 'pending', counter_amount = NULL, counter_message = NULL, "
            "counter_by = NULL, counter_at = NULL, updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = 'countered'",
            (bid_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Ставка уже обработана — обновите экран")
        cancel_counter_event_id = _record_price_event(c, bid_id, user["id"], "owner", bid.get("amount"), "counter_cancelled", None)

    # Counter cancellation changes the bidder's actionable state back to
    # pending. Keep the durable Bell record and push in parity with the other
    # bid transitions; the old endpoint changed only the database row.
    #
    # Push-closure track fix: this previously set data={"event": ...} — but
    # _event_key() in services/push_sender.py reads data["event_key"]
    # specifically ("event" only ever feeds enqueue_event's separate
    # event_type label). That made this call LOOK wired into the durable-
    # outbox/dedup path while never actually being so — enqueue_event's
    # `if event_key:` guard stayed False. Fixed to the correct field name
    # below. `bid['counter_at']` (captured from the ORIGINAL row, before the
    # UPDATE above cleared it) is the same per-round identifier counter_bid()
    # used when this round was created — stable across retries of this
    # exact cancellation, distinct from any later round. Also restores the
    # specific amount the old (pre-53ff5a8f) text included.
    try:
        if bid.get("cargo_id"):
            counter_url = f"/cargos/{bid['cargo_id']}?bid={bid_id}"
        elif bid.get("trip_id"):
            counter_url = f"/trips/{bid['trip_id']}?bid={bid_id}"
        else:
            counter_url = "/"
        with get_conn() as c2:
            _cur = _bid_currency(c2, bid)
        loc = push_gateway.get_recipient_locale(bid["bidder_id"])
        title, body = push_i18n.push_text("bid_counter_cancelled", loc, amount=_money(bid.get("amount"), _cur))
        event_key = f"bid:{bid_id}:counter_cancelled:{cancel_counter_event_id or bid.get('counter_at')}"
        send_to_user(bid["bidder_id"], title, body, url=counter_url,
                     kind="bid_counter_cancelled",
                     data={"event_key": event_key, "event": "bid.counter_cancelled", "bid_id": bid_id,
                           "i18n_event": "bid_counter_cancelled", "i18n_params": {"amount": _money(bid.get("amount"), _cur)}})
        from api.notifications import create_notification
        create_notification(bid["bidder_id"], "bid_countered", title, body, "↩️", url=counter_url, event_key=event_key)
    except Exception:
        pass
    return {"ok": True, "bid_id": bid_id, "status": "pending"}


@mp_router.post("/bids/{bid_id}/counter/decline")
def decline_counter(bid_id: str, user=Depends(require_active_level(1))):
    """Bidder declines the counter; bid returns to 'pending', counter fields cleared."""
    with get_conn() as c:
        bid = _load_bid_or_404(c, bid_id)
        if bid["bidder_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Только автор ставки может отклонить контр-оффер")
        if bid["status"] != "countered":
            raise HTTPException(status_code=409, detail=f"Нет активного контр-оффера (статус {bid['status']})")
        _require_actionable_bid(c, bid)

        # P0 (аудит 2026-09-10, TOCTOU race): conditional UPDATE + rowcount.
        cur = c.execute(
            "UPDATE bids SET status = 'pending', counter_amount = NULL, counter_message = NULL, "
            "counter_by = NULL, counter_at = NULL, updated_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = 'countered'",
            (bid_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=409, detail="Ставка уже обработана — обновите экран")
        # P3-fix: фиксируем отказ от контр-оффера в ценовом timeline.
        decline_event_id = _record_price_event(c, bid_id, user["id"], "bidder", bid.get("amount"), "declined", None) or new_id()

    try:
        owner_id = None
        _cur = "USD"
        with get_conn() as c2:
            owner_id = _cargo_or_trip_owner_id(c2, bid)
            _cur = _bid_currency(c2, bid)
        if owner_id:
            if bid.get("cargo_id"):
                _dc_url = f"/cargos/{bid['cargo_id']}?bid={bid_id}"
            elif bid.get("trip_id"):
                _dc_url = f"/trips/{bid['trip_id']}?bid={bid_id}"
            else:
                _dc_url = "/"
            params = {"amount": _money(bid["amount"], _cur)}
            title, text = push_i18n.push_text("bid_counter_declined", push_gateway.get_recipient_locale(owner_id), **params)
            event_key = f"bid:{bid_id}:counter-declined:{decline_event_id}"
            try:
                from api.notifications import create_notification
                create_notification(owner_id, "bid", title, text, "❌", url=_dc_url, event_key=event_key)
            except Exception:
                pass
            try:
                send_to_user(owner_id, title, text, url=_dc_url, kind="bid",
                             data={"event_key": event_key, "event": "bid.counter_declined", "bid_id": bid_id,
                                   "i18n_event": "bid_counter_declined", "i18n_params": params})
            except Exception:
                pass

    except Exception:
        pass

    return {"ok": True, "bid_id": bid_id, "status": "pending"}


@mp_router.post("/bids/{bid_id}/chat")
def open_chat_for_bid(bid_id: str, user=Depends(require_level(1))):
    """Чат доступен только после принятия ставки (создания сделки).
    До accept — торг идёт через ставки/контрпредложения."""
    raise HTTPException(status_code=409, detail="Чат доступен только после принятия ставки")


# ═══ Deals ═══

@mp_router.get("/deals")
def list_deals(user=Depends(require_level(1))):
    uid = user["id"]
    with get_conn() as c:
        rows = c.execute("""
            SELECT * FROM deals
            WHERE shipper_id = ? OR driver_id = ?
            ORDER BY created_at DESC LIMIT 100
        """, (uid, uid)).fetchall()
    return {"deals": [dict(r) for r in rows]}


class RouteCountryIn(BaseModel):
    model_config = {'extra': 'forbid'}
    from_country: str = Field(min_length=1, max_length=80)
    to_country: str = Field(min_length=1, max_length=80)
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


@mp_router.get("/route-country/validate")
def validate_route_country(from_country: str = Query(default="", max_length=80),
                           to_country: str = Query(default="", max_length=80)):
    international, code = is_international_route(from_country, to_country)
    return {'from_country_code': normalize_country(from_country),
            'to_country_code': normalize_country(to_country),
            'route_country_valid': code == 'ok', 'is_international': international, 'code': code}


@mp_router.post("/cargos/{cargo_id}/route-country")
def clarify_cargo_route(cargo_id: str, body: RouteCountryIn, user=Depends(require_active_level(1))):
    with get_conn() as c:
        return route_country_clarification.clarify_listing(c, 'cargo', cargo_id, user['id'], body.request_id, body.from_country, body.to_country)


@mp_router.post("/trips/{trip_id}/route-country")
def clarify_trip_route(trip_id: str, body: RouteCountryIn, user=Depends(require_active_level(1))):
    with get_conn() as c:
        return route_country_clarification.clarify_listing(c, 'trip', trip_id, user['id'], body.request_id, body.from_country, body.to_country)


@mp_router.post("/deals/{deal_id}/route-country")
def propose_deal_route_country(deal_id: str, body: RouteCountryIn, user=Depends(require_active_level(1))):
    with get_conn() as c:
        return route_country_clarification.propose_deal(c, deal_id, user['id'], body.request_id, body.from_country, body.to_country)


@mp_router.post("/deals/{deal_id}/route-country/{clarification_id}/confirm")
def confirm_deal_route_country(deal_id: str, clarification_id: str, user=Depends(require_active_level(1))):
    with get_conn() as c:
        return route_country_clarification.confirm_deal(c, deal_id, clarification_id, user['id'])


@mp_router.get("/deals/{deal_id}")
def get_deal(deal_id: str, user=Depends(require_level(1))):
    """Return a deal + the cargo/trip context the chat-room UI needs.

    D2 (Maestro P1): historically this returned only the deals row
    (from_city/to_city/amount). The chat-room DealRoomCard also asks for
    `cargo_desc` (for the «Груз» line) and `currency` (for the «Ставка»
    line) and `plate`. Those live on cargos / trips respectively. Joining
    them in once here is cheaper than making the frontend hit two endpoints
    on every Deal Room open."""
    uid = user["id"]
    with get_conn() as c:
        row = c.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        d = dict(row)
        if uid not in (d["shipper_id"], d["driver_id"]):
            raise HTTPException(status_code=403)
        if d.get("currency_snapshot"):
            d["currency"] = d["currency_snapshot"]
            d["currency_source"] = "accepted_snapshot"
        else:
            # У старых сделок снимка нет. Сохраняем совместимость ответа,
            # явно отличая текущую валюту объявления от исторически доказанной.
            # Миграция не подставляет выдуманные значения в старые записи.
            d["currency_source"] = "current_listing_unverified"
        # Cargo enrichment — cargo_desc + currency for the "Ставка" line.
        # 2026-08-19 (P1, независимый release review): + вес груза
        # (weight_tons) — единственная реальная величина массы, которую
        # можно отдать в TruckMap.roadRoute() как vehicle.weight_t, пока
        # анкета регистрации не собирает высоту/ширину/длину/осевую
        # нагрузку тягача (Graphify-gated отдельная задача).
        if d.get("cargo_id"):
            cr = c.execute(
                "SELECT cargo_desc, currency, from_country, to_country, weight_tons FROM cargos WHERE id = ?", (d["cargo_id"],)
            ).fetchone()
            if cr:
                d.setdefault("cargo_desc", cr["cargo_desc"])
                d.setdefault("currency", cr["currency"])
                d.setdefault("from_country", cr["from_country"])
                d.setdefault("to_country", cr["to_country"])
                d.setdefault("cargo_weight_tons", cr["weight_tons"])
        # Trip enrichment — plate (госномер тягача) from drivers_registration
        # + from_country/to_country (нужны фронту для домашний/международный
        # рейс, чтобы решить какая кнопка следующего шага — «На границе» или
        # «Груз доставлен» напрямую, см. ChatScreen.js).
        # + capacity_tons (грузоподъёмность рейса) — тот же P1 фикс, что и
        # cargo_weight_tons выше.
        if d.get("trip_id"):
            tr = c.execute("SELECT driver_id, from_country, to_country, capacity_tons, currency FROM trips WHERE id = ?", (d["trip_id"],)).fetchone()
            if tr:
                d.setdefault("currency", tr["currency"])
                d.setdefault("from_country", tr["from_country"])
                d.setdefault("to_country", tr["to_country"])
                d.setdefault("trip_capacity_tons", tr["capacity_tons"])
                if d.get("vehicle_plate_snapshot"):
                    d.setdefault("plate", d["vehicle_plate_snapshot"])
                elif tr["driver_id"]:
                    snap = _vehicle_snapshot_for_deal(c, tr["driver_id"], trip_id=d.get("trip_id"))
                    if snap.get("license_plate"):
                        d.setdefault("plate", snap["license_plate"])
                        d.setdefault("vehicle_id", snap.get("id"))
                        d.setdefault("vehicle_registration_country_code", snap.get("vehicle_registration_country_code"))
        # Блок 4 (P0-3): нормализованный вердикт по стране — ЕДИНЫЙ источник
        # истины для фронта. Раньше MyTripsScreen.js и TripDetail.js каждый
        # вычисляли "международный/внутренний" по-своему (и TripDetail.js
        # вообще не проверял) — теперь оба обязаны читать готовое поле
        # отсюда, а не пересчитывать сами.
        d.update(route_country_clarification.effective_route(c, d))
        d['route_country_clarification'] = route_country_clarification.deal_state(c, d, uid)
        _intl, _code = is_international_route(d.get("from_country"), d.get("to_country"))
        d["from_country_code"] = normalize_country(d.get("from_country"))
        d["to_country_code"] = normalize_country(d.get("to_country"))
        d["is_international"] = _intl  # true | false | null (не определён)
        d["route_country_valid"] = _code == "ok"
        # Телефон КОНТРАГЕНТА по сделке — для звонка после заключения сделки.
        # Endpoint строго gated (выше 403 для не-участников), поэтому отдать
        # телефон второй стороны безопасно. Технические placeholder-телефоны
        # (guest_/deleted_) не отдаём.
        other_id = d["driver_id"] if uid == d["shipper_id"] else d["shipper_id"]
        if other_id:
            cp_name, cp_phone = _party_contact(c, other_id, d)
            if cp_phone:
                d["counterparty_phone"] = cp_phone
            if cp_name:
                d["counterparty_name"] = cp_name
    # Блок 5 аудита (P1-2): пользователь реально открыл сделку — гасим
    # уведомления, которые вели именно сюда. Статус-уведомления шлют
    # url=/cargos/{id}|/trips/{id} (см. update_deal_status), a bid_accepted/
    # deal_created — url=/deals/{id} — гасим все три варианта, какие есть.
    try:
        from api.notifications import mark_notifications_read_by_urls
        urls = [f"/deals/{deal_id}"]
        if d.get("cargo_id"):
            urls.append(f"/cargos/{d['cargo_id']}")
        if d.get("trip_id"):
            urls.append(f"/trips/{d['trip_id']}")
        mark_notifications_read_by_urls(uid, urls)
    except Exception:
        pass
    return d


# Legacy rows created by older builds used awaiting_confirmation for the
# same business meaning as delivered: the driver has delivered the cargo and
# the shipper still needs to confirm receipt. Keep one canonical server FSM.
_DEAL_STATUS_CANONICAL_MAP = {
    "awaiting_confirmation": "delivered",
}


def _canonical_deal_status(status: str | None) -> str:
    value = status or "accepted"
    return _DEAL_STATUS_CANONICAL_MAP.get(value, value)


#: Аудит Блок 3 (P0-2): переходы ВПЕРЁД по логистике сделки (не отмена)
#: обязаны исполняться только водителем — раньше `uid in (shipper_id,
#: driver_id)` пропускал ЛЮБУЮ из сторон, и грузовладелец мог сам себе
#: подтвердить "Начал рейс"/"На границе"/"Доставлено" без единого действия
#: водителя. cancelled НЕ входит сюда намеренно — см. комментарий ниже про
#: отмену.
_DRIVER_ONLY_TRANSITIONS = {
    ("accepted", "in_progress"),
    ("in_progress", "at_border"),
    ("in_progress", "delivered"),
    ("at_border", "delivered"),
}

# Receiving confirmation and final completion belong exclusively to the
# cargo owner. `received` is an explicit audit state and must never be skipped.
_SHIPPER_ONLY_TRANSITIONS = {
    ("delivered", "received"),
    ("received", "completed"),
}

# Разрешённые переходы. Раньше валидации не было — двойной тап или
# рассинхрон фронта мог перескочить accepted → delivered, минуя «в пути»/
# «на границе». Отмена доступна из любого рабочего статуса; at_border можно
# пропустить (внутренние рейсы без границы) — accepted → delivered нельзя.
_DEAL_FLOW = {
    "accepted":    {"in_progress", "cancelled"},
    "in_progress": {"at_border", "delivered", "cancelled"},
    "at_border":   {"delivered", "cancelled"},
    "delivered":   {"received"},
    "received":    {"completed"},
    "completed":   set(),
    "cancelled":   set(),
}
_DEAL_STATUS_LABELS = {
    "in_progress": "🚛 Рейс начался", "at_border": "🛂 На границе",
    "delivered": "✅ Доставлен — ожидается подтверждение получения",
    "received": "✅ Получение подтверждено",
    "completed": "🤝 Сделка завершена",
    "cancelled": "❌ Отменено",
}


class DealTransitionError(Exception):
    """Пре-мёрдж ревью (05.08.2026, P0-блокер): раньше вся FSM/country-guard/
    actor-проверка жила ТОЛЬКО внутри HTTP-хендлера update_deal_status —
    независимый adversarial-review нашёл, что PATCH /trips/{id}/status
    (update_trip_status, отдельный legacy-эндпоинт ниже) синхронизирует
    deals.status НАПРЯМУЮ, в обход этой валидации целиком (driver мог
    прыгнуть accepted→delivered, включая международный маршрут БЕЗ
    at_border). Вынесено в общую функцию _transition_deal, которую теперь
    вызывают ОБА места — обойти проверку через соседний endpoint больше
    нельзя, т.к. проверка одна на весь модуль, а не дублирована/забыта."""
    def __init__(self, status_code: int, detail):
        self.status_code = status_code
        self.detail = detail


def _record_deal_transition_effects(c, deal, new_status, actor_uid, event_payload):
    """Status, timeline, chat and notification intent share one transaction."""
    from api.notifications import create_notification
    from database import deal_room_dal
    other_id = deal["driver_id"] if actor_uid == deal["shipper_id"] else deal["shipper_id"]
    source = ("cargos", deal["cargo_id"]) if deal.get("cargo_id") else (("trips", deal["trip_id"]) if deal.get("trip_id") else None)
    currency = "USD"
    if source:
        row = c.execute(f"SELECT currency FROM {source[0]} WHERE id = ?", (source[1],)).fetchone()
        currency = (row["currency"] if row else None) or "USD"
    route = f"{deal['from_city']}→{deal['to_city']} · {_money(deal['amount'], currency)}"
    locale_row = c.execute(
        "SELECT locale FROM push_devices WHERE user_id=? AND enabled=1 AND locale IS NOT NULL "
        "ORDER BY last_seen_at DESC, id DESC LIMIT 1", (other_id,),
    ).fetchone()
    locale = push_i18n.normalize_locale(locale_row["locale"] if locale_row else None)
    i18n_event = f"deal_status_{new_status}"
    title, body_txt = push_i18n.push_text(i18n_event, locale, route=route)
    deal_url = f"/cargos/{deal['cargo_id']}" if deal.get("cargo_id") else (f"/trips/{deal['trip_id']}" if deal.get("trip_id") else f"/deals/{deal['id']}")
    event_key = f"deal:{deal['id']}:status:{new_status}"
    data = {"event_key": event_key, "event_id": event_key, "event": f"deal.status.{new_status}",
            "deal_id": deal["id"], "kind": "deal_status", "url": deal_url,
            "i18n_event": i18n_event, "i18n_params": {"route": route}}
    create_notification(other_id, "deal_status", title, body_txt, "🚛", url=deal_url, event_key=event_key, conn=c)
    notification = c.execute(
        "SELECT id FROM notifications WHERE user_id=? AND event_key=?",
        (other_id, event_key),
    ).fetchone()
    data.update(notification_id=notification["id"], notification_event_key=event_key)
    push_gateway.enqueue_event(event_key, "deal_status", other_id,
                               {"title": title, "body": body_txt, "data": data}, conn=c)
    event_id = deal_room_dal.create_deal_event(
        "deal.status_changed", actor_id=actor_uid,
        actor_role="client" if actor_uid == deal["shipper_id"] else "driver",
        conversation_id=deal.get("chat_room_id"), deal_id=deal["id"],
        load_id=deal.get("cargo_id"), trip_id=deal.get("trip_id"), payload=event_payload, conn=c,
    )
    if deal.get("chat_room_id"):
        text = _DEAL_STATUS_LABELS[new_status]
        c.execute("INSERT INTO chat_messages (room_id,sender_id,text,event_id) VALUES (?,'system',?,?)",
                  (deal["chat_room_id"], text, event_id))
        c.execute("UPDATE chat_rooms SET last_message=?,last_at=CURRENT_TIMESTAMP WHERE id=?",
                  (text[:50], deal["chat_room_id"]))


def _transition_deal(c, deal: dict, new_status: str, actor_uid: str, request_id: str,
                     capture_mode: Literal["continuous", "snapshot"] = "continuous") -> dict | None:
    """Единая точка входа для смены deals.status — валидирует и атомарно
    применяет переход. Вызывается ИЗ УЖЕ ОТКРЫТОЙ транзакции (`c` — тот же
    коннект, что открыл вызывающий, чтобы cargos/trips-синк оставался в
    одном commit). Бросает DealTransitionError на любое нарушение (actor/
    FLOW/country/race) — вызывающий сам решает, превращать её в HTTPException
    или проглатывать (см. update_trip_status — там невалидный sync не должен
    ронять сам trip-статус, только пропускаться).

    Возвращает применённый event_payload (для аудит-лога) либо None, если
    переход не понадобился (идемпотентный повтор).
    """
    deal_id = deal["id"]
    raw_status = deal.get("status") or "accepted"
    cur_status = _canonical_deal_status(raw_status)
    if new_status == raw_status or new_status == cur_status:
        return None  # идемпотентно, без шума — уведомление не создаём
    allowed = _DEAL_FLOW.get(cur_status)
    if allowed is not None and new_status not in allowed:
        raise DealTransitionError(409, {
            "error": "INVALID_STATUS_TRANSITION",
            "message": f"Недопустимый переход: {cur_status} → {new_status}",
        })
    # P0-2: actor-aware FSM. "cancelled" продуктово разрешена ОБЕИМ сторонам
    # из любого рабочего статуса (так уже вело себя приложение — см.
    # комментарий у _DRIVER_ONLY_TRANSITIONS выше).
    if (cur_status, new_status) in _DRIVER_ONLY_TRANSITIONS:
        if not deal.get("driver_id") or actor_uid != deal["driver_id"]:
            raise DealTransitionError(403, {
                "error": "ACTION_NOT_ALLOWED_FOR_ROLE",
                "message": "Этот статус может установить только водитель по сделке",
            })
    if (cur_status, new_status) in _SHIPPER_ONLY_TRANSITIONS:
        if not deal.get("shipper_id") or actor_uid != deal["shipper_id"]:
            raise DealTransitionError(403, {
                "error": "ACTION_NOT_ALLOWED_FOR_ROLE",
                "message": "Подтвердить получение может только грузоотправитель по сделке",
            })
    route = route_country_clarification.effective_route(c, deal)
    # _deal_country_guard кидает HTTPException напрямую (историческая
    # сигнатура) — оборачиваем в DealTransitionError, чтобы ОБА вызывающих
    # (update_deal_status и update_trip_status) ловили ЕДИНЫЙ тип исключения
    # и не пришлось дублировать try/except на каждый внутренний источник
    # ошибки. Без этого update_trip_status ловил бы только FLOW/actor-
    # ошибки, а HTTPException из country-guard пролетал бы мимо catch и
    # ронял бы весь запрос вместо best-effort пропуска синка.
    try:
        _deal_country_guard(cur_status, new_status,
                             route["from_country"] if route else None,
                             route["to_country"] if route else None)
    except HTTPException as e:
        raise DealTransitionError(e.status_code, e.detail)
    actor_role_log = "driver" if actor_uid == deal.get("driver_id") else "shipper"
    print(
        f"[deal-fsm] deal={deal_id} actor={actor_uid} role={actor_role_log} "
        f"{cur_status}->{new_status} request_id={request_id}",
        flush=True,
    )
    # Пре-мёрдж ревью: SELECT-then-UPDATE без блокировки строки — гонка двух
    # одновременных PATCH с разными new_status давала ДВА HTTP 200 в 60%
    # прогонов (adversarial review, 18/30). Conditional UPDATE (WHERE status
    # = <тот, что мы только что прочитали>) атомарно проверяет, что статус
    # не изменился под нами; rowcount=0 → кто-то нас обогнал — сообщаем 409,
    # а не тихо перезаписываем чужой уже закоммиченный результат.
    cur = c.execute(
        "UPDATE deals SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?",
        (new_status, deal_id, raw_status),
    )
    if cur.rowcount == 0:
        raise DealTransitionError(409, {
            "error": "STATUS_CHANGED_CONCURRENTLY",
            "message": "Статус сделки уже изменён другим запросом — обновите и попробуйте снова",
        })
    if cur_status == "accepted" and new_status == "in_progress":
        # «Начать рейс» — единое действие водителя: вместе со статусом
        # сервер включает отслеживание. Отдельного запроса грузоотправителя
        # и отдельного GPS-согласия в продуктовой логике больше нет.
        c.execute("DELETE FROM deal_locations WHERE deal_id = ?", (deal_id,))
        c.execute(
            "INSERT INTO deal_tracking "
            "(deal_id, status, requested_by, requested_at, responded_at, stopped_at, locked_at, completed_at, capture_mode, updated_at) "
            "VALUES (?, 'active', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP, NULL, ?, CURRENT_TIMESTAMP) "
            "ON CONFLICT(deal_id) DO UPDATE SET status='active', requested_by=excluded.requested_by, "
            "requested_at=CURRENT_TIMESTAMP, responded_at=CURRENT_TIMESTAMP, stopped_at=NULL, "
            "locked_at=CURRENT_TIMESTAMP, completed_at=NULL, capture_mode=excluded.capture_mode, updated_at=CURRENT_TIMESTAMP",
            (deal_id, actor_uid, capture_mode),
        )
        c.execute(
            "INSERT INTO deal_tracking_events (deal_id, event_type, actor_id) VALUES (?, 'tracking_started_with_trip', ?)",
            (deal_id, actor_uid),
        )
    # Delivery is not completion. Keep the cargo reserved/taken until the
    # shipper has explicitly confirmed receipt and the deal is completed.
    if new_status == "completed" and deal.get("cargo_id"):
        c.execute("UPDATE cargos SET status = 'completed' WHERE id = ?", (deal["cargo_id"],))
    elif new_status == "cancelled" and deal.get("cargo_id"):
        c.execute("UPDATE cargos SET status = 'active', taken_by = NULL WHERE id = ?", (deal["cargo_id"],))
    _DEAL_TO_TRIP = {
        "in_progress": "in_transit",
        "at_border": "in_transit",
        "delivered": "delivered",
        "received": "delivered",
        "completed": "completed",
        "cancelled": "cancelled",
    }
    if deal.get("trip_id") and new_status in _DEAL_TO_TRIP:
        c.execute("UPDATE trips SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                   (_DEAL_TO_TRIP[new_status], deal["trip_id"]))
    # Once cargo is picked up, GPS evidence belongs to the deal. Delivery keeps
    # the tracking row active long enough for both parties to inspect the last
    # point, but terminal completion/cancellation must stop tracking
    # semantically as well. In all cases preserve the last point and consent
    # record as evidence. A pre-pickup cancellation stays private.
    if new_status in ("delivered", "cancelled"):
        c.execute(
            "UPDATE deal_tracking SET completed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP "
            "WHERE deal_id = ? AND locked_at IS NOT NULL",
            (deal_id,),
        )
        if new_status == "cancelled":
            c.execute(
                "UPDATE deal_tracking SET status='stopped', stopped_at=COALESCE(stopped_at, CURRENT_TIMESTAMP), "
                "updated_at=CURRENT_TIMESTAMP WHERE deal_id = ? AND locked_at IS NOT NULL",
                (deal_id,),
            )
        if cur_status == "accepted":
            c.execute("DELETE FROM deal_locations WHERE deal_id = ?", (deal_id,))
    if new_status == "completed":
        c.execute(
            "UPDATE deal_tracking SET status='stopped', stopped_at=COALESCE(stopped_at, CURRENT_TIMESTAMP), "
            "completed_at=COALESCE(completed_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP "
            "WHERE deal_id = ? AND locked_at IS NOT NULL",
            (deal_id,),
        )
    event_payload = {"status": new_status, "old_status": cur_status, "request_id": request_id}
    if new_status == "cancelled" and cur_status in ("in_progress", "at_border"):
        event_payload["mid_transit_cancel"] = True
    _record_deal_transition_effects(c, deal, new_status, actor_uid, event_payload)
    return event_payload


@mp_router.patch("/deals/{deal_id}/status")
def update_deal_status(deal_id: str, new_status: str,
                       user=Depends(require_active_level(1)),
                       capture_mode: Literal["continuous", "snapshot"] = "continuous"):
    # Этап-хаб заказа: добавлен промежуточный статус at_border («На границе») —
    # ключевой для коридора Китай↔КЗ. Порядок: accepted → in_progress →
    # at_border → delivered (cancelled — из любого рабочего).
    VALID = ["accepted", "in_progress", "at_border", "delivered", "received", "completed", "cancelled"]
    if new_status not in VALID:
        raise HTTPException(status_code=400, detail={
            "error": "INVALID_STATUS",
            "message": f"Допустимые статусы: {', '.join(VALID)}",
        })
    uid = user["id"]
    import uuid as _uuid
    request_id = _uuid.uuid4().hex[:12]
    with get_conn() as c:
        row = c.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404)
        deal = dict(row)
        if uid not in (deal["shipper_id"], deal["driver_id"]):
            raise HTTPException(status_code=403)
        cur_status_before = _canonical_deal_status(deal.get("status") or "accepted")
        try:
            event_payload = _transition_deal(c, deal, new_status, uid, request_id, capture_mode)
        except DealTransitionError as e:
            raise HTTPException(status_code=e.status_code, detail=e.detail)
        if event_payload is None:
            return {"ok": True, "status": new_status}  # идемпотентно
        cur_status = cur_status_before
    # Durable effects already committed. Immediate delivery is optional;
    # the existing outbox worker retries after network/provider failures.
    try:
        other_id = deal["driver_id"] if uid == deal["shipper_id"] else deal["shipper_id"]
        event_key = f"deal:{deal_id}:status:{new_status}"
        with get_conn() as c2:
            pending = c2.execute("SELECT payload FROM push_outbox WHERE event_id=? AND recipient_user_id=?", (event_key, other_id)).fetchone()
        if pending:
            payload = json.loads(pending["payload"])
            send_to_user(other_id, payload["title"], payload["body"], url=payload["data"]["url"], kind="deal_status", data=payload["data"])
    except Exception as exc:
        print(f"[deal-fsm] status delivery queued for retry ({type(exc).__name__})", flush=True)
    return {"ok": True, "status": new_status}


# ═══ GPS сделки: автоматически на время активного рейса ═══

_TRACKING_DEAL_STATUSES = ("accepted", "in_progress", "at_border")


def _tracking_payload(c, deal_id: str) -> dict:
    row = c.execute(
        "SELECT status, requested_by, requested_at, responded_at, stopped_at, locked_at, completed_at, last_signal_at, capture_mode, updated_at "
        "FROM deal_tracking WHERE deal_id = ?",
        (deal_id,),
    ).fetchone()
    if not row:
        return {"status": "not_requested"}
    return dict(row)


def _tracking_system_message(deal: dict, text: str) -> None:
    """Best-effort event in the existing deal chat.

    The permission itself is stored server-side in deal_tracking. The message
    is only a visible audit trail for the two participants and must never make
    the consent flow fail if an old database does not yet have chat tables.
    """
    try:
        with get_conn() as c:
            room_id = deal.get("chat_room_id")
            # Some legacy deals were created before chat_room_id was filled.
            # Do not silently lose a GPS request: recover the existing private
            # room between the same two participants and repair the link.
            if not room_id:
                room = c.execute(
                    "SELECT id FROM chat_rooms WHERE "
                    "((participant_1=? AND participant_2=?) OR (participant_1=? AND participant_2=?)) "
                    "AND (cargo_id=? OR trip_id=?) ORDER BY last_at DESC LIMIT 1",
                    (deal.get("shipper_id"), deal.get("driver_id"),
                     deal.get("driver_id"), deal.get("shipper_id"),
                     deal.get("cargo_id"), deal.get("trip_id")),
                ).fetchone()
                room_id = room["id"] if room else None
                if room_id:
                    c.execute("UPDATE deals SET chat_room_id=COALESCE(chat_room_id, ?) WHERE id=?", (room_id, deal.get("id")))
            if not room_id:
                return
            c.execute(
                "INSERT INTO chat_messages (room_id, sender_id, text) VALUES (?,?,?)",
                (room_id, "system", text),
            )
            c.execute(
                "UPDATE chat_rooms SET last_message = ?, last_at = CURRENT_TIMESTAMP WHERE id = ?",
                (text[:120], room_id),
            )
    except Exception:
        pass


def _tracking_notify(user_id: str, event: str, deal_id: str, kind: str, event_key: str) -> None:
    """Create in-app + native/web push after the DB transaction is committed.

    Push-closure track: `title`/`body` are now looked up via push_i18n
    (localized to the recipient) instead of being passed in pre-built RU
    text by every caller. `event_key` is REQUIRED (no default) — every
    caller below derives it from a freshly-inserted deal_tracking_events row
    id, since request/approve/decline/stop can each legitimately happen
    more than once per deal (comment previously here: "Do not reuse a
    permanent key by deal: a later, explicit re-request must create a fresh
    notification" — still true, just now satisfied via a real per-event
    identity instead of no dedup key at all).
    A tap must open the exact Deal Room with the consent controls, not a
    general list where the driver has to guess where to continue.
    """
    loc = push_gateway.get_recipient_locale(user_id)
    title, body = push_i18n.push_text(event, loc)
    try:
        from api.notifications import create_notification
        create_notification(user_id, kind, title, body, "📍", url=f"/deals/{deal_id}?action=tracking",
                            event_key=event_key)
    except Exception:
        pass
    try:
        from services import push_sender
        push_sender.send(user_id, title, body, kind=kind,
                         data={"deal_id": deal_id, "action": "tracking",
                               "event_key": event_key, "event": event,
                               "i18n_event": event, "i18n_params": {}},
                         url=f"/deals/{deal_id}?action=tracking")
    except Exception:
        pass


class TrackingDecisionIn(BaseModel):
    decision: str


# GPS loss notifications are derived only from the real deal_tracking
# last_signal_at heartbeat written by update_deal_location(). The threshold is
# intentionally a QA/product value until the deployed background interval is
# confirmed; it is not enabled by changing the provider mode.
GPS_LOST_THRESHOLD_MINUTES = 20


def _latest_gps_signal_marker(c, deal_id: str) -> Optional[str]:
    row = c.execute(
        "SELECT event_type FROM deal_tracking_events WHERE deal_id=? AND event_type IN ('gps_lost','gps_restored') ORDER BY id DESC LIMIT 1",
        (deal_id,),
    ).fetchone()
    return row["event_type"] if row else None


def check_gps_heartbeats_job() -> dict:
    """Emit one lost event per stale active-trip episode."""
    fired = 0
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        stale = c.execute(
            """SELECT dt.deal_id, d.shipper_id FROM deal_tracking dt
               JOIN deals d ON d.id = dt.deal_id
               WHERE dt.status = 'active' AND dt.capture_mode = 'continuous'
                 AND d.status IN ('in_progress', 'at_border')
                 AND dt.last_signal_at IS NOT NULL
                 AND dt.last_signal_at <= datetime(CURRENT_TIMESTAMP, ?)""",
            (f"-{GPS_LOST_THRESHOLD_MINUTES} minutes",),
        ).fetchall()
        to_notify = []
        for row in stale:
            if _latest_gps_signal_marker(c, row["deal_id"]) == "gps_lost":
                continue
            _ev = c.execute(
                "INSERT INTO deal_tracking_events (deal_id, event_type, actor_id) VALUES (?, 'gps_lost', NULL)",
                (row["deal_id"],),
            )
            to_notify.append((row["deal_id"], row["shipper_id"], _ev.lastrowid))
        c.commit()
    for deal_id, shipper_id, ev_id in to_notify:
        if shipper_id:
            _tracking_notify(shipper_id, "gps_lost", deal_id, "gps_lost",
                             event_key=f"deal:{deal_id}:gps_lost:{ev_id}")
            fired += 1
    return {"checked": len(stale), "fired": fired}


@mp_router.get("/deals/{deal_id}/tracking")
def get_deal_tracking(deal_id: str, user=Depends(require_level(1))):
    """Return the server-side GPS consent state to a deal participant."""
    with get_conn() as c:
        deal = c.execute("SELECT shipper_id, driver_id, status FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        if user["id"] not in (deal["shipper_id"], deal["driver_id"]):
            raise HTTPException(status_code=403, detail="Нет доступа к сделке")
        payload = _tracking_payload(c, deal_id)
    return {"ok": True, "tracking": payload}


@mp_router.get("/tracking/active")
def list_active_driver_tracking(user=Depends(require_level(1))):
    """The driver's app polls this small endpoint to decide which background
    task IDs may transmit. It deliberately returns *only* server-approved,
    currently active deals — never a client-side guess based on deal status."""
    with get_conn() as c:
        rows = c.execute(
            "SELECT dt.deal_id FROM deal_tracking dt JOIN deals d ON d.id = dt.deal_id "
            "WHERE d.driver_id = ? AND dt.status = 'active' "
            "AND d.status IN ('in_progress','at_border')",
            (user["id"],),
        ).fetchall()
    return {"ok": True, "deal_ids": [r["deal_id"] for r in rows],
            "snapshot_location_supported": True}


@mp_router.post("/deals/{deal_id}/tracking/snapshot-mode")
def activate_snapshot_tracking(deal_id: str, user=Depends(require_active_level(1))):
    """Idempotent upgrade of the driver's own active trip, without a GPS fix.

    Existing continuous clients never call this route. A new client calls it
    on resume so the watchdog cannot mistake normal map closure for GPS loss.
    """
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        deal = c.execute("SELECT driver_id,status FROM deals WHERE id=?", (deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        if deal["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Режим GPS меняет только водитель сделки")
        updated = c.execute(
            "UPDATE deal_tracking SET capture_mode='snapshot', updated_at=CURRENT_TIMESTAMP "
            "WHERE deal_id=? AND status='active' AND EXISTS "
            "(SELECT 1 FROM deals WHERE id=? AND status IN ('in_progress','at_border'))",
            (deal_id, deal_id),
        )
        if updated.rowcount != 1:
            raise HTTPException(status_code=409, detail="Нет активного отслеживания рейса")
    return {"ok": True, "capture_mode": "snapshot"}


@mp_router.post("/deals/{deal_id}/tracking/request")
def request_deal_tracking(deal_id: str, user=Depends(require_level(1))):
    """Only the shipper may request GPS before pickup. A new request replaces
    an old decline or pre-pickup stop, but can never reset a locked shipment."""
    with get_conn() as c:
        row = c.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        deal = dict(row)
        if deal["shipper_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Запросить GPS может только грузоотправитель")
        if deal["status"] not in _TRACKING_DEAL_STATUSES:
            raise HTTPException(status_code=409, detail="Отслеживание доступно только для активной сделки")
        current = _tracking_payload(c, deal_id)
        if current.get("locked_at"):
            return {"ok": True, "tracking": current, "already_locked": True}
        if current.get("status") in ("pending", "active"):
            if current.get("status") == "active" and deal["status"] in ("in_progress", "at_border"):
                c.execute(
                    "UPDATE deal_tracking SET locked_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE deal_id=?",
                    (deal_id,),
                )
                current = _tracking_payload(c, deal_id)
            return {"ok": True, "tracking": current, "already_pending": current.get("status") == "pending"}
        c.execute(
            "INSERT INTO deal_tracking (deal_id, status, requested_by, requested_at, responded_at, stopped_at, updated_at) "
            "VALUES (?, 'pending', ?, CURRENT_TIMESTAMP, NULL, NULL, CURRENT_TIMESTAMP) "
            "ON CONFLICT(deal_id) DO UPDATE SET status='pending', requested_by=excluded.requested_by, "
            "requested_at=CURRENT_TIMESTAMP, responded_at=NULL, stopped_at=NULL, updated_at=CURRENT_TIMESTAMP",
            (deal_id, user["id"]),
        )
        # Before pickup a renewed consent starts cleanly. After pickup this
        # path is blocked above, so protected evidence can never be erased.
        c.execute("DELETE FROM deal_locations WHERE deal_id = ?", (deal_id,))
        _ev = c.execute(
            "INSERT INTO deal_tracking_events (deal_id, event_type, actor_id) VALUES (?, 'tracking_requested', ?)",
            (deal_id, user["id"]),
        )
        _ev_id = _ev.lastrowid
        tracking = _tracking_payload(c, deal_id)
    _tracking_system_message(deal, "📍 Грузоотправитель запросил GPS-отслеживание. Водитель должен подтвердить его в приложении.")
    _tracking_notify(deal["driver_id"], "tracking_request", deal_id, "tracking_request",
                     event_key=f"deal:{deal_id}:tracking_requested:{_ev_id}")
    return {"ok": True, "tracking": tracking}


@mp_router.post("/deals/{deal_id}/tracking/respond")
def respond_deal_tracking(deal_id: str, body: TrackingDecisionIn, user=Depends(require_level(1))):
    """Driver explicitly allows or declines GPS after the operating system has
    granted location permission. No permission request means no active state."""
    decision = (body.decision or "").strip().lower()
    if decision not in ("approve", "decline"):
        raise HTTPException(status_code=400, detail="decision должен быть approve или decline")
    with get_conn() as c:
        row = c.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        deal = dict(row)
        if deal["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Подтвердить GPS может только водитель")
        if deal["status"] not in _TRACKING_DEAL_STATUSES:
            raise HTTPException(status_code=409, detail="Отслеживание доступно только для активной сделки")
        current = _tracking_payload(c, deal_id)
        if current.get("status") != "pending":
            raise HTTPException(status_code=409, detail="Нет ожидающего запроса GPS")
        new_status = "active" if decision == "approve" else "declined"
        lock_sql = ", locked_at=COALESCE(locked_at, CURRENT_TIMESTAMP)" if (
            new_status == "active" and deal["status"] in ("in_progress", "at_border")
        ) else ""
        c.execute(
            "UPDATE deal_tracking SET status = ?, responded_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP" + lock_sql + " "
            "WHERE deal_id = ?",
            (new_status, deal_id),
        )
        if new_status != "active":
            c.execute("DELETE FROM deal_locations WHERE deal_id = ?", (deal_id,))
        _ev = c.execute(
            "INSERT INTO deal_tracking_events (deal_id, event_type, actor_id) VALUES (?, ?, ?)",
            (deal_id, "tracking_approved" if new_status == "active" else "tracking_declined", user["id"]),
        )
        _ev_id = _ev.lastrowid
        tracking = _tracking_payload(c, deal_id)
    if decision == "approve":
        _tracking_system_message(deal, "✅ Водитель разрешил GPS-отслеживание. Местоположение будет видно только участникам этой сделки.")
        _tracking_notify(deal["shipper_id"], "tracking_approved", deal_id, "tracking_approved",
                         event_key=f"deal:{deal_id}:tracking_approved:{_ev_id}")
    else:
        _tracking_system_message(deal, "ℹ️ Водитель не разрешил GPS-отслеживание по этой сделке.")
        _tracking_notify(deal["shipper_id"], "tracking_declined", deal_id, "tracking_declined",
                         event_key=f"deal:{deal_id}:tracking_declined:{_ev_id}")
    return {"ok": True, "tracking": tracking}


@mp_router.post("/deals/{deal_id}/tracking/stop")
def stop_deal_tracking(deal_id: str, user=Depends(require_level(1))):
    """The driver may withdraw voluntary consent only before pickup. Once the
    shipment is in transit, tracking is locked to the deal as evidence."""
    with get_conn() as c:
        row = c.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        deal = dict(row)
        if deal["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Остановить GPS может только водитель")
        current = _tracking_payload(c, deal_id)
        if current.get("locked_at") or deal.get("status") in ("in_progress", "at_border", "delivered"):
            raise HTTPException(status_code=409, detail="После забора груза GPS-отслеживание фиксируется в сделке и отключается только через поддержку")
        if current.get("status") != "active":
            return {"ok": True, "tracking": current, "already_stopped": True}
        c.execute(
            "UPDATE deal_tracking SET status='stopped', stopped_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP "
            "WHERE deal_id = ?",
            (deal_id,),
        )
        c.execute("DELETE FROM deal_locations WHERE deal_id = ?", (deal_id,))
        _ev = c.execute(
            "INSERT INTO deal_tracking_events (deal_id, event_type, actor_id) VALUES (?, 'tracking_stopped_before_pickup', ?)",
            (deal_id, user["id"]),
        )
        _ev_id = _ev.lastrowid
        tracking = _tracking_payload(c, deal_id)
    _tracking_system_message(deal, "🔒 Водитель отменил GPS-отслеживание до забора груза.")
    _tracking_notify(deal["shipper_id"], "tracking_stopped", deal_id, "tracking_stopped",
                     event_key=f"deal:{deal_id}:tracking_stopped:{_ev_id}")
    return {"ok": True, "tracking": tracking}

class DealLocationIn(BaseModel):
    """Финальный аудит (§31, 2026-09-14): у lat/lng НЕ БЫЛО границ, в отличие
    от RoutePoint в api/routing.py (там `Field(ge=-90, le=90)` /
    `Field(ge=-180, le=180)` стоят с самого начала). Подтверждённый баг:
    POST /deals/{id}/location с `{"lat": 0, "lng": 999}` отвечал 200 и
    записывал 999 в deal_locations. Дальше эта точка уходила грузоотправителю
    через GET /deals/{id}/location и рисовалась на карте как есть —
    клиент диапазон тоже не проверяет (RouteMap.js / DealWorkspaceScreenV2 /
    TrackTruckScreen читают location без валидации), а
    POST /routing/road-route такую точку уже отвергает (422) — то есть
    полилиния и ETA молча ломались. Валидируем на входе, единым правилом с
    RoutePoint: сервер — единственное место, где это можно гарантировать для
    любого клиента (web / Expo Go / нативная сборка / фоновый task)."""
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    heading: Optional[float] = None
    speed: Optional[float] = None
    # Client capture time survives the persistent offline FIFO. Unix ms.
    captured_at_ms: Optional[int] = Field(default=None, ge=946684800000, le=4102444800000)
    sample_id: Optional[str] = Field(default=None, min_length=1, max_length=300)
    capture_mode: Literal["continuous", "snapshot"] = "continuous"


@mp_router.post("/deals/{deal_id}/location")
def update_deal_location(deal_id: str, body: DealLocationIn, user=Depends(require_level(1))):
    """Водитель сделки шлёт свою гео-позицию. Только driver сделки и только
    только после забора груза (in_progress/at_border)."""
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        d = c.execute("SELECT driver_id, status FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not d:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        if d["driver_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Геопозицию отправляет только водитель сделки")
        if d["status"] not in ("in_progress", "at_border"):
            raise HTTPException(status_code=409, detail="Сделка не в работе")
        tracking = _tracking_payload(c, deal_id)
        if tracking.get("status") != "active":
            raise HTTPException(status_code=409, detail="GPS не разрешён водителем для этой сделки")
        was_lost = _latest_gps_signal_marker(c, deal_id) == "gps_lost"
        now_ms = int(time.time() * 1000)
        captured_ms = int(body.captured_at_ms or now_ms)
        # Reject clocks far in the future instead of making GPS look healthy forever.
        if captured_ms > now_ms + 5 * 60 * 1000:
            raise HTTPException(status_code=422, detail="Некорректное время GPS-точки")
        import hashlib
        sample_id = body.sample_id or hashlib.sha256(
            f"{captured_ms}:{body.lat}:{body.lng}".encode()
        ).hexdigest()
        recorded = c.execute(
            "SELECT captured_at_ms,lat,lng FROM deal_location_samples WHERE deal_id=? AND sample_id=?",
            (deal_id, sample_id),
        ).fetchone()
        if recorded:
            if (recorded["captured_at_ms"], recorded["lat"], recorded["lng"]) != (captured_ms, body.lat, body.lng):
                raise HTTPException(status_code=409, detail="Идентификатор GPS-точки уже использован")
            return {"ok": True, "deduplicated": True, "sample_id": sample_id}
        c.execute(
            "INSERT INTO deal_location_samples (deal_id,sample_id,captured_at_ms,lat,lng,heading,speed) VALUES (?,?,?,?,?,?,?)",
            (deal_id, sample_id, captured_ms, body.lat, body.lng, body.heading, body.speed),
        )
        captured_sql = datetime.fromtimestamp(captured_ms / 1000.0, timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        existing = c.execute(
            "SELECT captured_at_ms FROM deal_locations WHERE deal_id=?", (deal_id,)
        ).fetchone()
        existing_ms = int(existing["captured_at_ms"] or 0) if existing else 0
        # Retry/drain is idempotent and monotonic: an older queued sample never
        # overwrites a newer location that already reached the server.
        if captured_ms >= existing_ms:
            c.execute(
                "INSERT INTO deal_locations (deal_id, lat, lng, heading, speed, captured_at_ms, updated_at) "
                "VALUES (?,?,?,?,?,?,?) "
                "ON CONFLICT(deal_id) DO UPDATE SET lat=excluded.lat, lng=excluded.lng, "
                "heading=excluded.heading, speed=excluded.speed, captured_at_ms=excluded.captured_at_ms, updated_at=excluded.updated_at",
                (deal_id, body.lat, body.lng, body.heading, body.speed, captured_ms, captured_sql),
            )
            c.execute(
                "UPDATE deal_tracking SET last_signal_at=?, updated_at=CURRENT_TIMESTAMP WHERE deal_id=? "
                "AND (last_signal_at IS NULL OR last_signal_at <= ?)",
                (captured_sql, deal_id, captured_sql),
            )
            # Older clients omit this field and retain the continuous watchdog.
            # A queued older sample cannot switch a newer client's mode.
            c.execute("UPDATE deal_tracking SET capture_mode=? WHERE deal_id=?",
                      (body.capture_mode, deal_id))
        # A historical FIFO sample may be valid route evidence but must not
        # resurrect GPS health. Only a near-live sample clears gps_lost.
        fresh_for_restore = (now_ms - captured_ms) <= 180 * 1000
        shipper_id = None
        ev_id = None
        if was_lost and fresh_for_restore and body.capture_mode == "continuous":
            _ev = c.execute(
                "INSERT INTO deal_tracking_events (deal_id, event_type, actor_id) VALUES (?, 'gps_restored', ?)",
                (deal_id, user["id"]),
            )
            ev_id = _ev.lastrowid
            row = c.execute("SELECT shipper_id FROM deals WHERE id=?", (deal_id,)).fetchone()
            shipper_id = row["shipper_id"] if row else None
    if was_lost and shipper_id:
        _tracking_notify(shipper_id, "gps_restored", deal_id, "gps_restored",
                         event_key=f"deal:{deal_id}:gps_restored:{ev_id}")
    return {"ok": True, "sample_id": sample_id}


@mp_router.get("/deals/{deal_id}/location")
def get_deal_location(deal_id: str, user=Depends(require_level(1))):
    """Участник сделки (грузоотправитель или водитель) читает последнюю
    позицию машины. Историческая последняя точка остаётся доступной участникам
    после остановки трекинга как доказательство рейса; новые точки при этом
    после остановки не принимаются."""
    with get_conn() as c:
        d = c.execute("SELECT shipper_id, driver_id, status FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not d:
            raise HTTPException(status_code=404, detail="Сделка не найдена")
        if user["id"] not in (d["shipper_id"], d["driver_id"]):
            raise HTTPException(status_code=403, detail="Нет доступа к сделке")
        tracking = _tracking_payload(c, deal_id)
        loc = c.execute(
            "SELECT lat, lng, heading, speed, captured_at_ms, updated_at FROM deal_locations WHERE deal_id = ?",
            (deal_id,),
        ).fetchone()
        tracking_status = tracking.get("status", "not_requested")
    if not loc:
        return {"ok": True, "has_location": False, "tracking_status": tracking_status, "deal_status": d["status"]}
    return {"ok": True, "has_location": True, "location": dict(loc), "tracking_status": tracking_status, "deal_status": d["status"]}
