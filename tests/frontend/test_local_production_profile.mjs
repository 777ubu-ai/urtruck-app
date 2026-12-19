import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('local store builds embed the selected EAS profile and keep project identity', () => {
  const previous = process.env.EAS_BUILD_PROFILE;
  process.env.EAS_BUILD_PROFILE = 'production';
  try {
    const appConfig = require('../../app.config.js');
    const result = appConfig({ config: { extra: { eas: { projectId: 'existing-project' } }, ios: {}, android: {} } });
    assert.equal(result.extra.eas.profile, 'production');
    assert.equal(result.extra.eas.projectId, 'existing-project');
    assert.equal(result.extra.urtruckBuildFlavor, 'production');
    assert.equal(result.extra.urtruckApiUrl, 'https://urtruck.kz');
  } finally {
    if (previous === undefined) delete process.env.EAS_BUILD_PROFILE;
    else process.env.EAS_BUILD_PROFILE = previous;
  }
});
