import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getExternalFeedKeyboardLayout } from '../../src/utils/externalFeedKeyboardLayout.js';

test('iOS использует координату окна и оставляет место над фильтрами', () => {
  assert.deepEqual(getExternalFeedKeyboardLayout('ios', 225, 175, true), {
    overlayTop: 0, keyboardVerticalOffset: 175,
  });
  assert.deepEqual(getExternalFeedKeyboardLayout('ios', 225, 175, false), {
    overlayTop: 225, keyboardVerticalOffset: 400,
  });
  assert.deepEqual(getExternalFeedKeyboardLayout('ios', 225, -1, true), {
    overlayTop: 0, keyboardVerticalOffset: 0,
  });
});

test('Android сохраняет прежнее расположение панели', () => {
  assert.deepEqual(getExternalFeedKeyboardLayout('android', 225, 175), {
    overlayTop: 225, keyboardVerticalOffset: 225,
  });
});

test('экран передаёт измеренную координату в панель фильтра', () => {
  const screen = readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8');
  assert.match(screen, /measureInWindow\?\.\(\(_x, y\) => setScreenTop/);
  assert.match(screen, /top: filterLayout\.overlayTop/);
  assert.match(screen, /keyboardVerticalOffset=\{filterLayout\.keyboardVerticalOffset\}/);
});
