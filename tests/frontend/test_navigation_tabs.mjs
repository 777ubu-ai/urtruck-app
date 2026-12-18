import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAIN_TAB_NAMES, mainNavigationLabel, publishLabel } from '../../src/utils/mainNavigation.js';
import translations from '../../src/utils/i18n.js';

const read = path => readFileSync(path, 'utf8');
const navigator = read('src/navigation/AppNavigator.js');
const bottom = read('src/components/ui/v1/BottomNav.js');
const header = read('src/components/ui/v1/HeaderMenuButton.js');
const start = navigator.indexOf('function MainTabs');
const tabs = navigator.slice(start, navigator.indexOf('// Реактивная навигация', start));

test('обе роли получают пять вкладок в согласованном порядке', () => {
  assert.deepEqual(MAIN_TAB_NAMES, ['Feed', 'Search', 'MyWork', 'Deals', 'Queue']);
  assert.deepEqual([...tabs.matchAll(/<Tab\.Screen name="([^"]+)"/g)].map(m => m[1]), [...MAIN_TAB_NAMES, 'Catalog']);
  assert.match(tabs, /initialRouteName="Feed"/);
  assert.ok(tabs.includes("const search = external ? ExternalFreightFeedScreen : ExternalSearchUnavailable"));
  assert.ok(tabs.includes('name="Feed" component={catalog}'));
  assert.ok(tabs.includes('name="Catalog" component={catalog}'));
  assert.ok(tabs.includes('name="Search" component={search}'));
  assert.match(tabs, /name="MyWork" component=\{MyTripsScreen\}/);
  assert.match(tabs, /name="Deals" component=\{ChatsListScreen\}/);
  assert.match(tabs, /name="Queue" component=\{QueueScreen\}/);
});

test('названия и иконки доступны на всех языках', () => {
  const t = key => key;
  for (const lang of ['RU', 'KK', 'ZH', 'EN', 'TR', 'UZ', 'KY', 'TG', 'BE']) {
    assert.notEqual(publishLabel(lang, 'driver'), publishLabel(lang, 'client'));
    if (lang !== 'EN') assert.notEqual(mainNavigationLabel('Deals', lang, t), 'Messages');
    const translate = key => translations[lang]?.[key] || key;
    for (const name of MAIN_TAB_NAMES) {
      const label = mainNavigationLabel(name, lang, translate);
      assert.ok(label);
      assert.doesNotMatch(label, /^tab_/);
    }
    assert.notEqual(mainNavigationLabel('Feed', lang, t), mainNavigationLabel('Search', lang, t));
  }
  assert.equal(mainNavigationLabel('Feed', 'RU', t), 'Главная');
  assert.equal(mainNavigationLabel('Search', 'ZH', t), '搜索');
  assert.equal(mainNavigationLabel('MyWork', 'RU', t), '+');
  for (const icon of ['home-variant-outline', 'magnify', 'plus', 'message-outline', 'map-marker-outline']) assert.ok(bottom.includes(`'${icon}'`));
  assert.match(bottom, /current\?\.key === route\.key/);
  assert.doesNotMatch(bottom, /navigate\(['"]CreateCargo|return publishRoute\(/);
  assert.match(bottom, /route\.name === 'Deals' \? dealsUnread : 0/);
});

test('профиль доступен из шапки и не дублируется во вкладках', () => {
  assert.match(navigator, /<Stack.Screen name="Profile" component=\{ProfileScreen\}/);
  assert.doesNotMatch(tabs, /<Tab.Screen name="Profile"/);
  assert.match(header, /name="user"/);
  assert.match(header, /navigation\.navigate\("Profile"/);
  assert.ok(bottom.includes("const barBg = isDark ? colors.surface : '#FFFFFF'"));
  assert.ok(header.includes('backgroundColor: "#168759"'));
  assert.equal(mainNavigationLabel('Deals', 'RU', () => ''), 'Сообщения');
  assert.match(bottom, /focusedColor = isDark \? '#63D69A' : '#168759'/);
});
