import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { navigationLabels } from '../../src/utils/navigationLabels.js';
import { LANGUAGES } from '../../src/utils/languages.js';
const navigator = fs.readFileSync('src/navigation/AppNavigator.js', 'utf8');
const bottomNav = fs.readFileSync('src/components/ui/v1/BottomNav.js', 'utf8');
const start = navigator.indexOf('function MainTabs');
const end = navigator.indexOf('// Реактивная навигация', start);
assert.ok(start >= 0 && end > start, 'MainTabs source must be discoverable');
const tabs = navigator.slice(start, end);
const countTab = (name) => tabs.split(`<Tab.Screen name="${name}"`).length - 1;

test('role home keeps legacy targets without duplicate tabs or a publication screen', () => {
  assert.ok(tabs.includes("initialRouteName={home ? 'Home' : 'Feed'}"));
  for (const name of ['Home', 'Feed', 'MyWork', 'Deals', 'Queue']) assert.equal(countTab(name), 1);
  for (const name of ['Publish', 'Profile', 'Chats', 'Search']) assert.equal(countTab(name), 0);
  assert.match(tabs, /component=\{isDriver \? CargoFeedScreen : FeedScreen\}/);
  assert.match(tabs, /<ExternalFreightFeedScreen navigation=/);
  assert.match(bottomNav, /name === 'Search' \? 'Home' : name/);
  assert.match(bottomNav, /if \(isDriver\) publishRoute\(\)/);
  assert.match(bottomNav, /navigation.navigate\('CreateCargo', \{ role \}\)/);
});

test('five actions and a role-specific publication label in every supported locale', () => {
  for (const { code } of LANGUAGES) {
    const driver = navigationLabels(code, true);
    const client = navigationLabels(code, false);
    for (const actions of [driver, client]) {
      assert.deepEqual(Object.keys(actions), ['Home', 'Search', 'Publish', 'Deals', 'Queue']);
      assert.ok(Object.values(actions).every(label => label.trim()));
      if (code !== 'EN') assert.notEqual(actions.Home, 'Home');
    }
    assert.notEqual(driver.Publish, client.Publish);
  }
});

test('BottomNav follows the flat owner reference without shadow haze', () => {
  assert.match(bottomNav, /bar:[\s\S]*shadowOpacity: 0[\s\S]*elevation: 0/);
  assert.match(bottomNav, /pill:[\s\S]*minWidth: 54[\s\S]*borderRadius: 999[\s\S]*shadowOpacity: 0[\s\S]*elevation: 0/);
  assert.match(bottomNav, /MaterialCommunityIcons name=\{iconName\} size=\{23\}/);
  assert.match(bottomNav, /const focusedColor = isDark[\s\S]*colors\.success \?\? '#63D69A'[\s\S]*colors\.driver \?\? '#168759'/);
  assert.doesNotMatch(bottomNav, /isFocused && \{ backgroundColor:/);
  assert.match(bottomNav, /activeIndicator: \{ width: 20, height: 3, borderRadius: 2, marginTop: 4 \}/);
  assert.match(bottomNav, /bottom-nav-\$\{name\.toLowerCase\(\)\}-indicator/);
  assert.match(bottomNav, /name === 'Deals' \? dealsUnread : 0/);
});

test('Profile remains stack-accessible from the top menu', () => {
  assert.ok(navigator.includes('<Stack.Screen name="Profile" component={ProfileScreen}'));
});
