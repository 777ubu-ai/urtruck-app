"""DAL для регистрации водителей."""
import json
import secrets
import hashlib
from datetime import datetime, timedelta
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from database.db import get_conn, new_id


def _migrate(c):
    """Добавляет новые колонки в существующую таблицу (идемпотентно)."""
    cols = {r["name"] for r in c.execute("PRAGMA table_info(drivers_registration)").fetchall()}
    additions = [
        ("manual_review_required", "INTEGER DEFAULT 0"),
        ("manual_review_reason", "TEXT"),
        ("verification_level", "INTEGER DEFAULT 0"),
        ("verification_provider_status", "TEXT DEFAULT 'unavailable'"),
        ("role", "TEXT DEFAULT 'guest'"),
        ("is_demo", "INTEGER DEFAULT 0"),
        ("city", "TEXT"),
        ("about", "TEXT"),
        # Canonical login identity. Historically email OTP reused `phone` as a
        # generic identifier. Once ProfileV2 saved the real contact phone, a
        # later email login could no longer find that row and could create a
        # duplicate account. Email/social identity now has its own column;
        # `phone` remains only a logistics/contact number.
        ("email", "TEXT"),
        # ТЗ онбординг — поля 6-шагового мастера водителя фуры.
        ("birth_date", "TEXT"),
        ("personal_photo_url", "TEXT"),
        ("residence_status", "TEXT"),
        ("citizenship_country", "TEXT"),
        ("driver_citizenship_country_code", "TEXT"),
        ("vehicle_registration_country_code", "TEXT"),
        ("vehicle_registration_country", "TEXT"),
        ("id_doc_type", "TEXT"),
        ("id_front_url", "TEXT"),
        ("id_back_url", "TEXT"),
        ("license_category", "TEXT"),
        ("license_issue_date", "TEXT"),
        ("license_expiry", "TEXT"),
        ("license_number", "TEXT"),
        ("license_selfie_url", "TEXT"),
        ("tech_back_url", "TEXT"),
        ("license_back_url", "TEXT"),
        ("vehicle_model", "TEXT"),
        ("trailer_plate", "TEXT"),
        ("vehicle_color", "TEXT"),
        ("body_type", "TEXT"),
        ("truck_kind", "TEXT"),
        ("capacity_tons", "REAL"),
        ("volume_m3", "REAL"),
        ("dims_l_m", "REAL"), ("dims_w_m", "REAL"), ("dims_h_m", "REAL"),
        ("adr", "INTEGER DEFAULT 0"),
        ("adr_cert_url", "TEXT"),
        ("vehicle_photo_url", "TEXT"),
        ("cabin_photo_url", "TEXT"),
        ("has_straps", "INTEGER DEFAULT 0"),
        ("draft_json", "TEXT"),
        ("submitted_at", "TEXT"),
        ("basic_onboarding_completed", "INTEGER DEFAULT 0"),
        ("basic_onboarding_completed_at", "TEXT"),
    ]
    for name, ddl in additions:
        if name not in cols:
            c.execute(f"ALTER TABLE drivers_registration ADD COLUMN {name} {ddl}")


def _migrate_account_profiles(c):
    """Add per-token profile selection while preserving every legacy token.

    Existing session.driver_id remains the authenticated principal. NULL
    active_profile_id therefore means the original profile for old sessions.
    Existing registration IDs are seeded as their own account profile; no
    listing/deal/chat foreign keys or user records are rewritten.
    """
    session_cols = {r["name"] for r in c.execute("PRAGMA table_info(reg_sessions)").fetchall()}
    if "active_profile_id" not in session_cols:
        c.execute("ALTER TABLE reg_sessions ADD COLUMN active_profile_id TEXT")
    if "device_id" not in session_cols:
        c.execute("ALTER TABLE reg_sessions ADD COLUMN device_id TEXT")
    c.execute("""CREATE TABLE IF NOT EXISTS profile_switch_receipts (
        old_token_hash TEXT PRIMARY KEY, operation_id TEXT NOT NULL,
        target_profile_id TEXT NOT NULL, new_token TEXT NOT NULL,
        expires_at TEXT NOT NULL
    )""")
    c.execute("CREATE INDEX IF NOT EXISTS idx_profile_switch_receipts_expiry ON profile_switch_receipts(expires_at)")
    c.execute("""CREATE TABLE IF NOT EXISTS profile_switch_operations (
        operation_hash TEXT PRIMARY KEY, old_token_hash TEXT NOT NULL,
        target_profile_id TEXT NOT NULL, device_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
    )""")
    c.execute("CREATE INDEX IF NOT EXISTS idx_profile_switch_operations_expiry ON profile_switch_operations(expires_at)")
    c.execute(
        "INSERT OR IGNORE INTO account_profiles(account_id, profile_id) "
        "SELECT id, id FROM drivers_registration"
    )


def _migrate_email_identity(c):
    """Backfill stable auth-email identity and protect it from duplicates.

    Legacy email registrations stored the email in `phone`. Preserve those
    accounts by copying email-shaped values into the new `email` column before
    ProfileV2/contact-phone updates happen. A case-insensitive partial unique
    index prevents two UrTruck accounts from owning the same login email.

    Historical duplicates should never block production startup: if any are
    already present, log the condition and skip only the unique index so an
    operator can reconcile them safely.
    """
    try:
        c.execute(
            "UPDATE drivers_registration "
            "SET email = lower(trim(phone)) "
            "WHERE (email IS NULL OR trim(email) = '') "
            "AND phone IS NOT NULL AND instr(phone, '@') > 1"
        )
        dups = c.execute(
            "SELECT lower(trim(email)) AS normalized_email, COUNT(*) AS n "
            "FROM drivers_registration "
            "WHERE email IS NOT NULL AND trim(email) != '' "
            "GROUP BY lower(trim(email)) HAVING n > 1"
        ).fetchall()
        if dups:
            print(
                f"[migrate] UNIQUE(email) skipped: found {len(dups)} duplicate login emails; "
                "reconcile accounts before enabling the index.",
                flush=True,
            )
            return
        c.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_reg_email_ci "
            "ON drivers_registration(lower(trim(email))) "
            "WHERE email IS NOT NULL AND trim(email) != ''"
        )
    except Exception as e:
        print(f"[migrate] email identity migration skipped: {e}", flush=True)


def _migrate_unique_iin(c):
    """DB-level защита от дубликата ИИН среди approved-водителей."""
    try:
        dups = c.execute(
            "SELECT iin, COUNT(*) AS n FROM drivers_registration "
            "WHERE iin IS NOT NULL AND iin != '' AND status = 'approved' "
            "GROUP BY iin HAVING n > 1"
        ).fetchall()
        if dups:
            sample = ", ".join(f"{r['iin'][:6]}***({r['n']})" for r in dups[:5])
            print(
                f"[migrate] UNIQUE(iin) пропущен: найдено {len(dups)} дублей "
                f"среди approved — {sample}. Разрулите вручную, затем перезапустите.",
                flush=True,
            )
            return
        c.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_reg_iin_approved "
            "ON drivers_registration(iin) "
            "WHERE iin IS NOT NULL AND iin != '' AND status = 'approved'"
        )
    except Exception as e:
        print(f"[migrate] UNIQUE(iin) skipped: {e}", flush=True)


# ---------- Lazy registration ----------
def create_guest() -> dict:
    """Создать гостя (verification_level=0).
    Уникальный placeholder для phone, чтобы удовлетворить UNIQUE NOT NULL ограничение в старых схемах."""
    with get_conn() as c:
        did = new_id()
        placeholder_phone = f"guest_{did[:12]}"
        c.execute(
            "INSERT INTO drivers_registration (id, phone, verification_level, role, current_step) "
            "VALUES (?, ?, 0, 'guest', 0)",
            (did, placeholder_phone),
        )
        row = c.execute("SELECT * FROM drivers_registration WHERE id = ?", (did,)).fetchone()
        return dict(row)


def upgrade_level(driver_id: str, level: int, role: str = None):
    """Повысить уровень доверия (0→1→2→3)."""
    fields = {"verification_level": level}
    if role:
        fields["role"] = role
    update_driver(driver_id, fields)


def init_registration_schema():
    """Выполнить schema для таблиц регистрации + миграции."""
    schema = Path(__file__).resolve().parent / "registration_schema.sql"
    with get_conn() as c:
        c.executescript(schema.read_text(encoding="utf-8"))
        _migrate(c)
        _migrate_email_identity(c)
        _migrate_unique_iin(c)
        _migrate_account_profiles(c)
        c.commit()


# ---------- Verification Codes ----------
def save_code(phone: str, code: str, ttl_minutes: int = 5):
    expires = (datetime.utcnow() + timedelta(minutes=ttl_minutes)).isoformat()
    with get_conn() as c:
        c.execute(
            "INSERT INTO verification_codes (phone, code, expires_at) VALUES (?, ?, ?) "
            "ON CONFLICT(phone) DO UPDATE SET code=?, expires_at=?, attempts=0",
            (phone, code, expires, code, expires),
        )


def check_code(phone: str, code: str) -> bool:
    with get_conn() as c:
        row = c.execute(
            "SELECT code, expires_at, attempts FROM verification_codes WHERE phone = ?",
            (phone,),
        ).fetchone()
        if not row:
            return False
        c.execute("UPDATE verification_codes SET attempts = attempts + 1 WHERE phone = ?", (phone,))
        if row["attempts"] >= 5:
            return False
        if row["expires_at"] < datetime.utcnow().isoformat():
            return False
        return row["code"] == code


def consume_code(phone: str, code: str) -> bool:
    """Validate AND atomically consume an OTP code in one transaction.

    §23 hardening (2026-09-14): api/registration.py's email_verify/wa_verify
    used to call check_code(phone, code) and, only on a truthy result, call
    delete_code(phone) as a SEPARATE follow-up call -- two independent
    get_conn() transactions with an open window between them. Two concurrent
    verify requests for the same phone/code (a client double-tap/retry, or a
    deliberate race) could both pass check_code() before either deleted the
    row, both proceed past the "invalid code" gate, and each mint its own
    session token from the one OTP code -- violating one-time-use.

    Fix: read, expiry/attempts validation, and consumption happen inside a
    SINGLE get_conn() transaction, and the code is proven single-use by the
    DELETE's rowcount, not by the earlier SELECT. SQLite serializes
    concurrent writers on the same row (WAL + busy_timeout, see db.py); the
    first transaction to reach the DELETE removes the row and commits, and
    the second transaction's DELETE (whether its own preceding SELECT saw
    the row or not) then always affects 0 rows and correctly returns False --
    there is no window in which two callers can both observe "consumed
    successfully". Callers should use this instead of the separate
    check_code()+delete_code() pair; those two remain for any caller that
    genuinely needs a non-consuming (or independently-timed) check, but the
    real login endpoints below use consume_code() exclusively.
    """
    with get_conn() as c:
        row = c.execute(
            "SELECT code, expires_at, attempts FROM verification_codes WHERE phone = ?",
            (phone,),
        ).fetchone()
        if not row:
            return False
        c.execute("UPDATE verification_codes SET attempts = attempts + 1 WHERE phone = ?", (phone,))
        if row["attempts"] >= 5:
            return False
        if row["expires_at"] < datetime.utcnow().isoformat():
            return False
        if row["code"] != code:
            return False
        cur = c.execute(
            "DELETE FROM verification_codes WHERE phone = ? AND code = ?",
            (phone, code),
        )
        return cur.rowcount > 0


def delete_code(phone: str):
    with get_conn() as c:
        c.execute("DELETE FROM verification_codes WHERE phone = ?", (phone,))


# ---------- Driver Registration ----------
def _normalize_email(value: str) -> str:
    return str(value or "").strip().lower()


class AmbiguousEmailIdentityError(Exception):
    """Raised when a canonical login email resolves to MORE THAN ONE account.

    Security audit 25.08.2026 (owner review, PR #298 round 3): _migrate_
    email_identity() deliberately skips its UNIQUE(email) index when
    historical duplicate canonical emails already exist, so it can never
    block production startup. Before this fix, get_or_create_driver_by_email
    then used `SELECT ... LIMIT 1` — meaning a verified Google/Apple/Email
    identity could silently resolve to an ARBITRARY one of several accounts
    sharing that canonical email, handing a UrTruck session for someone
    else's account to whoever controls the colliding email. Fail closed
    instead: never guess which of several matching accounts is "the" one.
    """
    def __init__(self, normalized_email: str, count: int):
        self.normalized_email = normalized_email
        self.count = count
        super().__init__(f"ambiguous_email_identity: {count} accounts match this canonical email")


def get_or_create_driver_by_email(email: str, upgrade_guest_id: str = None) -> dict:
    """Find/create an account by stable login email, never by contact phone.

    Raises AmbiguousEmailIdentityError (fail-closed, no row returned, no
    caller should ever issue a session) if MORE THAN ONE existing account
    matches this canonical email — across BOTH the `email` column and the
    legacy phone-as-email path combined, since either alone under-counts a
    real collision spanning both storage shapes.
    """
    normalized = _normalize_email(email)
    if not normalized or "@" not in normalized:
        raise ValueError("invalid email identity")

    with get_conn() as c:
        email_matches = c.execute(
            "SELECT * FROM drivers_registration WHERE lower(trim(email)) = ?",
            (normalized,),
        ).fetchall()

        # Extra legacy safety if a row was created before the email migration
        # and the migration has not yet run in this worker/process. Exclude
        # rows already counted via the email column to avoid double-counting
        # the same account under both paths.
        legacy_matches = c.execute(
            "SELECT * FROM drivers_registration "
            "WHERE lower(trim(phone)) = ? AND instr(phone, '@') > 1 "
            "AND (email IS NULL OR trim(email) = '')",
            (normalized,),
        ).fetchall()

        by_id = {r["id"]: dict(r) for r in email_matches}
        legacy_only_ids = set()
        for r in legacy_matches:
            if r["id"] not in by_id:
                by_id[r["id"]] = dict(r)
                legacy_only_ids.add(r["id"])

        if len(by_id) > 1:
            raise AmbiguousEmailIdentityError(normalized, len(by_id))

        if len(by_id) == 1:
            driver_id, row = next(iter(by_id.items()))
            if driver_id in legacy_only_ids:
                c.execute(
                    "UPDATE drivers_registration SET email = ? WHERE id = ?",
                    (normalized, driver_id),
                )
                row = dict(c.execute(
                    "SELECT * FROM drivers_registration WHERE id = ?",
                    (driver_id,),
                ).fetchone())
            return row

        if upgrade_guest_id:
            # A guest may have completed name/phone/role onboarding before
            # attaching a verified email identity. The authenticated guest
            # session and empty email are the ownership proof; requiring the
            # phone to still look like guest_* wrongly created a second account
            # and let BETA provisioning overwrite the intended role.
            existing = c.execute(
                "SELECT * FROM drivers_registration WHERE id = ? "
                "AND (email IS NULL OR trim(email) = '')",
                (upgrade_guest_id,),
            ).fetchone()
            if existing:
                c.execute(
                    "UPDATE drivers_registration SET email = ?, whatsapp_verified = 0, "
                    "verification_level = MAX(verification_level, 1), current_step = 2 "
                    "WHERE id = ?",
                    (normalized, upgrade_guest_id),
                )
                row = c.execute(
                    "SELECT * FROM drivers_registration WHERE id = ?",
                    (upgrade_guest_id,),
                ).fetchone()
                return dict(row)

        did = new_id()
        # Keep a non-email placeholder in phone for compatibility with older
        # deployed schemas where phone was NOT NULL/UNIQUE. ProfileV2 replaces
        # this with the real logistics contact before registration completes.
        placeholder_phone = f"auth_{did[:12]}"
        c.execute(
            "INSERT INTO drivers_registration "
            "(id, phone, email, whatsapp_verified, verification_level, current_step) "
            "VALUES (?, ?, ?, 0, 1, 2)",
            (did, placeholder_phone, normalized),
        )
        row = c.execute("SELECT * FROM drivers_registration WHERE id = ?", (did,)).fetchone()
        return dict(row)


def get_or_create_driver(phone: str, upgrade_guest_id: str = None) -> dict:
    """Find/create by auth identifier.

    Phone identifiers keep the existing verified-phone flow. Email-shaped
    identifiers are routed to the stable email identity path so saving a real
    contact phone can never break future Email/Google/Apple login.
    """
    identifier = str(phone or "").strip()
    if "@" in identifier:
        return get_or_create_driver_by_email(identifier, upgrade_guest_id=upgrade_guest_id)

    with get_conn() as c:
        row = c.execute("SELECT * FROM drivers_registration WHERE phone = ?", (identifier,)).fetchone()
        if row:
            return dict(row)

        if upgrade_guest_id:
            existing = c.execute(
                "SELECT * FROM drivers_registration WHERE id = ? AND (phone IS NULL OR phone LIKE 'guest_%')",
                (upgrade_guest_id,),
            ).fetchone()
            if existing:
                c.execute(
                    "UPDATE drivers_registration SET phone = ?, whatsapp_verified = 1, "
                    "verification_level = MAX(verification_level, 1), current_step = 2 "
                    "WHERE id = ?",
                    (identifier, upgrade_guest_id),
                )
                row = c.execute("SELECT * FROM drivers_registration WHERE id = ?", (upgrade_guest_id,)).fetchone()
                return dict(row)

        did = new_id()
        c.execute(
            "INSERT INTO drivers_registration (id, phone, whatsapp_verified, verification_level, current_step) "
            "VALUES (?, ?, 1, 1, 2)",
            (did, identifier),
        )
        row = c.execute("SELECT * FROM drivers_registration WHERE id = ?", (did,)).fetchone()
        return dict(row)


def get_driver(driver_id: str) -> dict | None:
    with get_conn() as c:
        row = c.execute("SELECT * FROM drivers_registration WHERE id = ?", (driver_id,)).fetchone()
        return dict(row) if row else None


def find_approved_by_iin(iin: str, exclude_id: str = None):
    with get_conn() as c:
        q = "SELECT id, phone, full_name FROM drivers_registration WHERE iin = ? AND status = 'approved'"
        params = [iin]
        if exclude_id:
            q += " AND id != ?"
            params.append(exclude_id)
        row = c.execute(q, params).fetchone()
    return dict(row) if row else None


def find_approved_by_plate(plate: str, exclude_id: str = None):
    with get_conn() as c:
        q = "SELECT id, phone, full_name FROM drivers_registration WHERE vehicle_plate = ? AND status = 'approved'"
        params = [plate]
        if exclude_id:
            q += " AND id != ?"
            params.append(exclude_id)
        row = c.execute(q, params).fetchone()
    return dict(row) if row else None


def update_driver(driver_id: str, updates: dict):
    if not updates:
        return
    for key in ("license_ocr", "passport_ocr"):
        if key in updates and not isinstance(updates[key], str):
            updates[key] = json.dumps(updates[key], ensure_ascii=False)
    keys = ", ".join([f"{k} = ?" for k in updates])
    with get_conn() as c:
        c.execute(
            f"UPDATE drivers_registration SET {keys}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (*updates.values(), driver_id),
        )


# ---------- Sessions ----------
def create_session(driver_id: str, ttl_days: int = 30) -> str:
    token = secrets.token_urlsafe(32)
    expires = (datetime.utcnow() + timedelta(days=ttl_days)).isoformat()
    with get_conn() as c:
        c.execute(
            "INSERT OR IGNORE INTO account_profiles(account_id,profile_id) VALUES (?,?)",
            (driver_id, driver_id),
        )
        c.execute(
            "INSERT INTO reg_sessions (token, driver_id, expires_at) VALUES (?, ?, ?)",
            (token, driver_id, expires),
        )
    return token


def delete_session(token: str) -> bool:
    """QA-аудит P1-7: явный revoke токена при logout."""
    if not token:
        return False
    with get_conn() as c:
        cur = c.execute("DELETE FROM reg_sessions WHERE token = ?", (token,))
        return cur.rowcount > 0


def revoke_sessions_for_driver(driver_id: str) -> int:
    """Отозвать все сессии пользователя."""
    if not driver_id:
        return 0
    with get_conn() as c:
        return c.execute("DELETE FROM reg_sessions WHERE driver_id = ?", (driver_id,)).rowcount


def rotate_sessions_for_driver(driver_id: str, *, connection=None) -> str:
    """Отозвать старые сессии и выдать новую в общей транзакции."""
    if connection is None:
        with get_conn() as c:
            return rotate_sessions_for_driver(driver_id, connection=c)
    token = secrets.token_urlsafe(32)
    expires = (datetime.utcnow() + timedelta(days=30)).isoformat()
    connection.execute("DELETE FROM reg_sessions WHERE driver_id = ?", (driver_id,))
    connection.execute(
        "INSERT INTO reg_sessions (token, driver_id, expires_at) VALUES (?, ?, ?)",
        (token, driver_id, expires),
    )
    return token


def get_session_context(token: str) -> dict | None:
    """Resolve immutable principal and server-owned active profile for a token.

    A forged or stale active_profile_id fails closed. Legacy tokens have NULL
    selection and continue to resolve to their original driver_id.
    """
    with get_conn() as c:
        row = c.execute(
            "SELECT driver_id, COALESCE(active_profile_id, driver_id) AS active_profile_id, expires_at "
            "FROM reg_sessions WHERE token = ?",
            (token,),
        ).fetchone()
        if not row:
            return None
        if row["expires_at"] < datetime.utcnow().isoformat():
            c.execute("DELETE FROM reg_sessions WHERE token = ?", (token,))
            return None
        principal_id = row["driver_id"]
        active_id = row["active_profile_id"]
        if active_id != principal_id:
            owned = c.execute(
                "SELECT 1 FROM account_profiles WHERE account_id=? AND profile_id=?",
                (principal_id, active_id),
            ).fetchone()
            if not owned:
                return None
        profile = c.execute(
            "SELECT id FROM drivers_registration WHERE id=? AND COALESCE(status,'')!='deleted'",
            (active_id,),
        ).fetchone()
        if not profile:
            return None
        return {"account_id": principal_id, "profile_id": active_id}


def get_driver_by_token(token: str) -> str | None:
    context = get_session_context(token)
    return context["profile_id"] if context else None


def get_account_profiles(account_id: str) -> list[dict]:
    with get_conn() as c:
        rows = c.execute(
            "SELECT p.profile_id AS id, d.role, d.full_name AS name, d.status, "
            "COALESCE(d.verification_level,0) AS verification_level "
            "FROM account_profiles p JOIN drivers_registration d ON d.id=p.profile_id "
            "WHERE p.account_id=? ORDER BY CASE WHEN p.profile_id=? THEN 0 ELSE 1 END, p.created_at",
            (account_id, account_id),
        ).fetchall()
    return [dict(row) for row in rows]


def is_secondary_role_profile(profile_id: str) -> bool:
    """Return whether this registration profile is owned by another principal."""
    with get_conn() as c:
        return bool(c.execute(
            "SELECT 1 FROM account_profiles WHERE profile_id=? AND account_id!=? LIMIT 1",
            (profile_id, profile_id),
        ).fetchone())


def issue_profile_switch_operation(token: str, profile_id: str, device_id: str) -> str | None:
    """Mint and persist an authorized, one-use CSPRNG operation key."""
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        session = c.execute(
            "SELECT driver_id,expires_at FROM reg_sessions WHERE token=?", (token,)
        ).fetchone()
        now = datetime.utcnow().isoformat()
        if not session or session["expires_at"] < now:
            return None
        principal = c.execute(
            "SELECT status,verification_level FROM drivers_registration WHERE id=?",
            (session["driver_id"],),
        ).fetchone()
        if (not principal or principal["status"] == "deleted"
                or int(principal["verification_level"] or 0) < 1):
            return None
        target = c.execute(
            "SELECT 1 FROM drivers_registration d WHERE d.id=? AND COALESCE(d.status,'')!='deleted' "
            "AND (d.id=? OR EXISTS (SELECT 1 FROM account_profiles p "
            "WHERE p.account_id=? AND p.profile_id=d.id))",
            (profile_id, session["driver_id"], session["driver_id"]),
        ).fetchone()
        if not target:
            return None
        operation_id = secrets.token_urlsafe(32)
        operation_hash = hashlib.sha256(operation_id.encode("utf-8")).hexdigest()
        old_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        c.execute(
            "INSERT INTO profile_switch_operations(operation_hash,old_token_hash,target_profile_id,device_id,expires_at) "
            "VALUES(?,?,?,?,?)", (operation_hash, old_hash, profile_id, device_id, session["expires_at"]),
        )
        c.execute("DELETE FROM profile_switch_operations WHERE expires_at<?", (now,))
        return operation_id


def activate_session_profile(token: str, profile_id: str, operation_id: str, device_id: str | None = None) -> dict | None:
    """Atomically rotate one bearer and bind retries to one owned target."""
    with get_conn() as c:
        if not c.in_transaction:
            c.execute("BEGIN IMMEDIATE")
        old_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        receipt = c.execute(
            "SELECT r.operation_id,r.target_profile_id,r.new_token FROM profile_switch_receipts r "
            "JOIN reg_sessions s ON s.token=r.new_token "
            "WHERE r.old_token_hash=? AND r.expires_at>=? AND s.expires_at>=?",
            (old_hash, datetime.utcnow().isoformat(), datetime.utcnow().isoformat()),
        ).fetchone()
        if receipt:
            if receipt["operation_id"] == operation_id and receipt["target_profile_id"] == profile_id:
                return {"token": receipt["new_token"], "profile_id": profile_id, "replayed": True}
            return None
        operation_hash = hashlib.sha256(operation_id.encode("utf-8")).hexdigest()
        operation = c.execute(
            "SELECT old_token_hash,target_profile_id,device_id FROM profile_switch_operations "
            "WHERE operation_hash=? AND expires_at>=?", (operation_hash, datetime.utcnow().isoformat()),
        ).fetchone()
        if (not operation or operation["old_token_hash"] != old_hash
                or operation["target_profile_id"] != profile_id or operation["device_id"] != device_id):
            return None
        session = c.execute(
            "SELECT driver_id, expires_at FROM reg_sessions WHERE token=?", (token,)
        ).fetchone()
        if not session or session["expires_at"] < datetime.utcnow().isoformat():
            return False
        principal = c.execute(
            "SELECT status,verification_level FROM drivers_registration WHERE id=?",
            (session["driver_id"],),
        ).fetchone()
        if (not principal or principal["status"] == "deleted"
                or int(principal["verification_level"] or 0) < 1):
            return False
        if profile_id != session["driver_id"]:
            owned = c.execute(
                "SELECT 1 FROM account_profiles p JOIN drivers_registration d ON d.id=p.profile_id "
                "WHERE p.account_id=? AND p.profile_id=? AND d.status!='deleted'",
                (session["driver_id"], profile_id),
            ).fetchone()
            if not owned:
                return False
        else:
            exists = c.execute(
                "SELECT 1 FROM drivers_registration WHERE id=? AND status!='deleted'",
                (profile_id,),
            ).fetchone()
            if not exists:
                return False
        new_token = secrets.token_urlsafe(32)
        expires_at = session["expires_at"]
        c.execute(
            "INSERT INTO reg_sessions(token,driver_id,expires_at,active_profile_id,device_id) "
            "VALUES(?,?,?,?,?)", (new_token, session["driver_id"], expires_at, profile_id, device_id),
        )
        # Fence push writes that authenticated with the previous bearer before
        # rotation but reach their serialized UPSERT afterwards. Push queries
        # key this fence by device + bearer hash, independent of persona.
        if device_id and c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='push_logout_sessions'"
        ).fetchone():
            c.execute(
                "INSERT OR IGNORE INTO push_logout_sessions(user_id,device_id,session_hash) VALUES(?,?,?)",
                (session["driver_id"], device_id, old_hash),
            )
        c.execute("DELETE FROM reg_sessions WHERE token=?", (token,))
        c.execute(
            "INSERT INTO profile_switch_receipts(old_token_hash,operation_id,target_profile_id,new_token,expires_at) "
            "VALUES(?,?,?,?,?)", (old_hash, operation_id, profile_id, new_token,
                expires_at),
        )
        c.execute("DELETE FROM profile_switch_operations WHERE operation_hash=?", (operation_hash,))
        c.execute("DELETE FROM profile_switch_receipts WHERE expires_at<?", (datetime.utcnow().isoformat(),))
        return {"token": new_token, "profile_id": profile_id, "replayed": False}


def session_logout_context(token: str) -> dict | None:
    """Return trusted principal/profile/device for logout while bearer is valid."""
    with get_conn() as c:
        row = c.execute(
            "SELECT driver_id,COALESCE(active_profile_id,driver_id) AS profile_id,device_id "
            "FROM reg_sessions WHERE token=? AND expires_at>=?",
            (token, datetime.utcnow().isoformat()),
        ).fetchone()
        return dict(row) if row else None


def owned_profile_ids(account_id: str) -> list[str]:
    with get_conn() as c:
        rows = c.execute(
            "SELECT profile_id FROM account_profiles WHERE account_id=?", (account_id,)
        ).fetchall()
    return list(dict.fromkeys([account_id, *(r["profile_id"] for r in rows)]))


def principal_driver_for_token(token: str) -> str | None:
    context = get_session_context(token)
    return context["account_id"] if context else None


# ---------- Account deletion (App Store Guideline 5.1.1(v)) ----------
def delete_account(driver_id: str) -> bool:
    """Удаление аккаунта пользователем из приложения.

    Обезличивает PII и отзывает все сессии, но сохраняет техническую строку,
    чтобы связанные сделки/чаты не получили orphan foreign keys.
    """
    with get_conn() as c:
        exists = c.execute(
            "SELECT id FROM drivers_registration WHERE id = ?", (driver_id,)
        ).fetchone()
        if not exists:
            c.execute("DELETE FROM reg_sessions WHERE driver_id = ? OR active_profile_id = ?", (driver_id, driver_id))
            return False

        linked = c.execute(
            "SELECT profile_id FROM account_profiles WHERE account_id=? ORDER BY created_at",
            (driver_id,),
        ).fetchall()
        profile_ids = list(dict.fromkeys([driver_id, *(row["profile_id"] for row in linked)]))

        cols = {r["name"] for r in c.execute(
            "PRAGMA table_info(drivers_registration)"
        ).fetchall()}
        null_fields = [
            "full_name", "iin", "personal_photo_url", "license_selfie_url",
            "license_number", "license_ocr", "passport_ocr", "license_category",
            "license_issue_date", "license_expiry", "birth_date", "city",
            "about", "vehicle_plate", "emergency_contact", "passport_intl_url",
            "tir_book_url", "cmr_insurance_url", "vehicle_photo_url",
            "cabin_photo_url", "adr_cert_url", "draft_json", "avatar_url",
            "email",
        ]
        for profile_id in profile_ids:
            sets = []
            params = []
            if "phone" in cols:
                sets.append("phone = ?")
                params.append(f"deleted_{profile_id[:16]}")
            for f in null_fields:
                if f in cols:
                    sets.append(f"{f} = NULL")
            if "status" in cols:
                sets.append("status = 'deleted'")
            if "role" in cols:
                sets.append("role = 'deleted'")
            if "verification_level" in cols:
                sets.append("verification_level = 0")
            if "manual_review_required" in cols:
                sets.append("manual_review_required = 0")
            if "updated_at" in cols:
                sets.append("updated_at = CURRENT_TIMESTAMP")
            params.append(profile_id)
            c.execute(
                f"UPDATE drivers_registration SET {', '.join(sets)} WHERE id = ?",
                params,
            )
        placeholders = ",".join("?" for _ in profile_ids)
        c.execute(
            f"DELETE FROM reg_sessions WHERE driver_id IN ({placeholders}) OR active_profile_id IN ({placeholders})",
            (*profile_ids, *profile_ids),
        )
        c.execute(
            "UPDATE profile_creation_challenges SET consumed_at=COALESCE(consumed_at,CURRENT_TIMESTAMP) "
            "WHERE account_id=? AND consumed_at IS NULL",
            (driver_id,),
        )
        return True
