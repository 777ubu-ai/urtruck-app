import sqlite3

import pytest

from scripts.release.restore_test_mirror_bookmarks import reconcile


def _database(path):
    with sqlite3.connect(path) as c:
        c.executescript('''
        CREATE TABLE external_freight_items(id TEXT PRIMARY KEY, kind TEXT, status TEXT, source_id TEXT, source_message_id TEXT, segment_id TEXT,
            UNIQUE(source_id, source_message_id, segment_id));
        CREATE TABLE external_freight_item_body_types(item_id TEXT, body_type TEXT, PRIMARY KEY(item_id, body_type));
        CREATE TABLE external_freight_bookmarks(owner_id TEXT, item_id TEXT, saved_at TEXT, PRIMARY KEY(owner_id,item_id),
            FOREIGN KEY(item_id) REFERENCES external_freight_items(id));
        ''')


def _state(path):
    with sqlite3.connect(path) as c:
        c.executescript('''
        CREATE TABLE external_freight_bookmarks(owner_id TEXT, item_id TEXT, saved_at TEXT, kind TEXT, PRIMARY KEY(owner_id,item_id));
        CREATE TABLE mirror_metadata(key TEXT PRIMARY KEY,value TEXT);
        INSERT INTO mirror_metadata VALUES('legacy_bookmarks_migrated','1');
        ''')


def test_reconcile_new_bookmark_preserves_legacy_and_hides_mirrored_item(tmp_path):
    legacy, mirror, state = (tmp_path / x for x in ('legacy.db', 'mirror.db', 'state.db'))
    _database(legacy); _database(mirror); _state(state)
    with sqlite3.connect(legacy) as c:
        c.execute("INSERT INTO external_freight_items VALUES('old','cargo','active','s','1','0')")
        c.execute("INSERT INTO external_freight_bookmarks VALUES('owner','old','time')")
    with sqlite3.connect(mirror) as c:
        c.execute("INSERT INTO external_freight_items VALUES('new','cargo','active','s','2','0')")
    with sqlite3.connect(state) as c:
        c.executemany('INSERT INTO external_freight_bookmarks VALUES(?,?,?,?)', [('owner','old','time','cargo'),('owner','new','time2','cargo')])
    result = reconcile(tmp_path, legacy, mirror, state, environment='test')
    assert result['bookmarks_added'] == 1
    with sqlite3.connect(legacy) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 2
        assert c.execute("SELECT status FROM external_freight_items WHERE id='old'").fetchone()[0] == 'active'
        assert c.execute("SELECT status FROM external_freight_items WHERE id='new'").fetchone()[0] == 'expired'
    assert reconcile(tmp_path, legacy, mirror, state, environment='test')['bookmarks_added'] == 0


def test_reconcile_aborts_without_changes_for_removed_bookmark(tmp_path):
    legacy, mirror, state = (tmp_path / x for x in ('legacy.db', 'mirror.db', 'state.db'))
    _database(legacy); _database(mirror); _state(state)
    with sqlite3.connect(legacy) as c:
        c.execute("INSERT INTO external_freight_items VALUES('old','cargo','active','s','1','0')")
        c.execute("INSERT INTO external_freight_bookmarks VALUES('owner','old','time')")
    with pytest.raises(ValueError, match='legacy_bookmark_removed'):
        reconcile(tmp_path, legacy, mirror, state, environment='test')
    with sqlite3.connect(legacy) as c:
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 1


def test_reconcile_rejects_production_and_aliases(tmp_path):
    legacy, mirror, state = (tmp_path / x for x in ('legacy.db', 'mirror.db', 'state.db'))
    _database(legacy); _database(mirror); _state(state)
    with pytest.raises(ValueError):
        reconcile(tmp_path, legacy, mirror, state, environment='production')
    with pytest.raises(ValueError):
        reconcile(tmp_path, legacy, legacy, state, environment='test')


def test_missing_snapshot_item_aborts_all_additions(tmp_path):
    legacy, mirror, state = (tmp_path / x for x in ('legacy.db', 'mirror.db', 'state.db'))
    _database(legacy); _database(mirror); _state(state)
    with sqlite3.connect(mirror) as c:
        c.execute("INSERT INTO external_freight_items VALUES('new','cargo','active','s','2','0')")
    with sqlite3.connect(state) as c:
        c.executemany('INSERT INTO external_freight_bookmarks VALUES(?,?,?,?)', [('owner','new','time','cargo'),('owner','missing','time','cargo')])
    with pytest.raises(ValueError, match='snapshot_item_missing'):
        reconcile(tmp_path, legacy, mirror, state, environment='test')
    with sqlite3.connect(legacy) as c:
        assert c.execute('SELECT count(*) FROM external_freight_items').fetchone()[0] == 0
        assert c.execute('SELECT count(*) FROM external_freight_bookmarks').fetchone()[0] == 0
