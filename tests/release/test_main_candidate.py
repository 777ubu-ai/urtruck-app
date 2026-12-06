import importlib.util
from pathlib import Path
import sqlite3
import pytest

ROOT=Path(__file__).resolve().parents[2]


def load(name):
    spec=importlib.util.spec_from_file_location(name, ROOT/'scripts'/'release'/f'{name}.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


def test_latest_failed_or_running_check_blocks_previously_green_sha():
    guard=load('verify_main_candidate')
    checks=[{'name':n,'id':i,'status':'completed','conclusion':'success'} for i,n in enumerate(guard.REQUIRED)]
    guard.validate_checks(checks)
    checks.append({'name':guard.REQUIRED[0],'id':99,'status':'in_progress','conclusion':None})
    with pytest.raises(ValueError):guard.validate_checks(checks)
    checks[-1].update(status='completed',conclusion='failure')
    with pytest.raises(ValueError):guard.validate_checks(checks)


def test_feed_audit_compares_source_identity_without_mutating_files(tmp_path):
    audit=load('audit_feed_databases')
    paths=[tmp_path/'primary.sqlite3',tmp_path/'qa.sqlite3']
    schema='CREATE TABLE external_freight_items(id TEXT,kind TEXT,status TEXT,expires_at TEXT,source_id TEXT,source_message_id TEXT,segment_id TEXT)'
    for i,p in enumerate(paths):
        with sqlite3.connect(p) as c:
            c.execute(schema)
            c.execute("INSERT INTO external_freight_items VALUES(?, 'cargo','active','2027-01-01','source','42','0')",(f'env-{i}',))
    before=[p.read_bytes() for p in paths]
    result=audit.audit(*paths,at='2026-12-06T00:00:00+00:00')
    assert result['common_source_records']==1
    assert result['only_primary']==result['only_qa']==0
    assert [p.read_bytes() for p in paths]==before
