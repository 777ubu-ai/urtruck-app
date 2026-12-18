import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAIN_TAB_NAMES, mainNavigationLabel } from '../../src/utils/mainNavigation.js';
import { withExternalTextSearch, buildExternalFeedQuery } from '../../src/utils/externalFreightModel.js';
import { EXTERNAL_FEED_NAV_COPY } from '../../src/utils/navigationFeedCopy.js';

const read = path => readFileSync(path, 'utf8');
const navigator = read('src/navigation/AppNavigator.js');
const bottom = read('src/components/ui/v1/BottomNav.js');
const start = navigator.indexOf('function MainTabs');
const tabs = navigator.slice(start, navigator.indexOf('// Реактивная навигация', start));

test('главная, поиск, свои публикации, сделки и граница идут в заданном порядке', () => {
  assert.deepEqual(MAIN_TAB_NAMES, ['Feed', 'Search', 'MyWork', 'Deals', 'Queue']);
  assert.deepEqual([...tabs.matchAll(/<Tab\.Screen name="([^"]+)"/g)].map(m => m[1]), [...MAIN_TAB_NAMES, 'Catalog']);
  assert.match(tabs, /initialRouteName="Feed"/);
  assert.match(tabs, /const catalog = isDriver \? CargoFeedScreen : FeedScreen/);
  assert.match(tabs, /const search = external \? ExternalFreightFeedScreen : ExternalSearchUnavailable/);
  assert.match(tabs, /name="MyWork" component=\{MyTripsScreen\}/);
  assert.match(tabs, /name="Deals" component=\{ChatsListScreen\}/);
  assert.match(tabs, /name="Queue" component=\{QueueScreen\}/);
  assert.match(tabs, /EXTERNAL_FREIGHT_ENABLED && !!sessionRole\(session\)/);
});

test('активная вкладка зелёная, плюс обозначает публикацию и очередь остаётся доступной', () => {
  assert.match(bottom, /focusedColor = isDark \? \(colors\.success \?\? '#63D69A'\) : '#168759'/);
  assert.match(bottom, /isPublish \? '\#FFFFFF' : iconColor/);
  assert.match(bottom, /Math\.max\(insets\.bottom, 6\)/);
  for (const icon of ['home-variant-outline', 'magnify', 'plus', 'message-outline', 'map-marker-outline']) assert.ok(bottom.includes(icon));
  assert.ok(bottom.includes("name === 'Queue'"));
});

test('лейблы навигации покрывают RU и EN, граница использует перевод проекта', () => {
  const t = key => key === 'tab_border' ? 'Граница' : key;
  assert.equal(mainNavigationLabel('Feed', 'RU', t), 'Главная');
  assert.equal(mainNavigationLabel('Search', 'RU', t), 'Поиск');
  assert.equal(mainNavigationLabel('Deals', 'RU', t), 'Сообщения');
  assert.equal(mainNavigationLabel('Queue', 'RU', t), 'Граница');
  assert.equal(mainNavigationLabel('Search', 'EN', t), 'Search');
});

test('главная сохраняет внутренний каталог и не скрывает собственные объявления', () => {
  for (const [path, owner] of [['src/screens/CargoFeedScreen.js', 'owner_id'], ['src/screens/FeedScreen.js', 'driver_id']]) {
    const source = read(path);
    assert.ok(source.includes("route?.name === 'Feed' || route?.name === 'Catalog'"));
    assert.ok(source.includes('publicCatalog || !myUserId ||'));
    assert.ok(source.includes('publicCatalog: true'));
    assert.ok(source.includes('<RootHeader'));
    assert.ok(!source.includes('<ExternalFreightEntry'));
    assert.ok(source.includes(owner));
  }
});

test('поиск открывает отдельную ленту с текстовым фильтром и переводами', () => {
  const source = read('src/screens/ExternalFreightFeedScreen.js');
  assert.ok(source.includes("route?.name === 'Search'"));
  assert.ok(source.includes('external-feed-text-search'));
  assert.ok(source.includes('withExternalTextSearch(filters, text)'));
  const filters = { origin: 'Алматы', body_type: 'tent', sort: 'newest' };
  const next = withExternalTextSearch(filters, '  ' + 'x'.repeat(90) + '  ');
  assert.equal(next.body_query, 'x'.repeat(80));
  assert.equal(next.origin, filters.origin);
  assert.equal(buildExternalFeedQuery(next).body_query, next.body_query);
  assert.equal(withExternalTextSearch(next, '').body_query, '');
  for (const lang of ['RU', 'KK', 'EN', 'ZH', 'TR', 'UZ', 'KY', 'TG', 'BE']) {
    for (const key of ['placeholder', 'submit', 'clear']) assert.ok(EXTERNAL_FEED_NAV_COPY[lang][key]);
  }
});
