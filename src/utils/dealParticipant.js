export function getDealParticipant(deal, accountId) {
  if (!accountId || !deal?.driver_id || !deal?.shipper_id) return null;
  const driverId = String(deal.driver_id);
  const shipperId = String(deal.shipper_id);
  if (driverId === shipperId) return null;
  if (String(accountId) === driverId) return { role: 'driver', peerId: deal.shipper_id };
  if (String(accountId) === shipperId) return { role: 'client', peerId: deal.driver_id };
  return null;
}
