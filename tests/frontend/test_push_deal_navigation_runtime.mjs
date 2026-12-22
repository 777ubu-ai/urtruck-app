import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { handlePushTap } from '../../src/utils/pushRuntime.js';

const app = readFileSync('App.js', 'utf8');
const inbox = readFileSync('src/screens/NotificationsScreen.js', 'utf8');
const slice = (source, start, end) => {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'исходный обработчик найден');
  return source.slice(a, b);
};
const plain = (value) => JSON.parse(JSON.stringify(value));

test('переход из push открывает нужную сделку каждой роли один раз', async () => {
  const context = { URL, console };
  runInNewContext(slice(app, 'function parseNotifUrl(', '// Chat push already'), context);
  for (const role of ['driver', 'client']) {
    const routes = [];
    let claimed = false;
    const input = {
      eventId: 'deal-event-' + role,
      url: '/deals/deal-123?action=tracking',
      claimNavigation: async () => {
        if (claimed) return false;
        claimed = true;
        return true;
      },
      route: (url) => context.navigateFromUrl(
        { current: { navigate: (...args) => routes.push(plain(args)) } }, url, role),
    };
    assert.equal(await handlePushTap(input), true);
    assert.equal(await handlePushTap(input), false);
    assert.deepEqual(routes, [['Chat', { dealId: 'deal-123', role, action: 'tracking' }]]);
  }
});

test('переход из списка уведомлений отмечает прочтение и открывает сделку', async () => {
  const parse = slice(inbox, 'function parseNotifUrl(', 'export default function NotificationsScreen');
  const handler = slice(inbox, 'const handlePress = async', '  const cleanNotifText');
  for (const role of ['driver', 'client']) {
    const events = [];
    const context = {
      URL, role,
      ownerRef: { current: 'qa' }, mountedRef: { current: true },
      notificationsAPI: { read: async (id) => events.push(['read', id]) },
      setItems: () => {}, notifyNotifRead: () => events.push(['badge']),
      refreshAppIconBadge: async () => {},
      toast: () => {}, t: (s) => s,
      navigation: { navigate: (...args) => events.push(plain(args)) },
    };
    const press = runInNewContext(parse + '\n' + handler + '\nhandlePress', context);
    await press({ id: 'notice-1', is_read: false, url: '/deals/deal-123?action=tracking' });
    assert.deepEqual(events, [
      ['read', 'notice-1'], ['badge'],
      ['Chat', { dealId: 'deal-123', role, action: 'tracking' }],
    ]);
  }
});
