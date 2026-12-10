import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const profile = readFileSync('src/screens/ProfileScreen.js', 'utf8');
const notifScreen = readFileSync('src/screens/NotificationsScreen.js', 'utf8');

test('Profile gives access to notification history and categories without adding an unread badge', () => {
  assert.match(profile, /screen: 'Notifications', testID: 'profile-notifications'/);
  assert.match(profile, /screen: 'PushFilter', testID: 'profile-notification-settings'/);
  assert.doesNotMatch(profile, /useUnreadNotifications/, 'Profile must not subscribe to deal unread counter');
  assert.doesNotMatch(profile, /profile-notifications-badge/);
  assert.doesNotMatch(profile, /profile-push-filter/);
  assert.doesNotMatch(profile, /navigation\.navigate\(['"]PushFilter/);
});

test('root screens avoid adding another notification entry point', () => {
  for (const file of [
    'src/screens/FeedScreen.js',
    'src/screens/CargoFeedScreen.js',
    'src/screens/MyTripsScreen.js',
    'src/screens/DealsScreen.js',
  ]) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /RootHeader/);
    assert.doesNotMatch(source, /deals-notification-inbox/, file);
    assert.doesNotMatch(source, /navigation\.navigate\('Notifications', \{ role \}\)/, file);
  }
});

test('NotificationsScreen still clears unread state correctly when reached by supported routing', () => {
  assert.match(notifScreen, /import \{ notifyNotifRead \} from '..\/utils\/unreadEvents'/);
  assert.match(notifScreen, /import \{ refreshAppIconBadge \} from '..\/utils\/appBadge'/);

  const markAll = notifScreen.slice(notifScreen.indexOf('const markAllRead'), notifScreen.indexOf('const markAllRead') + 600);
  assert.match(markAll, /notifyNotifRead\(\)/);
  assert.match(markAll, /refreshAppIconBadge\(\)/);

  const handlePress = notifScreen.slice(notifScreen.indexOf('const handlePress'), notifScreen.indexOf('const handlePress') + 700);
  assert.match(handlePress, /notifyNotifRead\(\)/);
  assert.match(handlePress, /refreshAppIconBadge\(\)/);
});

test('NotificationsScreen retains durable lifecycle entries for supported deep links', () => {
  assert.match(notifScreen, /setItems\(\[\.\.\.all\]\.sort/);
  assert.doesNotMatch(notifScreen, /isDealLifecycleNotification/);
});

test('NotificationsScreen route remains registered for push/deep-link compatibility', () => {
  const nav = readFileSync('src/navigation/AppNavigator.js', 'utf8');
  assert.match(nav, /name="Notifications"/);
  assert.match(nav, /component=\{NotificationsScreen\}/);
  assert.match(nav, /<Stack\.Screen name="Notifications" component=\{NotificationsScreen\} \/>/);
});
