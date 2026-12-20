import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const api = fs.readFileSync(path.join(root, 'src/utils/marketAPI.js'), 'utf8');
const method = api.slice(api.indexOf('  async listCargos('), api.indexOf('  async getCargo('));

function isolatedListCargos({ status = 200, isolated = false, session = "qa-session" } = {}) {
  let captured;
  const response = { ok: status >= 200 && status < 300, status,
    json: async () => ({ cargos: [], search_contract: 1 }) };
  const fn = new Function('authedFetch', 'BASE', 'URLSearchParams', 'headers', 'IS_ISOLATED_TESTFLIGHT',
    'return {' + method + '}.listCargos;')(
    async (url, init) => { captured = { url, init }; return response; },
    '/api/v1/market', URLSearchParams,
    async () => ({ 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session } : {}) }), isolated,
  );
  return { fn, get captured() { return captured; } };
}

test('saved-only cargo search sends the current session for server-side ownership filtering', async () => {
  const harness = isolatedListCargos();
  const result = await harness.fn({ savedOnly: true, limit: 50, offset: 0 });
  assert.match(harness.captured.url, /saved_only=true/);
  assert.equal(harness.captured.init?.headers?.Authorization, 'Bearer qa-session');
  assert.equal(result.serverError, undefined);
});

test('public cargo search remains unauthenticated when saved-only is off', async () => {
  const harness = isolatedListCargos();
  const result = await harness.fn({ savedOnly: false, limit: 50, offset: 0 });
  assert.match(harness.captured.url, /saved_only=false/);
  assert.equal(harness.captured.init?.headers?.Authorization, undefined);
  assert.equal(result.serverError, undefined);
});

test('избранные рейсы передают текущую сессию, обычные остаются публичными',async()=>{
  const method=api.slice(api.indexOf('  async listTrips('),api.indexOf('  async getTrip('));
  let captured;
  const fn=new Function('authedFetch','BASE','URLSearchParams','headers','IS_ISOLATED_TESTFLIGHT','return {'+method+'}.listTrips;')(
    async(url,init)=>{captured={url,init};return{ok:true,json:async()=>({trips:[],search_contract:1})};},
    '/api/v1/market',URLSearchParams,async()=>({Authorization:'Bearer current-session'}), false);
  await fn({savedOnly:true});assert.equal(captured.init?.headers?.Authorization,'Bearer current-session');
  await fn({savedOnly:false});assert.equal(captured.init?.headers?.Authorization,undefined);
});

test('isolated TEST ordinary cargo feed sends current existing bearer', async () => {
  const harness = isolatedListCargos({ isolated: true });
  const result = await harness.fn({ cursor: 'start' });
  assert.match(harness.captured.url, /saved_only=false/);
  assert.match(harness.captured.url, /cursor=start/);
  assert.equal(harness.captured.init.headers.Authorization, 'Bearer qa-session');
  assert.equal(result.serverError, undefined);
});
test('isolated TEST cargo list without session cannot forge a bearer and propagates denial', async () => {
  const harness = isolatedListCargos({ isolated: true, session: null, status: 401 });
  const result = await harness.fn({});
  assert.equal(harness.captured.init.headers.Authorization, undefined);
  assert.equal(result.serverError, true);
  assert.equal(result.status, 401);
});
for (const [name, end, key] of [['listTrips', 'getTrip', 'trips'], ['listDrivers', 'getDeal', 'drivers']]) {
  test(`isolated TEST ordinary ${name} authenticates, production remains public`, async () => {
    const method = api.slice(api.indexOf('  async ' + name + '('), api.indexOf('  async ' + end + '('));
    for (const isolated of [false, true]) {
      let captured;
      const load = new Function('authedFetch', 'BASE', 'URLSearchParams', 'headers', 'IS_ISOLATED_TESTFLIGHT', 'return {'+method+'}.'+name+';')(
        async (url, init) => { captured = { url, init }; return { ok: true, json: async () => ({ [key]: [], search_contract: 1 }) }; },
        '/api/v1/market', URLSearchParams, async () => ({ Authorization: 'Bearer test-profile' }), isolated);
      await load({});
      assert.equal(captured.init?.headers?.Authorization, isolated ? 'Bearer test-profile' : undefined);
    }
  });
}
