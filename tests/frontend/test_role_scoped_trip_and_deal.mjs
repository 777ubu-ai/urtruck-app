import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { canPublishDriverTrip } from '../../src/utils/driverTripPublication.js';
import { getDealParticipant } from '../../src/utils/dealParticipant.js';

test('готовый второй профиль водителя может открыть форму без водительской PRO-проверки', () => {
  const profile = {
    role: 'client', original_role: 'client', active_role: 'driver', status: 'pending',
    work_profiles_enabled: true, verification_level: 1, profiles: { driver: { ready: true } },
  };
  assert.equal(canPublishDriverTrip(profile), true);
  assert.equal(canPublishDriverTrip({ ...profile, status: 'rejected' }), false);
  assert.equal(canPublishDriverTrip({ ...profile, work_profiles_enabled: false }), false);
  assert.equal(canPublishDriverTrip({ ...profile, active_role: 'client' }), false);
  assert.equal(canPublishDriverTrip({ ...profile, profiles: { driver: { ready: false } } }), false);
  assert.equal(canPublishDriverTrip({ ...profile, verification_level: 0 }), false);
  assert.equal(canPublishDriverTrip({ role: 'driver', status: 'pending' }), false);
  assert.equal(canPublishDriverTrip({ role: 'driver', basic_onboarding_completed: true }), true);
});

test('сторона и контрагент сделки определяются по участникам', () => {
  const deal = { shipper_id: 'shipper', driver_id: 'driver' };
  assert.deepEqual(getDealParticipant(deal, 'shipper'), { role: 'client', peerId: 'driver' });
  assert.deepEqual(getDealParticipant(deal, 'driver'), { role: 'driver', peerId: 'shipper' });
  assert.equal(getDealParticipant(deal, 'visitor'), null);
  assert.equal(getDealParticipant({ shipper_id: 'shipper' }, 'shipper'), null);
});

test('экран сделки рассчитывает действия после подтверждения участника', () => {
  const screen = readFileSync('src/screens/DealWorkspaceScreenV2.js', 'utf8');
  const route = readFileSync('src/components/deal/DealWorkspaceRoute.js', 'utf8');
  assert.match(screen, /reportParticipantRole\?\.\(getDealParticipant\(server, accountId\)/);
  assert.match(screen, /participant \? getAvailableDealActions\(\{/);
  assert.match(screen, /const recipientId = participant\?\.peerId/);
  assert.match(route, /<DealLocationPermissionGate role=\{confirmed\?\.scope === scope/);
});
