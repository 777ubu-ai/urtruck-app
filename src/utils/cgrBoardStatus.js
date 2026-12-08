// Коды фильтра — значения CGR. Неизвестные значения остаются нейтральными.
const LABELS = {
  WaitingPayment: { RU: 'Производится оплата', KK: 'Төлем жасалуда', EN: 'Payment in progress', ZH: '正在付款' },
  NotPaid: { RU: 'Оплата не произведена', KK: 'Төлем жасалмады', EN: 'Payment not made', ZH: '尚未付款' },
  Validating: { RU: 'Производится проверка', KK: 'Тексерілуде', EN: 'Checking', ZH: '正在审核' },
  ReviewFailed: { RU: 'Проверка провалена', KK: 'Тексеруден өтпеді', EN: 'Check failed', ZH: '审核未通过' },
  Pending: { RU: 'В очереди', KK: 'Кезекте', EN: 'In queue', ZH: '排队中' },
  Cancelled: { RU: 'Пропуск отозван', KK: 'Рұқсат кері қайтарылды', EN: 'Pass revoked', ZH: '通行证已撤销' },
  Called: { RU: 'Вызван на пункт пропуска', KK: 'Өткізу пунктіне шақырылды', EN: 'Called to checkpoint', ZH: '已呼叫前往口岸' },
  LetIned: { RU: 'Въехал на пункт пропуска', KK: 'Өткізу пунктіне кірді', EN: 'Entered checkpoint', ZH: '已进入口岸' },
  Annuled: { RU: 'Пропуск аннулирован', KK: 'Рұқсат жойылды', EN: 'Pass annulled', ZH: '通行证已作废' },
  AllowedToCross: { RU: 'Пересёк пункт пропуска', KK: 'Өткізу пунктінен өтті', EN: 'Crossed checkpoint', ZH: '已通过口岸' },
  Overdue: { RU: 'Пропуск просрочен', KK: 'Рұқсат мерзімі өтті', EN: 'Pass expired', ZH: '通行证已过期' },
  WaitCancelled: { RU: 'Отозван из листа ожидания', KK: 'Күту тізімінен алынды', EN: 'Removed from the waiting list', ZH: '已从候补名单撤回' },
  WaitExpired: { RU: 'Снят с листа ожидания по сроку', KK: 'Мерзімі аяқталып, күту тізімінен алынды', EN: 'Removed from the waiting list after expiry', ZH: '因超时已从候补名单移除' },
};
const UNKNOWN = { RU: 'Неизвестный статус', KK: 'Белгісіз мәртебе', EN: 'Unknown status', ZH: '未知状态' };

export function boardStatusCode(row, options = []) {
  if (typeof row?.status_code === 'string' && row.status_code) return row.status_code;
  const matching = options.filter((option) => option?.label && option.label === row?.status);
  return matching.length === 1 ? matching[0].code : null;
}

export function boardStatusLabel(code, lang) {
  const entry = LABELS[code] || UNKNOWN;
  return entry[lang] || entry.RU;
}
