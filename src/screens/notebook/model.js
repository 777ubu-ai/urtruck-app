import { EXPENSE_CURRENCIES } from '../../utils/expenseModel.js';

export const categories = ['fuel', 'border', 'repair', 'warehouse', 'parking', 'other'];
export const types = ['tractor', 'combination', 'truck', 'gazelle', 'trailer'];
export const cat = (c, key) => c['cat' + key[0].toUpperCase() + key.slice(1)] || key;
export const bookTitle = (t, c) => (t.unplaced ? c.noVehicle : t.title);
export const routeLabel = (t, c) =>
  [[t.from_city, t.to_city].filter(Boolean).join(' → '), t.waybill && c.waybill + ' ' + t.waybill]
    .filter(Boolean)
    .join(' · ') || t.trip_on;
export function decimalAmount(minor) {
  const digits = String(minor).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}
export function money(minor, currency) {
  const digits = String(minor).padStart(3, '0');
  return digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + '.' + digits.slice(-2) + ' ' + currency;
}
export function total(entries, fallback = 'KZT') {
  const sums = new Map();
  for (const e of entries) sums.set(e.currency, (sums.get(e.currency) || 0n) + BigInt(e.amount_minor));
  return (
    EXPENSE_CURRENCIES.filter((k) => sums.has(k))
      .map((k) => money(sums.get(k), k))
      .join('\n') || money(0, fallback || 'KZT')
  );
}
export function report(trips, c, hidden) {
  if (hidden) return '••••';
  const entries = trips.flatMap((t) => t.entries);
  const dates = entries.map((e) => e.spent_on).sort();
  return [
    c.reportTitle.toUpperCase(),
    trips.length === 1 ? bookTitle(trips[0], c) : c.fleet,
    dates.length ? dates[0] + ' — ' + dates[dates.length - 1] : trips[0]?.trip_on,
    c.records + ' · ' + entries.length,
    c.total + '\n' + total(entries, trips[0]?.currency),
    ...trips.flatMap((t) => [
      '',
      ...(trips.length > 1 ? [bookTitle(t, c)] : []),
      routeLabel(t, c),
      ...t.entries.map((e) =>
        [
          e.spent_on,
          cat(c, e.category),
          e.description?.replace(/[\r\n]+/g, ' '),
          money(e.amount_minor, e.currency),
          e.pending && c.queued,
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    ]),
  ].join('\n');
}
export function exportBody(trip, c) {
  const labels = Object.fromEntries(
    ['date', 'category', 'comment', 'amount', 'currency', 'records', 'total', 'receipt'].map((k) => [k, c[k]]),
  );
  if (trip.unplaced) labels.noVehicle = c.noVehicle;
  for (const e of trip.entries) labels[e.category] = cat(c, e.category);
  return { labels, versions: Object.fromEntries(trip.entries.map((e) => [e.id, e.version])) };
}
export function message(c, status) {
  if (status === 409) return c.changed;
  if ([401, 403, 404].includes(status)) return c.denied;
  if (status === 422) return c.invalid;
  return status === 0 ? c.offline : c.network;
}

export function addPending(trips, id, body) {
  const { receipt, ...fields } = body;
  const item = { ...fields, id: body.client_id, has_receipt: !!receipt, pending: true };
  return trips.map((t) =>
    t.id !== id ||
    t.unplaced ||
    (body.vehicle_id && body.vehicle_id !== t.vehicle_id) ||
    t.entries.some((e) => e.client_id === body.client_id)
      ? t
      : { ...t, entries: [item, ...t.entries].sort((a, b) => b.spent_on.localeCompare(a.spent_on)) },
  );
}

// Отдельный ключ на операцию. Сбой записи не считается успехом, ответ сервера
// подтверждается повторным чтением до очистки очереди.
export function repository(store, key, api) {
  const prefix = key + ':out:';
  const write = async (k, v) => {
    const data = JSON.stringify(v);
    await store.set(k, data);
    if ((await store.get(k)) !== data) throw Error('storage');
  };
  async function pending() {
    const keys = (await store.keys()).filter((k) => k.startsWith(prefix)).sort();
    const items = [];
    for (const k of keys) {
      const v = await store.get(k);
      if (v) items.push(JSON.parse(v));
    }
    return items;
  }
  async function enqueue(id, body) {
    await write(prefix + body.client_id, { id, body });
  }
  const cacheKey = key + ':cache';

  async function sync() {
    const queue = await pending();
    let failure = null;
    for (const { id, body } of queue) {
      const result = await api.save(id, body);
      if (!result.ok) {
        failure = result.status ?? 403;
        if (!failure || [401, 403].includes(failure)) break;
      }
    }
    const fresh = await api.list();
    let trips = fresh.trips;
    if (fresh.ok && Array.isArray(trips)) {
      // На диске не остаются делегированные книги, список сотрудников и чеки с сервера.
      const own = trips.filter((t) => t.own && !t.fleet);
      try {
        await write(cacheKey, own);
      } catch {
        await store.remove(cacheKey);
        failure = 'disk';
      }
    } else if (fresh.status === 0) {
      trips = JSON.parse((await store.get(cacheKey)) || '[]');
      failure = failure || 0;
    } else {
      await store.remove(cacheKey);
      return { trips: [], drivers: [], failure: fresh.status ?? 403, pending: queue.length, online: false };
    }
    const seen = new Set(trips.flatMap((t) => t.entries.map((e) => e.client_id)));
    let count = 0;
    for (const { id, body } of queue) {
      if (seen.has(body.client_id)) {
        if (fresh.ok) await store.remove(prefix + body.client_id);
        continue;
      }
      count++;
      trips = addPending(trips, id, body);
    }
    if (!count && fresh.ok && failure === 0) failure = null;
    return { trips, fleet: fresh.fleet, failure, pending: count, online: fresh.ok };
  }
  return { sync, enqueue };
}
