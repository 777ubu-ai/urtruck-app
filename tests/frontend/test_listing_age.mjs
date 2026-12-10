import test from 'node:test';
import assert from 'node:assert/strict';
import { listingAge, listingEventDate, missingPublicationLabel, publicationLabel } from '../../src/utils/listingAge.js';

test('publication age uses UTC timestamps and distinguishes unknown dates', () => {
 const now = Date.parse('2026-11-29T12:00:00Z');
 assert.equal(listingAge('2026-11-29 11:45:00', 'RU', now).text, 'Опубликовано: 15 мин назад');
 assert.equal(listingAge('2026-11-28T11:59:59Z', 'RU', now).fresh, false);
 assert.equal(listingAge('2026-11-28T12:00:01Z', 'RU', now).fresh, true);
 assert.equal(listingEventDate('2026-11-29', 'RU'), '29 ноября');
 assert.equal(listingEventDate('29.11.2026', 'RU'), '29 ноября');
 assert.equal(listingAge(null, 'RU', now).text, 'Дата публикации не указана');
 assert.equal(listingAge('invalid', 'RU', now).text, 'Дата публикации не указана');
 for (const lang of ['RU','EN','KK','ZH','TR','UZ','KY','TG','BE']) {
   assert.ok(listingAge('2026-11-29T11:00:00Z', lang, now).text);
   assert.ok(listingAge(null, lang, now).text);
   assert.ok(publicationLabel(lang));
   assert.ok(missingPublicationLabel(lang));
 }
});
