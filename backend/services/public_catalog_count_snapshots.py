"""Снимок публичного каталога. Чтение API не сканирует таблицы объявлений."""
from contextlib import closing
import json
import fcntl
import logging
import math
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import config

logger = logging.getLogger(__name__)
REFRESH_SECONDS = 60
STALE_SECONDS = 3 * REFRESH_SECONDS


def _path():
    database = Path(config.DB_PATH)
    return database.with_name(database.name + ".public-catalog-count-v1.json")


def compute():
    """Полная сверка для диагностики и тестов. Планировщик её не вызывает."""
    # Та же доступность, что у публичных лент. Соединение не запускает
    # обслуживание базы и не может записывать пользовательские данные.
    from services.public_catalog_visibility import public_availability, count_visible
    from services import owned_publication_periods as periods

    uri = Path(config.DB_PATH).resolve().as_uri() + "?mode=ro"
    now = datetime.utcnow()
    result = {}
    with closing(sqlite3.connect(uri, uri=True, timeout=2)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        for kind, table, description, category, owner in (
            ("cargo", "cargos", "cargo_desc", "cargo_type", "owner_id"),
            ("trip", "trips", "driver_name", "truck_type", "driver_id"),
        ):
            conditions, params = public_availability(kind)
            conditions.insert(0, "status = ?")
            params.insert(0, "active")
            where = " AND ".join(conditions)
            if periods.is_enabled(conn):
                where += periods.public_listing_deadline_clause(kind)
            conn.create_function("public_listing_visible", 8, count_visible(kind, False, now, production=config.IS_PRODUCTION))
            result[kind] = conn.execute(
                f"SELECT COUNT(*) FROM {table} WHERE {where} AND "
                f"public_listing_visible({description},from_city,to_city,{category},"
                f"published_at,created_at,{owner},status)", params,
            ).fetchone()[0]
    return {"counts": result, "as_of": now.replace(tzinfo=timezone.utc).isoformat()}


def _write_snapshot(record):
    temporary = None
    try:
        path = _path()
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix="." + path.name + ".",
                                         mode="w", encoding="utf-8", delete=False) as output:
            temporary = output.name
            json.dump(record, output)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        return True
    except (OSError, ValueError):
        logger.exception("public_catalog_count_snapshot_write_failed")
        return False
    finally:
        if temporary:
            Path(temporary).unlink(missing_ok=True)


def _refresh_snapshot():
    from services.public_catalog_count_index import refresh_index
    try:
        # Сериализуем публикацию снимка между процессами.
        with open(str(_path()) + ".lock", "a", encoding="utf-8") as lock:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
            try:
                return _write_snapshot(refresh_index())
            except (OSError, sqlite3.Error, ValueError, RuntimeError):
                logger.exception("public_catalog_count_index_refresh_failed")
                _write_snapshot({"counts": None, "as_of": None})
                return False
    except OSError:
        logger.exception("public_catalog_count_lock_failed")
        return False


def refresh():
    # Подсчёт выполняется в отдельном процессе с низким приоритетом.
    # Python-фильтры строк не занимают GIL процесса, обслуживающего ленту.
    try:
        subprocess.run(
            [sys.executable, "-m", "services.public_catalog_count_snapshots"],
            cwd=Path(__file__).resolve().parents[1], check=True, timeout=240,
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
        )
    except (OSError, subprocess.SubprocessError):
        logger.exception("public_catalog_count_worker_failed")


def read():
    unavailable = {"counts": None, "as_of": None, "stale": True}
    try:
        record = json.loads(_path().read_text(encoding="utf-8"))
        counts = record["counts"]
        if not all(type(counts.get(k)) is int and counts[k] >= 0 for k in ("cargo", "trip")):
            return unavailable
        stamp = datetime.fromisoformat(record["as_of"])
        age = (datetime.now(timezone.utc) - stamp).total_seconds()
        if not math.isfinite(age) or age < 0:
            return unavailable
        return {"counts": counts, "as_of": record["as_of"], "stale": age > STALE_SECONDS}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return unavailable


if __name__ == "__main__":
    try:
        os.nice(10)
    except (AttributeError, OSError):
        logger.warning("public_catalog_count_worker_priority_unavailable")
    sys.exit(0 if _refresh_snapshot() else 1)
