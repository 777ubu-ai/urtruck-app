import { localizeUiText } from './additionalLocales.js';

// Коды фильтра — значения CGR. Неизвестные значения остаются нейтральными.
const LABELS = {
  WaitingPayment: { RU: 'Производится оплата', KK: 'Төлем жасалуда', EN: 'Payment in progress', ZH: '正在付款' },
  NotPaid: { RU: 'Оплата не произведена', KK: 'Төлем жасалмады', EN: 'Payment not made', ZH: '尚未付款' },
  Validating: { RU: 'Производится проверка', KK: 'Тексерілуде', EN: 'Checking', ZH: '正在审核' },
  ReviewFailed: { RU: 'Проверка провалена', KK: 'Тексеруден өтпеді', EN: 'Check failed', ZH: '审核未通过' },
  Pending: { RU: 'В очереди', KK: 'Кезекте', EN: 'In queue', ZH: '排队中' },
  Cancelled: { RU: 'Пропуск отозван', KK: 'Рұқсат кері қайтарылды', EN: 'Pass revoked', ZH: '通行证已撤销', TR: 'İzin iptal edildi', UZ: 'Ruxsat bekor qilindi', KY: 'Уруксат жокко чыгарылды', TG: 'Иҷозат бекор карда шуд', BE: 'Дазвол адкліканы' },
  Called: { RU: 'Вызван на пункт пропуска', KK: 'Өткізу пунктіне шақырылды', EN: 'Called to checkpoint', ZH: '已呼叫前往口岸', TR: 'Sınır kapısına çağrıldı', UZ: 'O‘tish punktiga chaqirildi', KY: 'Өткөрмө пунктуна чакырылды', TG: 'Ба гузаргоҳ даъват шуд', BE: 'Выкліканы на пункт пропуску' },
  LetIned: { RU: 'Въехал на пункт пропуска', KK: 'Өткізу пунктіне кірді', EN: 'Entered checkpoint', ZH: '已进入口岸', TR: 'Sınır kapısına giriş yaptı', UZ: 'O‘tish punktiga kirdi', KY: 'Өткөрмө пунктуна кирди', TG: 'Ба гузаргоҳ ворид шуд', BE: 'Заехаў на пункт пропуску' },
  Annuled: { RU: 'Пропуск аннулирован', KK: 'Рұқсат жойылды', EN: 'Pass annulled', ZH: '通行证已作废', TR: 'İzin geçersiz kılındı', UZ: 'Ruxsat bekor qilindi', KY: 'Уруксат жараксыз деп табылды', TG: 'Иҷозат беэътибор шуд', BE: 'Дазвол ануляваны' },
  AllowedToCross: { RU: 'Пересёк пункт пропуска', KK: 'Өткізу пунктінен өтті', EN: 'Crossed checkpoint', ZH: '已通过口岸', TR: 'Sınır kapısını geçti', UZ: 'O‘tish punktidan o‘tdi', KY: 'Өткөрмө пунктунан өттү', TG: 'Аз гузаргоҳ гузашт', BE: 'Перасёк пункт пропуску' },
  Overdue: { RU: 'Пропуск просрочен', KK: 'Рұқсат мерзімі өтті', EN: 'Pass expired', ZH: '通行证已过期', TR: 'İzin süresi doldu', UZ: 'Ruxsat muddati tugadi', KY: 'Уруксаттын мөөнөтү бүттү', TG: 'Муҳлати иҷозат гузашт', BE: 'Тэрмін дазволу скончыўся' },
  WaitCancelled: { RU: 'Отозван из листа ожидания', KK: 'Күту тізімінен алынды', EN: 'Removed from the waiting list', ZH: '已从候补名单撤回', TR: 'Bekleme listesinden çıkarıldı', UZ: 'Kutish ro‘yxatidan chiqarildi', KY: 'Күтүү тизмесинен чыгарылды', TG: 'Аз рӯйхати интизорӣ хориҷ шуд', BE: 'Выдалены са спісу чакання' },
  WaitExpired: { RU: 'Снят с листа ожидания по сроку', KK: 'Мерзімі аяқталып, күту тізімінен алынды', EN: 'Removed from the waiting list after expiry', ZH: '因超时已从候补名单移除', TR: 'Bekleme süresi doldu', UZ: 'Kutish muddati tugadi', KY: 'Күтүү мөөнөтү бүттү', TG: 'Муҳлати интизорӣ гузашт', BE: 'Тэрмін чакання скончыўся' },
};
const UNKNOWN = { RU: 'Неизвестный статус', KK: 'Белгісіз мәртебе', EN: 'Unknown status', ZH: '未知状态', TR: 'Bilinmeyen durum', UZ: 'Nomaʼlum holat', KY: 'Белгисиз абал', TG: 'Ҳолати номаълум', BE: 'Невядомы статус' };

export function boardStatusCode(row, options = []) {
  if (typeof row?.status_code === 'string' && row.status_code) return row.status_code;
  const matching = options.filter((option) => option?.label && option.label === row?.status);
  return matching.length === 1 ? matching[0].code : null;
}

export function boardStatusLabel(code, lang) {
  const entry = LABELS[code] || UNKNOWN;
  return entry[lang] || localizeUiText(entry.RU, lang);
}
