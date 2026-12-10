import test from 'node:test';
import assert from 'node:assert/strict';
import { readCurrentWeather } from '../../src/utils/tripWeather.js';

test('погода отображается только при фактических числовых данных', () => {
  assert.deepEqual(readCurrentWeather({ current: { temperature_2m: 0, weather_code: 0 } }), { temperature: 0, code: 0 });
  assert.equal(readCurrentWeather({ current: { temperature_2m: null, weather_code: 0 } }), null);
  assert.equal(readCurrentWeather({ current: { temperature_2m: 1, weather_code: null } }), null);
  assert.equal(readCurrentWeather({ current: { temperature_2m: '', weather_code: 0 } }), null);
  assert.equal(readCurrentWeather({}), null);
});
