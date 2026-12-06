const labels = {
  RU: 'Тестовая копия объявлений', KK: 'Хабарландырулардың тест көшірмесі', ZH: '公告测试快照', EN: 'Test listings snapshot',
};
const zones = { RU: 'Алматы', KK: 'Алматы', ZH: '阿拉木图', EN: 'Almaty' };
const locales = { RU: 'ru-RU', KK: 'kk-KZ', ZH: 'zh-CN', EN: 'en-GB' };

// Время получения snapshot от источника, не время последнего запроса телефона.
export function feedSnapshotLabel(value, lang = 'EN') {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const key = labels[lang] ? lang : 'EN';
  try {
    const time = new Intl.DateTimeFormat(locales[key], {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      hourCycle: 'h23', timeZone: 'Asia/Almaty',
    }).format(date);
    return `${labels[key]}: ${time} (${zones[key]})`;
  } catch {
    return `${labels[key]}: ${date.toISOString().slice(0, 16).replace('T', ' ')} (UTC)`;
  }
}
