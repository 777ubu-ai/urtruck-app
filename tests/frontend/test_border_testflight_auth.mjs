import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');
const base = 'https://test.example/api/v1';
const implementation = source.slice(source.indexOf('async function fetchWithBorderTestAuth('), source.indexOf('function localeFor('));
function harness({ isolated = true, token = 'test-session', failStorage = false, status = 200 } = {}) {
  const calls = []; let reads = 0;
  const fetchJson = new Function('API_BASE', 'IS_ISOLATED_TESTFLIGHT', 'storage', 'fetch', 'Headers', implementation + '\nreturn fetchJson;')(
    base, isolated, { get: async key => { assert.equal(key, 'ur_reg_token'); reads++; if (failStorage) throw new Error('storage'); return token; } },
    async (url, init) => { calls.push({ url, init }); return { ok: status === 200, status, json: async () => ({ detail: status === 200 ? undefined : 'denied' }) }; }, Headers);
  return { fetchJson, calls, get reads() { return reads; } };
}
for (const route of ['/borders/catalog', '/borders/online-board?country=CN', '/borders/lookup?plate=TEST', '/borders/live/test', '/market/driver-profile/test']) {
  test(`isolated TEST uses real bearer on ${route}`, async () => {
    const h = harness(); await h.fetchJson(base + route);
    assert.equal(h.calls[0].init.headers.get('Authorization'), 'Bearer test-session');
    assert.equal(h.reads, 1);
  });
}
test('production remains anonymous; off-origin TEST never receives a token', async () => {
  for (const [isolated, url] of [[false, base + '/borders/catalog'], [true, 'https://other.example/api/v1/borders/catalog'], [true, base + '-other/borders/catalog']]) {
    const h = harness({ isolated }); await h.fetchJson(url);
    assert.equal(h.calls[0].init, undefined); assert.equal(h.reads, 0);
  }
});
test('explicit role token and request body are untouched, regardless of header case', async () => {
  const h = harness(); const options = {method: 'POST', body: '{}', headers: { authorization: 'Bearer scoped-role', 'Content-Type': 'application/json' }};
  await h.fetchJson(base + '/borders/booking-reminders', options);
  assert.equal(h.calls[0].init, options); assert.equal(h.reads, 0);
});
test('missing or unavailable session cannot invent credentials or suppress 401', async () => {
  for (const settings of [{ token: null }, { failStorage: true }]) {
    const h = harness({ ...settings, status: 401 });
    await assert.rejects(h.fetchJson(base + '/borders/catalog'), /denied/);
    assert.equal(h.calls[0].init, undefined);
  }
});
test('options retained when attaching TEST bearer', async () => {
  const h = harness(); await h.fetchJson(base + '/borders/catalog', { method: 'GET', headers: { Accept: 'application/json' } });
  assert.equal(h.calls[0].init.method, 'GET'); assert.equal(h.calls[0].init.headers.get('Accept'), 'application/json');
});
