import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import Constants from 'expo-constants';
import AsyncStorage from './mocks/async-storage.mjs';
const endpoint = 'https://pro-test.urtruck.kz:18447';
const testAuthUrl='https://aaaaaaaaaaaaaaaaaaaa.supabase.co';
const testPublicKey='sb_publishable_synthetic_unit_test_only_1234567890';
function config(api, flavor='testflight-isolated', authUrl=testAuthUrl, publicKey=testPublicKey, shared=false) {
  return spawnSync('node', ['-e', "const c=require('./app.config.js')({config:{ios:{bundleIdentifier:'com.urtruck.app'},android:{},extra:{urtruckTestAuthUrl:'stale',urtruckTestAuthPublicKey:'stale'}}});console.log(JSON.stringify(c))"], {env:{...process.env, URTRUCK_BUILD_FLAVOR:flavor, URTRUCK_QA2_INTERNAL_STORE:'false', EXPO_PUBLIC_API_URL:api,URTRUCK_TEST_AUTH_URL:authUrl,URTRUCK_TEST_AUTH_PUBLIC_KEY:publicKey,URTRUCK_TEST_SHARED_IDENTITY:shared?'true':'false'},encoding:'utf8'});
}
test('isolated TestFlight accepts only exact HTTPS and retains registered iOS identifier', () => {
  for (const bad of ['', 'https://urtruck.kz', 'https://qa2.urtruck.kz', 'https://pro-test.urtruck.kz', 'http://pro-test.urtruck.kz:18447', endpoint+'/unexpected']) assert.notEqual(config(bad).status,0);
  const r=config(endpoint);assert.equal(r.status,0,r.stderr);
  const c=JSON.parse(r.stdout);assert.equal(c.ios.bundleIdentifier,'com.urtruck.app');assert.equal(c.extra.urtruckBuildFlavor,'testflight-isolated');assert.equal(c.extra.urtruckApiUrl,endpoint);
  assert.notEqual(config(endpoint,'production').status,0);
  assert.equal(JSON.parse(config('','production').stdout).extra.urtruckApiUrl,'https://urtruck.kz');
});
test('TEST OAuth must use a dedicated issuer and public client key with no production fallback', () => {
  for (const bad of ['', 'https://disabled.invalid', 'https://pymddxenwtjcbmrafvnc.supabase.co', 'http://aaaaaaaaaaaaaaaaaaaa.supabase.co', testAuthUrl+'/auth', 'https://qa2.urtruck.kz'])
    assert.notEqual(config(endpoint,'testflight-isolated',bad).status,0);
  for (const key of ['', 'sb_secret_synthetic_unit_test_only', 'not-a-public-key'])
    assert.notEqual(config(endpoint,'testflight-isolated',testAuthUrl,key).status,0);
  const r=config(endpoint);assert.equal(r.status,0,r.stderr);
  const c=JSON.parse(r.stdout);assert.equal(c.extra.urtruckTestAuthUrl,testAuthUrl);assert.equal(c.extra.urtruckTestAuthPublicKey,testPublicKey);
  const jwt=(role,ref)=>['e30',Buffer.from(JSON.stringify({role,ref})).toString('base64url'),'synthetic'].join('.');
  for (const key of [jwt('service_role','aaaaaaaaaaaaaaaaaaaa'), jwt('anon','pymddxenwtjcbmrafvnc')])
    assert.notEqual(config(endpoint,'testflight-isolated',testAuthUrl,key).status,0);
  assert.equal(config(endpoint,'testflight-isolated',testAuthUrl,jwt('anon','aaaaaaaaaaaaaaaaaaaa')).status,0);
  const self='https://pro-test.urtruck.kz:18448';
  const selfKey=jwt('anon','urtruck-auth-test-20261220');
  assert.equal(config(endpoint,'testflight-isolated',self,selfKey).status,0);
  for (const bad of [self+'/auth/v1','https://pro-test.urtruck.kz:18447','https://pro-test.urtruck.kz:18449','https://urtruck.kz:18448'])
    assert.notEqual(config(endpoint,'testflight-isolated',bad,selfKey).status,0);
  for (const key of [testPublicKey, jwt('service_role','urtruck-auth-test-20261220'),jwt('anon','aaaaaaaaaaaaaaaaaaaa')])
    assert.notEqual(config(endpoint,'testflight-isolated',self,key).status,0);
  const common='https://pymddxenwtjcbmrafvnc.supabase.co';
  const commonKey=jwt('anon','pymddxenwtjcbmrafvnc');
  assert.notEqual(config(endpoint,'testflight-isolated',common,commonKey).status,0);
  const sharedConfig=config(endpoint,'testflight-isolated',common,commonKey,true);
  assert.equal(sharedConfig.status,0,sharedConfig.stderr);
  assert.equal(JSON.parse(sharedConfig.stdout).extra.urtruckTestSharedIdentity,true);
  assert.notEqual(config(endpoint,'testflight-isolated',common,jwt('service_role','pymddxenwtjcbmrafvnc'),true).status,0);
  assert.notEqual(config(endpoint,'testflight-isolated',common,testPublicKey,true).status,0);
  const prod=JSON.parse(config('','production',common,commonKey,true).stdout);
  assert.equal(prod.extra.urtruckTestSharedIdentity,undefined);
  assert.equal(prod.extra.urtruckTestAuthUrl,undefined);
  assert.equal(prod.extra.urtruckTestAuthPublicKey,undefined);
});
// Execute the configuration module with a stub SDK, without making network
// requests or creating actual Supabase sessions.
test('runtime selects TEST issuer and isolated session storage only for TEST', () => {
  const source=readFileSync('src/config/supabase.js','utf8')
    .replace(/^import .*;$/gm,'').replace(/export const /g,'const ');
  function runtime(isTest,extra) {
    let call;
    vm.runInNewContext(source,{
      IS_ISOLATED_TESTFLIGHT:isTest, CANONICAL_IS_BETA:false,
      Constants:{expoConfig:{extra}}, AsyncStorage:{},
      createClient:(url,key,options)=>{call={url,key,options};return {};}
    });
    return call;
  }
  const extra={urtruckTestAuthUrl:testAuthUrl,urtruckTestAuthPublicKey:testPublicKey};
  const t=runtime(true,extra);
  assert.equal(t.url,testAuthUrl);assert.equal(t.key,testPublicKey);
  assert.equal(t.options.auth.storageKey,'testflight_20261220.supabase-auth');
  assert.equal(t.options.auth.autoRefreshToken,true);assert.equal(t.options.auth.persistSession,true);
  const self=runtime(true,{urtruckTestAuthUrl:'https://pro-test.urtruck.kz:18448',urtruckTestAuthPublicKey:'abc.def.ghi'});
  assert.equal(self.url,'https://pro-test.urtruck.kz:18448');
  assert.throws(()=>runtime(true,{...extra,urtruckTestAuthUrl:'https://pro-test.urtruck.kz:18449'}),/invalid isolated TEST Auth/);
  const p=runtime(false,extra);
  assert.equal(p.url,'https://pymddxenwtjcbmrafvnc.supabase.co');
  assert.notEqual(p.key,testPublicKey);assert.equal(p.options.auth.storageKey,undefined);
  const shared=runtime(true,{urtruckTestAuthUrl:p.url,urtruckTestAuthPublicKey:p.key,urtruckTestSharedIdentity:true});
  assert.equal(shared.url,p.url);
  assert.equal(shared.options.auth.storageKey,'testflight_20261220.supabase-auth');
  assert.equal(shared.options.auth.autoRefreshToken,false);
  assert.throws(()=>runtime(true,{urtruckTestAuthUrl:p.url,urtruckTestAuthPublicKey:p.key}),/invalid isolated TEST Auth/);
  assert.throws(()=>runtime(true,{}),/invalid isolated TEST Auth/);
  assert.throws(()=>runtime(true,{...extra,urtruckTestAuthUrl:p.url}),/invalid isolated TEST Auth/);
  assert.throws(()=>runtime(true,{...extra,urtruckTestAuthPublicKey:p.key}),/invalid isolated TEST Auth/);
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
