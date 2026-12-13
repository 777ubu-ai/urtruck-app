// Дата публикации хранится отдельно от продления и даты рейса.
const WORDS = {
  RU: ['Размещено', 'Дата неизвестна'],
  EN: ['Published', 'Date unknown'],
  KK: ['Жарияланды', 'Күні белгісіз'],
  ZH: ['发布时间', '日期未知'],
  TR: ['Yayınlandı', 'Tarih bilinmiyor'],
  UZ: ['Joylashtirilgan', 'Sana nomaʼlum'],
  KY: ['Жарыяланган', 'Күнү белгисиз'],
  TG: ['Нашр шуд', 'Сана номаълум'],
  BE: ['Размешчана', 'Дата невядомая'],
};
const CALENDAR_DATE = { day: 'numeric', month: 'long', year: 'numeric' };

export function listingAge(value, lang = 'RU', now = Date.now()) {
  const language = WORDS[lang] ? lang : 'RU';
  const [label, unknown] = WORDS[language];
  const raw = String(value ?? '').trim();
  // SQLite CURRENT_TIMESTAMP stores UTC without a zone suffix.
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  const timestamp = Date.parse(iso);
  const valid = Number.isFinite(timestamp) && timestamp <= now;
  const date = valid ? new Date(timestamp).toLocaleDateString(language.toLowerCase(), CALENDAR_DATE) : unknown;
  return { label, date, text: `${label}: ${date}`, fresh: valid && now - timestamp < 86400000 };
}

export function listingEventLabel(kind, lang = 'RU') {
  const labels = {
    RU: ['Погрузка', 'Выезд'], EN: ['Loading', 'Departure'],
    KK: ['Тиеу', 'Шығу'], ZH: ['装货', '出发'], TR: ['Yükleme', 'Hareket'],
    UZ: ['Yuklash', 'Joʻnash'], KY: ['Жүктөө', 'Жолго чыгуу'],
    TG: ['Боркунӣ', 'Сафар'], BE: ['Пагрузачны дзень', 'Выезд'],
  };
  return (labels[lang] || labels.RU)[kind === 'cargo' ? 0 : 1];
}

export function listingEventDate(value, lang = 'RU') {
  if (!value) return '';
  const text = String(value).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  const year = Number(iso?.[1] || local?.[3]);
  const month = Number(iso?.[2] || local?.[2]);
  const day = Number(iso?.[3] || local?.[1]);
  if (!year || !month || !day) return text;
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return text;
  try {
    return new Intl.DateTimeFormat((WORDS[lang] ? lang : 'RU').toLowerCase(),
      { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(date);
  } catch {
    return text;
  }
}
