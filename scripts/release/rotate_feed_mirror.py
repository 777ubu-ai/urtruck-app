"""Подготовка и осторожная публикация тестового снимка, без чистки данных.

По умолчанию создаёт подготовленный release, но не переключает его. Публикация
возможна только при отдельном явном --activate и существующей тестовой базе
закладок. Каждый release сохраняется для диагностики и отката: регулярное
использование требует отдельно согласованной политики хранения и запаса диска.
"""
import argparse
import fcntl
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
import shutil
from pathlib import Path
import sqlite3
import tempfile
import uuid

from scripts.release import prepare_feed_mirror, snapshot_feed_readonly


@contextmanager
def rotation_lock(root):
    """Не допускаем две параллельные ротации и двойное расходование диска."""
    root = Path(root).resolve(strict=True)
    fd = os.open(root/'.feed-rotation.lock', os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def stage(source, root, *, reserve_bytes=snapshot_feed_readonly.RESERVE_BYTES):
    root = Path(root).resolve(strict=True)
    if root == Path('/') or not root.is_dir():
        raise ValueError('Неверная отдельная тестовая директория')
    source = Path(source).resolve(strict=True)
    if root in source.parents:
        raise ValueError('Основной источник не может находиться внутри тестового контура')
    if reserve_bytes < 0 or shutil.disk_usage(root).free < source.stat().st_size * 2 + reserve_bytes:
        raise ValueError('Недостаточно места для снимка, копии и резервного запаса')
    releases = root / 'feed-releases'
    releases.mkdir(mode=0o700, exist_ok=True)
    if releases.is_symlink() or releases.resolve().parent != root:
        raise ValueError('Каталог выпусков должен находиться внутри тестового контура')
    private_root = root.parent/'urtruck-feed-private-snapshots'
    private_root.mkdir(mode=0o700, exist_ok=True)
    if private_root.is_symlink() or private_root.resolve().parent != root.parent:
        raise ValueError('Каталог закрытых снимков должен быть вне тестового контура')
    if private_root.stat().st_uid != os.getuid() or private_root.stat().st_mode & 0o077:
        raise ValueError('Каталог закрытых снимков должен быть закрыт от других пользователей')
    release = Path(tempfile.mkdtemp(prefix='snapshot-', dir=releases))
    private = Path(tempfile.mkdtemp(prefix='snapshot-', dir=private_root))
    snap = snapshot_feed_readonly.snapshot(source, private/'private-snapshot.sqlite3', reserve_bytes=reserve_bytes)
    public = prepare_feed_mirror.prepare(private/'private-snapshot.sqlite3', release/'feed.sqlite3', reserve_bytes=reserve_bytes)
    metadata = {'source_snapshot_at': snap['source_snapshot_at'], 'mirror_name': 'feed.sqlite3',
                **{key: public[key] for key in ('bytes', 'sha256', 'device', 'inode', 'mtime_ns')}}
    fd = os.open(release/'manifest.json', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as file:
        json.dump(metadata, file, ensure_ascii=False)
        file.flush()
        os.fsync(file.fileno())
    return {'release': str(release), 'snapshot': snap, 'mirror': public, 'activated': False}


def activate(root, release, state_db, *, max_age_seconds=900):
    root = Path(root).resolve(strict=True)
    release = Path(release).resolve(strict=True)
    state = Path(state_db).resolve(strict=True)
    releases = (root/'feed-releases').resolve(strict=True)
    if root == Path('/') or release.parent != releases or state.parent != (root/'runtime').resolve() or not state.is_file():
        raise ValueError('Пути должны относиться к отдельному тестовому контуру')
    metadata = json.loads((release/'manifest.json').read_text(encoding='utf-8'))
    captured = datetime.fromisoformat(metadata['source_snapshot_at'].replace('Z','+00:00'))
    if captured.tzinfo is None or not 1 <= max_age_seconds <= 1800:
        raise ValueError('Неверное время снимка')
    age = (datetime.now(timezone.utc) - captured.astimezone(timezone.utc)).total_seconds()
    if age < -30 or age > max_age_seconds:
        raise ValueError('Снимок устарел')
    mirror = release/'feed.sqlite3'
    identity = mirror.stat()
    if (metadata['mirror_name'] != mirror.name or metadata['bytes'] != identity.st_size or
            metadata['device'] != identity.st_dev or metadata['inode'] != identity.st_ino or
            metadata['mtime_ns'] != identity.st_mtime_ns or prepare_feed_mirror.sha256(mirror) != metadata['sha256']):
        raise ValueError('Контрольная сумма или идентичность копии не совпадает')
    if state.samefile(mirror):
        raise ValueError('Файл закладок совпадает с копией ленты')
    after_hash = mirror.stat()
    if (after_hash.st_dev, after_hash.st_ino, after_hash.st_size, after_hash.st_mtime_ns) != (identity.st_dev, identity.st_ino, identity.st_size, identity.st_mtime_ns):
        raise ValueError('Копия изменилась во время проверки')
    current = root/'feed-current'
    if current.exists() and not current.is_symlink():
        raise ValueError('Текущий путь не является ссылкой')
    if current.is_symlink() and current.resolve().parent != releases:
        raise ValueError('Текущая ссылка указывает за пределы каталога выпусков')
    # Общая блокировка с записью закладок: пока проверяем сохранённые ID и
    # меняем ссылку, новая закладка не может попасть в старый snapshot.
    conn = sqlite3.connect(str(state), timeout=5)
    try:
        conn.execute('BEGIN IMMEDIATE')
        try:
            migration = conn.execute("SELECT value FROM mirror_metadata WHERE key='legacy_bookmarks_migrated'").fetchone()
        except sqlite3.Error as exc:
            raise ValueError('Не подготовлена тестовая база закладок') from exc
        if migration != ('1',):
            raise ValueError('Перенос тестовых закладок не подтверждён')
        conn.execute('ATTACH DATABASE ? AS mirror', (mirror.as_uri()+'?mode=ro',))
        missing = conn.execute('''SELECT 1 FROM external_freight_bookmarks b
            WHERE NOT EXISTS (SELECT 1 FROM mirror.external_freight_items i WHERE i.id=b.item_id) LIMIT 1''').fetchone()
        if missing:
            raise ValueError('В новом снимке отсутствует сохранённая карточка')
        if (datetime.now(timezone.utc) - captured.astimezone(timezone.utc)).total_seconds() > max_age_seconds:
            raise ValueError('Снимок устарел во время проверки')
        final_identity = mirror.stat()
        if (final_identity.st_dev, final_identity.st_ino, final_identity.st_size, final_identity.st_mtime_ns) != (identity.st_dev, identity.st_ino, identity.st_size, identity.st_mtime_ns):
            raise ValueError('Копия изменилась во время проверки')
        tmp_link = root/('.feed-current-'+uuid.uuid4().hex)
        os.symlink(str(release), tmp_link)
        try:
            os.replace(tmp_link, current)
        except Exception:
            # Ссылку, созданную только этой попыткой, допустимо убрать.
            tmp_link.unlink(missing_ok=True)
            raise
        conn.commit()
    finally:
        conn.close()
    return {'release': str(release), 'source_snapshot_at': metadata['source_snapshot_at'],
            'sha256': metadata['sha256'], 'activated': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--root', required=True)
    parser.add_argument('--state-db')
    parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()
    if Path(args.source).resolve() != Path('/home/ubuntu/urtruck/runtime/external-feed/feed.sqlite3'):
        parser.error('Командная версия принимает только основной источник внешней ленты')
    if Path(args.root).resolve() != Path('/home/ubuntu/urtruck-qa2'):
        parser.error('Командная версия разрешена только в отдельном каталоге QA2')
    if args.activate and not args.state_db:
        parser.error('Для переключения нужна существующая тестовая база состояния')
    with rotation_lock(args.root):
        result = stage(args.source, args.root)
        if args.activate:
            result['activation'] = activate(args.root, result['release'], args.state_db)
        print(json.dumps(result, ensure_ascii=False, indent=2))
