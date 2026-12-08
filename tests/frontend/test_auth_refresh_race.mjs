import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshAuthSnapshot } from '../../src/utils/authRefreshSnapshot.js';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

function makeContext() {
  const context = {
    generation: 0,
    token: 'token-account-a',
    session: { user: { id: 'account-a', role: 'driver', active_role: 'driver', name: 'A' } },
    verificationLevel: 3,
    storage: {
      session: JSON.stringify({ user: { id: 'account-a', role: 'driver', name: 'A' } }),
      level: '3',
    },
  };
  const isCurrent = (generation, token) => (
    generation === context.generation && token === context.token
  );
  const onCommit = ({ me, profile, activeRole, originalRole, hasRealRole }) => {
    context.verificationLevel = me.verification_level;
    const user = context.session?.user || {};
    const next = {
      ...(context.session || {}),
      user: {
        ...user,
        role: hasRealRole ? activeRole : (user.role || null),
        active_role: hasRealRole ? activeRole : (user.active_role || null),
        original_role: originalRole || user.original_role || null,
        id: me.id || user.id,
        name: profile?.name || me.full_name || user.name || null,
        city: profile?.city || user.city || null,
      },
    };
    context.session = next;
    context.storage.session = JSON.stringify(next);
    context.storage.level = String(me.verification_level);
  };
  const run = ({ fetchMe, fetchProfile }) => refreshAuthSnapshot({
    generation: context.generation,
    getToken: async () => context.token,
    fetchMe,
    fetchProfile,
    isCurrent,
    onCommit,
  });
  return { context, run };
}

const accountAMe = {
  id: 'account-a',
  role: 'driver',
  active_role: 'driver',
  original_role: 'driver',
  verification_level: 3,
  full_name: 'Old A',
};

test('ignores delayed /me after driver-to-shipper role change', async () => {
  const { context, run } = makeContext();
  const response = deferred();
  const started = deferred();
  const refresh = run({
    fetchMe: () => { started.resolve(); return response.promise; },
    fetchProfile: async () => ({ name: 'Old driver', city: 'Old city' }),
  });
  await started.promise;

  context.generation += 1;
  context.session.user.role = 'client';
  context.session.user.active_role = 'client';
  context.storage.session = JSON.stringify(context.session);
  response.resolve(accountAMe);
  await refresh;

  assert.equal(context.session.user.role, 'client');
  assert.equal(context.session.user.id, 'account-a');
  assert.equal(context.session.user.name, 'A');
  assert.equal(context.verificationLevel, 3);
  assert.equal(JSON.parse(context.storage.session).user.role, 'client');
});

test('ignores delayed /profile after role change and keeps the current verification level', async () => {
  const { context, run } = makeContext();
  const response = deferred();
  const started = deferred();
  const refresh = run({
    fetchMe: async () => accountAMe,
    fetchProfile: () => { started.resolve(); return response.promise; },
  });
  await started.promise;

  context.generation += 1;
  context.session.user.role = 'client';
  context.session.user.active_role = 'client';
  context.session.user.name = 'Current shipper';
  context.verificationLevel = 1;
  context.storage.level = '1';
  response.resolve({ name: 'Stale driver profile', city: 'Stale city' });
  await refresh;

  assert.equal(context.session.user.role, 'client');
  assert.equal(context.session.user.name, 'Current shipper');
  assert.equal(context.session.user.city, undefined);
  assert.equal(context.verificationLevel, 1);
  assert.equal(context.storage.level, '1');
});

test('ignores delayed /me after logout without restoring session or local storage', async () => {
  const { context, run } = makeContext();
  const response = deferred();
  const started = deferred();
  const refresh = run({
    fetchMe: () => { started.resolve(); return response.promise; },
    fetchProfile: async () => ({ name: 'Old A' }),
  });
  await started.promise;

  context.generation += 1;
  context.token = null;
  context.session = null;
  context.verificationLevel = 0;
  context.storage.session = null;
  context.storage.level = null;
  response.resolve(accountAMe);
  await refresh;

  assert.equal(context.session, null);
  assert.equal(context.verificationLevel, 0);
  assert.equal(context.storage.session, null);
  assert.equal(context.storage.level, null);
});

test('ignores delayed /profile after sign-in to another account', async () => {
  const { context, run } = makeContext();
  const response = deferred();
  const started = deferred();
  const refresh = run({
    fetchMe: async () => accountAMe,
    fetchProfile: () => { started.resolve(); return response.promise; },
  });
  await started.promise;

  context.generation += 1;
  context.token = 'token-account-b';
  context.session = { user: { id: 'account-b', role: 'client', name: 'B' } };
  context.verificationLevel = 1;
  context.storage.session = JSON.stringify(context.session);
  context.storage.level = '1';
  response.resolve({ name: 'Stale account A', city: 'Stale city' });
  await refresh;

  assert.equal(context.session.user.id, 'account-b');
  assert.equal(context.session.user.role, 'client');
  assert.equal(context.session.user.name, 'B');
  assert.equal(context.verificationLevel, 1);
  assert.equal(context.storage.level, '1');
});
