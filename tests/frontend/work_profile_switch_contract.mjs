import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const auth = fs.readFileSync('src/utils/AuthContext.js', 'utf8');
const registration = fs.readFileSync('src/utils/registration.js', 'utf8');
const screen = fs.readFileSync('src/screens/WorkProfileSwitchScreen.js', 'utf8');
const profile = fs.readFileSync('src/screens/ProfileScreen.js', 'utf8');
const navigator = fs.readFileSync('src/navigation/AppNavigator.js', 'utf8');
const vehicleSuccess = fs.readFileSync('src/screens/vehicle/VehicleSetupSuccessScreen.js', 'utf8');
const switchRequest = fs.readFileSync('src/utils/activateWorkProfile.js', 'utf8');

test('profile switch is server-confirmed, session-scoped, and reconciles timeout', () => {
  assert.match(auth, /const current = await regAPI\.workProfiles\(token\)/);
  assert.match(switchRequest, /activate\(target, token, current\.revision \?\? 0\)/);
  assert.match(auth, /activateWorkProfileWithReconciliation/);
  assert.match(switchRequest, /readProfiles\(token\)/);
  assert.match(switchRequest, /confirmed\.active_role === target/);
  assert.match(switchRequest, /current\.revision \?\? 0/);
  assert.match(auth, /authGenerationRef/);
  assert.match(auth, /PROFILE_SWITCH_SUPERSEDED/);
  assert.match(registration, /setTimeout\(\(\) => controller\.abort\(\), 8000\)/);
  assert.match(registration, /async workProfiles\(tokenOverride = null\)/);
  assert.match(registration, /async activateWorkProfile\(role, tokenOverride = null, expectedRevision = null\)/);
  assert.match(registration, /expected_revision: expectedRevision/);
  assert.match(registration, /async setupWorkProfile\(role\)/);
  assert.match(registration, /controller\.abort\(\), 8000\)/);
});

test('switch screen offers only driver and shipper and routes incomplete profiles to setup', () => {
  assert.match(screen, /key: 'driver'/);
  assert.match(screen, /key: 'client'/);
  assert.doesNotMatch(screen, /key: '(admin|support|auditor)'/);
  assert.match(screen, /current\?\.roles\?\.\[role\]\?\.ready/);
  assert.match(screen, /setupWorkProfile\(role\)/);
  assert.match(screen, /switchProfile\(role\)/);
  assert.match(screen, /switchProfile\(initialRoleRef\.current\)/);
  assert.match(screen, /beforeRemove/);
  assert.match(screen, /AppState\.addEventListener/);
  assert.match(screen, /selectionId === selectionSequenceRef\.current/);
  assert.match(screen, /VehicleSetupCountry/);
  assert.match(screen, /EditProfile/);
  assert.doesNotMatch(screen, /GPS|Location|location/);
  assert.match(vehicleSuccess, /returnToProfileSwitch \? navigation\.navigate\('WorkProfileSwitch'/);
});

test('profile switch route is authenticated and profile entry remains separate from logout', () => {
  const guestStart = navigator.indexOf('if (!session || !hasRole)');
  const routeIndex = navigator.indexOf('<Stack.Screen name="WorkProfileSwitch"');
  assert.ok(routeIndex > guestStart);
  assert.match(profile, /testID="profile-switch-profile"/);
  assert.match(profile, /navigation\.navigate\('WorkProfileSwitch'/);
  assert.ok(profile.indexOf("t('switchProfile')") < profile.indexOf("t('logout')"));
  assert.match(profile, /work_profiles_enabled !== false/);
  assert.match(navigator, /presentation: 'transparentModal'/);
  assert.match(screen, /testID="work-profile-cancel-button"/);
  assert.match(screen, /testID="work-profile-backdrop"/);
});

test('profile errors retain their reason and offer the corresponding action', async () => {
  const source = fs.readFileSync('src/utils/workProfileFailure.js', 'utf8');
  const { workProfileFailure } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  for (const [result, message, action] of [
    [{ status: 401 }, 'session_expired', 'close'],
    [{ status: 503, detail: { error: 'WORK_PROFILES_DISABLED' } }, 'workProfileDisabled', 'close'],
    [{ status: 404 }, 'workProfileIncompatible', 'close'],
    [{ status: 0, error: 'TIMEOUT' }, 'no_connection', 'retry'],
    [{ status: 502 }, 'workProfileServerError', 'retry'],
    [{ status: 409, detail: { error: 'PROFILE_SETUP_REQUIRED' } }, 'workProfileSetup', 'retry'],
    [{ status: 200 }, 'workProfileLoadError', 'retry'],
  ]) {
    assert.deepEqual(workProfileFailure(result, 'load'), { message, action });
  }
});

test('profile panel ignores duplicate choices and results from another account', () => {
  assert.match(screen, /if \(choiceBusyRef\.current \|\|/);
  assert.match(screen, /choiceBusyRef\.current = true/);
  assert.match(screen, /accountRef\.current === accountId/);
  assert.match(screen, /initialAccountRef\.current === accountRef\.current/);
  assert.match(screen, /return \(\) => \{ loadSequenceRef\.current \+= 1; \}/);
});

test('profile opens the shared nine-language picker from a compact button', () => {
  const picker = fs.readFileSync('src/components/LanguageSwitcher.js', 'utf8');
  assert.match(profile, /<LanguageSwitcher testID="profile-language-switcher" optionTestIDPrefix="profile-lang"/);
  assert.doesNotMatch(profile, /langGrid|langCard/);
  assert.match(picker, /onPress=\{\(\) => setOpen\(true\)\}/);
  assert.match(picker, /<Modal transparent visible=\{open\}/);
  assert.match(picker, /LANGUAGES\.filter\(item => translations\[item\.code\]\)/);
  assert.match(picker, /<CountryFlag code=\{item\.country\}/);
  assert.match(picker, /accessibilityState=\{\{ selected: active, checked: active \}\}/);
});
