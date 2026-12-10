"""Отдельное подключение SQLite внешней ленты, без бизнес-таблиц UrTruck."""
import os
import json
import re
from datetime import datetime, timezone
import sqlite3
import stat
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import config
from services.external_freight_dates import loading_day


def _secure_database_files(path: Path):
    """Закрывает базу ленты и её файлы SQLite, включая уже созданные."""
    nofollow = getattr(os, "O_NOFOLLOW", 0)

    def secure_file(file_path: Path, *, create: bool):
        flags = os.O_RDWR | nofollow
        if create:
            flags |= os.O_CREAT
        try:
            fd = os.open(file_path, flags, 0o600)
        except FileNotFoundError:
            return
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise RuntimeError("external_feed_database_file_not_regular")
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)

    secure_file(path, create=True)
    for suffix in ("-wal", "-shm", "-journal"):
        # SQLite creates these after connect(), when the service umask may be
        # 0022. Pre-create them securely so new sidecars inherit private modes.
        secure_file(Path(str(path) + suffix), create=True)


def database_path():
    primary = Path(config.DB_PATH).expanduser().resolve()
    configured = os.getenv("EXTERNAL_FREIGHT_DB_PATH", "").strip()
    path = Path(configured).expanduser().resolve() if configured else primary.with_name("external-freight.sqlite3")
    if path == primary or (path.exists() and primary.exists() and path.samefile(primary)):
        raise RuntimeError("external_feed_database_must_be_separate")
    return path


def mirror_enabled():
    """Явный тестовый режим; production никогда не использует зеркало."""
    if not os.getenv('EXTERNAL_FREIGHT_TEST_MIRROR', '').strip():
        return False
    if config.URTRUCK_ENV not in {'test', 'qa', 'qa2', 'staging'}:
        raise RuntimeError('external_feed_test_mirror_forbidden_environment')
    return True


def _inside(root, path):
    return path == root or root in path.parents


def mirror_revision():
    """Идентификатор снимка в курсоре; его целостность проверяет workflow подготовки."""
    if not mirror_enabled():
        return None
    try:
        metadata = json.loads(Path(os.environ['EXTERNAL_FREIGHT_TEST_MANIFEST']).read_text(encoding='utf-8'))
        return metadata['sha256'] + ':' + metadata['source_snapshot_at']
    except (KeyError, TypeError, ValueError, OSError) as exc:
        raise RuntimeError('external_feed_test_mirror_manifest_invalid') from exc


def _mirror_connection():
    root_value = os.getenv('EXTERNAL_FREIGHT_TEST_MIRROR_ROOT', '').strip()
    state_value = os.getenv('EXTERNAL_FREIGHT_TEST_STATE_DB', '').strip()
    if not root_value or not state_value:
        raise RuntimeError('external_feed_test_mirror_configuration_missing')
    root = Path(root_value).expanduser().resolve(strict=True)
    mirror = Path(os.environ['EXTERNAL_FREIGHT_TEST_MIRROR']).expanduser().resolve(strict=True)
    state = Path(state_value).expanduser().resolve()
    legacy = database_path()
    if config.URTRUCK_ENV != 'test' and root != Path('/home/ubuntu/urtruck-qa2'):
        raise RuntimeError('external_feed_test_mirror_unapproved_root')
    if root == Path('/') or not root.is_dir() or not _inside(root, mirror) or not _inside(root, state):
        raise RuntimeError('external_feed_test_mirror_outside_root')
    if not state.parent.is_dir() or not mirror.is_file() or not legacy.is_file():
        raise RuntimeError('external_feed_test_mirror_files_missing')
    primary = Path(config.DB_PATH).expanduser().resolve()
    if not _inside(root, legacy) or not _inside(root, primary):
        raise RuntimeError('external_feed_test_mirror_legacy_outside_root')
    if mirror == state or mirror == legacy or mirror == primary or state == legacy or state == primary:
        raise RuntimeError('external_feed_test_mirror_path_conflict')
    if state.exists() and state.samefile(mirror):
        raise RuntimeError('external_feed_test_mirror_path_conflict')
    for path in (mirror, state):
        if path.exists() and (path.samefile(legacy) or (primary.exists() and path.samefile(primary))):
            raise RuntimeError('external_feed_test_mirror_path_conflict')
    manifest_value = os.getenv('EXTERNAL_FREIGHT_TEST_MANIFEST', '').strip()
    if not manifest_value:
        raise RuntimeError('external_feed_test_mirror_manifest_missing')
    manifest = Path(manifest_value).expanduser().resolve(strict=True)
    if not _inside(root, manifest) or manifest in {mirror, state, legacy, primary}:
        raise RuntimeError('external_feed_test_mirror_manifest_invalid')
    try:
        metadata = json.loads(manifest.read_text(encoding='utf-8'))
        captured = datetime.fromisoformat(metadata['source_snapshot_at'].replace('Z', '+00:00'))
        if captured.tzinfo is None:
            raise ValueError('timezone required')
        age = (datetime.now(timezone.utc) - captured.astimezone(timezone.utc)).total_seconds()
        age_limit = int(os.getenv('EXTERNAL_FREIGHT_TEST_MAX_AGE_SECONDS', '900'))
        if not 1 <= age_limit <= 1800 or age < -30 or age > age_limit:
            raise ValueError('stale snapshot')
        if not re.fullmatch(r'[0-9a-f]{64}', metadata['sha256']):
            raise ValueError('invalid checksum')
        identity = mirror.stat()
        if (metadata['mirror_name'] != mirror.name or metadata['bytes'] != identity.st_size or
                metadata['device'] != identity.st_dev or metadata['inode'] != identity.st_ino or
                metadata['mtime_ns'] != identity.st_mtime_ns):
            raise ValueError('snapshot mismatch')
    except (ValueError, TypeError, KeyError, OSError) as exc:
        raise RuntimeError('external_feed_test_mirror_stale_or_invalid') from exc
    conn = sqlite3.connect(mirror.as_uri() + '?mode=ro', uri=True, timeout=5)
    try:
        reopened = mirror.stat()
        if (reopened.st_dev, reopened.st_ino, reopened.st_size, reopened.st_mtime_ns) != (identity.st_dev, identity.st_ino, identity.st_size, identity.st_mtime_ns):
            raise RuntimeError('external_feed_test_mirror_updated_retry')
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        if tables != {'external_freight_items', 'external_freight_item_body_types'}:
            raise RuntimeError('external_feed_test_mirror_unexpected_tables')
        _secure_database_files(state)
        conn.execute('ATTACH DATABASE ? AS qa_state', (str(state),))
        conn.execute('PRAGMA busy_timeout=5000')
        conn.execute('CREATE TABLE IF NOT EXISTS qa_state.external_freight_bookmarks (owner_id TEXT NOT NULL,item_id TEXT NOT NULL,saved_at TEXT NOT NULL,kind TEXT,PRIMARY KEY(owner_id,item_id))')
        if 'kind' not in {row[1] for row in conn.execute('PRAGMA qa_state.table_info(external_freight_bookmarks)')}:
            conn.execute('ALTER TABLE qa_state.external_freight_bookmarks ADD COLUMN kind TEXT')
        conn.execute('CREATE TABLE IF NOT EXISTS qa_state.external_freight_metrics (event_day TEXT NOT NULL,event_name TEXT NOT NULL,event_count INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(event_day,event_name))')
        conn.execute('CREATE TABLE IF NOT EXISTS qa_state.mirror_metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL)')
        conn.execute('CREATE TABLE IF NOT EXISTS qa_state.legacy_bookmark_baseline (owner_id TEXT NOT NULL,item_id TEXT NOT NULL,saved_at TEXT NOT NULL,PRIMARY KEY(owner_id,item_id))')
        conn.commit()
        done = conn.execute("SELECT value FROM qa_state.mirror_metadata WHERE key='legacy_bookmarks_migrated'").fetchone()
        if not done:
            # Повторная проверка под блокировкой не допускает две миграции одновременно.
            conn.execute('BEGIN IMMEDIATE')
            done = conn.execute("SELECT value FROM qa_state.mirror_metadata WHERE key='legacy_bookmarks_migrated'").fetchone()
            if not done:
                old = sqlite3.connect(legacy.as_uri() + '?mode=ro', uri=True, timeout=5)
                try:
                    for owner, item, saved_at, kind in old.execute('SELECT b.owner_id,b.item_id,b.saved_at,i.kind FROM external_freight_bookmarks b LEFT JOIN external_freight_items i ON i.id=b.item_id'):
                        if kind not in {'cargo', 'vehicle'}:
                            raise RuntimeError('external_feed_test_mirror_legacy_bookmark_kind_missing')
                        conn.execute('INSERT OR IGNORE INTO qa_state.external_freight_bookmarks(owner_id,item_id,saved_at,kind) VALUES(?,?,?,?)', (owner, item, saved_at, kind))
                        conn.execute('INSERT INTO qa_state.legacy_bookmark_baseline(owner_id,item_id,saved_at) VALUES(?,?,?)', (owner, item, saved_at))
                finally:
                    old.close()
                conn.execute("INSERT INTO qa_state.mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
                conn.execute("INSERT INTO qa_state.mirror_metadata VALUES('legacy_bookmark_baseline_complete','1')")
            conn.commit()
        # Состояние раннего прототипа может не иметь kind: восстанавливаем из
        # снимка или старой QA-базы, не удаляя неизвестные закладки.
        unknown = conn.execute("SELECT owner_id,item_id FROM qa_state.external_freight_bookmarks WHERE kind IS NULL OR kind NOT IN ('cargo','vehicle')").fetchall()
        if unknown:
            old = sqlite3.connect(legacy.as_uri() + '?mode=ro', uri=True, timeout=5)
            try:
                for owner, item in unknown:
                    row = conn.execute('SELECT kind FROM main.external_freight_items WHERE id=?', (item,)).fetchone()
                    if not row:
                        row = old.execute('SELECT kind FROM external_freight_items WHERE id=?', (item,)).fetchone()
                    if not row or row[0] not in {'cargo', 'vehicle'}:
                        raise RuntimeError('external_feed_test_mirror_legacy_bookmark_kind_missing')
                    conn.execute('UPDATE qa_state.external_freight_bookmarks SET kind=? WHERE owner_id=? AND item_id=?', (row[0], owner, item))
                conn.commit()
            finally:
                old.close()
        conn.row_factory = sqlite3.Row
        conn.create_function('CASEFOLD', 1, lambda value: str(value or '').casefold(), deterministic=True)
        conn.create_function('EXTERNAL_LOADING_DAY', 1, loading_day, deterministic=True)
        conn.execute('PRAGMA foreign_keys=ON')
        return conn
    except Exception:
        conn.close()
        raise


@contextmanager
def get_test_owned_import_conn():
    """Запись подтверждённого owned-импорта в старую QA-базу, не в снимок."""
    if not mirror_enabled():
        raise RuntimeError('external_feed_test_mirror_required')
    root_value = os.getenv('EXTERNAL_FREIGHT_TEST_MIRROR_ROOT', '').strip()
    if not root_value:
        raise RuntimeError('external_feed_test_mirror_configuration_missing')
    root = Path(root_value).expanduser().resolve(strict=True)
    legacy = database_path()
    if (root == Path('/') or not root.is_dir() or not _inside(root, legacy) or not legacy.is_file()
            or (config.URTRUCK_ENV != 'test' and root != Path('/home/ubuntu/urtruck-qa2'))):
        raise RuntimeError('external_feed_test_mirror_unapproved_legacy')
    for key in ('EXTERNAL_FREIGHT_TEST_MIRROR', 'EXTERNAL_FREIGHT_TEST_STATE_DB'):
        value = os.getenv(key, '').strip()
        if not value:
            raise RuntimeError('external_feed_test_mirror_configuration_missing')
        candidate = Path(value).expanduser().resolve()
        if not _inside(root, candidate) or candidate == legacy or (candidate.exists() and candidate.samefile(legacy)):
            raise RuntimeError('external_feed_test_mirror_path_conflict')
    _secure_database_files(legacy)
    conn = sqlite3.connect(str(legacy), timeout=5)
    conn.row_factory = sqlite3.Row
    try:
        conn.create_function('CASEFOLD', 1, lambda value: str(value or '').casefold(), deterministic=True)
        conn.execute('PRAGMA foreign_keys=ON')
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute('PRAGMA busy_timeout=5000')
        with conn:
            yield conn
    finally:
        conn.close()


@contextmanager
def get_conn():
    if mirror_enabled():
        conn = _mirror_connection()
        try:
            with conn:
                yield conn
        finally:
            conn.close()
        return
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    _secure_database_files(path)
    conn = sqlite3.connect(str(path), timeout=5)
    conn.row_factory = sqlite3.Row
    try:
        conn.create_function("CASEFOLD", 1, lambda value: str(value or "").casefold(), deterministic=True)
        conn.create_function("EXTERNAL_LOADING_DAY", 1, loading_day, deterministic=True)
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=5000")
        with conn:
            yield conn
    finally:
        conn.close()


def new_id():
    return str(uuid4())
