import test from 'node:test';
import assert from 'node:assert/strict';
import { storage } from '../../src/utils/storage.js';
import { marketAPI } from '../../src/utils/marketAPI.js';

// Реальный API-клиент, транспорт изолирован. Токены здесь — вымышленные значения.
test('dashboard cache and in-flight requests cannot cross accounts', { timeout: 3000 }, async () => {
  const oldFetch = globalThis.fetch;
  const oldGet = storage.get;
  let token = 'fixture-A';
  let resolveA;
  let started;
  const requestStarted = new Promise(resolve => { started = resolve; });
  storage.get = async () => token;
  globalThis.fetch = async (_url, init) => {
    if (init.headers.Authorization === 'Bearer fixture-A') {
      return new Promise(resolve => { resolveA = () => resolve({ ok: true, status: 200, json: async () => ({ my_trips: [{ id: 'A' }] }) }); started(); });
    }
    return { ok: true, status: 200, json: async () => ({ my_trips: [{ id: 'B' }] }) };
  };
  try {
    const requestA = marketAPI.myDashboard();
    await Promise.race([requestStarted, requestA]);
    token = 'fixture-B';
    assert.equal((await marketAPI.myDashboard()).my_trips[0].id, 'B');
    resolveA(); await requestA;
    assert.equal((await marketAPI.myDashboard()).my_trips[0].id, 'B');
    token = null;
    const guest = await marketAPI.myDashboard();
    assert.equal(guest.authRequired, true);
    assert.deepEqual(guest.my_trips, []);
  } finally { globalThis.fetch = oldFetch; storage.get = oldGet; }
});
