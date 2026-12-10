import test from 'node:test';
import assert from 'node:assert/strict';
import { boardStatusCode, boardStatusLabel } from '../../src/utils/cgrBoardStatus.js';

const options = [{ code: 'Pending', label: 'В очереди' }, { code: 'AllowedToCross', label: 'Пересёк пункт пропуска' }];

test('старый и новый API определяют одинаковый стабильный код', () => {
  assert.equal(boardStatusCode({ status: 'В очереди' }, options), 'Pending');
  assert.equal(boardStatusCode({ status_code: 'Pending', status: 'изменённая подпись' }, options), 'Pending');
  assert.equal(boardStatusCode({ status: 'В очереди' }, [...options, { code: 'Other', label: 'В очереди' }]), null);
  assert.equal(boardStatusCode({ status: 'неизвестное значение' }, options), null);
});

test('известный и неизвестный статус отображаются на девяти языках', () => {
  const expected = { RU: 'В очереди', KK: 'Кезекте', EN: 'In queue', ZH: '排队中' };
  const unknown = { RU: 'Неизвестный статус', KK: 'Белгісіз мәртебе', EN: 'Unknown status', ZH: '未知状态' };
  for (const lang of Object.keys(expected)) {
    assert.equal(boardStatusLabel('Pending', lang), expected[lang]);
    assert.equal(boardStatusLabel('new-unrecognized-code', lang), unknown[lang]);
  }
  assert.equal(boardStatusLabel('AllowedToCross', 'EN'), 'Crossed checkpoint');
  assert.equal(boardStatusLabel('Cancelled', 'RU'), 'Пропуск отозван');
  const revoked = { TR: 'İzin iptal edildi', UZ: 'Ruxsat bekor qilindi', KY: 'Уруксат жокко чыгарылды', TG: 'Иҷозат бекор карда шуд', BE: 'Дазвол адкліканы' };
  for (const [lang, label] of Object.entries(revoked)) {
    assert.equal(boardStatusLabel('Cancelled', lang), label);
    assert.notEqual(boardStatusLabel('new-unrecognized-code', lang), unknown.RU);
    assert.notEqual(boardStatusLabel('new-unrecognized-code', lang), unknown.EN);
  }
  for (const code of ['WaitCancelled', 'WaitExpired']) {
    const labels = Object.keys(expected).map(lang => boardStatusLabel(code, lang));
    assert.equal(new Set(labels).size, labels.length);
    assert.ok(labels.every(label => !Object.values(unknown).includes(label)));
  }
});
