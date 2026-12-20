import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import Constants from 'expo-constants';
import AsyncStorage from './mocks/async-storage.mjs';
const endpoint = 'https://pro-test.urtruck.kz:18447';
function config(api, flavor='testflight-isolated') {
  return spawnSync('node', ['-e', "const c=require('./app.config.js')({config:{ios:{bundleIdentifier:'com.urtruck.app'},android:{},extra:{}}});console.log(JSON.stringify(c))"], {env:{...process.env, URTRUCK_BUILD_FLAVOR:flavor, URTRUCK_QA2_INTERNAL_STORE:'false', EXPO_PUBLIC_API_URL:api},encoding:'utf8'});
}
test('isolated TestFlight accepts only exact HTTPS and retains registered iOS identifier', () => {
  for (const bad of ['', 'https://urtruck.kz', 'https://qa2.urtruck.kz', 'https://pro-test.urtruck.kz', 'http://pro-test.urtruck.kz:18447', endpoint+'/unexpected']) assert.notEqual(config(bad).status,0);
  const r=config(endpoint);assert.equal(r.status,0,r.stderr);
  const c=JSON.parse(r.stdout);assert.equal(c.ios.bundleIdentifier,'com.urtruck.app');assert.equal(c.extra.urtruckBuildFlavor,'testflight-isolated');assert.equal(c.extra.urtruckApiUrl,endpoint);
  assert.notEqual(config(endpoint,'production').status,0);
  assert.equal(JSON.parse(config('','production').stdout).extra.urtruckApiUrl,'https://urtruck.kz');
});
test('TEST storage cannot read or delete production keys; production ignores TEST queues', async () => {
  AsyncStorage.__reset();
  const prod = await import('../../src/utils/storage.js?production');
  await prod.durableStorage.set('ur_draft_trip','production');
  // Storage module captures build flavor at module initialization.
  Constants.expoConfig = {extra:{urtruckBuildFlavor:'testflight-isolated',urtruckApiUrl:endpoint}};
  try {
    const isolated = await import('../../src/utils/storage.js?isolated');
    assert.equal(await isolated.durableStorage.get('ur_draft_trip'),null);
    await isolated.durableStorage.set('ur_draft_trip','test');
    assert.equal(await prod.durableStorage.get('ur_draft_trip'),'production');
    assert.deepEqual(await isolated.durableStorage.keys(),['ur_draft_trip']);
    assert.deepEqual(await prod.durableStorage.keys(),['ur_draft_trip']);
    await isolated.storage.removeByPrefix('ur_draft_');
    assert.equal(await prod.durableStorage.get('ur_draft_trip'),'production');
    assert.equal(await isolated.durableStorage.get('ur_draft_trip'),null);
  } finally { Constants.expoConfig=null; AsyncStorage.__reset(); }
});
