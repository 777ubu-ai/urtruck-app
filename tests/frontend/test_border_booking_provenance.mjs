import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingWithLookupMetadata } from '../../src/utils/borderLookupState.js';

const range = { from: '2026-12-01', to: '2026-12-10' };
const lookup = (plate, bookings) => ({ plate, bookings, checked_at: '2026-12-06T08:00:00Z', checked_range: range, freshness: 'partial' });

test('a booking cannot inherit metadata from a different plate or search', () => {
  const booking = { checkpoint: 'Бахты', queue_datetime: '2026-12-09 10:00' };
  const other = lookup('AAA111', [booking]);
  const selected = bookingWithLookupMetadata(booking, 'BBB222', other);
  assert.equal(selected.checked_at, null);
  assert.equal(selected.checked_range, null);
  assert.equal(selected.freshness, null);
  assert.equal(selected.checkpoint, booking.checkpoint);
});

test('booking data wins over metadata from its originating lookup', () => {
  const booking = { checked_at: '2026-12-04T10:00:00Z', checked_range: { from: '2026-12-04' }, freshness: 'fresh' };
  const selected = bookingWithLookupMetadata(booking, 'AAA111', lookup('AAA111', [booking]));
  assert.equal(selected.checked_at, booking.checked_at);
  assert.deepEqual(selected.checked_range, booking.checked_range);
  assert.equal(selected.freshness, 'fresh');
});

test('multiple bookings inherit only metadata from their actual search', () => {
  const first = { booking_id: '1', checked_at: 'first' };
  const second = { booking_id: '2' };
  const source = lookup('AAA-111', [first, second]);
  assert.equal(bookingWithLookupMetadata(first, 'AAA111', source).checked_at, 'first');
  assert.equal(bookingWithLookupMetadata(second, 'AAA111', source).checked_at, source.checked_at);
  assert.equal(bookingWithLookupMetadata({ booking_id: '2' }, 'AAA111', source).checked_at, null);
});

test('missing metadata remains unknown', () => {
  const selected = bookingWithLookupMetadata({ checkpoint: 'Бахты' }, 'AAA111', null);
  assert.equal(selected.checked_at, null);
  assert.equal(selected.checked_range, null);
  assert.equal(selected.freshness, null);
});

test('a late result from a previous search cannot supply metadata to the new booking', () => {
  const oldBooking = { booking_id: 'old' };
  const newBooking = { booking_id: 'new' };
  const staleResult = lookup('AAA111', [oldBooking]);
  assert.equal(bookingWithLookupMetadata(newBooking, 'AAA111', staleResult).checked_at, null);
});
