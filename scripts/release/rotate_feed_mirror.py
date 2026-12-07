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
import stat
import subprocess
import sys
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


def bootstrap_state(root, release, state_db, legacy_db, user_db, *, environment='qa'):
    """Создаёт только отдельную тестовую state-БД и копирует допустимые закладки."""
    root = Path(root).resolve(strict=True)
    release = Path(release).resolve(strict=True)
    state = Path(state_db).resolve()
    legacy = Path(legacy_db).resolve(strict=True)
    primary = Path(user_db).resolve()
    releases = (root/'feed-releases').resolve(strict=True)
    if (root == Path('/') or release.parent != releases or state.parent != (root/'runtime').resolve() or
            root not in legacy.parents or root not in primary.parents or environment not in {'qa', 'test'}):
        raise ValueError('Неверные пути изолированной тестовой базы')
    if environment != 'test' and root != Path('/home/ubuntu/urtruck-qa2'):
        raise ValueError('Для QA разрешён только изолированный каталог QA2')
    if state.exists():
        raise ValueError('Тестовая база состояния уже существует; перезапись запрещена')
    if state in {legacy, primary, release/'feed.sqlite3'}:
        raise ValueError('Пути состояния и существующих баз должны различаться')
    # Готовим отдельный файл: ошибка не заблокирует повтор и не заменит состояние.
    temporary = state.parent/('.feed-state-'+uuid.uuid4().hex+'.sqlite3')
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    os.close(fd)
    repo = Path(__file__).resolve().parents[2]
    env = {'PATH': os.environ.get('PATH', os.defpath), 'URTRUCK_ENV': environment, 'ENV': environment,
           'DB_PATH': str(primary), 'EXTERNAL_FREIGHT_DB_PATH': str(legacy),
           'EXTERNAL_FREIGHT_TEST_MIRROR_ROOT': str(root),
           'EXTERNAL_FREIGHT_TEST_MIRROR': str(release/'feed.sqlite3'),
           'EXTERNAL_FREIGHT_TEST_MANIFEST': str(release/'manifest.json'),
           'EXTERNAL_FREIGHT_TEST_STATE_DB': str(temporary), 'PYTHONPATH': str(repo/'backend')}
    subprocess.run([sys.executable, '-c', 'from database.external_freight_dal import init_schema; init_schema()'],
                   cwd=repo, env=env, check=True, timeout=60)
    # Создание hard link атомарно откажет, если кто-то успел создать state.
    os.link(temporary, state)
    temporary.unlink()
    return {'state_db': str(state), 'legacy_preserved': True}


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
        try:
            invalid_kind = conn.execute("SELECT 1 FROM external_freight_bookmarks WHERE kind IS NULL OR kind NOT IN ('cargo','vehicle') LIMIT 1").fetchone()
        except sqlite3.Error as exc:
            raise ValueError('Не подготовлены типы сохранённых объявлений') from exc
        if invalid_kind:
            raise ValueError('Неизвестен тип сохранённого объявления')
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


def cleanup_managed(root, result):
    """После успешного переключения удалить только собственные временные файлы.

    Текущий и предыдущий подтверждённые выпуск сохраняются. Неизвестные файлы,
    старые базы и незавершённые попытки не удаляются. Вызывается под rotation_lock.
    """
    root = Path(root).resolve(strict=True)
    releases = (root/'feed-releases').resolve(strict=True)
    private_path = root.parent/'urtruck-feed-private-snapshots'
    if private_path.is_symlink():
        raise ValueError('Каталог закрытых снимков не должен быть ссылкой')
    private_root = private_path.resolve(strict=True)
    current = (root/'feed-current').resolve(strict=True)
    release = Path(result['release']).resolve(strict=True)
    private_file = Path(result['snapshot']['snapshot'])
    private = private_file.parent
    if (not result.get('activation', {}).get('activated') or current != release or
            release.parent != releases or private.parent != private_root or
            private_file.name != 'private-snapshot.sqlite3' or private.is_symlink()):
        raise ValueError('Не подтверждено безопасное переключение управляемой копии')
    marker = release/'managed-activation.json'
    data = {'version': 1, 'release': release.name, 'private': private.name,
            'activated_at': datetime.now(timezone.utc).isoformat()}
    fd = os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as file:
        json.dump(data, file)
        file.flush()
        os.fsync(file.fileno())

    def owned_regular(path):
        info = path.lstat()
        return stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()

    records = []
    for candidate in releases.iterdir():
        if candidate.is_symlink() or not candidate.is_dir() or not candidate.name.startswith('snapshot-'):
            continue
        try:
            record_file = candidate/'managed-activation.json'
            if not owned_regular(record_file):
                continue
            record = json.loads(record_file.read_text(encoding='utf-8'))
            when = datetime.fromisoformat(record['activated_at'])
            if (record['version'] != 1 or record['release'] != candidate.name or
                    not record['private'].startswith('snapshot-') or
                    Path(record['private']).name != record['private'] or when.tzinfo is None):
                continue
            records.append((when, candidate, record))
        except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
            continue
    records.sort(key=lambda entry: entry[0], reverse=True)
    if not records or records[0][1] != current:
        raise ValueError('Текущий выпуск не подтверждён журналом управляемых копий')
    removed_private = 0
    removed_releases = 0
    for index, (_, candidate, record) in enumerate(records):
        folder = private_root/record['private']
        if folder.exists() and not folder.is_symlink() and folder.is_dir():
            snapshot = folder/'private-snapshot.sqlite3'
            if set(p.name for p in folder.iterdir()) == {snapshot.name} and owned_regular(snapshot):
                snapshot.unlink()
                folder.rmdir()
                removed_private += 1
        if index < 2:
            continue
        names = {'feed.sqlite3', 'manifest.json', 'managed-activation.json'}
        if set(p.name for p in candidate.iterdir()) != names:
            continue
        files = [candidate/name for name in names]
        if not all(owned_regular(path) for path in files):
            continue
        for path in files:
            path.unlink()
        candidate.rmdir()
        removed_releases += 1
    return {'private_snapshots_removed': removed_private, 'old_releases_removed': removed_releases,
            'current_and_previous_preserved': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--root', required=True)
    parser.add_argument('--state-db')
    parser.add_argument('--activate', action='store_true')
    parser.add_argument('--bootstrap-state', action='store_true', help='Создать новую тестовую базу и перенести закладки')
    parser.add_argument('--cleanup-managed', action='store_true', help='После успеха удалить только свои временные копии')
    args = parser.parse_args()
    if Path(args.source).resolve() != Path('/home/ubuntu/urtruck/runtime/external-feed/feed.sqlite3'):
        parser.error('Командная версия принимает только основной источник внешней ленты')
    if Path(args.root).resolve() != Path('/home/ubuntu/urtruck-qa2'):
        parser.error('Командная версия разрешена только в отдельном каталоге QA2')
    if args.bootstrap_state and not args.activate:
        parser.error('Подготовка состояния возможна только с явным --activate')
    if args.cleanup_managed and not args.activate:
        parser.error('Очистка возможна только после явного успешного переключения')
    if args.activate and not args.state_db:
        parser.error('Для переключения нужна существующая тестовая база состояния')
    with rotation_lock(args.root):
        result = stage(args.source, args.root)
        if args.bootstrap_state:
            root = Path(args.root).resolve()
            result['state'] = bootstrap_state(root, result['release'], args.state_db,
                root/'runtime/external-freight.sqlite3', root/'runtime/security.db')
        if args.activate:
            result['activation'] = activate(args.root, result['release'], args.state_db)
        if args.cleanup_managed:
            result['cleanup'] = cleanup_managed(args.root, result)
        print(json.dumps(result, ensure_ascii=False, indent=2))
