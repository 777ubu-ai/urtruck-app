import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXTERNAL_FEED_NAV_COPY } from '../../src/utils/navigationFeedCopy.js';
import { localizeUiText, withAdditionalLanguageTree } from '../../src/utils/additionalLocales.js';

const phrases = [
  'Нет интернета. Проверьте подключение.',
  'Сервис машин временно недоступен.',
  'Сервис грузов временно недоступен.',
  'Счётчик ленты временно недоступен.',
  'Перевозчики и компании',
];

test('ошибки ленты и счётчики переведены на все дополнительные языки', () => {
  const screens = ['FeedScreen', 'CargoFeedScreen', 'ExternalFreightFeedScreen']
    .map(name => readFileSync(new URL('../../src/screens/' + name + '.js', import.meta.url), 'utf8')).join('\n')
    + readFileSync(new URL('../../src/utils/navigationFeedCopy.js', import.meta.url), 'utf8');
  for (const phrase of phrases) {
    assert.ok(screens.includes(phrase), phrase);
    const copy = withAdditionalLanguageTree({ RU: { label: phrase }, EN: { label: phrase } });
    for (const lang of ['TR', 'UZ', 'KY', 'TG', 'BE']) {
      const translated = localizeUiText(phrase, lang);
      assert.ok(translated && translated !== phrase, `${lang}: ${phrase}`);
      assert.equal(copy[lang].label, translated);
    }
  }
});

test('внешние грузы, машины и перевозчики имеют отдельные переводы', () => {
  for (const lang of ['RU', 'KK', 'ZH', 'EN', 'TR', 'UZ', 'KY', 'TG', 'BE']) {
    const labels = EXTERNAL_FEED_NAV_COPY[lang];
    assert.ok(labels.cargo && labels.vehicles && labels.carriers, lang);
    assert.notEqual(labels.cargo, labels.vehicles, lang);
  }
});
