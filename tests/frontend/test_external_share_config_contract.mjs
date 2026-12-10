import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildExternalFreightShare } from '../../src/utils/externalFreightShare.js';

test('внешняя карточка использует существующий адрес сайта для действия «Поделиться»', () => {
  const screen = readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8');
  const env = readFileSync('src/config/env.js', 'utf8');
  assert.match(env, /export const WEB_URL\s*=/);
  assert.match(screen, /import\s*\{\s*WEB_URL\s*\}\s*from\s*['"]\.\.\/config\/env['"]/);
  assert.match(screen, /buildExternalFreightShare\(item,\s*\{\s*origin:\s*WEB_URL/);
  for (const origin of ['https://urtruck.kz', 'https://qa2.urtruck.kz']) {
    const result = buildExternalFreightShare({ kind: 'cargo', status: 'active', origin: 'Алматы', destination: 'Москва' }, { origin });
    assert.equal(result.url, `${origin}/`);
    assert.match(result.text, /Алматы → Москва/);
  }
  assert.equal(buildExternalFreightShare({ kind: 'cargo', status: 'active' }, { origin: 'https://untrusted.example' }), null);
});
