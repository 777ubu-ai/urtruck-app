// Merge paged private context by deal ID so an overlapping page never creates
// a duplicate card or changes which shipment the user has selected.
export function mergeBorderDeals(current, incoming) {
  const merged = new Map();
  for (const deal of [...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (deal?.deal_id == null) continue;
    merged.set(String(deal.deal_id), deal);
  }
  return [...merged.values()];
}
