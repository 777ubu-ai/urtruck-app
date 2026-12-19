"""Push API — Web Push (VAPID) + direct native FCM/APNs.

- POST /subscribe        — web push (endpoint + p256dh + auth)
- POST /register-native  — native FCM/APNs token
- POST /unsubscribe      — снять подписку web
- POST /unregister-native— удалить native-токен
- POST /test             — тест себе
- GET  /public-key       — VAPID public key для клиента
- GET  /info             — диагностика

Все отправки идут через services/push_sender.send(...) — единая точка.

Аудит P0-1 (05.08.2026): раньше и /subscribe, и /register-native при
конфликте владельца ТИХО переписывали user_id токена/endpoint'а на
вызывающего — любой аутентифицированный пользователь B, узнавший
физический push-токен пользователя A, мог зарегистрировать его на себя
и начать получать чужие push (перехват сообщений/ставок/сумм сделок).
Ниже — модель безопасной привязки: device_id + деактивация вместо тихой
перезаписи + аудит-лог. Подробности — _resolve_ownership().
"""
import os
import sys
import re
import threading
import uuid
import hashlib
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import APIRouter, HTTPException, Depends, Header
from pydantic import BaseModel
from typing import Optional

from database.db import get_conn
from api.verification_gate import get_user
from services import push_sender

push_router = APIRouter()


class NotificationPreferencesIn(BaseModel):
    no_bids: Optional[bool] = None
    inactivity: Optional[bool] = None
    listing_lifecycle: Optional[bool] = None


@push_router.get("/preferences")
def get_notification_preferences(user=Depends(get_user)):
    from services.notification_policy import preferences
    return {"preferences": preferences(user["id"])}


@push_router.patch("/preferences")
def update_notification_preferences(body: NotificationPreferencesIn, user=Depends(get_user)):
    from services.notification_policy import preferences, CATEGORIES
    values = body.model_dump(exclude_none=True, exclude_unset=True)
    with get_conn() as c:
        c.execute("INSERT OR IGNORE INTO notification_preferences(user_id) VALUES(?)", (user["id"],))
        for key in CATEGORIES:
            if key in values:
                c.execute(f"UPDATE notification_preferences SET {key}=?,updated_at=CURRENT_TIMESTAMP WHERE user_id=?",
                          (int(values[key]), user["id"]))
        return {"preferences": preferences(user["id"], c)}


VAPID_PUBLIC = os.getenv("VAPID_PUBLIC_KEY", "")
VAPID_PRIVATE = os.getenv("VAPID_PRIVATE_KEY", "")
VAPID_SUBJECT = os.getenv("VAPID_SUBJECT", "mailto:admin@urtruck.kz")
PUSH_MOCK = not (VAPID_PUBLIC and VAPID_PRIVATE)

_DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9:_-]{7,127}$")

_RECEIPT_INDEX_SQL = (
    "CREATE INDEX IF NOT EXISTS idx_push_delivery_receipt_pending\n"
    "  ON push_delivery_log(provider, status, receipt_checked_at, sent_at);"
)
_RECEIPT_INDEX_PATTERN = re.compile(
    r"CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_push_delivery_receipt_pending\s+"
    r"ON\s+push_delivery_log\s*\(\s*provider\s*,\s*status\s*,\s*receipt_checked_at\s*,\s*sent_at\s*\)\s*;",
    re.IGNORECASE,
)
_deferred_receipt_index = False
_deferred_receipt_index_started = False


def _init_schema():
    global _deferred_receipt_index
    schema = Path(__file__).resolve().parent.parent / "database" / "push_schema.sql"
    with get_conn() as c:
        # The receipt index is part of push_schema.sql.  On a legacy database
        # the table already exists without this column, so the script must
        # add it before CREATE INDEX is evaluated.  Fresh databases still get
        # the column from the CREATE TABLE statement in the schema file.
        delivery_tables = {
            row["name"]
            for row in c.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'push_delivery_log'"
            ).fetchall()
        }
        defer_receipt_index = False
        if "push_delivery_log" in delivery_tables:
            delivery_cols = {
                row["name"] for row in c.execute("PRAGMA table_info(push_delivery_log)").fetchall()
            }
            if "receipt_checked_at" not in delivery_cols:
                c.execute("ALTER TABLE push_delivery_log ADD COLUMN receipt_checked_at TEXT")
            receipt_index = c.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'index' "
                "AND name = 'idx_push_delivery_receipt_pending'"
            ).fetchone()
            # Building this index can scan a large legacy production table.
            # Do not hold uvicorn before it binds; finish it in the background
            # after FastAPI startup. Fresh databases still run the complete
            # schema synchronously below.
            defer_receipt_index = receipt_index is None

        # The schema below creates an index involving expires_at.  Add these
        # columns before executescript for a legacy outbox, otherwise SQLite
        # aborts at CREATE INDEX before the later additive migration can run.
        outbox_exists = c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='push_outbox'"
        ).fetchone()
        if outbox_exists:
            outbox_cols = {row["name"] for row in c.execute("PRAGMA table_info(push_outbox)").fetchall()}
            if "expires_at" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN expires_at TEXT")
            if "collapse_key" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN collapse_key TEXT")
            if "locked_by" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN locked_by TEXT")
            if "claim_token" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN claim_token TEXT")

        schema_sql = schema.read_text(encoding="utf-8")
        if defer_receipt_index:
            schema_sql = _RECEIPT_INDEX_PATTERN.sub("", schema_sql, count=1)
        c.executescript(schema_sql)
        c.commit()
    _deferred_receipt_index = defer_receipt_index
    _migrate_ownership_columns()


def start_deferred_migrations():
    """Start expensive legacy-only indexes after the API has become healthy."""
    global _deferred_receipt_index_started
    if not _deferred_receipt_index or _deferred_receipt_index_started:
        return
    _deferred_receipt_index_started = True

    def create_receipt_index():
        try:
            with get_conn() as c:
                c.execute(_RECEIPT_INDEX_SQL)
                c.commit()
            print("[migration] deferred receipt index created", flush=True)
        except Exception as exc:
            # A later process restart can retry the idempotent index creation.
            print(f"[migration] deferred receipt index postponed: {exc}", flush=True)

    threading.Thread(target=create_receipt_index, name="receipt-index-migration", daemon=True).start()


def _migrate_ownership_columns():
    """Аддитивная, идемпотентная миграция (P0-1). Ничего не удаляет и не
    переименовывает — существующие строки/поля не трогаем, старые клиенты
    без device_id продолжают работать (см. _resolve_ownership).

    Добавляем: device_id, active, invalidated_at, invalidated_reason,
    app_version (+ platform для push_subscriptions, где его раньше не было
    — у push_tokens_native он уже есть). `last_seen_at` из ТЗ аудита — это
    уже существующая колонка `last_seen`, отдельно не дублируем."""
    additions = {
        "push_subscriptions": [
            ("device_id", "TEXT"),
            ("active", "INTEGER NOT NULL DEFAULT 1"),
            ("invalidated_at", "TEXT"),
            ("invalidated_reason", "TEXT"),
            ("platform", "TEXT"),
            ("app_version", "TEXT"),
        ],
        "push_tokens_native": [
            ("device_id", "TEXT"),
            ("active", "INTEGER NOT NULL DEFAULT 1"),
            ("invalidated_at", "TEXT"),
            ("invalidated_reason", "TEXT"),
            ("app_version", "TEXT"),
        ],
    }
    with get_conn() as c:
        for table, cols in additions.items():
            existing = {r["name"] for r in c.execute(f"PRAGMA table_info({table})").fetchall()}
            for name, decl in cols:
                if name not in existing:
                    try:
                        c.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
                    except Exception:
                        pass
        c.execute("""
            CREATE TABLE IF NOT EXISTS push_token_audit (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                table_name TEXT NOT NULL,
                token_masked TEXT NOT NULL,
                device_id TEXT,
                old_user_id TEXT,
                new_user_id TEXT,
                action TEXT NOT NULL,   -- claimed | reassigned | conflict_rejected | deactivated
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_audit_token ON push_token_audit(token_masked)")
        c.execute("""
            CREATE TABLE IF NOT EXISTS push_devices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT,
                device_id TEXT,
                platform TEXT,
                app_id TEXT,
                push_provider TEXT NOT NULL,
                push_token TEXT NOT NULL,
                locale TEXT,
                app_version TEXT,
                os_version TEXT,
                device_model TEXT,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
                token_updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                last_success_at TEXT,
                last_failure_at TEXT,
                failure_count INTEGER NOT NULL DEFAULT 0,
                invalidated_at TEXT,
                invalidated_reason TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(push_provider, push_token)
            )
        """)
        device_columns = {r["name"] for r in c.execute("PRAGMA table_info(push_devices)").fetchall()}
        for name in ("onesignal_subscription_id", "onesignal_user_id"):
            if name not in device_columns:
                c.execute(f"ALTER TABLE push_devices ADD COLUMN {name} TEXT")
        # Версия регистрации защищает от запоздалого invalid-token после повторного входа.
        revision_columns = {r["name"] for r in c.execute("PRAGMA table_info(push_devices)").fetchall()}
        if "registration_version" not in revision_columns:
            c.execute("ALTER TABLE push_devices ADD COLUMN registration_version INTEGER NOT NULL DEFAULT 1")
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_devices_device ON push_devices(device_id)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_devices_provider ON push_devices(push_provider, platform)")
        c.execute("""
            CREATE TABLE IF NOT EXISTS push_logout_sessions (
                user_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                session_hash TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(user_id, device_id, session_hash)
            )
        """)
        c.execute(
            "CREATE INDEX IF NOT EXISTS idx_push_logout_sessions_created "
            "ON push_logout_sessions(created_at)"
        )
        c.execute("""
            CREATE TABLE IF NOT EXISTS push_outbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                recipient_user_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                priority TEXT NOT NULL DEFAULT 'normal',
                status TEXT NOT NULL DEFAULT 'pending',
                attempt_count INTEGER NOT NULL DEFAULT 0,
                next_attempt_at TEXT DEFAULT CURRENT_TIMESTAMP,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                sent_at TEXT,
                failed_at TEXT,
                last_error TEXT,
                claimed_at TEXT,
                UNIQUE(event_id, recipient_user_id)
            )
        """)
        # Additive (idempotent) — legacy DBs created before the drain-worker
        # fix (Track: Claude push recovery) predate `claimed_at`.
        try:
            outbox_cols = {r["name"] for r in c.execute("PRAGMA table_info(push_outbox)").fetchall()}
            if "claimed_at" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN claimed_at TEXT")
            # Additive migration for the reliability policy. Existing rows
            # deliberately keep NULL expiry/collapse values: inventing a TTL
            # retroactively could silently discard historical evidence.
            if "expires_at" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN expires_at TEXT")
            if "collapse_key" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN collapse_key TEXT")
            if "locked_by" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN locked_by TEXT")
            if "claim_token" not in outbox_cols:
                c.execute("ALTER TABLE push_outbox ADD COLUMN claim_token TEXT")
        except Exception:
            pass
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_outbox_status_next ON push_outbox(status, next_attempt_at)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_outbox_event_type ON push_outbox(event_type)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_outbox_pending_expiry ON push_outbox(status, expires_at)")
        c.execute("""
            CREATE TABLE IF NOT EXISTS push_worker_heartbeat (
                worker_name TEXT PRIMARY KEY,
                last_heartbeat_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_batch_picked INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            )
        """)
        c.execute("""
            CREATE TABLE IF NOT EXISTS push_delivery_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT,
                recipient_user_id TEXT,
                device_registry_id INTEGER,
                device_id TEXT,
                provider TEXT NOT NULL,
                attempt INTEGER NOT NULL DEFAULT 1,
                provider_message_id TEXT,
                status TEXT NOT NULL,
                provider_response TEXT,
                sent_at TEXT,
                delivered_at TEXT,
                error_code TEXT,
                token_masked TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                receipt_checked_at TEXT
            )
        """)
        try:
            delivery_cols = {r["name"] for r in c.execute("PRAGMA table_info(push_delivery_log)").fetchall()}
            if "receipt_checked_at" not in delivery_cols:
                c.execute("ALTER TABLE push_delivery_log ADD COLUMN receipt_checked_at TEXT")
            if "received_at" not in delivery_cols:
                c.execute("ALTER TABLE push_delivery_log ADD COLUMN received_at TEXT")
            if "opened_at" not in delivery_cols:
                c.execute("ALTER TABLE push_delivery_log ADD COLUMN opened_at TEXT")
        except Exception:
            pass
        c.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_push_delivery_dedupe
            ON push_delivery_log(event_id, device_registry_id)
            WHERE event_id IS NOT NULL AND status = 'sent'
        """)
        c.execute("CREATE INDEX IF NOT EXISTS idx_push_delivery_event ON push_delivery_log(event_id)")
        # One-time/idempotent reconciliation for legacy workers that marked
        # an entire outbox event `dead` even when at least one provider had
        # already confirmed delivery. Preserve the secondary-provider error
        # in last_error, but report the truthful terminal state.
        c.execute("""
            UPDATE push_outbox AS o
            SET status = 'sent_partial',
                sent_at = COALESCE(sent_at, (
                    SELECT MIN(l.sent_at) FROM push_delivery_log l
                    WHERE l.event_id = o.event_id
                      AND l.recipient_user_id = o.recipient_user_id
                      AND l.status = 'sent'
                ))
            WHERE o.status = 'dead'
              AND EXISTS (
                    SELECT 1 FROM push_delivery_log l
                    WHERE l.event_id = o.event_id
                      AND l.recipient_user_id = o.recipient_user_id
                      AND l.status = 'sent'
              )
        """)
        c.execute("""
            UPDATE push_outbox AS o
            SET status = 'skipped_no_devices',
                last_error = 'no_active_devices'
            WHERE o.status = 'dead'
              AND NOT EXISTS (
                    SELECT 1 FROM push_devices d
                    WHERE d.user_id = o.recipient_user_id
                      AND d.enabled = 1
                      AND d.invalidated_at IS NULL
              )
        """)
        if not _deferred_receipt_index:
            c.execute("""
                CREATE INDEX IF NOT EXISTS idx_push_delivery_receipt_pending
                ON push_delivery_log(provider, status, receipt_checked_at, sent_at)
            """)
        # PR#187 reconciliation: на legacy-БД (без event_key) добавляем колонку
        # ПЕРЕД созданием уникального индекса — иначе индекс по несуществующей
        # колонке падает. Тот же порядок, что и в notifications._migrate_event_key.
        try:
            push_log_cols = {r["name"] for r in c.execute("PRAGMA table_info(push_log)").fetchall()}
            if "event_key" not in push_log_cols:
                try:
                    c.execute("ALTER TABLE push_log ADD COLUMN event_key TEXT")
                except Exception:
                    pass
            c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_push_log_event_key ON push_log(user_id, event_key) WHERE event_key IS NOT NULL")
        except Exception:
            pass
        c.commit()


def mask_token(tok: Optional[str]) -> str:
    """Для логов/аудита — никогда не пишем токен целиком (ТЗ аудита, Блок 1 п.5)."""
    if not tok:
        return ""
    tok = str(tok)
    if len(tok) <= 8:
        return tok[:2] + "..."
    return f"{tok[:4]}...{tok[-4:]}"


def _audit(c, table: str, token: str, device_id, old_user_id, new_user_id, action: str):
    c.execute(
        "INSERT INTO push_token_audit (table_name, token_masked, device_id, old_user_id, new_user_id, action) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (table, mask_token(token), device_id, old_user_id, new_user_id, action),
    )
    print(
        f"[push-audit] {action} table={table} token={mask_token(token)} "
        f"device={device_id or '-'} {old_user_id or '-'} -> {new_user_id or '-'}",
        flush=True,
    )


def _optional_user_id(authorization: Optional[str]) -> Optional[str]:
    """Тот же паттерн, что был раньше в subscribe/register-native — auth
    необязателен (гостевые подписки разрешены), но если заголовок битый —
    просто анонимно, без 401."""
    if not (authorization and authorization.startswith("Bearer ")):
        return None
    try:
        from database import registration_dal as reg_dal
        return reg_dal.get_driver_by_token(authorization.split(" ", 1)[1])
    except Exception:
        return None


def _clean_device_id(device_id: Optional[str]) -> Optional[str]:
    """device_id — генерируется клиентом (UUID), не секрет, не user_id, не
    сам push-токен. Валидируем формат мягко (не роняем регистрацию, если
    клиент прислал что-то нестандартное — просто не используем его для
    reassign-логики)."""
    if not device_id or not isinstance(device_id, str):
        return None
    device_id = device_id.strip()
    if not _DEVICE_ID_RE.match(device_id):
        return None
    return device_id


def _session_hash(authorization: Optional[str]) -> Optional[str]:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        return None
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _reject_logged_out_session(c, user_id: Optional[str], device_id: Optional[str], authorization: Optional[str]):
    """Reject an in-flight registration from the session that logged out.

    The bearer itself is never stored. A fresh login receives a different
    session token and therefore may register the same physical device.
    """
    session_hash = _session_hash(authorization)
    if not session_hash:
        return
    if device_id:
        row = c.execute(
            "SELECT 1 FROM push_logout_sessions "
            "WHERE device_id IN (?, '*') AND session_hash=?",
            (device_id, session_hash),
        ).fetchone()
    else:
        # The canonical /register/logout fallback deliberately writes a
        # wildcard tombstone because the client-side cleanup may never have
        # delivered a device id. The old bearer may already be revoked here,
        # so user_id is not a reliable lookup key; the one-way session hash is.
        row = c.execute(
            "SELECT 1 FROM push_logout_sessions "
            "WHERE device_id='*' AND session_hash=?",
            (session_hash,),
        ).fetchone()
    if row:
        raise HTTPException(status_code=409, detail="PUSH_SESSION_LOGGED_OUT")


def _begin_push_registration(c):
    """Serialize logout fences with ownership checks and the final UPSERT.

    Python sqlite SELECT does not start a transaction. Without an explicit
    writer transaction, logout can commit after the tombstone SELECT but
    before the stale request's UPSERT, reactivating private push afterwards.
    """
    c.execute("BEGIN IMMEDIATE")


def _insert_logout_tombstone(c, user_id: str, authorization: str, device_id: Optional[str] = None) -> bool:
    """Invalidate future push writes from one authenticated session.

    ``device_id='*'`` is used only when the canonical logout has no trusted
    device binding (legacy sessions). A rotated profile session carries the
    device id recorded at activation and receives a per-device fence. Fresh
    login sessions have a new bearer hash and are unaffected.
    """
    session_hash = _session_hash(authorization)
    if not user_id or not session_hash:
        return False
    c.execute(
        "INSERT OR IGNORE INTO push_logout_sessions "
        "(user_id, device_id, session_hash) VALUES (?,?,?)",
        (user_id, device_id or "*", session_hash),
    )
    c.execute(
        "DELETE FROM push_logout_sessions "
        "WHERE created_at < datetime('now', '-30 days')"
    )
    return True


def _resolve_ownership(c, table: str, id_col: str, id_val: str,
                        requester_user_id: Optional[str], device_id: Optional[str]):
    """Решает, можно ли писать в существующую строку `table` по `id_col=id_val`.

    Возвращает (decision, row):
      "new"      — строки ещё нет, обычный INSERT.
      "ok"       — можно писать через COALESCE: владелец совпадает либо
                   существующая строка тоже анонимная (user_id IS NULL).
      "reassign" — легитимная смена владельца: либо старая привязка уже
                   деактивирована (свободный токен, например после logout),
                   либо device_id совпадает с уже сохранённым — то есть
                   запрос подтверждённо идёт с того же физического
                   устройства (простая, но реальная защита от угона токена
                   „по знанию значения" без владения устройством).
      "conflict" — существующая запись принадлежит другому пользователю,
                   либо анонимный/невалидно авторизованный запрос пытается
                   обновить уже владеемую запись. В обоих случаях 409 и
                   никаких изменений ключей/active/last_seen.
    """
    row = c.execute(f"SELECT * FROM {table} WHERE {id_col} = ?", (id_val,)).fetchone()
    if row is None:
        return "new", None
    existing_owner = row["user_id"]
    # P1 pre-merge blocker: анонимный запрос раньше попадал в "ok" для ЛЮБОЙ
    # существующей строки. user_id не менялся благодаря COALESCE, но ключи,
    # метаданные и active=1 обновлялись — достаточно для DoS/реактивации
    # чужой push-регистрации. Аноним может обновлять только анонимную строку.
    if requester_user_id is None:
        return ("ok", row) if existing_owner is None else ("conflict", row)
    if existing_owner is None or existing_owner == requester_user_id:
        return "ok", row
    row_keys = row.keys()
    existing_active = row["active"] if ("active" in row_keys and row["active"] is not None) else 1
    existing_device = row["device_id"] if "device_id" in row_keys else None
    if not existing_active:
        return "reassign", row
    if device_id and existing_device and device_id == existing_device:
        return "reassign", row
    return "conflict", row


def _reassign_device_if_needed(c, device_id: Optional[str], new_user_id: Optional[str]):
    """Инвариант из ТЗ аудита (Блок 1): один device_id не должен активно
    принадлежать двум разным пользователям одновременно. Если это устройство
    физически перешло к новому пользователю (device_id совпал — см.
    _resolve_ownership "reassign"), деактивируем ЛЮБЫЕ другие активные
    push-записи (в обеих таблицах) с тем же device_id, но чужим user_id —
    аналог автоматического logout старого владельца на этом устройстве."""
    if not device_id or not new_user_id:
        return
    for table, id_col in (("push_subscriptions", "endpoint"), ("push_tokens_native", "token")):
        rows = c.execute(
            f"SELECT {id_col} AS ident, user_id FROM {table} "
            f"WHERE device_id = ? AND user_id IS NOT NULL AND user_id != ? AND (active = 1 OR active IS NULL)",
            (device_id, new_user_id),
        ).fetchall()
        for r in rows:
            c.execute(
                f"UPDATE {table} SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
                f"invalidated_reason = 'device_reassigned' WHERE {id_col} = ?",
                (r["ident"],),
            )
            _audit(c, table, r["ident"], device_id, r["user_id"], new_user_id, "reassigned")
    rows = c.execute(
        "SELECT push_token AS ident, user_id FROM push_devices "
        "WHERE device_id = ? AND user_id IS NOT NULL AND user_id != ? AND enabled = 1",
        (device_id, new_user_id),
    ).fetchall()
    for r in rows:
        c.execute(
            "UPDATE push_devices SET enabled = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = 'device_reassigned', updated_at = CURRENT_TIMESTAMP WHERE push_token = ?",
            (r["ident"],),
        )
        _audit(c, "push_devices", r["ident"], device_id, r["user_id"], new_user_id, "reassigned")


_CONFLICT_DETAIL = {
    "error": "TOKEN_OWNERSHIP_CONFLICT",
    "message": "Этот push-токен/подписка уже привязаны к другому пользователю",
}


def _provider_name(data) -> str:
    provider = (data.provider or "").strip().lower()
    if provider not in ("fcm", "apns"):
        raise HTTPException(status_code=400, detail="provider must be fcm or apns")
    expected = "fcm" if (data.platform or "").lower() == "android" else "apns"
    if provider != expected:
        raise HTTPException(status_code=400, detail="provider does not match platform")
    return provider


def _upsert_push_device(c, data, user_id: Optional[str], device_id: Optional[str], token: str):
    provider = _provider_name(data)
    row = c.execute(
        "SELECT * FROM push_devices WHERE push_provider = ? AND push_token = ?",
        (provider, token),
    ).fetchone()
    if row is not None:
        owner = row["user_id"]
        enabled = row["enabled"] if row["enabled"] is not None else 1
        same_device = bool(device_id and row["device_id"] and device_id == row["device_id"])
        if user_id is None and owner is not None:
            _audit(c, "push_devices", token, device_id, owner, user_id, "conflict_rejected")
            raise HTTPException(status_code=409, detail=_CONFLICT_DETAIL)
        if owner and user_id and owner != user_id and enabled and not same_device:
            _audit(c, "push_devices", token, device_id, owner, user_id, "conflict_rejected")
            raise HTTPException(status_code=409, detail=_CONFLICT_DETAIL)
        if owner and user_id and owner != user_id:
            _audit(c, "push_devices", token, device_id, owner, user_id, "reassigned")
    elif user_id is not None:
        _audit(c, "push_devices", token, device_id, None, user_id, "claimed")

    subscription_id, onesignal_user_id = data.onesignal_subscription_id, data.onesignal_user_id
    supplied_fields = data.model_fields_set
    if (
        row is not None and user_id and row["user_id"] == user_id
        and device_id and row["device_id"] == device_id
        and (data.app_id is None or data.app_id == row["app_id"])
        and not supplied_fields.intersection({"onesignal_subscription_id", "onesignal_user_id"})
    ):
        # Startup без этих полей сохраняет целую verified пару только той же installation.
        subscription_id, onesignal_user_id = row["onesignal_subscription_id"], row["onesignal_user_id"]

    c.execute(
        """
        INSERT INTO push_devices(
          user_id, device_id, platform, app_id, push_provider, push_token,
          locale, app_version, os_version, device_model, onesignal_subscription_id, onesignal_user_id
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(push_provider, push_token) DO UPDATE SET
          user_id = COALESCE(excluded.user_id, user_id),
          device_id = COALESCE(excluded.device_id, device_id),
          platform = COALESCE(excluded.platform, platform),
          app_id = COALESCE(excluded.app_id, app_id),
          locale = COALESCE(excluded.locale, locale),
          app_version = COALESCE(excluded.app_version, app_version),
          os_version = COALESCE(excluded.os_version, os_version),
          device_model = COALESCE(excluded.device_model, device_model),
          onesignal_subscription_id = excluded.onesignal_subscription_id,
          onesignal_user_id = excluded.onesignal_user_id,
          registration_version = push_devices.registration_version + 1,
          enabled = 1,
          invalidated_at = NULL,
          invalidated_reason = NULL,
          last_seen_at = CURRENT_TIMESTAMP,
          token_updated_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        """,
        (
            user_id,
            device_id,
            data.platform,
            data.app_id,
            provider,
            token,
            data.locale,
            data.app_version,
            data.os_version,
            data.device_name,
            subscription_id,
            onesignal_user_id,
        ),
    )


class SubscribeIn(BaseModel):
    endpoint: str
    keys: dict  # {p256dh, auth}
    user_agent: Optional[str] = None
    device_id: Optional[str] = None   # UUID, генерируется клиентом один раз (P0-1)
    platform: Optional[str] = None
    app_version: Optional[str] = None


class NativeTokenIn(BaseModel):
    token: str                              # native FCM/APNs token
    provider: Optional[str] = None          # 'fcm' | 'apns'
    platform: Optional[str] = None          # 'ios' | 'android'
    device_name: Optional[str] = None
    device_id: Optional[str] = None         # UUID, генерируется клиентом один раз (P0-1)
    app_version: Optional[str] = None
    app_id: Optional[str] = None
    locale: Optional[str] = None
    os_version: Optional[str] = None
    onesignal_subscription_id: Optional[str] = None
    onesignal_user_id: Optional[str] = None


class PushReceiptIn(BaseModel):
    event_id: str
    device_id: str
    opened: bool = False
    platform: Optional[str] = None
    app_version: Optional[str] = None


@push_router.get("/public-key")
def get_public_key():
    return {"public_key": VAPID_PUBLIC, "mock": PUSH_MOCK}


@push_router.get("/info")
def info():
    return push_sender.info()


@push_router.post("/subscribe")
def subscribe(sub: SubscribeIn, authorization: Optional[str] = Header(None)):
    """Сохранить push-подписку. Юзер необязателен (можно guest).

    BUG-001 fix: раньше `authorization: str = None` без `Header(...)` → FastAPI
    трактовал его как QUERY-параметр, а не HTTP-заголовок → user_id всегда NULL
    → адресный web-push не доходил. Теперь читаем заголовок Authorization.

    P0-1 fix: если endpoint уже активно принадлежит ДРУГОМУ пользователю и
    device_id не подтверждает то же физическое устройство — 409, владелец
    не переписывается молча.
    """
    user_id = _optional_user_id(authorization)
    device_id = _clean_device_id(sub.device_id)

    with get_conn() as c:
        _begin_push_registration(c)
        _reject_logged_out_session(c, user_id, device_id, authorization)
        decision, row = _resolve_ownership(c, "push_subscriptions", "endpoint", sub.endpoint, user_id, device_id)
        if decision == "conflict":
            _audit(c, "push_subscriptions", sub.endpoint, device_id, row["user_id"], user_id, "conflict_rejected")
            c.commit()
            raise HTTPException(status_code=409, detail=_CONFLICT_DETAIL)
        if decision == "reassign":
            _audit(c, "push_subscriptions", sub.endpoint, device_id, row["user_id"], user_id, "reassigned")
            c.execute(
                "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, device_id, platform, app_version) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, "
                "  p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, "
                "  device_id = excluded.device_id, platform = COALESCE(excluded.platform, platform), "
                "  app_version = COALESCE(excluded.app_version, app_version), "
                "  active = 1, invalidated_at = NULL, invalidated_reason = NULL, last_seen = CURRENT_TIMESTAMP",
                (user_id, sub.endpoint, sub.keys.get("p256dh", ""), sub.keys.get("auth", ""),
                 sub.user_agent, device_id, sub.platform, sub.app_version),
            )
        else:
            if decision == "new" and user_id is not None:
                _audit(c, "push_subscriptions", sub.endpoint, device_id, None, user_id, "claimed")
            c.execute(
                "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, device_id, platform, app_version) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(endpoint) DO UPDATE SET user_id = COALESCE(excluded.user_id, user_id), "
                "  p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, "
                "  device_id = COALESCE(excluded.device_id, device_id), "
                "  platform = COALESCE(excluded.platform, platform), "
                "  app_version = COALESCE(excluded.app_version, app_version), "
                "  active = 1, last_seen = CURRENT_TIMESTAMP",
                (user_id, sub.endpoint, sub.keys.get("p256dh", ""), sub.keys.get("auth", ""),
                 sub.user_agent, device_id, sub.platform, sub.app_version),
            )
        # Пре-мёрдж ревью (05.08.2026, P1-блокер, найден 2 независимыми
        # ревьюерами): device-wide деактивация раньше вызывалась БЕЗУСЛОВНО,
        # в том числе на ветке "new" — авторизованный атакующий, просто
        # ЗНАЯ (не владея) чужой device_id, мог заявить его в теле СВОЕЙ
        # НОВОЙ регистрации и мгновенно погасить активный push жертвы, не
        # трогая её токен вообще. Ограничиваем побочную зачистку только
        # веткой "reassign" — там _resolve_ownership уже независимо
        # подтвердил, что ИМЕННО ЭТОТ endpoint/token раньше был связан с
        # этим device_id (либо неактивен и свободен), а не просто принял
        # голое заявление в новом запросе. Узкий побочный эффект: если
        # пользователь НЕ разлогинился явно (POST /push/logout-cleanup) и
        # новый пользователь на том же устройстве регистрирует НОВЫЙ токен
        # (обычный случай при первом входе native SDK выдаёт новый токен) — старая
        # активная запись сама по себе не деактивируется этим путём; она
        # гасится штатно через logout-cleanup (основной сценарий) или когда
        # реальный владелец сам явно выйдет.
        if decision == "reassign":
            _reassign_device_if_needed(c, device_id, user_id)
        c.commit()
    # P1-2(legacy) fix: возвращаем user_id, чтобы фронт понял, привязалась ли подписка.
    return {"ok": True, "mock": PUSH_MOCK, "user_id": user_id}


@push_router.post("/unsubscribe")
def unsubscribe(sub: dict, authorization: Optional[str] = Header(None)):
    """Деактивировать web push-подписку (P1-3/P1-4: раньше был hard DELETE
    без проверки владельца — теперь soft-deactivate, и только владелец (или
    анонимная запись) может это сделать; чужую активную подписку — 403."""
    endpoint = sub.get("endpoint")
    if not endpoint:
        raise HTTPException(status_code=400, detail="endpoint required")
    user_id = _optional_user_id(authorization)
    with get_conn() as c:
        row = c.execute("SELECT * FROM push_subscriptions WHERE endpoint = ?", (endpoint,)).fetchone()
        if row is None:
            return {"ok": True}  # уже нет — идемпотентно
        owner = row["user_id"]
        # Пре-мёрдж ревью (05.08.2026, P1-блокер, найден независимым
        # ревьюером): было `owner is not None AND user_id is not None AND
        # owner != user_id` — раз ПОЛНОСТЬЮ анонимный запрос (без заголовка
        # Authorization вообще) даёт user_id=None, второе условие всегда
        # ложно, и проверка НИКОГДА не срабатывала для анонимного
        # вызывающего — любой мог молча деактивировать ЧУЖУЮ владеемую
        # запись, просто не приложив токен. Корректная модель (см. докстринг
        # выше): владеемую (owner is not None) запись может деактивировать
        # ТОЛЬКО её реальный владелец — анонимный вызывающий не приравнён к
        # владельцу. Анонимные (owner is None) записи по-прежнему может
        # деактивировать кто угодно, включая анонима — это не менялось.
        if owner is not None and owner != user_id:
            raise HTTPException(status_code=403, detail="Нельзя отписать чужой push")
        c.execute(
            "UPDATE push_subscriptions SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ? WHERE endpoint = ?",
            (sub.get("reason", "user_unsubscribed"), endpoint),
        )
        _audit(c, "push_subscriptions", endpoint, row["device_id"] if "device_id" in row.keys() else None,
               owner, owner, "deactivated")
        c.commit()
    return {"ok": True}


@push_router.post("/register-native")
def register_native(data: NativeTokenIn, authorization: Optional[str] = Header(None)):
    """Регистрация прямого FCM/APNs push-токена (native apps).

    P0-1 fix: см. subscribe() — тот же принцип, реализован для
    push_tokens_native.
    """
    # BUG-008: пустой/битый токен раньше принимался (200) → мусорные строки в
    # push_tokens_native, которые никогда не доставят, и коллизия на ''.
    tok = (data.token or "").strip()
    if not tok or len(tok) < 8:
        raise HTTPException(status_code=400, detail="Некорректный push-токен")
    data.token = tok
    data.provider = _provider_name(data)
    user_id = _optional_user_id(authorization)
    device_id = _clean_device_id(data.device_id)

    if data.onesignal_subscription_id or data.onesignal_user_id:
        from services.onesignal_transport import OneSignalTransport
        if not user_id or not device_id:
            raise HTTPException(status_code=401, detail="Authenticated installation required")
        if data.app_id != "com.urtruck.app.qa2":
            raise HTTPException(status_code=400, detail="OneSignal requires QA2 app")
        verification = OneSignalTransport().verify_subscription(
            subscription_id=data.onesignal_subscription_id,
            onesignal_user_id=data.onesignal_user_id, native_token=tok, platform=data.platform,
        )
        if verification:
            raise HTTPException(status_code=503 if verification.endswith("unavailable") else 400,
                                detail=verification)

    with get_conn() as c:
        _begin_push_registration(c)
        _reject_logged_out_session(c, user_id, device_id, authorization)
        decision, row = _resolve_ownership(c, "push_tokens_native", "token", tok, user_id, device_id)
        if decision == "conflict":
            _audit(c, "push_tokens_native", tok, device_id, row["user_id"], user_id, "conflict_rejected")
            c.commit()
            raise HTTPException(status_code=409, detail=_CONFLICT_DETAIL)
        if decision == "reassign":
            _audit(c, "push_tokens_native", tok, device_id, row["user_id"], user_id, "reassigned")
            c.execute(
                "INSERT INTO push_tokens_native (user_id, token, provider, platform, device_name, device_id, app_version) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, "
                "  provider = excluded.provider, platform = COALESCE(excluded.platform, platform), "
                "  device_name = COALESCE(excluded.device_name, device_name), device_id = excluded.device_id, "
                "  app_version = COALESCE(excluded.app_version, app_version), "
                "  active = 1, invalidated_at = NULL, invalidated_reason = NULL, last_seen = CURRENT_TIMESTAMP",
                (user_id, data.token, data.provider, data.platform, data.device_name, device_id, data.app_version),
            )
        else:
            if decision == "new" and user_id is not None:
                _audit(c, "push_tokens_native", tok, device_id, None, user_id, "claimed")
            c.execute(
                "INSERT INTO push_tokens_native (user_id, token, provider, platform, device_name, device_id, app_version) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(token) DO UPDATE SET "
                "  user_id = COALESCE(excluded.user_id, user_id), "
                "  provider = excluded.provider, platform = COALESCE(excluded.platform, platform), "
                "  device_name = COALESCE(excluded.device_name, device_name), "
                "  device_id = COALESCE(excluded.device_id, device_id), "
                "  app_version = COALESCE(excluded.app_version, app_version), "
                "  active = 1, last_seen = CURRENT_TIMESTAMP",
                (user_id, data.token, data.provider, data.platform, data.device_name, device_id, data.app_version),
            )
        # См. комментарий в subscribe() выше — device-wide зачистка только
        # после подтверждённого reassign, не на голое заявление device_id
        # в новой регистрации (пре-мёрдж ревью, P1-блокер).
        if decision == "reassign":
            _reassign_device_if_needed(c, device_id, user_id)
        _upsert_push_device(c, data, user_id, device_id, tok)
        if data.onesignal_subscription_id:
            # A provider-verified replacement belongs to this authenticated
            # installation; retire only this owner's prior pilot tokens.
            c.execute(
                "UPDATE push_devices SET enabled=0, invalidated_reason='token_rotated', "
                "invalidated_at=CURRENT_TIMESTAMP WHERE user_id=? AND device_id=? "
                "AND app_id='com.urtruck.app.qa2' AND push_provider=? AND push_token!=? "
                "AND onesignal_subscription_id IS NOT NULL AND enabled=1",
                (user_id, device_id, data.provider, tok),
            )
        c.commit()
    return {"ok": True, "user_id": user_id}


@push_router.post("/unregister-native")
def unregister_native(body: dict, authorization: Optional[str] = Header(None)):
    """Деактивировать native push-токен (P1-3/P1-4: soft-deactivate +
    owner-check, было — hard DELETE без проверки владельца)."""
    token = body.get("token")
    if not token:
        raise HTTPException(status_code=400, detail="token required")
    user_id = _optional_user_id(authorization)
    with get_conn() as c:
        row = c.execute("SELECT * FROM push_tokens_native WHERE token = ?", (token,)).fetchone()
        if row is None:
            return {"ok": True}
        owner = row["user_id"]
        # Пре-мёрдж ревью (05.08.2026, P1-блокер, найден независимым
        # ревьюером): было `owner is not None AND user_id is not None AND
        # owner != user_id` — раз ПОЛНОСТЬЮ анонимный запрос (без заголовка
        # Authorization вообще) даёт user_id=None, второе условие всегда
        # ложно, и проверка НИКОГДА не срабатывала для анонимного
        # вызывающего — любой мог молча деактивировать ЧУЖУЮ владеемую
        # запись, просто не приложив токен. Корректная модель (см. докстринг
        # выше): владеемую (owner is not None) запись может деактивировать
        # ТОЛЬКО её реальный владелец — анонимный вызывающий не приравнён к
        # владельцу. Анонимные (owner is None) записи по-прежнему может
        # деактивировать кто угодно, включая анонима — это не менялось.
        if owner is not None and owner != user_id:
            raise HTTPException(status_code=403, detail="Нельзя удалить чужой push-токен")
        c.execute(
            "UPDATE push_tokens_native SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ? WHERE token = ?",
            (body.get("reason", "user_unregistered"), token),
        )
        c.execute(
            "UPDATE push_devices SET enabled = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE push_token = ? "
            "AND (user_id IS NULL OR user_id = ?)",
            (body.get("reason", "user_unregistered"), token, user_id),
        )
        _audit(c, "push_tokens_native", token, row["device_id"] if "device_id" in row.keys() else None,
               owner, owner, "deactivated")
        c.commit()
    return {"ok": True}


@push_router.post("/receipt")
def receipt(body: PushReceiptIn, user=Depends(get_user)):
    """Idempotently record client receipt/opening of its own native push.

    FCM/APNs success means provider acceptance only.  This endpoint therefore
    does not trigger retries or expose payloads; it adds diagnostic evidence
    solely when the authenticated recipient's *same installation* has a
    matching provider-accepted delivery-log row.
    """
    event_id = (body.event_id or "").strip()
    device_id = _clean_device_id(body.device_id)
    if not event_id or len(event_id) > 256 or not device_id:
        raise HTTPException(status_code=400, detail="Некорректный push receipt")
    with get_conn() as c:
        row = c.execute(
            "SELECT id FROM push_delivery_log WHERE event_id=? AND recipient_user_id=? "
            "AND device_id=? AND status='sent' ORDER BY id DESC LIMIT 1",
            (event_id, user["id"], device_id),
        ).fetchone()
        if row is None:
            # Do not reveal whether this event exists for another account or
            # installation. A 404 is safe and keeps the endpoint write-only.
            raise HTTPException(status_code=404, detail="Push delivery не найдена")
        if body.opened:
            c.execute(
                "UPDATE push_delivery_log SET received_at=COALESCE(received_at, CURRENT_TIMESTAMP), "
                "opened_at=COALESCE(opened_at, CURRENT_TIMESTAMP) WHERE id=?",
                (row["id"],),
            )
        else:
            c.execute(
                "UPDATE push_delivery_log SET received_at=COALESCE(received_at, CURRENT_TIMESTAMP) WHERE id=?",
                (row["id"],),
            )
        c.commit()
    return {"ok": True}


def deactivate_user_push(
    user_id: str,
    device_id: Optional[str] = None,
    reason: str = "logout",
    *,
    connection=None,
) -> dict:
    """P1-3/P1-4: используется при logout/удалении аккаунта (api/registration.py).
    Деактивирует ВСЕ push_subscriptions/push_tokens_native текущего user_id
    (опционально — только конкретного device_id, если известен). Мягко
    (active=0), не удаляет исторические записи (аудит/дебаг)."""
    if not user_id:
        return {"web": 0, "native": 0}
    if connection is None:
        with get_conn() as c:
            result = deactivate_user_push(
                user_id,
                device_id=device_id,
                reason=reason,
                connection=c,
            )
            c.commit()
            return result
    c = connection
    if device_id:
        web = c.execute(
            "UPDATE push_subscriptions SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ? WHERE user_id = ? AND device_id = ? AND (active = 1 OR active IS NULL)",
            (reason, user_id, device_id),
        ).rowcount
        native = c.execute(
            "UPDATE push_tokens_native SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ? WHERE user_id = ? AND device_id = ? AND (active = 1 OR active IS NULL)",
            (reason, user_id, device_id),
        ).rowcount
        devices = c.execute(
            "UPDATE push_devices SET enabled = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ?, updated_at = CURRENT_TIMESTAMP "
            "WHERE user_id = ? AND device_id = ? AND enabled = 1",
            (reason, user_id, device_id),
        ).rowcount
    else:
        web = c.execute(
            "UPDATE push_subscriptions SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ? WHERE user_id = ? AND (active = 1 OR active IS NULL)",
            (reason, user_id),
        ).rowcount
        native = c.execute(
            "UPDATE push_tokens_native SET active = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ? WHERE user_id = ? AND (active = 1 OR active IS NULL)",
            (reason, user_id),
        ).rowcount
        devices = c.execute(
            "UPDATE push_devices SET enabled = 0, invalidated_at = CURRENT_TIMESTAMP, "
            "invalidated_reason = ?, updated_at = CURRENT_TIMESTAMP "
            "WHERE user_id = ? AND enabled = 1",
            (reason, user_id),
        ).rowcount
    if web or native or devices:
        _audit(c, "push_subscriptions+native", f"user:{user_id}", device_id, user_id, None, "deactivated")
    return {"web": web, "native": native, "devices": devices}


def logout_session_and_deactivate_push(user_id: str, raw_token: str) -> dict:
    """Atomically fence the old session, deactivate push and revoke auth.

    Sharing one SQLite transaction with push registration gives deterministic
    ordering: a registration that commits first is deactivated by logout; a
    registration that tries to write afterwards observes the logout tombstone
    (or loses its stale read transaction with retryable DB busy).
    """
    authorization = f"Bearer {raw_token}"
    from database import registration_dal as reg_dal
    session = reg_dal.session_logout_context(raw_token)
    account_id = session["driver_id"] if session else user_id
    device_id = session.get("device_id") if session else None
    profile_ids = reg_dal.owned_profile_ids(account_id) if device_id else [user_id]
    with get_conn() as c:
        result = {"web": 0, "native": 0, "devices": 0}
        for profile_id in profile_ids:
            _insert_logout_tombstone(c, profile_id, authorization, device_id)
            cleared = deactivate_user_push(profile_id, device_id=device_id, reason="logout", connection=c)
            for key in result:
                result[key] += cleared.get(key, 0)
        revoked = c.execute(
            "DELETE FROM reg_sessions WHERE token=?",
            (raw_token,),
        ).rowcount > 0
        c.commit()
    return {**result, "revoked": revoked}


@push_router.post("/logout-cleanup")
def logout_cleanup(
    body: dict,
    user=Depends(get_user),
    authorization: Optional[str] = Header(None),
):
    """P1-3/P1-4: явный endpoint для фронта — вызывается при logout ДО
    удаления локального токена авторизации. Деактивирует push для текущего
    пользователя (+ конкретного device_id, если передан — иначе все
    устройства этого пользователя)."""
    device_id = _clean_device_id(body.get("device_id"))
    from database import registration_dal as reg_dal
    raw_token = authorization.split(" ", 1)[1] if authorization and authorization.startswith("Bearer ") else None
    context = reg_dal.get_session_context(raw_token) if raw_token else None
    session = reg_dal.session_logout_context(raw_token) if raw_token else None
    if device_id and session and session.get("device_id") and device_id != session["device_id"]:
        raise HTTPException(status_code=403, detail="DEVICE_NOT_OWNED_BY_SESSION")
    profile_ids = reg_dal.owned_profile_ids(context["account_id"]) if (device_id and context) else [user["id"]]
    result = {"web": 0, "native": 0, "devices": 0}
    with get_conn() as c:
        for profile_id in profile_ids:
            _insert_logout_tombstone(c, profile_id, authorization, device_id)
            cleared = deactivate_user_push(profile_id, device_id=device_id, reason="logout", connection=c)
            for key in result:
                result[key] += cleared.get(key, 0)
        c.commit()
    return {"ok": True, **result}


# Backward-compatible обёртка — использовалась в старом коде.
def send_to_user(user_id: str, title: str, body: str, url: str = "/", kind: str = "info", data: dict = None) -> int:
    """Legacy: отправить push юзеру. Возвращает суммарное число отправленных.

    PR-C2 (P0-2 app icon badge): добавлены опциональные `kind` и `data`
    параметры. Существующие вызовы (`send_to_user(uid, title, body)`)
    не ломаются. Новые callsites (chat.py) передают kind='chat' чтобы
    push_sender автоматически вычислил unread badge и положил его в
    APNs payload — без этого красный кружок на иконке UrTruck не
    появляется на iPhone home screen даже при включённых notifications.

    QA-аудит P1 (blocking push): push_sender.send делает синхронный
    Отправка через прямой native gateway выполняется в фоне, чтобы сетевые
    задержки FCM/APNs не блокировали обработчик запроса.
    Теперь отправка уходит в daemon-поток; возвращаемое значение нигде не
    использовалось (проверено по всем callsites), /push/test зовёт
    push_sender.send напрямую и сохраняет диагностику.
    """
    payload_data = dict(data or {})
    event_id = payload_data.get("event_id") or payload_data.get("event_key") or str(uuid.uuid4())
    payload_data.update(event_id=event_id, kind=kind, url=url)
    try:
        payload_data.update(push_sender.notification_reference(user_id, title, body, url, (data or {}).get("event_id") or (data or {}).get("event_key")))
        from services import push_gateway
        push_gateway.enqueue_event(event_id, str(payload_data.get("type") or kind), user_id,
                                   {"title": title, "body": body, "data": payload_data})
    except Exception:
        # Preserve the committed business response; the sender retries the
        # enqueue before attempting delivery. Never log payloads/credentials.
        print("[push] durable enqueue failed; sender retry scheduled", flush=True)
    def _bg():
        try:
            push_sender.send(user_id, title, body, url=url, kind=kind, data=payload_data, event_id=event_id)
        except Exception:
            print("[push] background send failed; inspect delivery log", flush=True)
    threading.Thread(target=_bg, daemon=True).start()
    return 0


@push_router.post("/test")
def test_push(body: dict, user=Depends(get_user)):
    """Тестовая отправка себе."""
    r = push_sender.send(
        user["id"],
        body.get("title", "UrTruck"),
        body.get("body", "Тестовое уведомление"),
        kind="test",
        url=body.get("url", "/"),
    )
    return {"sent": r["total"], "web": r["web"], "native": r["native"]}


_init_schema()
