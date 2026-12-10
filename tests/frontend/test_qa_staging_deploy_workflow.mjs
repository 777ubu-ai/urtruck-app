import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const workflow = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/qa-staging-deploy.yml'),
  'utf8',
);
const qaCenter = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/qa-center.yml'),
  'utf8',
);
const recoveryWorkflow = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/qa-staging-recovery.yml'),
  'utf8',
);
const preflightWorkflow = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/qa-staging-preflight.yml'),
  'utf8',
);
const environmentContract = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/qa-environment-contract.yml'),
  'utf8',
);
const androidWorkflow = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/build-android-apk.yml'),
  'utf8',
);

test('ordinary QA2 workflows never reference the separate UrTruck Pro Test contour', () => {
  for (const source of [workflow, qaCenter, recoveryWorkflow, androidWorkflow]) {
    assert.doesNotMatch(source, /PRO_TEST_|pro-test|urtruck-pro-test|com\.urtruck\.protest/i);
  }
  assert.match(workflow, /QA2_OPENAI_API_KEY/);
  assert.match(recoveryWorkflow, /SERVER_HOST:\n\s+required: true/);
  assert.match(androidWorkflow, /QA2_ANDROID_GOOGLE_SERVICES_JSON_BASE64/);
});

test('QA2 backend deploy is manual, fixed-source and gated by QA contracts', () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s*push:/);
  assert.match(workflow, /QA_SOURCE_SHA: \$\{\{ inputs\.source_sha \}\}/);
  assert.match(workflow, /prevents a new QA APK from silently testing an older server/);
  assert.match(workflow, /needs: \[admit, environment-contract, staging-preflight\]/);
  assert.match(workflow, /QA2_API_URL/);
  assert.match(workflow, /SERVER_HOST:\n\s+required: true/);
  assert.match(workflow, /SERVER_USER:\n\s+required: true/);
  assert.match(workflow, /SERVER_PASS:\n\s+required: true/);
  assert.match(workflow, /DEPLOY_QA2/);
});

test('QA2 backend deploy protects database, storage and production', () => {
  assert.match(workflow, /\/home\/ubuntu\/urtruck-qa2/);
  assert.match(workflow, /sport = :8002/);
  assert.match(workflow, /systemctl restart urtruck-qa2\.service/);
  assert.doesNotMatch(workflow, /--exclude='database\/'/);
  assert.match(workflow, /--exclude='\*\.db'/);
  assert.match(workflow, /--exclude='\*\.db-wal'/);
  assert.match(workflow, /--exclude='\*\.db-shm'/);
  assert.match(workflow, /--exclude='\*\.db-journal'/);
  assert.match(workflow, /--exclude='storage\/'/);
  assert.match(workflow, /--exclude='\.env'/);
  assert.match(workflow, /database\/vehicles_dal\.py/);
  assert.match(workflow, /QA_DEPLOY_DATABASE_CODE_MISSING/);
  assert.match(workflow, /QA_DB=preserved-same-file/);
  assert.match(workflow, /QA_STORAGE=preserved-same-directory/);
  assert.match(workflow, /PROD_VERSION_HASH_BEFORE/);
  assert.match(workflow, /Production version fingerprint changed during QA-only deploy/);
});

test('QA2 backend deploy has rollback and self-contained runtime QA2P isolation proof', () => {
  assert.match(workflow, /Roll back QA2 code if deploy validation fails/);
  assert.match(workflow, /if: failure\(\)/);
  assert.match(workflow, /QA_ROLLBACK=restored-/);
  assert.match(workflow, /QA2P_RUNTIME_FIXTURE=seeded/);
  assert.match(workflow, /QA2P_RUNTIME_FIXTURE=cleaned/);
  assert.match(workflow, /INSERT INTO cargos/);
  assert.match(workflow, /DELETE FROM cargos WHERE id=\? AND owner_id=\? AND cargo_desc=\?/);
  assert.match(workflow, /QA2P_RUNTIME_FIXTURE_ID_COLLISION/);
  assert.match(workflow, /QA2P_RUNTIME_FIXTURE_NOT_VISIBLE_IN_QA/);
  assert.match(workflow, /QA2P_RUNTIME_LEAKED_TO_PRODUCTION/);
  assert.match(workflow, /'from_city': marker/);
  assert.match(workflow, /trap 'qa_fixture cleanup \|\| true' EXIT/);
  assert.match(workflow, /pytest tests\/test_qa_data_isolation\.py -q/);
});

test('QA Center keeps deploy opt-in and waits for every existing gate', () => {
  assert.match(qaCenter, /deploy_qa2:/);
  assert.match(qaCenter, /qa2_confirmation:/);
  assert.match(qaCenter, /inputs\.deploy_qa2 == true/);
  assert.match(qaCenter, /confirmation: \$\{\{ inputs\.qa2_confirmation \}\}/);
  assert.match(qaCenter, /source_sha: \$\{\{ inputs\.source_sha \}\}/);
  assert.ok(qaCenter.includes('- qa2-environment-contract'));
  assert.ok(qaCenter.includes('- qa-staging-preflight'));
  assert.ok(qaCenter.includes('- routing-provider-forensic'));
  assert.ok(qaCenter.includes('- quick-gate'));
  assert.ok(qaCenter.includes('- maestro-contract'));
  assert.match(workflow, /workflow_call:/);
});

test('stopped QA2 recovery is explicit and validates exact systemd paths', () => {
  assert.match(workflow, /allow_stopped_service:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(workflow, /ALLOW_STOPPED_SERVICE: \$\{\{ inputs\.allow_stopped_service \}\}/);
  assert.match(workflow, /QA_DEPLOY_RECOVERY=stopped-systemd-unit-verified/);
  assert.match(preflightWorkflow, /allow_stopped_service:[\s\S]*default: false/);
  assert.match(preflightWorkflow, /QA_PREFLIGHT_RECOVERABLE_SERVICE=stopped-systemd-unit-verified/);
  assert.match(preflightWorkflow, /QA_PREFLIGHT_STOPPED_SERVICE_WORKDIR_MISMATCH/);
  assert.match(preflightWorkflow, /QA_PREFLIGHT_STOPPED_SERVICE_ENV_MISMATCH/);
  assert.match(preflightWorkflow, /QA_PREFLIGHT_STOPPED_SERVICE_PORT_MISMATCH/);
  assert.match(environmentContract, /allow_unhealthy:[\s\S]*default: false/);
  assert.match(environmentContract, /QA2_TARGET=unhealthy-nonproduction-recovery-only/);
});

test('QA2 deploy restarts the authoritative service and verifies its listener', () => {
  assert.ok(workflow.includes('{ fuser -n tcp 8002 2>/dev/null || true; }'));
  assert.match(workflow, /systemctl show urtruck-qa2\.service -p MainPID/);
  assert.match(workflow, /sudo -n systemctl restart urtruck-qa2\.service/);
  assert.doesNotMatch(workflow, /nohup|kill -KILL|kill -TERM/);
});

test('QA2 deploy waits for local health and emits only sanitized startup diagnostics', () => {
  assert.ok(workflow.includes('startup_deadline=\\$((SECONDS + 420))'));
  assert.match(workflow, /while \(\( SECONDS < startup_deadline \)\); do/);
  assert.match(workflow, /QA_DEPLOY_LOCAL_HEALTH_TIMEOUT/);
  assert.match(workflow, /QA_ROLLBACK_LOCAL_HEALTH_TIMEOUT/);
  assert.ok(workflow.includes('rollback_deadline=$((SECONDS + 420))'));
  assert.match(workflow, /while \(\( SECONDS < rollback_deadline \)\); do/);
  assert.match(workflow, /curl -fsS --max-time 2/);
  assert.match(workflow, /QA_DEPLOY_SYSTEMD_STARTUP_MARKERS/);
  assert.match(workflow, /journalctl -u urtruck-qa2\.service/);
  assert.match(workflow, /grep -Eo 'Waiting for application startup\|Application startup complete/);
  assert.doesNotMatch(workflow, /cat "\\$qa_root\/\.env"/);
});

test('work-profile flag changes only in QA2, can be disabled, and rolls back with the env file', () => {
  assert.match(workflow, /work_profiles_mode:[\s\S]*default: preserve[\s\S]*options: \[preserve, enabled, disabled\]/);
  for (const contract of [
    'Invalid QA2 work-profile mode',
    'QA_WORK_PROFILES_ENVIRONMENT_NOT_ISOLATED',
    'WORK_PROFILES_ENABLED={desired}',
    'work_profiles_enabled',
    'backend.env.before',
    'QA_ROLLBACK_ENV_NOT_ISOLATED',
    'QA_WORK_PROFILES_MODE=',
  ]) {
    assert.ok(workflow.includes(contract), `Missing QA2 work-profile safety contract: ${contract}`);
  }
  assert.match(workflow, /readlink -f "\\\$qa_backend\/\.env"/);
  assert.match(workflow, /QA_WORK_PROFILES_ENV_CHANGED_SINCE_BACKUP/);
  assert.match(workflow, /work_profiles_env_hash="\\\$\(python3[\s\S]*?hashlib\.sha256\(expected\.encode\('utf-8'\)\)/);
  assert.match(workflow, /expected_env_hash="\\\$BACKEND_ENV_HASH"[\s\S]*?expected_env_hash="\\\$work_profiles_env_hash"[\s\S]*?\\\$expected_env_hash/);
  assert.ok(workflow.includes('install -m 600 "$backup_dir/backend.env.before" "$env_target"'));
  assert.match(workflow, /install -m 600 "\$backup_dir\/backend\.env\.before" "\$env_target"[\s\S]*?\$BACKEND_ENV_HASH/);
});

test('QA2 deploy preserves the service environment and does not enable paid providers', () => {
  assert.match(workflow, /QA2_OPENAI_API_KEY:\n\s+required: false/);
  assert.match(workflow, /systemctl show urtruck-qa2\.service -p EnvironmentFiles/);
  assert.match(workflow, /BACKEND_ENV_HASH=/);
  assert.match(workflow, /sha256sum/);
  assert.match(workflow, /QA_AI_CONFIGURATION=preserved/);
  assert.doesNotMatch(workflow, /Provision isolated QA2 AI providers|TRANSCRIBE_PROVIDER=openai|TRANSLATE_PROVIDER=openai/);
  assert.doesNotMatch(workflow, /\$qa_root\/\.env/);
  assert.doesNotMatch(workflow, /urtruck-security.*\.env/);
  assert.doesNotMatch(workflow, /echo[^\n]*\$\{?QA2_OPENAI_API_KEY/);
});

test('проверка изоляции не требует показывать тестовый груз в публичном мосте', () => {
  assert.match(workflow, /QA_BRIDGE_ENABLED/);
  assert.match(workflow, /values\.get\('URTRUCK_TEST_PUBLIC_MARKET'/);
  assert.match(workflow, /QA2P_RUNTIME_FIXTURE_LEAKED_TO_PUBLIC_BRIDGE/);
  assert.match(workflow, /QA2P_RUNTIME_FIXTURE_NOT_VISIBLE_IN_QA/);
  assert.match(workflow, /QA2P_RUNTIME_LEAKED_TO_PRODUCTION/);
});
