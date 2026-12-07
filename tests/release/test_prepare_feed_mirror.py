import importlib.util
from pathlib import Path
import sqlite3

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('prepare_feed_mirror', ROOT / 'scripts/release/prepare_feed_mirror.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture(path):
    with sqlite3.connect(path) as c:
        c.executescript('''
            CREATE TABLE external_freight_items(id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, expires_at TEXT);
            CREATE INDEX ix_external_freight_publication ON external_freight_items(kind,status,id);
            CREATE TABLE external_freight_item_body_types(item_id TEXT NOT NULL REFERENCES external_freight_items(id), body_type TEXT NOT NULL, PRIMARY KEY(item_id,body_type));
            CREATE TABLE external_freight_bookmarks(owner_id TEXT, item_id TEXT);
            CREATE TABLE external_freight_audit(id TEXT);
            INSERT INTO external_freight_items VALUES('cargo-1','cargo','active','2099-01-01');
            INSERT INTO external_freight_item_body_types VALUES('cargo-1','tent');
            INSERT INTO external_freight_bookmarks VALUES('private-user','cargo-1');
            INSERT INTO external_freight_audit VALUES('private-audit');
        ''')


def test_mirror_preserves_public_identity_indexes_and_excludes_private_tables(tmp_path):
    source, target = tmp_path/'source.db', tmp_path/'mirror.db'
    fixture(source)
    before = source.read_bytes()
    result = module.prepare(source, target, reserve_bytes=0)
    assert source.read_bytes() == before
    assert result['tables'] == {'external_freight_items': 1, 'external_freight_item_body_types': 1}
    assert result['active_counts'] == {'cargo': 1, 'vehicle': 0}
    assert not result['activated'] and not result['user_tables_copied']
    assert target.stat().st_mode & 0o077 == 0
    with sqlite3.connect(target) as c:
        assert c.execute('SELECT * FROM external_freight_items').fetchall() == [('cargo-1','cargo','active','2099-01-01')]
        assert c.execute('SELECT * FROM external_freight_item_body_types').fetchall() == [('cargo-1','tent')]
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert names == set(module.TABLES)
        assert c.execute("SELECT 1 FROM sqlite_master WHERE name='ix_external_freight_publication'").fetchone()


def test_existing_target_is_never_overwritten(tmp_path):
    source, target = tmp_path/'source.db', tmp_path/'target.db'
    fixture(source)
    target.write_bytes('сохранить'.encode())
    with pytest.raises(FileExistsError):
        module.prepare(source, target, reserve_bytes=0)
    assert target.read_bytes() == 'сохранить'.encode()


def test_bad_source_cannot_modify_original(tmp_path):
    source = tmp_path/'source.db'
    with sqlite3.connect(source) as c:
        c.execute('CREATE TABLE other(id TEXT)')
    before = source.read_bytes()
    with pytest.raises(ValueError, match='отсутствует таблица'):
        module.prepare(source, tmp_path/'new.db', reserve_bytes=0)
    assert source.read_bytes() == before


def test_readonly_mirror_and_separate_test_bookmarks_never_modify_source(tmp_path):
    source, target = tmp_path/'source.db', tmp_path/'mirror.db'
    state = tmp_path/'qa-state.db'
    fixture(source)
    module.prepare(source, target, reserve_bytes=0)
    original = target.read_bytes()
    conn = sqlite3.connect(target.as_uri() + '?mode=ro', uri=True)
    try:
        conn.execute('ATTACH DATABASE ? AS qa_state', (str(state),))
        conn.execute('CREATE TABLE qa_state.external_freight_bookmarks(owner_id TEXT, item_id TEXT, PRIMARY KEY(owner_id,item_id))')
        with pytest.raises(sqlite3.OperationalError, match='readonly'):
            conn.execute("UPDATE main.external_freight_items SET status='closed' WHERE id='cargo-1'")
        conn.execute('INSERT INTO qa_state.external_freight_bookmarks VALUES(?,?)', ('qa-user', 'cargo-1'))
        conn.commit()
        assert conn.execute('SELECT count(*) FROM qa_state.external_freight_bookmarks').fetchone()[0] == 1
        assert conn.execute('SELECT status FROM main.external_freight_items').fetchone()[0] == 'active'
    finally:
        conn.close()
    assert target.read_bytes() == original
    with sqlite3.connect(source) as c:
        assert c.execute('SELECT owner_id FROM external_freight_bookmarks').fetchone()[0] == 'private-user'


def test_cli_creates_manifest_with_truthful_snapshot_timestamp(tmp_path):
    import json
    import subprocess
    import sys
    from datetime import datetime, timezone
    source, target, manifest = tmp_path/'source.db', tmp_path/'mirror.db', tmp_path/'manifest.json'
    fixture(source)
    timestamp = datetime.now(timezone.utc).isoformat()
    result = subprocess.run([sys.executable, str(ROOT/'scripts/release/prepare_feed_mirror.py'),
                             '--source', str(source), '--output', str(target), '--source-is-offline-snapshot',
                             '--source-snapshot-at', timestamp, '--manifest-output', str(manifest)],
                            check=True, capture_output=True, text=True)
    recorded = json.loads(manifest.read_text())
    assert recorded['source_snapshot_at'] == timestamp
    assert recorded['mirror_name'] == target.name
    assert recorded['bytes'] == target.stat().st_size
    assert recorded['sha256'] == json.loads(result.stdout)['sha256']
    assert manifest.stat().st_mode & 0o077 == 0
