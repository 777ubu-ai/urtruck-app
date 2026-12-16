import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('border screen resolves its role from the authenticated session', () => {
  const screen = readFileSync(new URL('../../src/screens/QueueScreenLazyV2.js', import.meta.url), 'utf8');
  assert.match(screen, /const\s*\{\s*session\s*\}\s*=\s*useAuth\(\)/);
  assert.match(screen, /sessionRole\(session,\s*route\?\.params\?\.role\)/);
});
