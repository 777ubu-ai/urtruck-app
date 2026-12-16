import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sessionRole } from '../../src/utils/publicationSession.js';

test('deal screens and location consent use the current authenticated profile', () => {
  for (const [file, expression] of [
    ['src/screens/DealsScreen.js', /sessionRole\(session, route\?\.params\?\.role\)/],
    ['src/screens/DealWorkspaceScreenV2.js', /sessionRole\(session, params\.role\)/],
    ['src/components/deal/DealLocationPermissionGate.js', /sessionRole\(session, role\)/],
  ]) {
    const source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
    assert.match(source, /useAuth\(\)/);
    assert.match(source, expression);
  }
  assert.equal(sessionRole({ user: { role: 'driver' } }, 'client'), 'driver');
  assert.equal(sessionRole({ user: { role: 'client' } }, 'driver'), 'client');
  assert.equal(sessionRole({ user: { role: 'unknown' } }, 'driver'), null);
});
