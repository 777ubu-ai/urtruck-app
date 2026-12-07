"""Создать закрытый согласованный snapshot SQLite без записи в источник.

Это ручной подготовительный инструмент. Он не переключает API и не создаёт
расписание. Снимок содержит пользовательские служебные таблицы и контакты;
передача его пользователям или в CI запрещена.
"""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import sqlite3
import time

RESERVE_BYTES = 2 * 1024 ** 3


def snapshot(source, output, *, reserve_bytes=RESERVE_BYTES, timeout_seconds=300):
    source = Path(source).resolve(strict=True)
    output = Path(output).absolute()
    parent = output.parent.resolve(strict=True)
    output = parent / output.name
    if not source.is_file() or source == output:
        raise ValueError('Нужны отдельные исходный и новый файл')
    if reserve_bytes < 0 or shutil.disk_usage(parent).free < source.stat().st_size * 2 + reserve_bytes:
        raise ValueError('Недостаточно места для снимка, копии и резервного запаса')
    fd = os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    os.close(fd)
    started = datetime.now(timezone.utc).isoformat()
    timer = time.monotonic()
    last_space_check = timer
    expected_copy_size = source.stat().st_size
    def progress(status, remaining, total):
        nonlocal last_space_check
        now = time.monotonic()
        if now - timer > timeout_seconds:
            raise TimeoutError('Создание снимка превысило лимит времени')
        if now - last_space_check >= 5:
            if shutil.disk_usage(parent).free < expected_copy_size + reserve_bytes:
                raise ValueError('Резерв места уменьшился во время создания снимка')
            last_space_check = now
        if remaining:
            time.sleep(0.01)
    src = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=5)
    dst = sqlite3.connect(str(output), timeout=5)
    try:
        src.execute('PRAGMA query_only=ON')
        src.backup(dst, pages=128, progress=progress, sleep=0.05)
        if dst.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('Проверка SQLite не пройдена')
    finally:
        dst.close()
        src.close()
    return {'snapshot': str(output), 'source_snapshot_at': started,
            'completed_utc': datetime.now(timezone.utc).isoformat(),
            'bytes': output.stat().st_size, 'seconds': round(time.monotonic()-timer, 2),
            'activated': False, 'contains_private_tables': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    print(json.dumps(snapshot(args.source, args.output), ensure_ascii=False, indent=2))
