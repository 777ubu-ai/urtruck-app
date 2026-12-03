import test from 'node:test';
import assert from 'node:assert/strict';
import { failedBorderLookup } from '../../src/utils/borderLookupState.js';

test('repeated failed refreshes retain the last successful booking and timestamp', () => {
  const success = { plate: 'ABC123', found: true, bookings: [{ status: 'called' }], checkedAt: '2026-12-03T10:00:00Z' };
  const result = failedBorderLookup(failedBorderLookup(success, 'ABC123'), 'ABC123');
  assert.deepEqual(result.bookings, success.bookings);
  assert.equal(result.checkedAt, success.checkedAt);
  assert.equal(result.error, true);
  assert.equal(result.retryAvailable, true);
});

test('a failed first lookup has no fictitious success time or another plate data', () => {
  const result = failedBorderLookup({ plate: 'OTHER', found: true, checkedAt: '2026-12-03T10:00:00Z' }, 'ABC123');
  assert.deepEqual(result, { plate: 'ABC123', error: true, retryAvailable: true });
});
