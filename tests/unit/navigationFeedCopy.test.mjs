import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTERNAL_FEED_NAV_COPY } from '../../src/utils/navigationFeedCopy.js';

test('все поддерживаемые языки имеют подписи поиска и раздельных счётчиков', () => {
  for (const lang of ['RU', 'KK', 'ZH', 'EN', 'TR', 'UZ', 'KY', 'TG', 'BE']) {
    const copy = EXTERNAL_FEED_NAV_COPY[lang];
    for (const key of ['cargo', 'vehicles', 'carriers', 'unavailable', 'placeholder', 'submit', 'clear']) {
      assert.equal(typeof copy?.[key], 'string', lang + ': ' + key);
      assert.ok(copy[key].trim(), lang + ': ' + key);
    }
    assert.notEqual(copy.cargo, copy.vehicles);
    assert.notEqual(copy.vehicles, copy.carriers);
    if (lang !== 'RU') assert.notEqual(copy.placeholder, EXTERNAL_FEED_NAV_COPY.RU.placeholder);
  }
});
