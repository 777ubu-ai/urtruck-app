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
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT)')
        c.execute('CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT)')
        c.execute("INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1')")
        c.execute("INSERT INTO external_freight_bookmarks VALUES('test','a')")
    first = rotate.stage(source, root, reserve_bytes=0)
    assert not first['activated'] and not (root/'feed-current').exists()
    assert not (Path(first['release'])/'private-snapshot.sqlite3').exists()
    assert Path(first['snapshot']['snapshot']).parent.parent == tmp_path/'urtruck-feed-private-snapshots'
    published = rotate.activate(root, first['release'], state)
    assert published['activated'] and (root/'feed-current').resolve() == Path(first['release'])
    source2 = tmp_path/'source2.sqlite'
    source_fixture(source2, ids=('b',))
    second = rotate.stage(source2, root, reserve_bytes=0)
    with pytest.raises(ValueError, match='сохранённая карточка'):
        rotate.activate(root, second['release'], state)
    assert (root/'feed-current').resolve() == Path(first['release'])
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
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT)')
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
        c.execute('CREATE TABLE external_freight_bookmarks(owner_id TEXT,item_id TEXT)')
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
