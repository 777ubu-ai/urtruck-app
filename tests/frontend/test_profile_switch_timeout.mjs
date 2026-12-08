import test from 'node:test';
import assert from 'node:assert/strict';
import { activateWorkProfileWithReconciliation } from '../../src/utils/activateWorkProfile.js';

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};

const initial = {
  ok: true,
  original_role: 'driver',
  active_role: 'driver',
  revision: 4,
  roles: { driver: { ready: true }, client: { ready: true } },
};

test('a newer selection fences a delayed server activation from the closed sheet', async () => {
  let server = { ...initial };
  let oldIntentCurrent = true;
  let newIntentCurrent = true;
  const delayedOldResponse = deferred();
  const commits = [];

  const oldIntent = activateWorkProfileWithReconciliation({
    target: 'client', token: 'session', initialState: initial,
    isCurrent: () => oldIntentCurrent,
    readProfiles: async () => ({ ...server }),
    activate: () => delayedOldResponse.promise,
    commit: (...args) => commits.push(args),
  });

  const newIntent = await activateWorkProfileWithReconciliation({
    target: 'driver', token: 'session', initialState: initial,
    isCurrent: () => newIntentCurrent,
    readProfiles: async () => ({ ...server }),
    activate: async (role, _token, expectedRevision) => {
      if (expectedRevision !== server.revision) {
        return { ok: false, status: 409, error: 'PROFILE_SWITCH_CONFLICT' };
      }
      server = { ...server, active_role: role, revision: server.revision + 1 };
      return { ok: true, active_role: role, original_role: server.original_role, revision: server.revision };
    },
    commit: (...args) => commits.push(args),
  });

  assert.equal(newIntent.ok, true);
  assert.equal(server.active_role, 'driver');
  oldIntentCurrent = false; // Cancel, background, or system Back supersedes the sheet intent.
  delayedOldResponse.resolve({ ok: false, status: 409, error: 'PROFILE_SWITCH_CONFLICT' });
  assert.equal((await oldIntent).error, 'PROFILE_SWITCH_SUPERSEDED');
  assert.deepEqual(commits, [['driver', 'driver']]);
  assert.equal(server.revision, 5);
});

test('a timeout after server commit reconciles UI from the authoritative profile state', async () => {
  let server = { ...initial };
  const commits = [];
  const result = await activateWorkProfileWithReconciliation({
    target: 'client', token: 'session', initialState: initial,
    isCurrent: () => true,
    readProfiles: async () => ({ ...server }),
    activate: async (role, _token, expectedRevision) => {
      if (expectedRevision !== server.revision) return { ok: false, status: 409 };
      server = { ...server, active_role: role, revision: server.revision + 1 };
      return { ok: false, status: 0, error: 'TIMEOUT' };
    },
    commit: (...args) => commits.push(args),
  });

  assert.equal(result.ok, true);
  assert.equal(result.reconciled, true);
  assert.equal(result.active_role, 'client');
  assert.deepEqual(commits, [['client', 'driver']]);
  assert.equal(server.active_role, 'client');
});
