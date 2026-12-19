import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { storage } from '../../src/utils/storage.js';
import { push } from '../../src/utils/push.js';

test('настройки напоминаний используют текущую авторизацию при смене аккаунта', async () => {
  const before = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({url,options});
    return { ok: true, json: async () => ({preferences:{no_bids:false,inactivity:false,listing_lifecycle:false}}) };
  };
  try {
    await storage.remove('ur_reg_token');
    assert.equal((await push.notificationPreferences()).ok, false);
    assert.equal(calls.length, 0);
    await storage.set('ur_reg_token','synthetic-account-A');
    await push.notificationPreferences();
    await storage.set('ur_reg_token','synthetic-account-B');
    const result = await push.notificationPreferences({no_bids:false});
    assert.equal(result.ok, true);
    assert.equal(calls[0].options.headers.Authorization,'Bearer synthetic-account-A');
    assert.equal(calls[1].options.headers.Authorization,'Bearer synthetic-account-B');
    assert.equal(calls[0].options.method,'GET');
    assert.equal(calls[1].options.method,'PATCH');
    assert.deepEqual(JSON.parse(calls[1].options.body),{no_bids:false});
  } finally { globalThis.fetch = before; await storage.remove('ur_reg_token'); }
});

test('сбой сети не подтверждает сохранение preferences', async () => {
  const before = globalThis.fetch;
  try {
    await storage.set('ur_reg_token','synthetic-account');
    globalThis.fetch = async () => { throw new Error('synthetic-offline'); };
    assert.equal((await push.notificationPreferences({inactivity:true})).ok,false);
  } finally { globalThis.fetch = before; await storage.remove('ur_reg_token'); }
});

test('Service Worker принимает старый и вложенный URL и не объединяет разные event ID', async () => {
  const handlers = {}; const displays=[];
  vm.runInNewContext(readFileSync('sw-template.js','utf8'),{self:{addEventListener:(type,cb)=>{handlers[type]=cb;},registration:{showNotification:async(title,options)=>{displays.push(options);}}}});
  for (const payload of [
    {title:'Тест',url:'/trips/one',data:{event_id:'one'}},
    {title:'Тест',data:{url:'/cargos/two',event_id:'two'}},
  ]) {
    let done;handlers.push({data:{json:()=>payload},waitUntil:(p)=>{done=p;}});await done;
  }
  assert.equal(displays[0].data,'/trips/one');assert.equal(displays[1].data,'/cargos/two');
  assert.notEqual(displays[0].tag,displays[1].tag);
});

test('preferences сохраняют защиту push registration, ownership и logout', () => {
  const source=readFileSync('backend/api/push.py','utf8');
  assert.match(source,/def subscribe\([\s\S]*?_reject_logged_out_session\(c, user_id, device_id, authorization\)/);
  assert.match(source,/def register_native\([\s\S]*?_reject_logged_out_session\(c, user_id, device_id, authorization\)/);
  assert.match(source,/def _resolve_ownership\([\s\S]*?return "conflict", row/);
  assert.match(source,/def logout_session_and_deactivate_push\([\s\S]*?_insert_logout_tombstone\(c, profile_id, authorization, device_id\)/);
  assert.match(source,/DELETE FROM reg_sessions WHERE token=\?/);
  assert.match(source,/WHERE user_id = \? AND device_id = \? AND \(active = 1 OR active IS NULL\)/);
});


test('профиль содержит настройки уведомлений и смену профиля с owner guard', () => {
  const source=readFileSync('src/screens/ProfileScreen.js','utf8');
  const added="      { icon: 'sliders', label: `${t('push_title')}: ${t('push_categories')}`, screen: 'PushFilter', testID: 'profile-notification-settings' },\n";
  assert.equal(source.split(added).length,2);
  assert.match(source,/testID="profile-switch-action"/);
  assert.match(source,/profileOwnerId === session\?\.user\?\.id/);
  assert.match(source,/regAPI\.roleProfiles\(\)/);
});
