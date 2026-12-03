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
