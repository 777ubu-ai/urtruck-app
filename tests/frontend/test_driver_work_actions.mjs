import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const source = babel.transformSync(fs.readFileSync('src/components/ui/v1/DriverWorkActions.js', 'utf8'), {
  babelrc: false, configFile: false,
  plugins: [require('@babel/plugin-transform-react-jsx'), require('@babel/plugin-transform-modules-commonjs')],
}).code;

test('driver actions show accessible publish and expenses buttons in both themes', () => {
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
  const mocks = {
    react: React,
    'react-native': { StyleSheet: { create: x => x }, Text: 'Text', TouchableOpacity: 'TouchableOpacity', View: 'View' },
    '@expo/vector-icons/Feather': 'Feather',
    '@expo/vector-icons/MaterialCommunityIcons': 'MaterialCommunityIcons',
  };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require: name => {
    assert.ok(name in mocks, name);
    return mocks[name];
  } });
  for (const dark of [false, true]) {
    const calls = [];
    const colors = dark
      ? { text: '#fff', textMuted: '#aaa', surface: '#222', border: '#444', driver: '#63d69a', driverDeep: '#a1edbc', driverSoft: '#223b2e', driverGlow: '#335544', driverOnAccent: '#111' }
      : { text: '#222', textMuted: '#555', surface: '#fff', border: '#ddd', driver: '#168759', driverDeep: '#0f6b47', driverSoft: '#e8f6ef', driverGlow: '#cceedd', driverOnAccent: '#fff' };
    const tree = module.exports.default({
      publishLabel: 'Опубликовать маршрут', expensesLabel: 'Мои расходы', colors,
      onPublish: () => calls.push('publish'), onExpenses: () => calls.push('expenses'),
    });
    const buttons = tree.props.children;
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].props.testID, 'mytrips-publish-route');
    assert.equal(buttons[1].props.testID, 'my-work-expenses-shortcut');
    assert.equal(buttons[0].props.accessibilityLabel, 'Опубликовать маршрут');
    assert.equal(buttons[1].props.accessibilityLabel, 'Мои расходы');
    for (const button of buttons) {
      assert.equal(button.props.accessibilityRole, 'button');
      assert.ok(button.props.style[0].minHeight >= 44);
      button.props.onPress();
    }
    assert.deepEqual(calls, ['publish', 'expenses']);
  }
});

test('shipper can independently open cargo creation and finances', () => {
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
  const mocks = {
    react: React,
    'react-native': { StyleSheet: { create: x => x }, Text: 'Text', TouchableOpacity: 'TouchableOpacity', View: 'View' },
    '@expo/vector-icons/Feather': 'Feather',
    '@expo/vector-icons/MaterialCommunityIcons': 'MaterialCommunityIcons',
  };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require: name => mocks[name] });
  const calls = [];
  const tree = module.exports.default({
    publishLabel: 'Разместить груз', expensesLabel: 'Мои финансы', publishTestID: 'mytrips-place-cargo',
    colors: { driverSoft: '#eee', driverGlow: '#ddd', driver: '#168759', driverOnAccent: '#fff', driverDeep: '#164', surface: '#fff', border: '#ddd', text: '#222', textMuted: '#555' },
    onPublish: () => calls.push('cargo'), onExpenses: () => calls.push('finance'),
  });
  const [cargo, finance] = tree.props.children;
  assert.equal(cargo.props.testID, 'mytrips-place-cargo');
  assert.equal(cargo.props.accessibilityLabel, 'Разместить груз');
  assert.equal(finance.props.accessibilityLabel, 'Мои финансы');
  cargo.props.onPress(); finance.props.onPress();
  assert.deepEqual(calls, ['cargo', 'finance']);
});
