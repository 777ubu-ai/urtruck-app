import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BORDER_CALENDAR_LANGUAGES, BORDER_CALENDAR_TEXT, calendarMonthCells, calendarWeekdays } from '../../src/utils/borderCalendar.js';

const router = fs.readFileSync('src/screens/QueueScreen.js', 'utf8');
const screen = fs.readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');

test('border route uses the complete booking calendar screen', () => {
  assert.match(router, /QueueScreenLazyV2/);
});

test('official nearest booking is defensively present in the date carousel', () => {
  assert.match(screen, /export function completeBookingCalendar/);
  assert.match(screen, /live\.nearest_booking && !byDate\.has\(live\.nearest_booking\)/);
  assert.match(screen, /standard_free: live\.nearest_booking_free \?\? null/);
  assert.match(screen, /live\.nearest_premium_booking/);
  assert.match(screen, /premium_free = live\.nearest_premium_free \?\? null/);
  assert.match(screen, /sort\(\(a, b\) => String\(a\.date\)\.localeCompare/);
});

test('booking dates are a fully scrollable horizontal carousel with a real trailing gutter', () => {
  assert.match(screen, /<FlatList[\s\S]*horizontal[\s\S]*testID="border-booking-calendar"/);
  assert.match(screen, /ListFooterComponent=\{<View style=\{\{ width: 30 \}\} \/>\}/);
  assert.match(screen, /nestedScrollEnabled/);
  assert.match(screen, /directionalLockEnabled/);
  assert.match(screen, /removeClippedSubviews=\{false\}/);
  assert.match(screen, /testID="border-booking-date-card"/);
});

test('border data stays lazy and no checkpoint fan-out is introduced', () => {
  assert.match(screen, /fetchJson\(`\$\{BASE\}\/catalog`\)/);
  assert.match(screen, /fetchJson\(`\$\{BASE\}\/live\/\$\{encodeURIComponent\(checkpoint\.id\)\}/);
  assert.doesNotMatch(screen, /Promise\.all\([^)]*visible|visible\.map\([^)]*fetchJson/);
});

test('month grid is seven columns, Monday-first, and distinguishes source gaps from source rows', () => {
  const cells = calendarMonthCells('2026-12', [
    { date: '2026-12-02', standard_free: 0, premium_free: 4 },
    { date: '2026-12-03', is_day_off: true, standard_free: 0, premium_free: 0 },
  ]);
  assert.equal(cells.length % 7, 0);
  assert.deepEqual(cells.slice(0, 1).map(cell => cell.blank), [true]);
  assert.equal(cells.find(cell => cell.date === '2026-12-01').missing, true);
  assert.equal(cells.find(cell => cell.date === '2026-12-02').row.standard_free, 0);
  assert.equal(cells.find(cell => cell.date === '2026-12-03').row.is_day_off, true);
  assert.equal(cells.filter(cell => cell.date).length, 31);
});

test('month navigation data contains no generated availability and weekday labels cover all nine locales', () => {
  const cells = calendarMonthCells('2024-02', [{ date: '2024-02-29', premium_free: 2 }]);
  assert.equal(cells.filter(cell => cell.date).length, 29);
  assert.equal(cells.find(cell => cell.date === '2024-02-29').row.premium_free, 2);
  assert.equal(cells.find(cell => cell.date === '2024-02-28').row, null);
  for (const language of BORDER_CALENDAR_LANGUAGES) {
    assert.equal(calendarWeekdays(language).length, 7, `${language} must have seven weekday labels`);
    assert.equal(new Set(calendarWeekdays(language)).size, 7, `${language} weekday labels must be unique`);
    assert.ok(BORDER_CALENDAR_TEXT.missing[language], `${language} missing-date copy`);
    assert.ok(BORDER_CALENDAR_TEXT.startReached[language], `${language} booking-start copy`);
    assert.deepEqual(Object.keys(BORDER_CALENDAR_TEXT.actions[language]).sort(), ['back', 'next', 'previous']);
  }
  const screen = fs.readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');
  assert.match(screen, /bookingTariff === 'standard' \? row\?\.standard_free : row\?\.premium_free/);
  assert.match(screen, /BORDER_CALENDAR_TEXT\.startReached/);
  assert.doesNotMatch(screen, /Срок брони истёк|Booking interval has ended/);
});

test('calendar status text keeps AA contrast in both themes', () => {
  const luminance = (hex) => {
    const rgb = hex.match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16) / 255);
    const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const ratio = (foreground, background) => {
    const a = luminance(foreground), b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  for (const [foreground, background] of [['72E0AE', '233D30'], ['FFB4A9', '4A2927'], ['0F6B47', 'E3F1E9'], ['9B3C29', 'FBEAE6']]) {
    assert.ok(ratio(foreground, background) >= 4.5, `#${foreground} on #${background}`);
  }
});
