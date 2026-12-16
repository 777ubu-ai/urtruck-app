import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { borderDataAvailableText, borderTimeText, formatBorderTimestamp } from '../../src/utils/borderSourceTime.js';
import { LANGUAGES, localeForLanguage } from '../../src/utils/languages.js';

test('время источника не подменяется временем получения ответа', () => {
  assert.equal(borderTimeText(null), 'Время источника неизвестно');
  assert.equal(borderTimeText('2026-12-17T10:00:00Z', 'RU', 'fetched'), 'Получено сервером: 2026-12-17 10:00 (UTC)');
  assert.equal(borderTimeText('2026-12-17T10:00:00Z', 'RU', 'response'), 'Ответ сформирован: 2026-12-17 10:00 (UTC)');
  const screen = readFileSync(new URL('../../src/screens/QueueScreenLazyV2.js', import.meta.url), 'utf8');
  assert.match(screen, /borderTimeText\(live\.source_updated_at, lang\)/);
  assert.match(screen, /borderTimeText\(live\.fetched_at, lang, 'fetched'\)/);
  assert.match(screen, /borderTimeText\(boardData\.updated_at, lang, 'response'\)/);
  assert.doesNotMatch(screen, /source_updated_at\s*\|\|\s*live\.fetched_at/);
});

test('дата и часовой пояс сохраняются без догадок о локальном времени', () => {
  assert.equal(formatBorderTimestamp('2026-12-17T10:00:00+05:00'), '2026-12-17 10:00 (UTC+05:00)');
  assert.equal(formatBorderTimestamp('2026-12-17T10:00:00-0330'), '2026-12-17 10:00 (UTC-03:30)');
  assert.equal(formatBorderTimestamp('2026-12-17 10:00:00'), '2026-12-17 10:00 (часовой пояс не указан)');
  for (const value of [null, '', 'bad', '2026-02-30T10:00:00Z', '2026-12-17T25:00:00Z', '2026-12-17T10:00:00+05:70']) {
    assert.equal(formatBorderTimestamp(value), null, String(value));
  }
});

test('все девять языков различают время источника, получения и формирования ответа', () => {
  for (const lang of ['RU', 'KK', 'EN', 'ZH', 'TR', 'UZ', 'KY', 'TG', 'BE']) {
    const time = '2026-12-17T10:00:00';
    const source = borderTimeText(time, lang);
    const fetched = borderTimeText(time, lang, 'fetched');
    const response = borderTimeText(time, lang, 'response');
    const unknown = borderTimeText(null, lang);
    assert.equal(new Set([source, fetched, response, unknown]).size, 4, lang);
    assert.ok(source.includes(formatBorderTimestamp(time, lang)), lang);
    assert.ok(borderDataAvailableText(lang), lang);
    assert.equal(borderTimeText(null, lang, 'fetched'), null);
  }
});

test('вкладка табло и даты используют выбранную локаль', () => {
  const screen = readFileSync(new URL('../../src/screens/QueueScreenLazyV2.js', import.meta.url), 'utf8');
  const labels = screen.match(/const BOARD_TAB_LABELS = \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(labels);
  assert.match(screen, /BOARD_TAB_LABELS\[lang\]/);
  assert.match(screen, /function localeFor\(lang\) \{ return localeForLanguage\(lang\); \}/);
  for (const { code, locale } of LANGUAGES) {
    assert.match(labels, new RegExp(`\\b${code}: '.+?'`));
    assert.equal(localeForLanguage(code), locale);
  }
});
