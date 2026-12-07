"""Создать из снимка изолированную копию карточек ленты без данных пользователей.

Это подготовительный инструмент: он не меняет серверы, не переключает API и не
создаёт расписание. Источник — заранее сделанный неизменяемый SQLite-снимок,
не рабочая база: длительное чтение живой базы может задержать её запись.
Источник открывается только на чтение, цель должна быть новым файлом. Пользовательские закладки, аудит и прочие таблицы не копируются.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import time

TABLES = ('external_freight_items', 'external_freight_item_body_types')
MIN_RESERVE = 2 * 1024 ** 3


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for block in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def prepare(source, output, reserve_bytes=MIN_RESERVE):
    source = Path(source).resolve(strict=True)
    output = Path(output).absolute()
    parent = output.parent.resolve(strict=True)
    output = parent / output.name
    if not source.is_file() or source == output:
        raise ValueError('Источник должен быть отдельным существующим файлом')
    if reserve_bytes < 0 or shutil.disk_usage(parent).free < source.stat().st_size + reserve_bytes:
        raise ValueError('Недостаточно места для копии и резервного запаса')
    # Эксклюзивное создание исключает перезапись и подмену ссылкой.
    fd = os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    os.close(fd)
    started = datetime.now(timezone.utc).isoformat()
    copied_counts = {}
    last_space_check = time.monotonic()
    active_counts = {'cargo': 0, 'vehicle': 0}
    compared_at = datetime.now(timezone.utc).isoformat()
    src = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=5)
    dst = sqlite3.connect(str(output), timeout=5)
    try:
        src.execute('PRAGMA query_only=ON')
        src.execute('BEGIN')  # Один согласованный SQLite-снимок для обеих таблиц.
        dst.execute('PRAGMA foreign_keys=OFF')
        with dst:
            for table in TABLES:
                row = src.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
                if not row or not row[0]:
                    raise ValueError('В исходнике отсутствует таблица ' + table)
                dst.execute(row[0])
                cursor = src.execute('SELECT * FROM ' + table)
                copied_counts[table] = 0
                columns = [column[0] for column in cursor.description]
                if table == 'external_freight_items' and not {'kind','status','expires_at'} <= set(columns):
                    raise ValueError('В карточках отсутствуют поля статуса или срока')
                placeholders = ','.join('?' for _ in cursor.description)
                while True:
                    batch = cursor.fetchmany(1000)
                    if not batch:
                        break
                    if time.monotonic() - last_space_check >= 5:
                        if shutil.disk_usage(parent).free < reserve_bytes:
                            raise ValueError('Резерв места уменьшился во время создания копии')
                        last_space_check = time.monotonic()
                    dst.executemany('INSERT INTO ' + table + ' VALUES (' + placeholders + ')', batch)
                    if table == 'external_freight_items':
                        ki, si, ei = (columns.index(name) for name in ('kind','status','expires_at'))
                        for row in batch:
                            if row[ki] in active_counts and row[si] == 'active' and row[ei] is not None:
                                if not isinstance(row[ei], str):
                                    raise ValueError('Неверный тип срока карточки')
                                if row[ei] > compared_at:
                                    active_counts[row[ki]] += 1
                    copied_counts[table] += len(batch)
            for table in TABLES:
                for (sql,) in src.execute("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name", (table,)):
                    dst.execute(sql)
            user_version = src.execute('PRAGMA user_version').fetchone()[0]
            dst.execute('PRAGMA user_version=' + str(int(user_version)))
        if dst.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('Проверка созданной копии SQLite не пройдена')
        if dst.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('В копии обнаружены неверные ссылки между карточками и типами кузова')
        counts = {table: dst.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] for table in TABLES}
        if counts != copied_counts:
            raise ValueError('Число скопированных строк не совпадает с полученным из снимка')
        for kind, expected in active_counts.items():
            actual_count = dst.execute("SELECT COUNT(*) FROM external_freight_items WHERE kind=? AND status='active' AND expires_at>?", (kind, compared_at)).fetchone()[0]
            if actual_count != expected:
                raise ValueError('Счётчик активных карточек копии не совпадает со снимком')
        actual = {row[0] for row in dst.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        if actual != set(TABLES):
            raise ValueError('В копию попала неожиданная таблица')
    finally:
        dst.close()
        src.close()
    if stat.S_IMODE(output.stat().st_mode) & 0o077:
        raise ValueError('Копия доступна другим пользователям')
    before_hash = output.stat()
    digest = sha256(output)
    after_hash = output.stat()
    if (before_hash.st_dev, before_hash.st_ino, before_hash.st_size, before_hash.st_mtime_ns) != (
            after_hash.st_dev, after_hash.st_ino, after_hash.st_size, after_hash.st_mtime_ns):
        raise ValueError('Копия изменилась при вычислении контрольной суммы')
    return {'source': str(source), 'output': str(output), 'started_utc': started,
            'completed_utc': datetime.now(timezone.utc).isoformat(), 'tables': counts,
            'active_counts_at': compared_at, 'active_counts': active_counts,
            'bytes': after_hash.st_size, 'sha256': digest, 'device': after_hash.st_dev,
            'inode': after_hash.st_ino, 'mtime_ns': after_hash.st_mtime_ns,
            'user_tables_copied': False, 'activated': False}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--manifest-output', help='Новый отдельный файл описания для тестового API')
    parser.add_argument('--source-snapshot-at', help='Время создания исходного снимка ISO 8601 с часовым поясом')
    parser.add_argument('--source-is-offline-snapshot', action='store_true',
                        help='Подтверждает, что источник — отдельный неизменяемый снимок')
    args = parser.parse_args()
    if not args.source_is_offline_snapshot:
        parser.error('Нужен отдельный неизменяемый снимок, а не работающая база')
    captured = None
    if args.manifest_output:
        if not args.source_snapshot_at:
            parser.error('Для manifest нужно точное время создания исходного снимка')
        try:
            captured = datetime.fromisoformat(args.source_snapshot_at.replace('Z', '+00:00'))
            if captured.tzinfo is None or captured > datetime.now(timezone.utc):
                raise ValueError('invalid timestamp')
        except ValueError:
            parser.error('Время снимка должно быть прошедшим ISO 8601 с часовым поясом')
    result = prepare(args.source, args.output)
    if args.manifest_output:
        manifest_path = Path(args.manifest_output).absolute()
        fd = os.open(manifest_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as file:
            json.dump({'source_snapshot_at': captured.isoformat(), 'mirror_name': Path(args.output).name,
                       'bytes': result['bytes'], 'sha256': result['sha256'], 'device': result['device'],
                       'inode': result['inode'], 'mtime_ns': result['mtime_ns']}, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        result['manifest'] = str(manifest_path)
    print(json.dumps(result, ensure_ascii=False, indent=2))
