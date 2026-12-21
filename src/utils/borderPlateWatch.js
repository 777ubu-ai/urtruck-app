export function normalizedWatchPlate(value) {
  return String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function hasWatchableBooking(value) {
  return Boolean(String(value?.checkpoint || '').trim() && String(value?.queue_datetime || '').trim());
}

export function isBookingWatchActive(rows, booking) {
  if (!hasWatchableBooking(booking)) return false;
  return (Array.isArray(rows) ? rows : []).some((row) => row?.checkpoint === booking.checkpoint && row?.queue_datetime === booking.queue_datetime);
}

// Reminder-only rows must not be presented as enabled status notifications.
export function notificationWatches(rows) {
  const plates = [];
  const byPlate = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.notify_status === 0 || row?.notify_status === false) continue;
    const plate = normalizedWatchPlate(row?.plate);
    if (!plate) continue;
    if (!byPlate[plate]) { byPlate[plate] = []; plates.push(plate); }
    byPlate[plate].push({ checkpoint: row.checkpoint || null, queue_datetime: row.queue_datetime || null });
  }
  return { plates, byPlate };
}

// A separate endpoint prevents old backends from interpreting a plate-only
// delete as a request to remove every booking subscription for that number.
export function plateWatchRequest(base, token, value, remove) {
  const plate = normalizedWatchPlate(value);
  if (!token || plate.length < 3) throw new Error('invalid_plate_watch');
  const url = `${base}/watch/plate-only${remove ? `?plate=${encodeURIComponent(plate)}` : ''}`;
  return {
    url,
    options: remove
      ? { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ plate }) },
  };
}
