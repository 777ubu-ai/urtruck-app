import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTripRoutePoints } from '../../src/utils/geo.js';

test('маршрут не строится без распознанных отправления или назначения', () => {
  assert.deepEqual(resolveTripRoutePoints('Неизвестный город', 'Москва', 'Алматы'), []);
  assert.deepEqual(resolveTripRoutePoints('Бухара', 'Неизвестный город', 'Алматы'), []);
  assert.deepEqual(resolveTripRoutePoints('Бухара', 'Москва', 'Неизвестный город'), []);
  assert.deepEqual(resolveTripRoutePoints('Бухара', 'Москва', 'Алматы → Неизвестный город'), []);
  assert.deepEqual(resolveTripRoutePoints('constructor', 'Москва'), []);
  assert.deepEqual(resolveTripRoutePoints('Бахты ↔ Чугучак', 'Москва'), [[46.679365, 82.776816], [55.7558, 37.6176]]);
  assert.deepEqual(resolveTripRoutePoints('Бухара', 'Москва'), [[39.7747, 64.4286], [55.7558, 37.6176]]);
});
