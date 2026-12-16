import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { borderAdditionalCopy } from '../../src/utils/borderAdditionalCopy.js';

test('подписи границы доступны для пяти дополнительных языков', () => {
  const keys = [
    'checkpointsTab', 'searchCars', 'statusNotChecked', 'openBoard', 'boardTabTitle',
    'boardApply', 'boardFound', 'trackedPlates', 'savePlate', 'removePlate',
    'savedPlateError', 'boardNoMatches', 'boardPrevious', 'boardNext', 'boardClear',
    'details', 'allDates',
  ];
  assert.deepEqual(Object.keys(borderAdditionalCopy).sort(), ['BE', 'KY', 'TG', 'TR', 'UZ']);
  for (const [lang, labels] of Object.entries(borderAdditionalCopy)) {
    assert.deepEqual(Object.keys(labels).sort(), [...keys].sort(), lang);
    for (const key of keys) {
      assert.equal(typeof labels[key], 'string', lang + ':' + key);
      assert.ok(labels[key].trim(), lang + ':' + key);
    }
  }
  const screen = readFileSync(new URL('../../src/screens/QueueScreenLazyV2.js', import.meta.url), 'utf8');
  assert.match(screen, /Object\.assign\(COPY\[lang\], labels\)/);
});
