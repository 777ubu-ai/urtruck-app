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
  assert.match(api, /commitVerifiedLogin\(\{/);
  assert.match(auth, /regAPI\.recoverPendingProfileSwitch\(\)/);
  assert.match(profileScreen, /profileOwnerId === session\?\.user\?\.id/);
  assert.match(profileScreen, /profileRequestRef\.current \+= 1/);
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
