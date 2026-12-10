#!/usr/bin/env python3
"""Atomic, reversible deployment of the TEST-only public-market bridge."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

PROD = Path('/home/ubuntu/urtruck/backend')
QA_ROOT = Path('/home/ubuntu/urtruck-qa2')
QA = QA_ROOT / 'backend'
BACKUPS = Path('/home/ubuntu/urtruck-backups/test-public-market-bridge')
PM2_NAME = 'urtruck-security-api'
QA_UNIT = 'urtruck-qa2.service'
SOURCE_ID = 'production-public-market-v1'
PROD_FILES = ('backend/api/test_readonly.py', 'backend/services/test_readonly_auth.py')
QA_FILES = (
    'backend/api/external_freight.py', 'backend/api/marketplace.py',
    'backend/api/test_readonly.py', 'backend/database/external_freight_connection.py',
    'backend/database/external_freight_dal.py', 'backend/main.py',
    'backend/services/test_public_market.py', 'backend/services/test_readonly_auth.py',
)
MAIN_IMPORT = 'from api.marketplace import mp_router'
MAIN_ROUTE = 'app.include_router(mp_router, prefix="/api/v1/market")'


def run(args, *, capture=True):
    return subprocess.run(args, check=True, text=True, capture_output=capture, timeout=30)


def listener_pid(port: int) -> int:
    out = run(['ss', '-ltnpH', 'sport', '=', f':{port}']).stdout
    pids = set(re.findall(r'pid=(\d+)', out))
    if len(pids) != 1:
        raise RuntimeError(f'listener_not_unique_{port}')
    return int(next(iter(pids)))


def assert_runtime():
    for root, port in ((PROD, 8001), (QA, 8002)):
        if root.is_symlink() or not root.is_dir() or not (root / 'main.py').is_file():
            raise RuntimeError('backend_root_invalid')
        pid = listener_pid(port)
        if Path(f'/proc/{pid}/cwd').resolve(strict=True) != root.resolve(strict=True):
            raise RuntimeError(f'listener_root_mismatch_{port}')
    qa_pid = listener_pid(8002)
    unit = run(['systemctl', 'show', QA_UNIT, '-p', 'MainPID', '-p', 'WorkingDirectory', '-p', 'EnvironmentFiles', '--value']).stdout
    if qa_pid not in {int(value) for value in re.findall(r'\b\d+\b', unit)}:
        raise RuntimeError('qa_systemd_pid_mismatch')
    if str(QA) not in unit:
        raise RuntimeError('qa_systemd_root_or_env_mismatch')
    pm2 = shutil.which('pm2') or '/home/ubuntu/.nvm/versions/node/v22.15.0/bin/pm2'
    if not Path(pm2).is_file():
        raise RuntimeError('production_pm2_missing')
    entries = json.loads(run([pm2, 'jlist']).stdout)
    prod_pid = listener_pid(8001)
    matches = [item for item in entries if item.get('name') == PM2_NAME
               and str(item.get('pid')) == str(prod_pid)
               and Path(item.get('pm2_env', {}).get('pm_cwd', '/')).resolve() == PROD.resolve()]
    if len(matches) != 1:
        raise RuntimeError('production_pm2_identity_mismatch')
    return pm2, prod_pid


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def load_payload(raw: Path, stage: Path):
    result = {}
    with tarfile.open(raw, 'r:') as archive:
        for member in archive.getmembers():
            name = member.name
            if name not in QA_FILES or not member.isfile() or member.issym() or member.islnk():
                raise RuntimeError('payload_file_not_allowlisted')
            if name in result:
                raise RuntimeError('payload_duplicate_path')
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            source = archive.extractfile(member)
            if source is None:
                raise RuntimeError('payload_unreadable')
            dest.write_bytes(source.read())
            result[name] = dest
    if set(result) != set(QA_FILES):
        raise RuntimeError('payload_incomplete')
    for name, path in result.items():
        if not path.is_relative_to(stage) or path.is_symlink() or path.stat().st_size > 2_000_000:
            raise RuntimeError('payload_path_or_size_invalid')
    return result


def backup_files(backup: Path, targets: dict[str, Path]):
    backup.mkdir(parents=True, mode=0o700)
    os.chmod(backup, 0o700)
    manifest = {'created_at': datetime.now(timezone.utc).isoformat(), 'files': {}}
    for key, path in targets.items():
        if path.is_symlink() or not path.resolve().is_relative_to(path.parent.resolve()):
            raise RuntimeError('target_path_invalid')
        if not path.exists():
            manifest['files'][key] = {'exists': False}
            continue
        saved = backup / key.replace('/', '__')
        shutil.copy2(path, saved)
        saved.chmod(0o600)
        expected = sha256(path)
        if sha256(saved) != expected:
            raise RuntimeError('backup_checksum_mismatch')
        probe = backup / (saved.name + '.restore-probe')
        shutil.copy2(saved, probe)
        if sha256(probe) != expected:
            raise RuntimeError('backup_restore_probe_failed')
        probe.unlink()
        stat = path.stat()
        manifest['files'][key] = {
            'exists': True, 'backup': saved.name, 'sha256': expected,
            'mode': stat.st_mode & 0o777, 'uid': stat.st_uid, 'gid': stat.st_gid,
        }
    (backup / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (backup / 'manifest.json').chmod(0o600)
    return manifest


def atomic_write(path: Path, data: bytes, mode: int, uid: int, gid: int):
    if uid != os.geteuid() or gid not in {os.getegid(), *os.getgroups()}:
        raise RuntimeError('file_owner_not_preservable')
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix='.' + path.name + '.bridge-', dir=path.parent)
    try:
        os.fchmod(fd, mode)
        os.fchown(fd, uid, gid)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, path)
        dfd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def install(source: Path, target: Path):
    if target.is_symlink():
        raise RuntimeError('target_symlink_forbidden')
    current = target.stat() if target.exists() else None
    mode = (current.st_mode & 0o777) if current else 0o640
    uid = current.st_uid if current else os.geteuid()
    gid = current.st_gid if current else os.getegid()
    atomic_write(target, source.read_bytes(), mode, uid, gid)


def update_env(path: Path, values: dict[str, str]):
    if path.is_symlink() or not path.is_file():
        raise RuntimeError('env_file_missing')
    existing = path.read_text(encoding='utf-8').splitlines()
    keys = set(values)
    output, found = [], set()
    for line in existing:
        if '=' in line and not line.lstrip().startswith('#'):
            key = line.split('=', 1)[0].strip()
            if key in keys:
                output.append(f'{key}={values[key]}')
                found.add(key)
                continue
        output.append(line)
    output.extend(f'{key}={value}' for key, value in values.items() if key not in found)
    stat = path.stat()
    mode = 0o600 if 'URTRUCK_TEST_READONLY_TOKEN' in values else stat.st_mode & 0o777
    atomic_write(path, ('\n'.join(output) + '\n').encode(), mode, stat.st_uid, stat.st_gid)


def request_json(url: str, token: str | None = None, role: str | None = None):
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if role:
        headers['X-UrTruck-Readonly-Role'] = role
    request = Request(url, headers=headers)
    with urlopen(request, timeout=8) as response:
        if response.status != 200:
            raise RuntimeError('smoke_http_error')
        return json.loads(response.read(2_000_001))


def wait_health(url: str, attempts: int = 20):
    last_state = 'no_response'
    for _ in range(attempts):
        try:
            data = request_json(url)
            if data.get('version') or data.get('status') in {'ok', 'healthy'}:
                return data
            last_state = 'unhealthy_status:' + str(data.get('status', 'missing'))[:40]
        except HTTPError as exc:
            last_state = f'http_{exc.code}'
        except URLError:
            last_state = 'network_error'
        except (TimeoutError, OSError):
            last_state = 'transport_error'
        except ValueError:
            last_state = 'invalid_json'
        time.sleep(2)
    path = url.rsplit('/', 1)[-1][:40]
    raise RuntimeError(f'health_failed_after_restart:{path}:{last_state}')


def production_smoke(token: str):
    root = 'http://127.0.0.1:8001/api/v1/test-readonly'
    expected = {}
    market_fields = ('id', 'from_city', 'to_city', 'cargo_desc', 'cargo_type', 'weight_tons',
                     'volume_m3', 'price', 'currency', 'photos', 'departure', 'arrival',
                     'truck_type', 'capacity_tons', 'published_at', 'status')
    feed_fields = ('id', 'kind', 'origin', 'destination', 'origin_country', 'destination_country',
                   'cargo_name', 'body_types', 'weight', 'volume', 'vehicle_count', 'loading_date',
                   'amount', 'currency', 'source_published_at', 'expires_at', 'status')
    for path, key in (('/market/cargos?limit=2', 'cargos'), ('/market/trips?limit=2', 'trips')):
        data = request_json(root + path, token)
        cards = data.get(key)
        if data.get('data_source_id') != SOURCE_ID or not isinstance(cards, list) or len({x.get('id') for x in cards}) != len(cards):
            raise RuntimeError('production_market_smoke_failed')
        if not isinstance(data.get('total'), int) or data['total'] < 0:
            raise RuntimeError('production_market_count_invalid')
        expected[key] = {'count': data['total'], 'cards': [
            {field: card[field] for field in market_fields if field in card} for card in cards
        ]}
    for role, kind in (('driver', 'cargo'), ('client', 'vehicle')):
        data = request_json(root + '/external-freight/count', token, role)
        page = request_json(root + '/external-freight?limit=2', token, role)
        if data.get('data_source_id') != SOURCE_ID or data.get('kind') != kind or not isinstance(data.get('count'), int):
            raise RuntimeError('production_external_count_invalid')
        if page.get('data_source_id') != SOURCE_ID or page.get('kind') != kind or not isinstance(page.get('items'), list):
            raise RuntimeError('production_external_page_invalid')
        if len({x.get('id') for x in page['items']}) != len(page['items']):
            raise RuntimeError('production_external_duplicates')
        expected[kind] = {'count': data['count'], 'cards': [
            {field: card[field] for field in feed_fields if field in card} for card in page['items']
        ]}
    return expected


def qa_smoke(token: str, route_sha: str, expected: dict[str, object]):
    env = os.environ.copy()
    for line in (QA / '.env').read_text(encoding='utf-8').splitlines():
        if line and not line.lstrip().startswith('#') and '=' in line:
            key, value = line.split('=', 1)
            env.setdefault(key.strip(), value.strip().strip('"').strip("'"))
    env.update({'URTRUCK_ENV': 'qa', 'URTRUCK_TEST_PUBLIC_MARKET': 'true',
                'URTRUCK_TEST_READONLY_TOKEN': token,
                'URTRUCK_TEST_READONLY_ROUTE_SHA': route_sha,
                'PYTHONPATH': str(QA)})
    code = r'''
import json
from services import test_public_market as market
expected = json.loads(__import__('os').environ['BRIDGE_EXPECTED'])
actual = {}
market_fields = ('id','from_city','to_city','cargo_desc','cargo_type','weight_tons','volume_m3','price','currency','photos','departure','arrival','truck_type','capacity_tons','published_at','status')
feed_fields = ('id','kind','origin','destination','origin_country','destination_country','cargo_name','body_types','weight','volume','vehicle_count','loading_date','amount','currency','source_published_at','expires_at','status')
for kind in ('cargos','trips'):
    data = market.fetch_list(kind, {'status':'active','limit':2,'offset':0})
    if data.get('data_source_id') != 'production-public-market-v1' or not isinstance(data.get(kind), list): raise SystemExit('qa_market_invalid')
    if len({x.get('id') for x in data[kind]}) != len(data[kind]): raise SystemExit('qa_market_duplicates')
    actual[kind] = {'count': data.get('total'), 'cards': [{f:x[f] for f in market_fields if f in x} for x in data[kind]]}
for kind in ('cargo','vehicle'):
    data = market.fetch_external_count(kind)
    page = market.fetch_external_list(kind, {'limit':2}, owner_id=None)
    if data.get('data_source_id') != 'production-public-market-v1' or data.get('kind') != kind: raise SystemExit('qa_external_count_invalid')
    if page.get('data_source_id') != 'production-public-market-v1' or page.get('kind') != kind: raise SystemExit('qa_external_page_invalid')
    if len({x.get('id') for x in page.get('items',[])}) != len(page.get('items',[])): raise SystemExit('qa_external_duplicates')
    actual[kind] = {'count': data['count'], 'cards': [{f:x[f] for f in feed_fields if f in x} for x in page.get('items',[])]}
if actual != expected: raise SystemExit('source_count_mismatch')
print(json.dumps({'source_id':'production-public-market-v1','counts':actual}, sort_keys=True))
'''
    env['BRIDGE_EXPECTED'] = json.dumps(expected)
    service = run(['systemctl', 'show', QA_UNIT, '-p', 'ExecStart', '--value']).stdout
    match = re.search(r'path=([^ ;]+)', service)
    python = Path(match.group(1)) if match else None
    if not python or not python.is_file() or 'python' not in python.name:
        raise RuntimeError('qa_python_runtime_unverified')
    try:
        run([str(python), '-c', code], capture=True)
    except subprocess.CalledProcessError as exc:
        # Expose only one of the inline smoke's fixed markers; never log payloads or secrets.
        stderr = (exc.stderr or '').strip().splitlines()
        markers = {
            'qa_market_invalid', 'qa_market_duplicates', 'qa_external_count_invalid',
            'qa_external_page_invalid', 'qa_external_duplicates', 'source_count_mismatch',
        }
        detail = next((marker for marker in markers if stderr and stderr[-1].endswith(marker)), None)
        if detail is None and stderr:
            last = stderr[-1]
            status = re.search(r'HTTPError: HTTP Error ([0-9]{3})(?:[: ].*)?

def restore(manifest, targets):
    for key, target in targets.items():
        if key == '__backup_root__':
            continue
        entry = manifest['files'][key]
        if not entry['exists']:
            target.unlink(missing_ok=True)
            continue
        saved = targets['__backup_root__'] / entry['backup']
        if sha256(saved) != entry['sha256']:
            raise RuntimeError('rollback_backup_checksum_mismatch')
        atomic_write(target, saved.read_bytes(), entry['mode'], entry['uid'], entry['gid'])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source-sha', required=True)
    parser.add_argument('--payload', required=True, type=Path)
    parser.add_argument('--confirmation', required=True)
    args = parser.parse_args()
    if args.confirmation != 'DEPLOY_TEST_PUBLIC_MARKET':
        raise RuntimeError('confirmation_mismatch')
    if not re.fullmatch(r'[0-9a-f]{40}', args.source_sha):
        raise RuntimeError('source_sha_invalid')
    if PROD.resolve() == QA.resolve() or 'urtruck-security' in str(QA):
        raise RuntimeError('test_root_not_isolated')
    if not (PROD / '.env').is_file() or not (QA / '.env').is_file():
        raise RuntimeError('runtime_env_missing')
    db_path = None
    for line in (QA / '.env').read_text(encoding='utf-8').splitlines():
        if line.startswith('DB_PATH='):
            db_path = Path(line.split('=', 1)[1].strip().strip('"').strip("'"))
    if not db_path or not db_path.is_absolute():
        raise RuntimeError('qa_database_path_unverified')
    if not db_path.resolve().is_relative_to(QA_ROOT.resolve()):
        raise RuntimeError('qa_database_path_not_isolated')

    backup_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + args.source_sha[:7]
    backup = BACKUPS / backup_id
    stage = Path(tempfile.mkdtemp(prefix='urtruck-test-market-'))
    previous = os.getcwd()
    os.chdir(QA)
    try:
        current_stage = 'load_payload'
        payload = load_payload(args.payload, stage)
        targets = {'prod/main.py': PROD / 'main.py', 'prod/.env': PROD / '.env',
                   'prod/api/test_readonly.py': PROD / 'api/test_readonly.py',
                   'prod/services/test_readonly_auth.py': PROD / 'services/test_readonly_auth.py',
                   'qa/.env': QA / '.env'}
        for name in QA_FILES:
            targets['qa/' + name.removeprefix('backend/')] = QA / name.removeprefix('backend/')
        targets['__backup_root__'] = backup
        pm2, prod_pid = assert_runtime()
        manifest = backup_files(backup, {key: value for key, value in targets.items() if key != '__backup_root__'})
        # The one-time credential is generated on this host, never in CI inputs or logs.
        token = secrets.token_hex(32)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        current_stage = 'prepare_production_router'
        try:
            prod_main = (PROD / 'main.py').read_text(encoding='utf-8')
            if 'test_readonly_router' not in prod_main:
                if MAIN_IMPORT not in prod_main or MAIN_ROUTE not in prod_main:
                    raise RuntimeError('production_route_anchor_not_found')
                prod_main = prod_main.replace(MAIN_IMPORT, MAIN_IMPORT + '\nfrom api.test_readonly import router as test_readonly_router', 1)
                prod_main = prod_main.replace(MAIN_ROUTE, MAIN_ROUTE + '\napp.include_router(test_readonly_router, prefix="/api/v1/test-readonly")', 1)
            prod_stage = stage / 'production'
            prod_stage.mkdir()
            (prod_stage / 'main.py').write_text(prod_main, encoding='utf-8')
            compile_stage = stage / 'compile'
            compile_stage.mkdir()
            shutil.copy2(prod_stage / 'main.py', compile_stage / 'main.py')
            shutil.copy2(payload['backend/api/test_readonly.py'], compile_stage / 'test_readonly.py')
            shutil.copy2(payload['backend/services/test_readonly_auth.py'], compile_stage / 'test_readonly_auth.py')
            # Deploy only the new API modules and the route registration on Production.
            current_stage = 'install_production_router'
            install(prod_stage / 'main.py', PROD / 'main.py')
            install(payload['backend/api/test_readonly.py'], PROD / 'api/test_readonly.py')
            install(payload['backend/services/test_readonly_auth.py'], PROD / 'services/test_readonly_auth.py')
            update_env(PROD / '.env', {'URTRUCK_TEST_READONLY_TOKEN_SHA256': token_hash,
                                       'URTRUCK_TEST_READONLY_ROUTE_SHA': args.source_sha})
            py = Path(f'/proc/{prod_pid}/exe').resolve(strict=True)
            if not py.is_file():
                raise RuntimeError('production_python_runtime_unverified')
            run([str(py), '-m', 'py_compile', str(PROD / 'main.py'), str(PROD / 'api/test_readonly.py'),
                 str(PROD / 'services/test_readonly_auth.py')])
            current_stage = 'restart_production'
            run([pm2, 'restart', PM2_NAME], capture=True)
            current_stage = 'production_health'
            wait_health('http://127.0.0.1:8001/health')
            current_stage = 'production_data_smoke'
            expected = production_smoke(token)

            # TEST receives the current backend source and local-only credential/flag.
            current_stage = 'install_test_backend'
            for name in QA_FILES:
                install(payload[name], QA / name.removeprefix('backend/'))
            update_env(QA / '.env', {'URTRUCK_TEST_READONLY_TOKEN': token,
                                     'URTRUCK_TEST_READONLY_ROUTE_SHA': args.source_sha,
                                     'URTRUCK_TEST_PUBLIC_MARKET': 'true'})
            qa_python = Path(re.search(r'path=([^ ;]+)', run(['systemctl', 'show', QA_UNIT, '-p', 'ExecStart', '--value']).stdout).group(1))
            run([str(qa_python), '-m', 'py_compile'] + [str(QA / name.removeprefix('backend/')) for name in QA_FILES])
            current_stage = 'restart_test'
            run(['sudo', '-n', 'systemctl', 'restart', QA_UNIT], capture=True)
            current_stage = 'test_health'
            wait_health('http://127.0.0.1:8002/health')
            current_stage = 'test_data_smoke'
            qa_smoke(token, args.source_sha, expected)
            # Unauthenticated service calls must not expose data on the production bridge.
            current_stage = 'production_unauthenticated_check'
            try:
                request_json('http://127.0.0.1:8001/api/v1/test-readonly/market/cargos?limit=1')
                raise RuntimeError('unauthenticated_readonly_request_accepted')
            except HTTPError as exc:
                if exc.code != 401:
                    raise RuntimeError('unauthenticated_readonly_status_invalid') from exc
        except Exception as original_error:
            print(f'BRIDGE_FAILURE_STAGE={current_stage} reason={type(original_error).__name__}:{str(original_error)[:120]}', file=sys.stderr)
            try:
                restore(manifest, targets)
                current_stage = 'rollback_restart_production'
                run([pm2, 'restart', PM2_NAME], capture=True)
                current_stage = 'rollback_restart_test'
                run(['sudo', '-n', 'systemctl', 'restart', QA_UNIT], capture=True)
                current_stage = 'rollback_health_production'
                wait_health('http://127.0.0.1:8001/health')
                current_stage = 'rollback_health_test'
                wait_health('http://127.0.0.1:8002/health')
            except Exception as rollback_error:
                print(f'AUTO_ROLLBACK=FAIL stage={current_stage} reason={type(rollback_error).__name__}:{str(rollback_error)[:120]}', file=sys.stderr)
                raise RuntimeError('auto_rollback_failed') from rollback_error
            print('AUTO_ROLLBACK=PASS')
            raise original_error
        print(json.dumps({'DEPLOY': 'PASS', 'source_sha': args.source_sha,
                          'backup_id': backup_id, 'production': expected,
                          'test_source_id': SOURCE_ID, 'production_database_changed': False,
                          'test_database_copied': False, 'test_operations_isolated': True}, sort_keys=True))
    finally:
        os.chdir(previous)
        shutil.rmtree(stage, ignore_errors=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'DEPLOY=FAIL reason={type(exc).__name__}:{str(exc)[:160]}', file=sys.stderr)
        raise SystemExit(1)
, last)
            if status:
                detail = 'qa_smoke_http_' + status.group(1)
            else:
                kind = re.match(r'(ModuleNotFoundError|ImportError|OperationalError|'
                                r'PermissionError|TimeoutError|URLError|HTTPError|'
                                r'KeyError|TypeError|ValueError|RuntimeError|SystemExit)(?:[: ].*)?

def restore(manifest, targets):
    for key, target in targets.items():
        if key == '__backup_root__':
            continue
        entry = manifest['files'][key]
        if not entry['exists']:
            target.unlink(missing_ok=True)
            continue
        saved = targets['__backup_root__'] / entry['backup']
        if sha256(saved) != entry['sha256']:
            raise RuntimeError('rollback_backup_checksum_mismatch')
        atomic_write(target, saved.read_bytes(), entry['mode'], entry['uid'], entry['gid'])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source-sha', required=True)
    parser.add_argument('--payload', required=True, type=Path)
    parser.add_argument('--confirmation', required=True)
    args = parser.parse_args()
    if args.confirmation != 'DEPLOY_TEST_PUBLIC_MARKET':
        raise RuntimeError('confirmation_mismatch')
    if not re.fullmatch(r'[0-9a-f]{40}', args.source_sha):
        raise RuntimeError('source_sha_invalid')
    if PROD.resolve() == QA.resolve() or 'urtruck-security' in str(QA):
        raise RuntimeError('test_root_not_isolated')
    if not (PROD / '.env').is_file() or not (QA / '.env').is_file():
        raise RuntimeError('runtime_env_missing')
    db_path = None
    for line in (QA / '.env').read_text(encoding='utf-8').splitlines():
        if line.startswith('DB_PATH='):
            db_path = Path(line.split('=', 1)[1].strip().strip('"').strip("'"))
    if not db_path or not db_path.is_absolute():
        raise RuntimeError('qa_database_path_unverified')
    if not db_path.resolve().is_relative_to(QA_ROOT.resolve()):
        raise RuntimeError('qa_database_path_not_isolated')

    backup_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + args.source_sha[:7]
    backup = BACKUPS / backup_id
    stage = Path(tempfile.mkdtemp(prefix='urtruck-test-market-'))
    previous = os.getcwd()
    os.chdir(QA)
    try:
        current_stage = 'load_payload'
        payload = load_payload(args.payload, stage)
        targets = {'prod/main.py': PROD / 'main.py', 'prod/.env': PROD / '.env',
                   'prod/api/test_readonly.py': PROD / 'api/test_readonly.py',
                   'prod/services/test_readonly_auth.py': PROD / 'services/test_readonly_auth.py',
                   'qa/.env': QA / '.env'}
        for name in QA_FILES:
            targets['qa/' + name.removeprefix('backend/')] = QA / name.removeprefix('backend/')
        targets['__backup_root__'] = backup
        pm2, prod_pid = assert_runtime()
        manifest = backup_files(backup, {key: value for key, value in targets.items() if key != '__backup_root__'})
        # The one-time credential is generated on this host, never in CI inputs or logs.
        token = secrets.token_hex(32)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        current_stage = 'prepare_production_router'
        try:
            prod_main = (PROD / 'main.py').read_text(encoding='utf-8')
            if 'test_readonly_router' not in prod_main:
                if MAIN_IMPORT not in prod_main or MAIN_ROUTE not in prod_main:
                    raise RuntimeError('production_route_anchor_not_found')
                prod_main = prod_main.replace(MAIN_IMPORT, MAIN_IMPORT + '\nfrom api.test_readonly import router as test_readonly_router', 1)
                prod_main = prod_main.replace(MAIN_ROUTE, MAIN_ROUTE + '\napp.include_router(test_readonly_router, prefix="/api/v1/test-readonly")', 1)
            prod_stage = stage / 'production'
            prod_stage.mkdir()
            (prod_stage / 'main.py').write_text(prod_main, encoding='utf-8')
            compile_stage = stage / 'compile'
            compile_stage.mkdir()
            shutil.copy2(prod_stage / 'main.py', compile_stage / 'main.py')
            shutil.copy2(payload['backend/api/test_readonly.py'], compile_stage / 'test_readonly.py')
            shutil.copy2(payload['backend/services/test_readonly_auth.py'], compile_stage / 'test_readonly_auth.py')
            # Deploy only the new API modules and the route registration on Production.
            current_stage = 'install_production_router'
            install(prod_stage / 'main.py', PROD / 'main.py')
            install(payload['backend/api/test_readonly.py'], PROD / 'api/test_readonly.py')
            install(payload['backend/services/test_readonly_auth.py'], PROD / 'services/test_readonly_auth.py')
            update_env(PROD / '.env', {'URTRUCK_TEST_READONLY_TOKEN_SHA256': token_hash,
                                       'URTRUCK_TEST_READONLY_ROUTE_SHA': args.source_sha})
            py = Path(f'/proc/{prod_pid}/exe').resolve(strict=True)
            if not py.is_file():
                raise RuntimeError('production_python_runtime_unverified')
            run([str(py), '-m', 'py_compile', str(PROD / 'main.py'), str(PROD / 'api/test_readonly.py'),
                 str(PROD / 'services/test_readonly_auth.py')])
            current_stage = 'restart_production'
            run([pm2, 'restart', PM2_NAME], capture=True)
            current_stage = 'production_health'
            wait_health('http://127.0.0.1:8001/health')
            current_stage = 'production_data_smoke'
            expected = production_smoke(token)

            # TEST receives the current backend source and local-only credential/flag.
            current_stage = 'install_test_backend'
            for name in QA_FILES:
                install(payload[name], QA / name.removeprefix('backend/'))
            update_env(QA / '.env', {'URTRUCK_TEST_READONLY_TOKEN': token,
                                     'URTRUCK_TEST_READONLY_ROUTE_SHA': args.source_sha,
                                     'URTRUCK_TEST_PUBLIC_MARKET': 'true'})
            qa_python = Path(re.search(r'path=([^ ;]+)', run(['systemctl', 'show', QA_UNIT, '-p', 'ExecStart', '--value']).stdout).group(1))
            run([str(qa_python), '-m', 'py_compile'] + [str(QA / name.removeprefix('backend/')) for name in QA_FILES])
            current_stage = 'restart_test'
            run(['sudo', '-n', 'systemctl', 'restart', QA_UNIT], capture=True)
            current_stage = 'test_health'
            wait_health('http://127.0.0.1:8002/health')
            current_stage = 'test_data_smoke'
            qa_smoke(token, args.source_sha, expected)
            # Unauthenticated service calls must not expose data on the production bridge.
            current_stage = 'production_unauthenticated_check'
            try:
                request_json('http://127.0.0.1:8001/api/v1/test-readonly/market/cargos?limit=1')
                raise RuntimeError('unauthenticated_readonly_request_accepted')
            except HTTPError as exc:
                if exc.code != 401:
                    raise RuntimeError('unauthenticated_readonly_status_invalid') from exc
        except Exception as original_error:
            print(f'BRIDGE_FAILURE_STAGE={current_stage} reason={type(original_error).__name__}:{str(original_error)[:120]}', file=sys.stderr)
            try:
                restore(manifest, targets)
                current_stage = 'rollback_restart_production'
                run([pm2, 'restart', PM2_NAME], capture=True)
                current_stage = 'rollback_restart_test'
                run(['sudo', '-n', 'systemctl', 'restart', QA_UNIT], capture=True)
                current_stage = 'rollback_health_production'
                wait_health('http://127.0.0.1:8001/health')
                current_stage = 'rollback_health_test'
                wait_health('http://127.0.0.1:8002/health')
            except Exception as rollback_error:
                print(f'AUTO_ROLLBACK=FAIL stage={current_stage} reason={type(rollback_error).__name__}:{str(rollback_error)[:120]}', file=sys.stderr)
                raise RuntimeError('auto_rollback_failed') from rollback_error
            print('AUTO_ROLLBACK=PASS')
            raise original_error
        print(json.dumps({'DEPLOY': 'PASS', 'source_sha': args.source_sha,
                          'backup_id': backup_id, 'production': expected,
                          'test_source_id': SOURCE_ID, 'production_database_changed': False,
                          'test_database_copied': False, 'test_operations_isolated': True}, sort_keys=True))
    finally:
        os.chdir(previous)
        shutil.rmtree(stage, ignore_errors=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'DEPLOY=FAIL reason={type(exc).__name__}:{str(exc)[:160]}', file=sys.stderr)
        raise SystemExit(1)
, last)
                detail = 'qa_smoke_' + kind.group(1).lower() if kind else None
        raise RuntimeError(detail or 'qa_smoke_child_failed') from exc


def restore(manifest, targets):
    for key, target in targets.items():
        if key == '__backup_root__':
            continue
        entry = manifest['files'][key]
        if not entry['exists']:
            target.unlink(missing_ok=True)
            continue
        saved = targets['__backup_root__'] / entry['backup']
        if sha256(saved) != entry['sha256']:
            raise RuntimeError('rollback_backup_checksum_mismatch')
        atomic_write(target, saved.read_bytes(), entry['mode'], entry['uid'], entry['gid'])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source-sha', required=True)
    parser.add_argument('--payload', required=True, type=Path)
    parser.add_argument('--confirmation', required=True)
    args = parser.parse_args()
    if args.confirmation != 'DEPLOY_TEST_PUBLIC_MARKET':
        raise RuntimeError('confirmation_mismatch')
    if not re.fullmatch(r'[0-9a-f]{40}', args.source_sha):
        raise RuntimeError('source_sha_invalid')
    if PROD.resolve() == QA.resolve() or 'urtruck-security' in str(QA):
        raise RuntimeError('test_root_not_isolated')
    if not (PROD / '.env').is_file() or not (QA / '.env').is_file():
        raise RuntimeError('runtime_env_missing')
    db_path = None
    for line in (QA / '.env').read_text(encoding='utf-8').splitlines():
        if line.startswith('DB_PATH='):
            db_path = Path(line.split('=', 1)[1].strip().strip('"').strip("'"))
    if not db_path or not db_path.is_absolute():
        raise RuntimeError('qa_database_path_unverified')
    if not db_path.resolve().is_relative_to(QA_ROOT.resolve()):
        raise RuntimeError('qa_database_path_not_isolated')

    backup_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + args.source_sha[:7]
    backup = BACKUPS / backup_id
    stage = Path(tempfile.mkdtemp(prefix='urtruck-test-market-'))
    previous = os.getcwd()
    os.chdir(QA)
    try:
        current_stage = 'load_payload'
        payload = load_payload(args.payload, stage)
        targets = {'prod/main.py': PROD / 'main.py', 'prod/.env': PROD / '.env',
                   'prod/api/test_readonly.py': PROD / 'api/test_readonly.py',
                   'prod/services/test_readonly_auth.py': PROD / 'services/test_readonly_auth.py',
                   'qa/.env': QA / '.env'}
        for name in QA_FILES:
            targets['qa/' + name.removeprefix('backend/')] = QA / name.removeprefix('backend/')
        targets['__backup_root__'] = backup
        pm2, prod_pid = assert_runtime()
        manifest = backup_files(backup, {key: value for key, value in targets.items() if key != '__backup_root__'})
        # The one-time credential is generated on this host, never in CI inputs or logs.
        token = secrets.token_hex(32)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        current_stage = 'prepare_production_router'
        try:
            prod_main = (PROD / 'main.py').read_text(encoding='utf-8')
            if 'test_readonly_router' not in prod_main:
                if MAIN_IMPORT not in prod_main or MAIN_ROUTE not in prod_main:
                    raise RuntimeError('production_route_anchor_not_found')
                prod_main = prod_main.replace(MAIN_IMPORT, MAIN_IMPORT + '\nfrom api.test_readonly import router as test_readonly_router', 1)
                prod_main = prod_main.replace(MAIN_ROUTE, MAIN_ROUTE + '\napp.include_router(test_readonly_router, prefix="/api/v1/test-readonly")', 1)
            prod_stage = stage / 'production'
            prod_stage.mkdir()
            (prod_stage / 'main.py').write_text(prod_main, encoding='utf-8')
            compile_stage = stage / 'compile'
            compile_stage.mkdir()
            shutil.copy2(prod_stage / 'main.py', compile_stage / 'main.py')
            shutil.copy2(payload['backend/api/test_readonly.py'], compile_stage / 'test_readonly.py')
            shutil.copy2(payload['backend/services/test_readonly_auth.py'], compile_stage / 'test_readonly_auth.py')
            # Deploy only the new API modules and the route registration on Production.
            current_stage = 'install_production_router'
            install(prod_stage / 'main.py', PROD / 'main.py')
            install(payload['backend/api/test_readonly.py'], PROD / 'api/test_readonly.py')
            install(payload['backend/services/test_readonly_auth.py'], PROD / 'services/test_readonly_auth.py')
            update_env(PROD / '.env', {'URTRUCK_TEST_READONLY_TOKEN_SHA256': token_hash,
                                       'URTRUCK_TEST_READONLY_ROUTE_SHA': args.source_sha})
            py = Path(f'/proc/{prod_pid}/exe').resolve(strict=True)
            if not py.is_file():
                raise RuntimeError('production_python_runtime_unverified')
            run([str(py), '-m', 'py_compile', str(PROD / 'main.py'), str(PROD / 'api/test_readonly.py'),
                 str(PROD / 'services/test_readonly_auth.py')])
            current_stage = 'restart_production'
            run([pm2, 'restart', PM2_NAME], capture=True)
            current_stage = 'production_health'
            wait_health('http://127.0.0.1:8001/health')
            current_stage = 'production_data_smoke'
            expected = production_smoke(token)

            # TEST receives the current backend source and local-only credential/flag.
            current_stage = 'install_test_backend'
            for name in QA_FILES:
                install(payload[name], QA / name.removeprefix('backend/'))
            update_env(QA / '.env', {'URTRUCK_TEST_READONLY_TOKEN': token,
                                     'URTRUCK_TEST_READONLY_ROUTE_SHA': args.source_sha,
                                     'URTRUCK_TEST_PUBLIC_MARKET': 'true'})
            qa_python = Path(re.search(r'path=([^ ;]+)', run(['systemctl', 'show', QA_UNIT, '-p', 'ExecStart', '--value']).stdout).group(1))
            run([str(qa_python), '-m', 'py_compile'] + [str(QA / name.removeprefix('backend/')) for name in QA_FILES])
            current_stage = 'restart_test'
            run(['sudo', '-n', 'systemctl', 'restart', QA_UNIT], capture=True)
            current_stage = 'test_health'
            wait_health('http://127.0.0.1:8002/health')
            current_stage = 'test_data_smoke'
            qa_smoke(token, args.source_sha, expected)
            # Unauthenticated service calls must not expose data on the production bridge.
            current_stage = 'production_unauthenticated_check'
            try:
                request_json('http://127.0.0.1:8001/api/v1/test-readonly/market/cargos?limit=1')
                raise RuntimeError('unauthenticated_readonly_request_accepted')
            except HTTPError as exc:
                if exc.code != 401:
                    raise RuntimeError('unauthenticated_readonly_status_invalid') from exc
        except Exception as original_error:
            print(f'BRIDGE_FAILURE_STAGE={current_stage} reason={type(original_error).__name__}:{str(original_error)[:120]}', file=sys.stderr)
            try:
                restore(manifest, targets)
                current_stage = 'rollback_restart_production'
                run([pm2, 'restart', PM2_NAME], capture=True)
                current_stage = 'rollback_restart_test'
                run(['sudo', '-n', 'systemctl', 'restart', QA_UNIT], capture=True)
                current_stage = 'rollback_health_production'
                wait_health('http://127.0.0.1:8001/health')
                current_stage = 'rollback_health_test'
                wait_health('http://127.0.0.1:8002/health')
            except Exception as rollback_error:
                print(f'AUTO_ROLLBACK=FAIL stage={current_stage} reason={type(rollback_error).__name__}:{str(rollback_error)[:120]}', file=sys.stderr)
                raise RuntimeError('auto_rollback_failed') from rollback_error
            print('AUTO_ROLLBACK=PASS')
            raise original_error
        print(json.dumps({'DEPLOY': 'PASS', 'source_sha': args.source_sha,
                          'backup_id': backup_id, 'production': expected,
                          'test_source_id': SOURCE_ID, 'production_database_changed': False,
                          'test_database_copied': False, 'test_operations_isolated': True}, sort_keys=True))
    finally:
        os.chdir(previous)
        shutil.rmtree(stage, ignore_errors=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'DEPLOY=FAIL reason={type(exc).__name__}:{str(exc)[:160]}', file=sys.stderr)
        raise SystemExit(1)
