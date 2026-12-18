import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { canOpenExternalFreight } from '../../src/utils/externalFreightSession.js';

const profiles = JSON.parse(readFileSync('eas.json', 'utf8')).build;
const navigator = readFileSync('src/navigation/AppNavigator.js', 'utf8');

test('внешняя лента включена в production и в явно заданном изолированном аудите', () => {
  assert.equal(profiles.production.env.EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED, 'true');
  for (const name of ['development', 'preview']) {
    const env = profiles[name].env;
    if (env.EXPO_PUBLIC_API_URL === 'https://urtruck.kz') {
      assert.notEqual(env.EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED, 'true', name);
    }
  }
  const result = spawnSync(process.execPath, ['-e',
    "const c = require('./app.config.js')({config:{android:{},ios:{},extra:{}}}); process.stdout.write(JSON.stringify(c.extra.urtruckExternalFreightFeedEnabled));",
  ], { encoding: 'utf8', env: { PATH: process.env.PATH, URTRUCK_BUILD_FLAVOR: 'local-audit',
    EXPO_PUBLIC_API_URL: 'http://127.0.0.1:18766', EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED: 'true' } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), true);
});

test('отключённая лента и отсутствие роли не открывают каталог вместо поиска', () => {
  for (const role of ['driver', 'client', 'shipper']) {
    assert.equal(canOpenExternalFreight(true, { user: { role } }), true);
    assert.equal(canOpenExternalFreight(false, { user: { role } }), false);
  }
  for (const session of [null, {}, { user: {} }, { user: { role: 'unknown' } }]) {
    assert.equal(canOpenExternalFreight(true, session), false);
  }
  assert.match(navigator, /const external = canOpenExternalFreight\(EXTERNAL_FREIGHT_ENABLED, session\)/);
  assert.match(navigator, /const search = external \? ExternalFreightFeedScreen : ExternalSearchUnavailable/);
  assert.match(navigator, /name="Search" component=\{search\}/);
  assert.match(navigator, /name="Feed" component=\{catalog\}/);
});

test('явное отключение сохраняется в конфигурации приложения', () => {
  const result = spawnSync(process.execPath, ['-e',
    "const c = require('./app.config.js')({config:{android:{},ios:{},extra:{}}}); process.stdout.write(JSON.stringify(c.extra.urtruckExternalFreightFeedEnabled));",
  ], { encoding: 'utf8', env: { PATH: process.env.PATH, EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED: 'false' } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), false);
});
