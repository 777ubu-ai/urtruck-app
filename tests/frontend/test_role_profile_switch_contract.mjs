import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const profileScreen = readFileSync('src/screens/ProfileScreen.js', 'utf8');
const auth = readFileSync('src/utils/AuthContext.js', 'utf8');
const api = readFileSync('src/utils/registration.js', 'utf8');
const backendProfile = readFileSync('backend/api/profile.py', 'utf8');
const registrationDal = readFileSync('backend/database/registration_dal.py', 'utf8');

test('Profile показывает добавить/сменить профиль, подтверждает переключение и загружает серверный список', () => {
  assert.match(profileScreen, /roleProfilesAvailable\s*\?/);
  assert.match(profileScreen, /testID="profile-switch-action"/);
  assert.match(profileScreen, /askConfirm\(profileSwitchCopy\.switch/);
  assert.match(profileScreen, /regAPI\.roleProfiles\(\)/);
  assert.match(profileScreen, /regAPI\.createRoleProfile/);
});

test('переключение ротирует bearer, переживает потерю ответа и обновляет /me новым токеном', () => {
  assert.match(auth, /regAPI\.activateRoleProfile\(profileId, \{ expectedToken: token, deviceId \}\)/);
  assert.match(auth, /refreshLevel\(\{ expectedToken: rotatedToken, expectedGeneration: generation \}\)/);
  assert.match(api, /PENDING_PROFILE_SWITCH_KEY/);
  assert.match(api, /recoverPendingProfileSwitch/);
  assert.match(api, /operation_id: pending\.operationId/);
  assert.match(api, /users\/me\/profiles\/switch-operation/);
  assert.match(api, /commitVerifiedLogin\(\{/);
  assert.doesNotMatch(api, /globalThis\.crypto|randomUUID|getRandomValues|Math\.random/);
  const switchFlow = api.slice(api.indexOf('async activateRoleProfile'));
  assert.ok(switchFlow.indexOf('requestProfileSwitchOperation(token, profileId, deviceId)')
    < switchFlow.indexOf('saveProfileSwitchPending(pending)'));
  assert.ok(switchFlow.indexOf('saveProfileSwitchPending(pending)')
    < switchFlow.indexOf('submitProfileSwitch(pending)'));
  assert.match(api, /profileSwitchPendingMatches\(pending\)/);
  assert.match(api, /storage\.get\(TOKEN_KEY\) !== data\.token/);
  assert.match(auth, /regAPI\.recoverPendingProfileSwitch\(\)/);
  assert.match(profileScreen, /profileOwnerId === session\?\.user\?\.id/);
  assert.match(profileScreen, /profileRequestRef\.current \+= 1/);
});

test('нативный клиент получает и сохраняет ключ до активации без Web Crypto', async () => {
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    const [{ regAPI }, { storage }] = await Promise.all([
      import('../../src/utils/registration.js'), import('../../src/utils/storage.js'),
    ]);
    const oldToken = 'native-session-before-switch';
    const issuedKey = 'K'.repeat(43);
    await storage.set('ur_reg_token', oldToken);
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push(url);
      if (url.endsWith('/switch-operation')) {
        assert.equal(options.headers.Authorization, `Bearer ${oldToken}`);
        return { ok: true, status: 200, json: async () => ({ ok: true, operation_id: issuedKey }) };
      }
      if (url.endsWith('/activate')) {
        const pending = JSON.parse(await storage.get('ur_pending_profile_switch'));
        assert.equal(pending.operationId, issuedKey);
        return { ok: true, status: 200, json: async () => ({ ok: true, token: 'native-session-after-switch' }) };
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const switched = await regAPI.activateRoleProfile('secondary-profile', { expectedToken: oldToken, deviceId: 'device-native' });
    assert.equal(switched.ok, true);
    assert.deepEqual(calls.map((url) => url.split('/').at(-1)), ['switch-operation', 'activate']);
    assert.equal(await regAPI.getToken(), 'native-session-after-switch');

    const realSet = storage.set.bind(storage);
    const beforePendingFailure = 'native-session-pending-write-fails';
    await realSet('ur_reg_token', beforePendingFailure);
    await storage.remove('ur_pending_profile_switch');
    calls.length = 0;
    globalThis.fetch = async (url) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ ok: true, operation_id: issuedKey }) };
    };
    storage.set = async (key, value) => {
      if (key === 'ur_pending_profile_switch') return; // simulate swallowed SecureStore/AsyncStorage write failure
      return realSet(key, value);
    };
    const pendingWriteFailure = await regAPI.activateRoleProfile('secondary-profile', {
      expectedToken: beforePendingFailure, deviceId: 'device-native',
    });
    assert.equal(pendingWriteFailure.reason, 'PROFILE_SWITCH_PENDING_NOT_DURABLE');
    assert.equal(calls.length, 1, 'pending failure must stop before activation');
    assert.equal(await regAPI.getToken(), beforePendingFailure);
    storage.set = realSet;

    const beforeBearerWriteFailure = 'native-session-bearer-write-fails';
    await realSet('ur_reg_token', beforeBearerWriteFailure);
    calls.length = 0;
    const activationKeys = [];
    globalThis.fetch = async (url, options) => {
      calls.push(url);
      if (url.endsWith('/switch-operation')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, operation_id: issuedKey }) };
      }
      const body = JSON.parse(options.body);
      activationKeys.push(body.operation_id);
      return { ok: true, status: 200, json: async () => ({ ok: true, token: 'native-session-rotated-recovered' }) };
    };
    storage.set = async (key, value) => {
      if (key === 'ur_reg_token') return; // simulate storage.set swallowing bearer write failure
      return realSet(key, value);
    };
    const bearerWriteFailure = await regAPI.activateRoleProfile('secondary-profile', {
      expectedToken: beforeBearerWriteFailure, deviceId: 'device-native',
    });
    assert.equal(bearerWriteFailure.error, 'PROFILE_SWITCH_TOKEN_NOT_DURABLE');
    assert.equal(bearerWriteFailure.recoverable, true);
    const pendingAfterFailure = JSON.parse(await storage.get('ur_pending_profile_switch'));
    assert.equal(pendingAfterFailure.operationId, issuedKey);
    assert.equal(pendingAfterFailure.newToken, 'native-session-rotated-recovered');
    assert.equal(await regAPI.getToken(), beforeBearerWriteFailure);
    storage.set = realSet;
    const recovered = await regAPI.recoverPendingProfileSwitch();
    assert.equal(recovered.ok, true);
    assert.deepEqual(activationKeys, [issuedKey, issuedKey], 'recovery must reuse the original key');
    assert.equal(await regAPI.getToken(), 'native-session-rotated-recovered');
    assert.equal(await storage.get('ur_pending_profile_switch'), null);

    const beforeFailure = 'native-session-no-network';
    await realSet('ur_reg_token', beforeFailure);
    await storage.remove('ur_pending_profile_switch');
    calls.length = 0;
    globalThis.fetch = async (url) => { calls.push(url); throw new Error('offline before key'); };
    const failed = await regAPI.activateRoleProfile('secondary-profile', { expectedToken: beforeFailure, deviceId: 'device-native' });
    assert.equal(failed.networkError, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].endsWith('/switch-operation'), true);
    assert.equal(await regAPI.getToken(), beforeFailure);
    assert.equal(await storage.get('ur_pending_profile_switch'), null);
  } finally {
    if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
    else delete globalThis.crypto;
    if (fetchDescriptor) Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
    else delete globalThis.fetch;
  }
});

test('создание второй роли требует OTP challenge; роль и профиль выводятся из серверного владения', () => {
  assert.match(api, /requestRoleProfileChallenge/);
  assert.match(api, /createRoleProfile/);
  assert.match(api, /activateRoleProfile/);
  assert.match(backendProfile, /class CreateRoleProfileIn[\s\S]*?model_config\s*=\s*\{\s*"extra":\s*"forbid"/);
  assert.match(backendProfile, /code_digest/);
  assert.match(backendProfile, /INSERT INTO account_profiles/);
  assert.match(registrationDal, /WHERE p\.account_id=\? AND p\.profile_id=\?/);
});

test('ошибка счётчика не заменяется числом страницы, а драйверский счётчик компактен и доступен', () => {
  const feed = readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8');
  assert.match(feed, /setFeedCounts\(null\)/);
  assert.match(feed, /accessibilityLabel=\{`\$\{countCopy\}: \$\{countValue == null/);
  assert.match(feed, /testID="external-feed-cargo-count"/);
  assert.match(feed, /driverCountBadge: \{[^\n]*borderRadius: 12[^\n]*backgroundColor: '#D64545'/);
});
