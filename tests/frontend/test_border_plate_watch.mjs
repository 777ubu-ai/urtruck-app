import test from 'node:test';
import assert from 'node:assert/strict';
import { hasWatchableBooking, isBookingWatchActive, notificationWatches, plateWatchRequest } from '../../src/utils/borderPlateWatch.js';

test('plate-only requests never use the broad deletion route', () => {
  const add = plateWatchRequest('https://test.example/borders', 'test-token', ' 123-ab 01 ', false);
  assert.equal(add.url, 'https://test.example/borders/watch/plate-only');
  assert.deepEqual(JSON.parse(add.options.body), { plate: '123AB01' });
  const remove = plateWatchRequest('https://test.example/borders', 'test-token', ' 123-ab 01 ', true);
  assert.equal(remove.url, 'https://test.example/borders/watch/plate-only?plate=123AB01');
  assert.equal(remove.options.method, 'DELETE');
  assert.throws(() => plateWatchRequest('https://test.example/borders', '', '123AB01', false));
  assert.throws(() => plateWatchRequest('https://test.example/borders', 'test-token', '1', true));
});

test('reminder-only rows do not masquerade as enabled status notifications', () => {
  const result = notificationWatches([
    { plate: '123AB01', checkpoint: 'A', queue_datetime: 'time-a', notify_status: 0 },
    { plate: '123AB01', checkpoint: null, queue_datetime: null, notify_status: 1 },
    { plate: '456CD02', checkpoint: 'B', queue_datetime: 'time-b', notify_status: 1 },
  ]);
  assert.deepEqual(result.plates, ['123AB01', '456CD02']);
  assert.deepEqual(result.byPlate['123AB01'], [{ checkpoint: null, queue_datetime: null }]);
  assert.deepEqual(result.byPlate['456CD02'], [{ checkpoint: 'B', queue_datetime: 'time-b' }]);
});

test('a booking requires both checkpoint and time before it can be tracked', () => {
  assert.equal(hasWatchableBooking({ checkpoint: 'A', queue_datetime: '10:00' }), true);
  assert.equal(hasWatchableBooking({ checkpoint: 'A', queue_datetime: '' }), false);
  assert.equal(hasWatchableBooking(null), false);
});

test('a plate-only watch is not presented as a specific booking watch', () => {
  const rows = [{ checkpoint: null, queue_datetime: null }];
  const booking = { checkpoint: 'A', queue_datetime: '10:00' };
  assert.equal(isBookingWatchActive(rows, booking), false);
  assert.equal(isBookingWatchActive([...rows, booking], booking), true);
});
