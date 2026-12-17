import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function inspect(flavor, url) {
  const env = { ...process.env, URTRUCK_BUILD_FLAVOR: flavor, EXPO_PUBLIC_API_URL: url };
  delete env.URTRUCK_QA2_INTERNAL_STORE;
  return spawnSync(process.execPath, ['-e',
    "const result=require('./app.config.js')({config:{ios:{},android:{}}}); console.log(JSON.stringify(result))"],
    { env, encoding: 'utf8' });
}
test('локальная проверка допускает только отдельный API и идентификатор', () => {
  const valid = inspect('local-audit', 'http://127.0.0.1:18766');
  assert.equal(valid.status, 0, valid.stderr);
  const config = JSON.parse(valid.stdout);
  assert.equal(config.extra.urtruckBuildFlavor, 'local-audit');
  assert.equal(config.android.package, 'com.urtruck.app.catalogaudit');
  assert.equal(config.ios.bundleIdentifier, 'com.urtruck.app.catalogaudit');
  assert.notEqual(inspect('local-audit', 'https://urtruck.kz').status, 0);
  assert.notEqual(inspect('local-audit', '').status, 0);
  assert.notEqual(inspect('', 'http://127.0.0.1:18766').status, 0);
});
