import test from 'node:test';
import assert from 'node:assert/strict';
import translations, { setLanguage, getLanguage, t, formatTruckType } from '../../src/utils/i18n.js';
import { normalizeTrip, tripDisplay, cargoDisplay } from '../../src/utils/normalizers.js';

const expected = {
  RU: 'Бортовой', KK: 'Бортты', EN: 'Board', ZH: '边板',
  TR: 'Açık kasa', UZ: 'Bortli', KY: 'Борттуу', TG: 'Бортдордор', BE: 'Бартавы',
};
test('board body code has a real localized label in all nine languages', () => {
  const prev = getLanguage();
  try {
    for (const [lang, label] of Object.entries(expected)) {
      setLanguage(lang);
      const trip = normalizeTrip({ id: 'test-body', truck_type: 'board' });
      assert.equal(trip.truckType, 'board', lang + ' canonical value');
      assert.equal(translations[lang].bt_board, label, lang + ' direct dictionary');
      assert.equal(tripDisplay(trip, t, lang).truckType, label, lang + ' trip card');
      assert.equal(formatTruckType('board'), label, lang + ' shared truck formatter');
    }
  } finally {
    setLanguage(prev);
  }
});

test('body alias does not change custom cargo names or canonical backend data', () => {
  const trip = normalizeTrip({ id: 'test-body', truck_type: 'board' });
  assert.equal(tripDisplay(trip, undefined, 'RU').truckType, 'board');
  assert.equal(cargoDisplay({ cargoType: 'board' }, key => key, 'RU').cargoType, 'board');
});
