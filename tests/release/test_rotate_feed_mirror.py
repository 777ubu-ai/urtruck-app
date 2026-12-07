import json
from pathlib import Path
import sqlite3

import pytest

from scripts.release import rotate_feed_mirror as rotate


def source_fixture(path, ids=('a','b')):
    with sqlite3.connect(path) as c:
        c.executescript('''CREATE TABLE external_freight_items(id TEXT PRIMARY KEY, kind TEXT, status TEXT, expires_at TEXT);
          CREATE INDEX ix_external_freight_publication ON external_freight_items(kind,status,id);
          CREATE TABLE external_freight_item_body_types(item_id TEXT,body_type TEXT, PRIMARY KEY(item_id,body_type));
          CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT);''')
        c.executemany("INSERT INTO external_freight_items VALUES(?,'cargo','active','2099-01-01')", [(i,) for i in ids])


def test_publish_is_explicit_and_rejects_loss_of_bookmarks(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    root.mkdir()
    (root/'runtime').mkdir()
    state = root/'runtime'/'state.sqlite'
    with sqlite3.connect(state) as c:
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,kind TEXT)')
        c.execute('CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT)')
        c.execute("INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
        c.execute("INSERT INTO external_freight_bookmarks VALUES('test','a','cargo')")
    first = rotate.stage(source, root, reserve_bytes=0)
    assert not first['activated'] and not (root/'feed-current').exists()
    assert not (Path(first['release'])/'private-snapshot.sqlite3').exists()
    assert Path(first['snapshot']['snapshot']).parent.parent == tmp_path/'urtruck-feed-private-snapshots'
    published = rotate.activate(root, first['release'], state)
    assert published['activated'] and (root/'feed-current').resolve() == Path(first['release'])
    source2 = tmp_path/'source2.sqlite'
    source_fixture(source2, ids=('b',))
    second = rotate.stage(source2, root, reserve_bytes=0)
    assert rotate.activate(root, second['release'], state)['activated']
    assert (root/'feed-current').resolve() == Path(second['release'])
    with sqlite3.connect(state) as c:
        assert c.execute('SELECT COUNT(*) FROM external_freight_bookmarks').fetchone()[0] == 1


def test_publish_rejects_modified_or_stale_mirror(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    root.mkdir()
    (root/'runtime').mkdir()
    state = root/'runtime'/'state.sqlite'
    with sqlite3.connect(state) as c:
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,kind TEXT)')
        c.execute('CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT)')
        c.execute("INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
    result = rotate.stage(source, root, reserve_bytes=0)
    release = Path(result['release'])
    metadata = json.loads((release/'manifest.json').read_text())
    metadata['source_snapshot_at'] = '2020-01-01T00:00:00+00:00'
    (release/'manifest.json').write_text(json.dumps(metadata))
    with pytest.raises(ValueError, match='устарел'):
        rotate.activate(root, release, state)
    assert not (root/'feed-current').exists()


def test_changed_mirror_rejected_before_switch(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    root.mkdir()
    (root/'runtime').mkdir()
    state = root/'runtime'/'state.sqlite'
    with sqlite3.connect(state) as c:
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,kind TEXT)')
        c.execute('CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT)')
        c.execute("INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
    result = rotate.stage(source, root, reserve_bytes=0)
    mirror = Path(result['release'])/'feed.sqlite3'
    with sqlite3.connect(mirror) as c:
        c.execute("UPDATE external_freight_items SET status='closed' WHERE id='a'")
    with pytest.raises(ValueError, match='Контрольная сумма'):
        rotate.activate(root, result['release'], state)
    assert not (root/'feed-current').exists()


def test_release_directory_cannot_escape_test_root(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'root'
    root.mkdir()
    outside = tmp_path/'outside'
    outside.mkdir()
    (root/'feed-releases').symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match='внутри тестового контура'):
        rotate.stage(source, root, reserve_bytes=0)


def test_unprepared_state_cannot_be_published(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    (root/'runtime').mkdir(parents=True)
    state = root/'runtime'/'state.sqlite'
    with sqlite3.connect(state) as c:
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT)')
    staged = rotate.stage(source, root, reserve_bytes=0)
    with pytest.raises(ValueError, match='Не подготовлена тестовая база'):
        rotate.activate(root, staged['release'], state)
    assert not (root/'feed-current').exists()


def test_insufficient_space_creates_no_release_files(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    root.mkdir()
    with pytest.raises(ValueError, match='Недостаточно места'):
        rotate.stage(source, root, reserve_bytes=10**20)
    assert list(root.iterdir()) == []
    assert not (tmp_path/'urtruck-feed-private-snapshots').exists()


def test_second_rotation_cannot_start_while_first_is_running(tmp_path):
    with rotate.rotation_lock(tmp_path):
        with pytest.raises(BlockingIOError):
            with rotate.rotation_lock(tmp_path):
                pass
    with rotate.rotation_lock(tmp_path):
        pass


def test_managed_cleanup_preserves_two_releases_and_ignores_other_data(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    (root/'runtime').mkdir(parents=True)
    state = root/'runtime'/'state.sqlite'
    with sqlite3.connect(state) as c:
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,kind TEXT)')
        c.execute('CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT)')
        c.execute("INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
    unmanaged = root/'feed-releases'/'old-backup'
    unmanaged.mkdir(parents=True)
    (unmanaged/'keep').write_text('keep')
    old_db = root/'runtime'/'legacy.sqlite'
    old_db.write_text('keep')
    generated = []
    for _ in range(3):
        with rotate.rotation_lock(root):
            result = rotate.stage(source, root, reserve_bytes=0)
            result['activation'] = rotate.activate(root, result['release'], state)
            result['cleanup'] = rotate.cleanup_managed(root, result)
            generated.append(Path(result['release']))
            assert not Path(result['snapshot']['snapshot']).exists()
    assert not generated[0].exists()
    assert generated[1].is_dir() and generated[2].is_dir()
    assert (root/'feed-current').resolve() == generated[2]
    assert (unmanaged/'keep').read_text() == old_db.read_text() == 'keep'


def test_cleanup_never_runs_before_successful_activation(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    root.mkdir()
    result = rotate.stage(source, root, reserve_bytes=0)
    with pytest.raises((ValueError, FileNotFoundError)):
        rotate.cleanup_managed(root, result)
    assert Path(result['snapshot']['snapshot']).exists()


def test_cleanup_keeps_older_release_with_unexpected_file(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    (root/'runtime').mkdir(parents=True)
    state = root/'runtime'/'state.sqlite'
    with sqlite3.connect(state) as c:
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,kind TEXT)')
        c.execute('CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT)')
        c.execute("INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
    first = None
    for index in range(3):
        result = rotate.stage(source, root, reserve_bytes=0)
        result['activation'] = rotate.activate(root, result['release'], state)
        rotate.cleanup_managed(root, result)
        if index == 0:
            first = Path(result['release'])
            (first/'user-file').write_text('keep')
    assert (first/'user-file').read_text() == 'keep'
    assert (first/'feed.sqlite3').is_file()


def test_bootstrap_creates_separate_state_and_never_replaces_it(tmp_path):
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    (root/'runtime').mkdir(parents=True)
    legacy = root/'runtime'/'external-freight.sqlite3'
    source_fixture(legacy)
    with sqlite3.connect(legacy) as c:
        c.execute('DROP TABLE external_freight_bookmarks')
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,saved_at TEXT)')
        c.execute("INSERT INTO external_freight_bookmarks VALUES('owner','a','2026-01-01')")
    old_bytes = legacy.read_bytes()
    staged = rotate.stage(source, root, reserve_bytes=0)
    state = root/'runtime'/'test-state.sqlite3'
    result = rotate.bootstrap_state(root, staged['release'], state, legacy, root/'runtime'/'security.sqlite3', environment='test')
    assert result['legacy_preserved'] and legacy.read_bytes() == old_bytes
    with sqlite3.connect(state) as c:
        assert c.execute('SELECT owner_id,item_id FROM external_freight_bookmarks').fetchall() == [('owner','a')]
    with pytest.raises(ValueError, match='уже существует'):
        rotate.bootstrap_state(root, staged['release'], state, legacy, root/'runtime'/'security.sqlite3', environment='test')
    assert rotate.activate(root, staged['release'], state)['activated']


def test_failed_bootstrap_does_not_block_safe_retry(tmp_path):
    from datetime import datetime, timezone
    import subprocess
    source = tmp_path/'source.sqlite'
    source_fixture(source)
    root = tmp_path/'qa'
    (root/'runtime').mkdir(parents=True)
    legacy = root/'runtime'/'legacy.sqlite'
    source_fixture(legacy)
    with sqlite3.connect(legacy) as c:
        c.execute('DROP TABLE external_freight_bookmarks')
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT,saved_at TEXT)')
    staged = rotate.stage(source, root, reserve_bytes=0)
    manifest = Path(staged['release'])/'manifest.json'
    metadata = json.loads(manifest.read_text())
    metadata['source_snapshot_at'] = '2020-01-01T00:00:00+00:00'
    manifest.write_text(json.dumps(metadata))
    state = root/'runtime'/'state.sqlite'
    with pytest.raises(subprocess.CalledProcessError):
        rotate.bootstrap_state(root, staged['release'], state, legacy, root/'runtime'/'security.sqlite', environment='test')
    assert not state.exists()
    metadata['source_snapshot_at'] = datetime.now(timezone.utc).isoformat()
    manifest.write_text(json.dumps(metadata))
    assert rotate.bootstrap_state(root, staged['release'], state, legacy, root/'runtime'/'security.sqlite', environment='test')['legacy_preserved']
