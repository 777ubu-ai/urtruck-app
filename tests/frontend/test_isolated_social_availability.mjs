import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('unconfigured isolated builds explain why social sign-in is disabled', () => {
  const phone = readFileSync('src/screens/onboarding/PhoneV2Screen.js', 'utf8');
  assert.match(phone, /disabled=\{anyBusy \|\| !SOCIAL_AUTH_CONFIGURED\}/);
  assert.match(phone, /testID="auth-social-config-unavailable"/);
  for (const lang of ['RU', 'KK', 'EN', 'ZH', 'TR', 'UZ', 'KY', 'TG', 'BE']) {
    assert.match(phone, new RegExp('\\b' + lang + ':'));
  }
});

test('isolated sign-in rejects before opening OAuth without configuration', () => {
  const program = `
    import assert from 'node:assert/strict';
    import { startSocialAuth, AUTH_ERROR_CODES } from './src/utils/socialAuth.js';
    globalThis.fetch = async () => { throw new Error('unexpected network request'); };
    for (const provider of ['google', 'apple']) {
      await assert.rejects(startSocialAuth(provider), error =>
        error.code === AUTH_ERROR_CODES.PROVIDER_CONFIG_INVALID);
    }
  `;
  const result = spawnSync(process.execPath, [
    '--no-warnings', '--experimental-loader', './tests/frontend/loader.mjs',
    '--input-type=module', '-e', program,
  ], {
    encoding: 'utf8',
    env: { ...process.env, EXPO_PUBLIC_REQUIRE_ISOLATED_AUTH: 'true',
      EXPO_PUBLIC_SUPABASE_URL: '', EXPO_PUBLIC_SUPABASE_ANON_KEY: '' },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
