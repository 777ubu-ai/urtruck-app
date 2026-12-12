import test from 'node:test';
import assert from 'node:assert/strict';
import { listingAge, listingDisplayAge, listingPublicationStamp, listingEventDate, missingPublicationLabel, publicationLabel } from '../../src/utils/listingAge.js';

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

test('creation is labelled separately when the original publication date is absent', () => {
 const now = Date.parse('2026-12-10T12:00:00Z');
 assert.equal(listingDisplayAge(null, '2026-12-10 11:45:00', 'RU', now).text, 'Создано: 15 мин назад');
 assert.equal(listingDisplayAge('2026-12-10T11:00:00Z', '2026-12-01T00:00:00Z', 'RU', now).text, 'Опубликовано: 1 час назад');
 assert.equal(listingDisplayAge(null, null, 'RU', now).text, 'Дата публикации не указана');
});

test('calendar publication stamp prefers original publication and labels creation fallback', () => {
 const original = '2026-12-10T11:00:00Z';
 const created = '2026-12-01 10:00:00';
 const format = new Intl.DateTimeFormat('ru', {
   year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
 });
 assert.equal(listingPublicationStamp(original, created), 'Опубликовано: ' + format.format(new Date(original)));
 assert.equal(listingPublicationStamp(null, created), 'Создано: ' + format.format(new Date('2026-12-01T10:00:00Z')));
 assert.equal(listingPublicationStamp(null, null), '');
});
