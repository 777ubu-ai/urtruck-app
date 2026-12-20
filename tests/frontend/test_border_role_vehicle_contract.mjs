import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sessionRole } from '../../src/utils/publicationSession.js';

const border = fs.readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');
const bid = fs.readFileSync('src/components/BidModal.js', 'utf8');
const truckParams = fs.readFileSync('src/screens/registration/TruckParamsScreen.js', 'utf8');
const legacyCgr = fs.readFileSync('src/screens/CargoRuqsatInfoScreen.js', 'utf8');
const bordersPy = fs.readFileSync('backend/api/borders.py', 'utf8');

test('Border uses compact top chrome without duplicate page title/logo space', () => {
  assert.match(border, /<RootHeader compact/);
  assert.doesNotMatch(border, /\{L\.title\}<\/Text>/);
  assert.doesNotMatch(border, /\{L\.subtitle\}<\/Text>/);
});

test('Border loads canonical private vehicle/deal context with auth', () => {
  assert.match(border, /fetch\(`\$\{BASE\}\/context`/);
  assert.match(border, /Authorization: `Bearer \$\{token\}`/);
  assert.match(border, /selectedDeal\?\.plate \|\| selectedVehicle\?\.license_plate/);
  assert.match(border, /testID="border-driver-vehicle-card"/);
  assert.match(border, /testID="border-shipper-deals-card"/);
});

test('Border shows CGR online only after a successful live response', () => {
  assert.match(border, /const \[liveStatus, setLiveStatus\] = useState\('unchecked'\)/);
  assert.match(border, /const cgrLiveAvailable = liveStatus === 'ready' && !!live && !liveError/);
  assert.match(border, /liveStatus === 'checking' \? R\.cgrChecking/);
  assert.match(border, /liveStatus === 'unchecked' \? R\.cgrUnchecked/);
  assert.match(border, /setLiveStatus\('ready'\)/);
  assert.match(border, /setLiveStatus\('unavailable'\)/);
  assert.match(border, /!cgrLiveAvailable && s\.unavailablePill/);
  assert.match(border, /cgrUnavailable: 'CGR 暂不可用'/);
});


test('vehicle cards render each registry booking with its own status subscription', () => {
  assert.match(border, /const currentBookings = Array\.isArray\(currentLookup\?\.bookings\)/);
  assert.match(border, /currentBookings\.map\(\(booking, bookingIndex\) =>/);
  assert.match(border, /toggleWatchForPlate\(itemPlate, booking\)/);
  assert.match(border, /border-vehicle-booking-\$\{itemPlate\}-\$\{bookingIndex\}/);
});

test('native notification denial is visible and links to phone settings', () => {
  assert.match(border, /push\.nativePermission\(\)/);
  assert.match(border, /push\.isNative\(\) && notificationPermission === 'denied'/);
  assert.match(border, /push\.openNativeNotificationSettings\(\)/);
  assert.match(border, /notificationsBlocked:/);
});

test('driver without a vehicle can add one or use the shared lookup', () => {
  assert.match(border, /testID="border-driver-empty-vehicle"/);
  assert.match(border, /testID="border-add-vehicle"/);
  assert.match(border, /storage\.remove\('ur_vehicle_setup_draft'\)/);
  assert.match(border, /navigate\('VehicleSetupCountry', \{ role: 'driver', origin: 'Border' \}\)/);
  assert.equal([...border.matchAll(/testID="border-plate-input"/g)].length, 1);
});

test('driver detail shows vehicles before GPS and retains deal actions', () => {
  assert.match(border, /testID="border-driver-vehicle-card"[\s\S]*testID="border-gps-card"[\s\S]*testID="border-driver-actions"/);
  assert.match(border, /isDriver && \(selectedVehicle \|\| selectedDeal\)/);
});

test('Border rejects an HTTP 200 from the legacy dynamic route unless it is the private context shape', () => {
  const validation = border.indexOf("const validContext = (data?.role === 'driver' || data?.role === 'client')");
  const canonical = border.indexOf('setCanonicalContext(true)');
  assert.ok(validation >= 0 && canonical > validation, 'context shape must be validated before enabling canonical mode');
  assert.match(border, /Array\.isArray\(data\?\.vehicles\)/);
  assert.match(border, /Array\.isArray\(data\?\.deals\)/);
  assert.match(border, /Array\.isArray\(data\?\.trips\)/);
  assert.match(border, /invalid_border_context_contract/);
  assert.match(bordersPy, /"context_version": 1/);
});

test('Border keeps rolling-deploy fallback when /borders/context is not deployed yet', () => {
  assert.match(border, /vehicleAPI\.list\(\)/);
  assert.match(border, /marketAPI\.myDashboard\(\{ force: true \}\)/);
  assert.doesNotMatch(border, /marketAPI\.getDeal\(/, 'Border background fallback must not mark deal notifications read');
  assert.match(border, /market\/driver-profile/);
});

test('CGR status notifications are opt-in and restored from the server', () => {
  assert.match(border, /fetch\(`\$\{BASE\}\/watch`/);
  assert.match(border, /setWatchPlates\(plates\)/);
  assert.match(border, /toggleWatchForPlate/);
  assert.match(border, /method: 'POST'[\s\S]{0,300}body: JSON\.stringify\(\{ plate: normalized, \.\.\.requested \}\)/);
  assert.match(border, /checkpoint: String\(booking\.checkpoint/);
  assert.match(border, /queue_datetime: String\(booking\.queue_datetime/);
  assert.doesNotMatch(border, /useEffect\(\(\) => \{[\s\S]{0,400}?fetch\(`\$\{BASE\}\/watch`[\s\S]{0,400}?method: 'POST'/, 'opening the screen must not silently enable notifications');
});

test('private border history and checkpoint pins are isolated by account and role', () => {
  assert.match(border, /const accountScope = session\?\.user\?\.id \? `\$\{String\(session\.user\.id\)\}:\$\{role\}` : null/);
  assert.match(border, /const scopedFavoritesKey = accountScope \? `\$\{FAVORITES_KEY\}:\$\{accountScope\}` : null/);
  assert.match(border, /const scopedRecentKey = accountScope \? `\$\{RECENT_LOOKUPS_KEY\}:\$\{accountScope\}` : null/);
  assert.match(border, /setPrivateContext\(\{ vehicles: \[\], deals: \[\], trips: \[\] \}\)/);
  assert.match(border, /requestScope !== accountScopeRef\.current/);
  assert.doesNotMatch(border, /storage\.get\(FAVORITES_KEY\)|storage\.get\(RECENT_LOOKUPS_KEY\)/);
});

test('driver and shipper share a privacy scoped CGR lookup', () => {
  assert.match(border, /\(isDriver \|\| showManualLookup\) \? <View[\s\S]*testID="border-plate-search"/);
  assert.match(border, /testID="border-shipper-manual-toggle"/);
  assert.match(border, /testID="border-manual-open-own-deal"/);
  assert.match(border, /testID="border-manual-watch"/);
  assert.match(border, /RECENT_LOOKUPS_KEY/);
  const panel = border.indexOf('testID="border-plate-search"');
  const generalSituation = border.indexOf('{R.borderSituation}');
  assert.ok(panel >= 0 && generalSituation > panel, 'manual plate panel must open before the general border section');
  assert.doesNotMatch(border, /manualLookup\?\.(?:location|gps|driver_name|chat_room_id)/);
});

test('Border calculates road GPS/ETA only from deal GPS and verified checkpoint coordinates', () => {
  assert.match(border, /testID="border-personal-cgr-status"/);
  assert.match(border, /testID="border-gps-card"/);
  assert.doesNotMatch(border, /testID="border-queue-timeline"/);
  assert.match(border, /routingAPI\.roadRoute/);
  assert.match(border, /\[\[originLat, originLng\], \[checkpointLat, checkpointLng\]\]/);
  assert.match(border, /roadRoute\?\.ok \? formatDistance/);
  assert.match(border, /roadRoute\?\.ok \? formatDuration/);
  assert.match(border, /R\.routeUnavailable/);
  assert.match(border, /return \(\) => controller\.abort\(\)/);
  assert.match(border, /function parseQueueWindowStart/);
  assert.match(border, /\\d\{1,2\}.*\\d\{1,2\}.*\\d\{4\}/, 'CGR DD.MM.YYYY booking windows need an explicit parser');
  assert.match(border, /new Date\(Number\(year\), Number\(month\) - 1, Number\(day\)/);
  assert.doesNotMatch(border, /62\s*км|54\s*мин|1\s*ч\s*35\s*мин/);
});

test('multi-vehicle cargo bid binds a concrete vehicle id', () => {
  assert.match(bid, /vehicleAPI\.list\(\)/);
  assert.match(bid, /testID="bid-vehicle-chooser"/);
  assert.match(bid, /vehicle_id: selectedVehicleId \|\| null/);
});

test('trailer plate is separated from tractor plate', () => {
  assert.match(truckParams, /trailer_plate: trailerPlate\.trim\(\)\.toUpperCase\(\)/);
  assert.doesNotMatch(truckParams, /vehicle_plate: trailerPlate/);
});

test('legacy CargoRuqsat route delegates to the canonical Border screen', () => {
  assert.match(legacyCgr, /QueueScreenLazyV2/);
  assert.doesNotMatch(legacyCgr, /fetchScoreboard/);
});


test('Border renders the authenticated role even if route is absent or stale', () => {
  assert.match(border, /const role = sessionRole\(session, route\?\.params\?\.role \|\| 'driver'\)/);
  assert.equal(sessionRole({ user: { role: 'client' } }, 'driver'), 'client');
  assert.equal(sessionRole({ user: { role: 'shipper' } }, null), 'client');
  assert.equal(sessionRole({ user: { role: 'driver' } }, 'client'), 'driver');
  assert.match(border, /data\.role !== role\) \{[\s\S]*?setContextToken\(null\);[\s\S]*?applyContext\(\{ vehicles: \[\], deals: \[\], trips: \[\] \}\);[\s\S]*?return;/);
});
