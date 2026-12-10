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


def test_admission_uses_real_main_ancestry_and_rejects_dirty_checkout(tmp_path, monkeypatch):
    import json
    import subprocess
    guard=load('verify_main_candidate')
    origin=tmp_path/'origin.git'
    checkout=tmp_path/'checkout'
    def git(*args, cwd=None):
        return subprocess.check_output(['git',*args],cwd=cwd,text=True,stderr=subprocess.DEVNULL).strip()
    git('init','--bare',str(origin))
    git('clone',str(origin),str(checkout))
    git('config','user.email','fixture@example.invalid',cwd=checkout)
    git('config','user.name','Fixture',cwd=checkout)
    git('checkout','-b','main',cwd=checkout)
    source=checkout/'source.txt';source.write_text('accepted')
    git('add','source.txt',cwd=checkout);git('commit','-m','fixture',cwd=checkout)
    accepted=git('rev-parse','HEAD',cwd=checkout)
    git('push','origin','main',cwd=checkout)
    monkeypatch.chdir(checkout)
    monkeypatch.setenv('GITHUB_REF','refs/heads/main')
    monkeypatch.setenv('GITHUB_REPOSITORY','777ubu-ai/urtruck-app')
    original=subprocess.check_output
    def output(args, **kwargs):
        if args[0]=='gh':
            return json.dumps([{'check_runs':[{'id':i,'name':n,'status':'completed','conclusion':'success'} for i,n in enumerate(guard.REQUIRED)]}])
        return original(args,**kwargs)
    monkeypatch.setattr(subprocess,'check_output',output)
    guard.verify(accepted)
    guard.verify(accepted, require_current_main=True)
    source.write_text('new main')
    git('add','source.txt',cwd=checkout);git('commit','-m','new main',cwd=checkout)
    git('push','origin','main',cwd=checkout)
    latest=git('rev-parse','HEAD',cwd=checkout)
    guard.verify(latest, require_current_main=True)
    git('checkout','--detach',accepted,cwd=checkout)
    guard.verify(accepted)
    with pytest.raises(ValueError, match='текущий SHA main'):
        guard.verify(accepted, require_current_main=True)
    git('checkout','main',cwd=checkout)
    source.write_text('uncommitted')
    with pytest.raises(subprocess.CalledProcessError): guard.verify(latest)
    git('add','source.txt',cwd=checkout);git('commit','-m','unmerged fixture',cwd=checkout)
    unmerged=git('rev-parse','HEAD',cwd=checkout)
    with pytest.raises(subprocess.CalledProcessError): guard.verify(unmerged)
    monkeypatch.setenv('GITHUB_REF','refs/heads/other')
    with pytest.raises(ValueError):guard.verify(accepted)


def test_test_deploys_require_current_main_without_changing_production_gate():
    import yaml
    for filename in ('qa-staging-deploy.yml', 'qa2-web-deploy.yml', 'deploy-qa2-external-feed.yml', 'build-android-apk.yml'):
        workflow = yaml.safe_load((ROOT/'.github/workflows'/filename).read_text())
        assert workflow['jobs']['admit']['with']['require_current_main'] is True
    workflow = yaml.safe_load((ROOT/'.github/workflows/testflight-rc.yml').read_text())
    assert workflow['jobs']['admit']['with']['require_current_main'] == "${{ inputs.api_environment == 'qa2' }}"
    workflow = yaml.safe_load((ROOT/'.github/workflows/secure-production-deploy.yml').read_text())
    assert 'require_current_main' not in workflow['jobs']['admit'].get('with', {})


def test_obsolete_store_and_recovery_writers_cannot_bypass_main_gate():
    import yaml
    for filename, jobs in {
        'submit-android-qa2-internal.yml': ['build-and-submit'],
        'submit-existing-play-production.yml': ['upload-draft'],
        'upload-existing-play-internal-draft.yml': ['upload-draft'],
        'qa-staging-recovery.yml': ['recover', 'local_ai'],
    }.items():
        workflow = yaml.safe_load((ROOT/'.github/workflows'/filename).read_text())
        assert any('exit 1' in step.get('run', '') for step in workflow['jobs']['retired']['steps'])
        for name in jobs:
            job = workflow['jobs'][name]
            assert 'retired' in job['needs']
            assert 'always()' not in job.get('if', '')


def test_qa2_environment_hash_guard_survives_local_and_remote_shells(tmp_path):
    import hashlib
    import os
    import subprocess
    import yaml
    workflow = yaml.safe_load((ROOT/'.github/workflows/qa-staging-deploy.yml').read_text())
    script = next(step['run'] for step in workflow['jobs']['deploy']['steps']
                  if step.get('name', '').startswith('Validate deployed source'))
    command = next(line for line in script.splitlines() if 'test ' in line and 'sha256sum' in line and '.env' in line)
    rendered = subprocess.check_output(['bash', '-c', 'cat <<REMOTE\n'+command+'\nREMOTE'], text=True)
    backend = tmp_path/'backend with spaces'
    backend.mkdir()
    envfile = backend/'.env'
    envfile.write_text('FIXTURE=preserved\n')
    original_hash = hashlib.sha256(envfile.read_bytes()).hexdigest()
    env = dict(
        os.environ,
        qa_backend=str(backend),
        BACKEND_ENV_HASH=original_hash,
        expected_env_hash=original_hash,
    )
    assert subprocess.run(['bash', '-c', rendered], env=env).returncode == 0
    envfile.write_text('FIXTURE=changed\n')
    assert subprocess.run(['bash', '-c', rendered], env=env).returncode != 0
