import io
import os
import sys
from types import SimpleNamespace
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from scripts.ops import deploy_test_public_market_bridge as bridge


class ReadonlyBridgeDeploymentTests(unittest.TestCase):
    def test_live_production_snapshot_is_taken_after_test_restart_and_health(self):
        source = Path(bridge.__file__).read_text(encoding='utf-8')
        test_restart = source.index("current_stage = 'restart_test'")
        test_health = source.index("current_stage = 'test_health'", test_restart)
        production_snapshot = source.index("expected = production_smoke(token)", test_health)
        test_comparison = source.index("qa_smoke(token, args.source_sha, expected)", production_snapshot)
        self.assertLess(test_restart, test_health)
        self.assertLess(test_health, production_snapshot)
        self.assertLess(production_snapshot, test_comparison)

    def test_bridge_and_backend_deploy_share_concurrency_group(self):
        import re
        root = Path(__file__).resolve().parents[3]
        workflows = [root / '.github/workflows/deploy-test-public-market-bridge.yml',
                     root / '.github/workflows/qa-staging-deploy.yml']
        groups = []
        for path in workflows:
            text = path.read_text(encoding='utf-8')
            match = re.search(r'(?m)^concurrency:\s*\n\s+group:\s*([^\s]+)\s*\n\s+cancel-in-progress:\s*false\s*$', text)
            self.assertIsNotNone(match, str(path))
            groups.append(match.group(1))
        self.assertEqual(groups[0], groups[1], 'deploy TEST и моста должны исключать одновременный запуск')

    def test_payload_allowlist_contains_only_backend_code_and_required_files(self):
        self.assertEqual(len(bridge.QA_FILES), len(set(bridge.QA_FILES)))
        self.assertIn('backend/api/test_readonly.py', bridge.QA_FILES)
        self.assertIn('backend/services/test_public_market.py', bridge.QA_FILES)
        self.assertFalse(any('security.db' in path or '.env' in path or 'documents' in path for path in bridge.QA_FILES))

    def test_payload_rejects_unlisted_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive_path = Path(tmp) / 'bad.tar'
            with tarfile.open(archive_path, 'w') as archive:
                item = tarfile.TarInfo('backend/.env')
                item.size = 6
                archive.addfile(item, io.BytesIO(b'SECRET'))
            with self.assertRaisesRegex(RuntimeError, 'payload_file_not_allowlisted'):
                bridge.load_payload(archive_path, Path(tmp) / 'stage')

    def test_payload_rejects_missing_runtime_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive_path = Path(tmp) / 'incomplete.tar'
            with tarfile.open(archive_path, 'w') as archive:
                item = tarfile.TarInfo(bridge.QA_FILES[0])
                item.size = 4
                archive.addfile(item, io.BytesIO(b'code'))
            with self.assertRaisesRegex(RuntimeError, 'payload_incomplete'):
                bridge.load_payload(archive_path, Path(tmp) / 'stage')

    def test_env_update_keeps_existing_values_and_locks_test_token(self):
        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / '.env'
            env_path.write_text('URTRUCK_ENV=qa\nKEEP=value\n', encoding='utf-8')
            env_path.chmod(0o640)
            bridge.update_env(env_path, {'URTRUCK_TEST_READONLY_TOKEN': 'server-only',
                                         'URTRUCK_TEST_PUBLIC_MARKET': 'true'})
            self.assertEqual(env_path.stat().st_mode & 0o777, 0o600)
            text = env_path.read_text(encoding='utf-8')
            self.assertIn('URTRUCK_ENV=qa', text)
            self.assertIn('KEEP=value', text)
            self.assertIn('URTRUCK_TEST_READONLY_TOKEN=server-only', text)
            self.assertIn('URTRUCK_TEST_PUBLIC_MARKET=true', text)

    def test_main_registration_anchor_is_scoped_to_new_router(self):
        source = f'{bridge.MAIN_IMPORT}\n{bridge.MAIN_ROUTE}\n'
        self.assertIn(bridge.MAIN_IMPORT, source)
        self.assertIn(bridge.MAIN_ROUTE, source)
        self.assertNotIn('test_readonly_router', source)

    def test_health_failure_reports_path_and_last_status(self):
        from unittest.mock import patch

        with patch.object(bridge, 'request_json', return_value={'status': 'degraded'}), \
             patch.object(bridge.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'health_failed_after_restart:health:unhealthy_status:degraded'):
                bridge.wait_health('http://127.0.0.1:8002/health', attempts=1)

    def test_test_health_wait_has_finite_cold_start_budget_and_short_probe(self):
        url = 'http://127.0.0.1:8002/health'
        self.assertEqual(bridge.QA_STARTUP_HEALTH_ATTEMPTS, 150)
        with patch.object(bridge, 'request_json', return_value={'status': 'degraded'}) as request, patch.object(bridge.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'health_failed_after_restart'):
                bridge.wait_health(url, attempts=1)
        request.assert_called_once_with(url, timeout=2)

    def test_qa_smoke_reports_only_allowlisted_child_error_marker(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\\n', encoding='utf-8')

            def fake_run(args, **kwargs):
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                raise subprocess.CalledProcessError(
                    1, args, stderr='source_count_mismatch\n',
                )

            expected = {
                'cargos': {'count': 0, 'cards': []},
                'trips': {'count': 0, 'cards': []},
                'cargo': {'count': 0, 'cards': []},
                'vehicle': {'count': 0, 'cards': []},
            }
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=fake_run):
                with self.assertRaisesRegex(RuntimeError, 'source_count_mismatch'):
                    bridge.qa_smoke('dummy-token', 'a' * 40, expected)

    def test_qa_smoke_hides_unexpected_child_output(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\\n', encoding='utf-8')

            def fake_run(args, **kwargs):
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                raise subprocess.CalledProcessError(
                    1, args, stderr='private payload must not be logged\\n',
                )

            expected = {
                'cargos': {'count': 0, 'cards': []},
                'trips': {'count': 0, 'cards': []},
                'cargo': {'count': 0, 'cards': []},
                'vehicle': {'count': 0, 'cards': []},
            }
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=fake_run):
                with self.assertRaisesRegex(RuntimeError, 'qa_smoke_child_failed') as caught:
                    bridge.qa_smoke('dummy-token', 'a' * 40, expected)
            self.assertNotIn('private payload', str(caught.exception))

    def test_qa_smoke_reports_http_code_without_response_body(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\\n', encoding='utf-8')

            def fake_run(args, **kwargs):
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                raise subprocess.CalledProcessError(
                    1, args, stderr='urllib.error.HTTPError: HTTP Error 403: Forbidden\\n',
                )

            expected = {
                'cargos': {'count': 0, 'cards': []},
                'trips': {'count': 0, 'cards': []},
                'cargo': {'count': 0, 'cards': []},
                'vehicle': {'count': 0, 'cards': []},
            }
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=fake_run):
                with self.assertRaisesRegex(RuntimeError, 'qa_smoke_http_403'):
                    bridge.qa_smoke('dummy-token', 'a' * 40, expected)

    def test_qa_smoke_passes_private_environment_to_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\n', encoding='utf-8')
            calls = []
            def fake_run(args, **kwargs):
                calls.append((args, kwargs))
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                return SimpleNamespace(stdout='', stderr='')
            expected = {kind: {'count': 0, 'cards': []} for kind in ('cargos', 'trips', 'cargo', 'vehicle')}
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=fake_run):
                bridge.qa_smoke('dummy-token', 'a' * 40, expected)
            env = calls[-1][1]['env']
            self.assertEqual(env['URTRUCK_TEST_READONLY_TOKEN'], 'dummy-token')
            self.assertEqual(__import__('json').loads(env['BRIDGE_EXPECTED']), expected)
            self.assertEqual(env['URTRUCK_TEST_PUBLIC_MARKET'], 'true')

    def test_qa_smoke_uses_bounded_budget_and_reports_timeout_stage_without_output(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\n', encoding='utf-8')
            calls = []
            def fake_run(args, **kwargs):
                calls.append((args, kwargs))
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                raise subprocess.TimeoutExpired(args, 75, output=b'BRIDGE_SMOKE_STAGE=cargo_page_start\nsecret payload')

            expected = {kind: {'count': 0, 'cards': []} for kind in ('cargos', 'trips', 'cargo', 'vehicle')}
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=fake_run):
                with self.assertRaisesRegex(RuntimeError, 'qa_smoke_timeout_cargo_page_start') as caught:
                    bridge.qa_smoke('dummy-token', 'a' * 40, expected)
            self.assertEqual(calls[-1][1]['timeout'], 75)
            self.assertNotIn('secret payload', str(caught.exception))

    def test_qa_smoke_runs_child_with_expected_environment(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\n', encoding='utf-8')
            services = qa_root / 'services'
            services.mkdir()
            (services / '__init__.py').write_text('', encoding='utf-8')
            (services / 'test_public_market.py').write_text(
                "import os\n"
                "assert os.environ['URTRUCK_TEST_READONLY_TOKEN'] == 'dummy-token'\n"
                "def fetch_list(kind, params): return {'data_source_id':'production-public-market-v1', kind:[], 'total':0}\n"
                "def fetch_external_count(kind): return {'data_source_id':'production-public-market-v1','kind':kind,'count':0}\n"
                "def fetch_external_list(kind, params, owner_id=None): return {'data_source_id':'production-public-market-v1','kind':kind,'items':[]}\n",
                encoding='utf-8')
            expected = {kind: {'count': 0, 'cards': []} for kind in ('cargos', 'trips', 'cargo', 'vehicle')}
            original_run = bridge.run
            def real_child(args, **kwargs):
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                return original_run(args, **kwargs)
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=real_child):
                bridge.qa_smoke('dummy-token', 'a' * 40, expected)

    def test_qa_smoke_payload_compiles_before_remote_execution(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa_root = Path(tmp)
            (qa_root / '.env').write_text('URTRUCK_ENV=qa\\n', encoding='utf-8')
            calls = []

            def fake_run(args, **kwargs):
                calls.append((args, kwargs))
                if args[:2] == ['systemctl', 'show']:
                    return SimpleNamespace(stdout=f'path={sys.executable};')
                return SimpleNamespace(stdout='', stderr='')

            expected = {
                'cargos': {'count': 0, 'cards': []},
                'trips': {'count': 0, 'cards': []},
                'cargo': {'count': 0, 'cards': []},
                'vehicle': {'count': 0, 'cards': []},
            }
            with patch.object(bridge, 'QA', qa_root), patch.object(bridge, 'run', side_effect=fake_run):
                bridge.qa_smoke('dummy-token', 'a' * 40, expected)
            code = calls[-1][0][-1]
            compile(code, '<qa-smoke>', 'exec')


if __name__ == '__main__':
    unittest.main()
