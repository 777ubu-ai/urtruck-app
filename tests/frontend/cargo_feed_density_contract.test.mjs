import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const cargoFeed = fs.readFileSync('src/screens/CargoFeedScreen.js', 'utf8');
const card = fs.readFileSync('src/components/ui/v1/MarketplaceCard.js', 'utf8');
const bottomNav = fs.readFileSync('src/components/ui/v1/BottomNav.js', 'utf8');

test('cargo feed keeps the first screen dense enough for narrow mobile browsers', () => {
  assert.match(cargoFeed, /routeSelector:\s*\{[\s\S]*minHeight:\s*68/);
  assert.match(cargoFeed, /filtersScroll:\s*\{ flexGrow:\s*0,\s*minHeight:\s*50,\s*maxHeight:\s*50 \}/);
  assert.match(cargoFeed, /filterPill:\s*\{[\s\S]*height:\s*40/);
  // Full-screen density: the card alone is 84dp; header, route controls,
  // filters and bottom navigation are explicitly preserved outside it.
  assert.match(card, /card:\s*\{\s*paddingHorizontal:\s*12,\s*paddingVertical:\s*7,\s*minHeight:\s*84/);
  const bookmark = fs.readFileSync('src/components/ui/v1/BookmarkButton.js', 'utf8');
  assert.match(bookmark, /width:\s*34,\s*height:\s*34/);
  const routeLine = fs.readFileSync('src/components/ui/v1/RouteLine.js', 'utf8');
  assert.match(routeLine, /CountryFlag code=\{fromFlag\} width=\{22\}/);
  assert.match(routeLine, /fontSize:\s*15,\s*lineHeight:\s*19/);
  assert.doesNotMatch(card, /shadowOpacity/);
  // Price canon comes from v1Typography.price (17/22/800 tabular-nums).
  const designV1 = fs.readFileSync('src/theme/designV1.js', 'utf8');
  assert.match(designV1, /price:\s*\{\s*fontSize:\s*17,\s*lineHeight:\s*22,\s*fontWeight:\s*'800'/);
});

test('bottom navigation is compact but still keeps the four approved pages', () => {
  assert.match(bottomNav, /const PILL_H = 34/);
  assert.match(bottomNav, /const LABEL_H = 13/);
  assert.match(bottomNav, /const bottomPad = Math\.max\(insets\.bottom, 6\)/);
  // Подпись сохраняет базовый кегль и переносится при крупном шрифте.
  assert.match(bottomNav, /fontSize:\s*11/);
  assert.match(bottomNav, /Queue:\s*\{[\s\S]*?driver: \{ active: 'map-marker-radius', inactive: 'map-marker-radius-outline' \}[\s\S]*?client: \{ active: 'map-marker-radius', inactive: 'map-marker-radius-outline' \}/);
  assert.doesNotMatch(bottomNav, /Profile:\s*\{/);
});

test('четыре публичные ленты показывают общий серверный счётчик, а не размер страницы', () => {
  const tripFeed = fs.readFileSync('src/screens/FeedScreen.js', 'utf8');
  const externalFeed = fs.readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8');
  assert.match(cargoFeed, /if \(offset === 0 && cursor == null\)/);
  assert.match(cargoFeed, /result\?\.matching_total \?\?/);
  assert.match(cargoFeed, /result\?\.has_more === false \? result\?\.total : null/);
  assert.match(cargoFeed, /testID="cargo-feed-count"/);
  assert.match(tripFeed, /if \(offset === 0 && cursor == null\)/);
  assert.match(tripFeed, /result\?\.matching_total \?\?/);
  assert.match(tripFeed, /result\?\.has_more === false \? result\?\.total : null/);
  assert.match(tripFeed, /testID="trip-feed-count"/);
  assert.match(externalFeed, /setTotalCount\(Number\.isSafeInteger\(result\.total\)/);
  assert.match(externalFeed, /testID="external-feed-count"/);
  assert.doesNotMatch(cargoFeed, /setTotalCount\(items\.length\)/);
  assert.doesNotMatch(tripFeed, /setTotalCount\(items\.length\)/);
});
