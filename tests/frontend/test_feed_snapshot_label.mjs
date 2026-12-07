import assert from 'node:assert/strict';
import test from 'node:test';
import { feedSnapshotLabel } from '../../src/utils/feedSnapshotLabel.js';

test('время снимка указывается в часовом поясе Алматы для каждого языка', () => {
  for (const lang of ['RU', 'KK', 'ZH', 'EN']) {
    const label = feedSnapshotLabel('2026-12-06T18:48:00+00:00', lang);
    assert.match(label, /23:48/);
    assert.match(label, /2026/);
    assert.ok(label.includes(lang === 'ZH' ? '阿拉木图' : lang === 'EN' ? 'Almaty' : 'Алматы'));
  }
});

test('нет даты или часового пояса — время не придумывается', () => {
  assert.equal(feedSnapshotLabel(null, 'RU'), '');
  assert.equal(feedSnapshotLabel('2026-12-06T18:48:00', 'RU'), '');
  assert.equal(feedSnapshotLabel('not-a-date', 'RU'), '');
});

test('при недоступном часовом поясе используется явно обозначенный UTC', () => {
  const original = Intl.DateTimeFormat;
  try {
    Intl.DateTimeFormat = () => { throw new Error('timezone unavailable'); };
    assert.equal(feedSnapshotLabel('2026-12-06T18:48:00Z', 'RU'), 'Тестовая копия объявлений: 2026-12-06 18:48 (UTC)');
  } finally { Intl.DateTimeFormat = original; }
});
