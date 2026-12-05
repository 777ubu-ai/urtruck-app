import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const queue = readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');
const chat = readFileSync('src/screens/ChatScreenV2.js', 'utf8');
const workspace = readFileSync('src/screens/DealWorkspaceScreenV2.js', 'utf8');

test('shipper border context renders the complete deal response and labels the section accurately', () => {
  assert.match(queue, /privateContext\.deals\.map\(\(item\) =>/);
  assert.doesNotMatch(queue, /privateContext\.deals\.slice\(0,\s*4\)/);
  assert.match(queue, /myBorderDeals: 'Мои перевозки'/);
  assert.match(queue, /myBorderDeals: 'My shipments'/);
});

test('shipper can open the selected deal without a vehicle plate or CGR result', () => {
  assert.match(queue, /!isDriver && selectedDeal[\s\S]{0,900}testID="border-open-selected-deal"[\s\S]{0,500}testID="border-selected-deal-history"[\s\S]{0,500}testID="border-message-selected-driver"/);
});

test('explicit deal and room deeplinks skip room-list resolution', () => {
  assert.match(chat, /if \(params\.dealId && roomId\) return undefined;/);
  assert.match(chat, /setResolvedDealId\(params\.dealId\);/);
  assert.match(workspace, /if \(dealId\) \{[\s\S]{0,200}setDealLoading\(false\);/);
  assert.match(workspace, /if \(server\.chat_room_id && !roomId\) setRoomId\(server\.chat_room_id\)/);
});

test('status-history action opens the selected deal timeline', () => {
  assert.match(workspace, /params\.action === 'status-history' && isFocused && dealId\) openStatusModal\(\)/);
  assert.match(workspace, /<DealStatusTimeline events=\{timeline\} fallbackStatus=\{statusLabel\}/);
  assert.match(workspace, /testID="deal-status-history-retry"/);
  assert.match(workspace, /onPress=\{refreshTimeline\}/);
});

test('deal fetch errors leave retry and back actions available', () => {
  assert.match(workspace, /testID="deal-chat-load-error"/);
  assert.match(workspace, /testID="deal-chat-deal-retry"/);
  assert.match(workspace, /navigation\.navigate\('Deals', \{ role: params\.role \}\)/);
});

test('CGR fetches have a bounded abort and calendar distinguishes loading and failure', () => {
  assert.match(queue, /setTimeout\(\(\) => timeoutController\.abort\(\), 12000\)/);
  assert.match(queue, /signal: controller\.signal/);
  assert.match(queue, /liveLoading \? <View style=\{s\.calendarLoading\}/);
  assert.match(queue, /liveError \? <View style=\{s\.calendarLoading\}/);
});

test('plate lookup times are rendered in the Kazakhstan timezone with the checked range', () => {
  assert.match(queue, /timeZone: 'Asia\/Almaty'/);
  assert.match(queue, /formatLookupRange\(manualLookup\.checked_range, lang\)/);
  assert.match(queue, /formatLookupCheckedAt\(manualLookup\.checked_at, lang\)/);
});
