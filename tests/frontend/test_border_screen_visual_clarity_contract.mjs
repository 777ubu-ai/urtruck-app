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

test('each active border tab has readable light-theme text and preserves dark-theme colors', () => {
  const primary = SRC.match(/const primaryActionColor = '(#[0-9A-Fa-f]{6})'/)?.[1];
  assert.ok(primary);
  const luminance = (hex) => {
    const c = hex.slice(1).match(/../g).map((v) => parseInt(v, 16) / 255)
      .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  };
  const ratio = (1.05) / (luminance(primary) + 0.05);
  assert.ok(ratio >= 4.5, `white text on ${primary} has contrast ${ratio.toFixed(2)}`);
  for (const tab of ['vehicles', 'checkpoints', 'board']) {
    const marker = `testID="border-tab-${tab}"`;
    const end = SRC.indexOf(marker);
    const start = SRC.lastIndexOf('<TouchableOpacity', end);
    const close = SRC.indexOf('</TouchableOpacity>', end);
    assert.ok(start >= 0 && end > start && close > end, `${tab} tab missing`);
    const component = SRC.slice(start, close);
    assert.match(component, /backgroundColor: isDark \? selectedTabBackground : primaryActionColor/);
    assert.match(component, /isDark \? activeColor : '#FFFFFF'/);
    assert.match(component, /accessibilityState=\{\{ selected:/);
  }
});

test('shipment title gets a separate row from the status on narrow screens and with large text', () => {
  assert.match(SRC, /stackShipmentHeader = windowWidth < 430 \|\| fontScale > 1\.2/);
  assert.match(SRC, /testID="border-shipper-deals-card"[\s\S]*?stackShipmentHeader && s\.shipmentHeaderStacked/);
  assert.match(SRC, /shipmentHeaderStacked: \{ flexDirection: 'column', alignItems: 'stretch' \}/);
  assert.match(SRC, /shipmentTitleRowStacked: \{ flex: 0 \}/);
  assert.match(SRC, /shipmentPillsStacked: \{ justifyContent: 'flex-start' \}/);
});
