import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categories,
  cat,
  exportBody,
  money,
  report,
  repository,
  total,
} from '../../src/screens/notebook/model.js';
import { notebookCopy } from '../../src/utils/expenseWorkspaceCopy.js';
import { EXPENSE_CURRENCIES } from '../../src/utils/expenseModel.js';

const entry = {
  client_id: 'request-1',
  amount_minor: 1,
  currency: 'KZT',
  category: 'fuel',
  spent_on: '2026-12-22',
  description: 'АИ-95',
  receipt: { mime: 'image/jpeg', data: 'synthetic' },
};
const trip = { id: 't', title: 'А123', waybill: 'Т-1', own: true, entries: [] };
function memory() {
  const data = new Map();
  return {
    get: async (k) => data.get(k),
    set: async (k, v) => data.set(k, v),
    keys: async () => [...data.keys()],
    remove: async (k) => data.delete(k),
  };
}
test('восемь языков, узбекский применяет английский только в книжке', () => {
  for (const lang of ['RU', 'EN', 'KK', 'ZH', 'TR', 'KY', 'TG', 'BE']) {
    const c = notebookCopy(lang);
    assert.ok(
      Object.values(c).every((v) => typeof v === 'string' && v.length),
      lang,
    );
    assert.equal(new Set(categories.map((k) => cat(c, k))).size, 6);
  }
  assert.deepEqual(notebookCopy('UZ'), notebookCopy('EN'));
});
test('отчёт, тиыны и валюты, без пересчёта или утечки в скрытом режиме', () => {
  const entries = EXPENSE_CURRENCIES.map((currency, i) => ({ ...entry, currency, id: i, version: 1 }));
  entries.push({ ...entry, amount_minor: 99999999999, id: 9, version: 2 });
  const expected = total(entries);
  assert.equal(expected.split('\n').length, 8);
  assert.equal(expected.split('\n')[0], '1 000 000 000.00 KZT');
  assert.equal(money(1, 'USD'), '0.01 USD');
  const t = { ...trip, entries };
  const c = notebookCopy('RU');
  assert.ok(report([t], c, false).includes(expected));
  assert.ok(report([t], c, false).includes('ТТН Т-1'));
  assert.equal(report([t], c, true), '••••');
  assert.equal(exportBody(t, c).versions[9], 2);
});
test('сбой сети, перезапуск, потеря ответа, фото и подтверждение без дублей', async () => {
  const store = memory();
  let online = true;
  const rows = new Map();
  const api = {
    list: async () =>
      online
        ? {
            ok: true,
            trips: [
              { ...trip, entries: [...rows.values()] },
              { ...trip, id: 'assigned', own: false },
            ],
          }
        : { ok: false, status: 0 },
    save: async (id, body) => {
      if (online) {
        assert.equal(id, trip.id);
        assert.deepEqual(body, entry);
        rows.set(body.client_id, { ...entry, receipt: undefined, has_receipt: true });
      }
      return { ok: false, status: 0 };
    },
  };
  const repo = repository(store, 'A:driver', api);
  await repo.sync();
  online = false;
  await repo.enqueue('t', entry);
  const offline = await repository(store, 'A:driver', api).sync();
  assert.equal(offline.pending, 1);
  assert.equal(offline.trips.length, 1);
  assert.equal(offline.trips[0].entries[0].pending, true);
  assert.equal(total(offline.trips[0].entries), '0.01 KZT');
  for (const k of ['A:client', 'B:driver']) {
    const other = await repository(store, k, api).sync();
    assert.equal(other.pending, 0);
    assert.equal(other.trips.length, 0);
  }
  online = true;
  const restored = await repo.sync();
  assert.equal(restored.trips[0].entries.length, 1);
  assert.equal(restored.pending, 0);
  assert.equal((await repo.sync()).trips[0].entries.length, 1);
  assert.ok(!(await store.keys()).some((k) => k.includes(':out:')));
});
test('запрет доступа и ошибки диска не уничтожают очередь и не выдают чужой кэш', async () => {
  const store = memory();
  const api = { save: async () => ({ ok: false, status: 403 }), list: async () => ({ ok: false, status: 403 }) };
  const repo = repository(store, 'test', api);
  await repo.enqueue('t', entry);
  const result = await repo.sync();
  assert.equal(result.failure, 403);
  assert.equal(result.pending, 1);
  assert.deepEqual(result.trips, []);
  store.set = async () => {};
  await assert.rejects(repo.enqueue('t', { ...entry, client_id: 'request-2' }));
});
test('отключение сети в открытой книжке убирает парк, сотрудников и назначенные рейсы', async () => {
  const store = memory();
  const api = {
    list: async () => ({
      ok: true,
      fleet: { positions: [{ id: 'company' }], staff: [{ id: 'staff' }] },
      trips: [trip, { ...trip, id: 'managed', fleet: true }, { ...trip, id: 'assigned', own: false }],
    }),
  };
  const repo = repository(store, 'B:client', api);
  assert.equal((await repo.sync()).trips.length, 3);
  api.list = async () => ({ ok: false, status: 0 });
  const offline = await repo.sync();
  assert.deepEqual(offline.trips, [trip]);
  assert.equal(offline.fleet, undefined);
  assert.deepEqual(JSON.parse(await store.get('B:client:cache')), [trip]);
});
