import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = fs.readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');

test('GPS card explains its purpose and does not invent a reason for missing coordinates', () => {
  for (const copy of [
    'Показываем только координаты, полученные в рамках этой перевозки.',
    'Тек осы тасымал аясында алынған координаттарды көрсетеміз.',
    'Only coordinates shared with this trip appear here.',
    '此处仅显示与本次运输关联的坐标。',
  ]) assert.ok(SRC.includes(copy), `GPS explanation is missing: ${copy}`);
  assert.match(SRC, /\{R\.gpsDescription\}/);
});

test('plate lookup separates the labeled field from its primary search action', () => {
  assert.match(SRC, /const primaryActionColor = '#007A4D'/);
  assert.match(SRC, /s\.plateFieldLabel[^\n]*\{L\.platePlaceholder\}/);
  assert.match(SRC, /accessibilityLabel=\{L\.platePlaceholder\}/);
  assert.match(SRC, /testID="border-plate-check"/);
  assert.match(SRC, /backgroundColor: normalizePlate\(plate\)\.length < 3 \|\| manualLookupLoading \? v1\.surfaceMuted : primaryActionColor/);
  assert.match(SRC, /accessibilityLabel=\{L\.boardClear\}/);
});

test('booking is the primary action; board and notification controls expose separate states', () => {
  assert.ok(SRC.includes('style={[s.primaryDealAction, { backgroundColor: primaryActionColor }]} testID="border-manual-open-booking"'));
  assert.ok(SRC.includes('<Text style={s.primaryDealActionText}>{R.openBooking}</Text>'));
  assert.ok(SRC.includes('accessibilityState={{ checked: notificationWatching'));
  assert.ok(SRC.includes('busy: watchSavingKey === notificationWatchKey'));
  assert.match(SRC, /if \(!token \|\| normalized\.length < 3 \|\| watchLoadStatus !== 'ready' \|\| watchSavingRef\.current\) return/);
  assert.match(SRC, /backgroundColor: notificationWatching \? selectedTabBackground : theme\.card/);
  assert.match(SRC, /setWatchLoadStatus\('error'\)/);
  assert.match(SRC, /setWatchError\(R\.watchUpdateFailed\)/);
  assert.match(SRC, /watchError && watchErrorKey === notificationWatchKey/);
  assert.match(SRC, /watchError && watchErrorKey === manualWatchKey/);
  assert.match(SRC, /L\.openBoard/);
});
