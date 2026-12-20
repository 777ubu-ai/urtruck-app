"""Новая БД должна запускать chat после registration-таблиц.

Это повторяет local/CI E2E runtime: router импортируется до FastAPI startup,
когда SQLite-файл ещё не получил базовую схему.
"""
import os
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_fresh_database_starts_with_chat_router(tmp_path):
    db_path = tmp_path / "fresh-e2e.db"
    code = """
from fastapi.testclient import TestClient
import main
from cgr import queue_watch
from cgr.settings import cgr_settings
with TestClient(main.app) as client:
    assert client.get('/api/v1/system/info').status_code == 200
    assert client.get('/api/v1/borders/catalog').status_code == 200
    assert cgr_settings.feature_enabled is False
    assert queue_watch.list_watches('test-fresh-user') == []
    assert queue_watch.add_watch('test-fresh-user', 'TEST142')
    assert len(queue_watch.list_watches('test-fresh-user')) == 1
    queue_watch.init_schema()
    assert len(queue_watch.list_watches('test-fresh-user')) == 1
    assert queue_watch.list_watches('different-test-user') == []
    with main.db.get_conn() as conn:
        assert conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'border_checkpoints'"
        ).fetchone()
"""
    env = {
        **os.environ,
        "ENV": "development",
        "URTRUCK_ENV": "development",
        "BETA_MODE": "true",
        "DB_PATH": str(db_path),
        "SENTRY_DSN": "",
        "TELEGRAM_BOT_TOKEN": "",
        "CGR_FEATURE_ENABLED": "false",
    }
    completed = subprocess.run(
        [sys.executable, "-c", code],
        cwd=ROOT,
        env=env,
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert completed.returncode == 0, completed.stderr + completed.stdout
