import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { externalFreightPublicationDate, isValidListingTimestamp } from '../../src/utils/listingAge.js';

const now = Date.parse('2026-12-19T00:00:00Z');

test('valid source publication date keeps its established card label and takes precedence over ingestion', () => {
  const value = externalFreightPublicationDate({
    source_published_at: '2026-12-18T12:00:00Z',
    ingested_at: '2026-12-19T00:00:00Z',
  }, 'RU', now);

  assert.equal(value.source, 'source_published_at');
  assert.equal(value.value, '2026-12-18T12:00:00Z');
  assert.match(value.age.text, /^Размещено:/);
});

test('missing or invalid source date falls back to valid UrTruck ingestion time', () => {
  for (const source_published_at of [undefined, null, '', 'not-a-date', '2026-12-20T00:00:00Z']) {
    const value = externalFreightPublicationDate({
      source_published_at,
      ingested_at: '2026-12-18T12:00:00Z',
      loading_date: '2026-12-01',
    }, 'RU', now);
    assert.equal(value.source, 'ingested_at');
    assert.equal(value.value, '2026-12-18T12:00:00Z');
    assert.match(value.age.text, /^Добавлено в UrTruck:/);
  }
});

test('both unavailable publication timestamps stay unknown and never use loading date', () => {
  const value = externalFreightPublicationDate({
    source_published_at: 'invalid',
    ingested_at: 'invalid',
    loading_date: '2026-12-18',
    ready_text: '2026-12-18',
  }, 'RU', now);
  assert.equal(value.source, null);
  assert.equal(value.value, null);
  assert.equal(value.age.text, 'Размещено: Дата неизвестна');
});

test('UrTruck-ingestion date label is translated for all nine supported languages', () => {
  const labels = {
    RU: 'Добавлено в UrTruck', EN: 'Added to UrTruck', KK: 'UrTruck-қа қосылды',
    ZH: '已添加到 UrTruck', TR: "UrTruck'a eklendi", UZ: 'UrTruck’ga qo‘shildi',
    KY: 'UrTruckка кошулду', TG: 'Ба UrTruck илова шуд', BE: 'Дададзена ў UrTruck',
  };
  for (const [lang, label] of Object.entries(labels)) {
    const value = externalFreightPublicationDate({ ingested_at: '2026-12-18T12:00:00Z' }, lang, now);
    assert.equal(value.addedLabel, label, lang);
    assert.ok(value.age.text.startsWith(`${label}:`), lang);
  }
});

test('listing timestamp validation follows the same unknown/future rules as displayed ages', () => {
  assert.equal(isValidListingTimestamp('2026-12-18 12:00:00', now), true);
  assert.equal(isValidListingTimestamp('invalid', now), false);
  assert.equal(isValidListingTimestamp('2026-12-20T00:00:00Z', now), false);
});

test('external feed renders selected date in its card age and expanded details', () => {
  const screen = readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8');
  assert.match(screen, /externalFreightPublicationDate\(item, lang, now\)/);
  assert.match(screen, /testID=\{`external-feed-short-date-\$\{item\.id\}`\}>\{age\.text\}/);
  assert.match(screen, /testID=\{`external-feed-full-date-\$\{item\.id\}`\}>\{fullPublicationDate\}/);
  assert.match(screen, /publicationDate\.source === 'ingested_at' \? publicationDate\.addedLabel : l\.published/);
});
