import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');
const start = source.indexOf('function formatShortDate(');
const end = source.indexOf('\nfunction formatSourceTime(', start);
assert.ok(start >= 0 && end > start);
const formatShortDate = vm.runInNewContext(`(${source.slice(start, end)})`);

test('узбекский календарь показывает понятное название месяца', () => {
  assert.equal(formatShortDate('2026-12-09', 'UZ'), '9 dek');
  assert.equal(formatShortDate('2027-01-03', 'UZ'), '3 yan');
  assert.equal(formatShortDate('invalid', 'UZ'), 'invalid');
});
