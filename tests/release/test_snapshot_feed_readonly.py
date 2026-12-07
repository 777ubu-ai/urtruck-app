import importlib.util
from pathlib import Path
import sqlite3

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('snapshot_feed_readonly', ROOT/'scripts/release/snapshot_feed_readonly.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_snapshot_contains_consistent_rows_and_never_mutates_source(tmp_path):
    source, target = tmp_path/'source.sqlite', tmp_path/'target.sqlite'
    with sqlite3.connect(source) as conn:
        conn.execute('CREATE TABLE cards(id TEXT PRIMARY KEY)')
        conn.executemany('INSERT INTO cards VALUES(?)', [('a',), ('b',)])
    before = source.read_bytes()
    result = module.snapshot(source, target, reserve_bytes=0)
    assert source.read_bytes() == before
    assert not result['activated'] and result['contains_private_tables']
    assert target.stat().st_mode & 0o077 == 0
    with sqlite3.connect(target) as conn:
        assert conn.execute('SELECT id FROM cards ORDER BY id').fetchall() == [('a',), ('b',)]


def test_snapshot_cannot_overwrite_existing_file(tmp_path):
    source, target = tmp_path/'source.sqlite', tmp_path/'target.sqlite'
    with sqlite3.connect(source) as conn:
        conn.execute('CREATE TABLE cards(id TEXT)')
    target.write_bytes(b'keep')
    with pytest.raises(FileExistsError):
        module.snapshot(source, target, reserve_bytes=0)
    assert target.read_bytes() == b'keep'


def test_snapshot_refuses_when_disk_reserve_is_insufficient(tmp_path):
    source = tmp_path/'source.sqlite'
    with sqlite3.connect(source) as conn:
        conn.execute('CREATE TABLE cards(id TEXT)')
    with pytest.raises(ValueError, match='Недостаточно места'):
        module.snapshot(source, tmp_path/'new.sqlite', reserve_bytes=10**20)
    assert not (tmp_path/'new.sqlite').exists()
