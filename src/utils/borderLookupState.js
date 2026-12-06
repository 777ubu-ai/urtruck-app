// A failed refresh must never erase the last successful lookup, even after
// multiple failures. checkedAt records success, not the failed attempt.
export function failedBorderLookup(previous, plate) {
  const samePlate = previous?.plate === plate;
  return {
    ...(samePlate ? previous : { plate }),
    error: true,
    retryAvailable: true,
  };
}

// Metadata belongs to the lookup that actually returned the selected booking.
export function bookingWithLookupMetadata(booking, plate, source) {
  const normalize = (value) => String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '');
  const sourceMatches = normalize(source?.plate) === normalize(plate) && Boolean(normalize(plate));
  const containsBooking = source === booking || (Array.isArray(source?.bookings) && source.bookings.includes(booking));
  const verifiedSource = sourceMatches && containsBooking ? source : null;
  return {
    ...booking,
    checked_at: booking?.checked_at ?? verifiedSource?.checked_at ?? null,
    checked_range: booking?.checked_range ?? verifiedSource?.checked_range ?? null,
    freshness: booking?.freshness ?? verifiedSource?.freshness ?? null,
    plate,
  };
}
