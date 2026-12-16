import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const screen = readFileSync(new URL('../../src/screens/ProfileScreen.js', import.meta.url), 'utf8');

test('lost switch responses reconcile with the server before showing an error', () => {
  const recovery = screen.slice(screen.indexOf('const recover = async'), screen.indexOf('const retryRoleAction ='));
  assert.match(recovery, /me = .*await refreshLevel\?\.\(\)/);
  assert.match(recovery, /me\?\.role === selectedRole/);
  assert.match(recovery, /setFailedRole\(selectedRole\)/);
  assert.doesNotMatch(recovery, /Alert\.alert/);
});

test('retry revalidates the profiles and retries the selected role', () => {
  const retry = screen.slice(screen.indexOf('const retryRoleAction ='), screen.indexOf('const itemsWord ='));
  assert.match(retry, /await loadRolePicker\(\)/);
  assert.match(retry, /await onSelectRole\(selectedRole, data\)/);
  assert.match(screen, /onPress=\{failedRole \? retryRoleAction : loadRolePicker\}/);
});
