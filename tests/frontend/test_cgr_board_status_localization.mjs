import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync('src/utils/cgrBoardStatus.js', 'utf8');
const { boardStatusCode, boardStatusLabel } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const options = [{ code: 'Pending', label: 'В очереди' }, { code: 'AllowedToCross', label: 'Пересёк пункт пропуска' }];

test('старый и новый API определяют одинаковый стабильный код', () => {
  assert.equal(boardStatusCode({ status: 'В очереди' }, options), 'Pending');
  assert.equal(boardStatusCode({ status_code: 'Pending', status: 'изменённая подпись' }, options), 'Pending');
  assert.equal(boardStatusCode({ status: 'В очереди' }, [...options, { code: 'Other', label: 'В очереди' }]), null);
  assert.equal(boardStatusCode({ status: 'неизвестное значение' }, options), null);
});

test('известный и неизвестный статус отображаются для четырёх языков', () => {
  const expected = { RU: 'В очереди', KK: 'Кезекте', EN: 'In queue', ZH: '排队中' };
  const unknown = { RU: 'Неизвестный статус', KK: 'Белгісіз мәртебе', EN: 'Unknown status', ZH: '未知状态' };
  for (const lang of Object.keys(expected)) {
    assert.equal(boardStatusLabel('Pending', lang), expected[lang]);
    assert.equal(boardStatusLabel('new-unrecognized-code', lang), unknown[lang]);
  }
  assert.equal(boardStatusLabel('AllowedToCross', 'EN'), 'Crossed checkpoint');
});
