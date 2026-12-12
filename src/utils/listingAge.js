// Дата публикации хранится отдельно от продления и даты рейса.
const WORDS = {
  RU: ['Опубликовано', 'Только что', 'Вчера', 'Дата публикации не указана'],
  EN: ['Published', 'Just now', 'Yesterday', 'Publication date not provided'],
  KK: ['Жарияланды', 'Жаңа ғана', 'Кеше', 'Жарияланған күні көрсетілмеген'],
  ZH: ['发布时间', '刚刚', '昨天', '未提供发布时间'],
  TR: ['Yayınlandı', 'Az önce', 'Dün', 'Yayın tarihi belirtilmemiş'],
  UZ: ['Joylashtirilgan', 'Hozirgina', 'Kecha', 'Nashr sanasi ko‘rsatilmagan'],
  KY: ['Жарыяланган', 'Азыр эле', 'Кечээ', 'Жарыяланган күнү көрсөтүлгөн эмес'],
  TG: ['Нашр шуд', 'Ҳозир', 'Дирӯз', 'Санаи нашр нишон дода нашудааст'],
  BE: ['Апублікавана', 'Толькі што', 'Учора', 'Дата публікацыі не пазначана'],
};
const FALLBACK = {
  RU: ['мин назад', 'ч назад', 'дн назад'], EN: ['min ago', 'h ago', 'd ago'],
  KK: ['мин бұрын', 'сағ бұрын', 'күн бұрын'], ZH: ['分钟前', '小时前', '天前'],
  TR: ['dk önce', 'sa önce', 'gün önce'], UZ: ['daq oldin', 'soat oldin', 'kun oldin'],
  KY: ['мүн мурун', 'саат мурун', 'күн мурун'], TG: ['дақ пеш', 'соат пеш', 'рӯз пеш'],
  BE: ['хв таму', 'г таму', 'дз таму'],
};

export function publicationLabel(lang = 'RU') {
  return WORDS[lang]?.[0] || WORDS.RU[0];
}

export function missingPublicationLabel(lang = 'RU') {
  return WORDS[lang]?.[3] || WORDS.RU[3];
}

const CREATED_LABEL = { RU: 'Создано', EN: 'Created', KK: 'Құрылды', ZH: '创建时间', TR: 'Oluşturuldu', UZ: 'Yaratilgan', KY: 'Түзүлгөн', TG: 'Эҷод шуд', BE: 'Створана' };

// created_at — дата создания, в отличие от published_at она не меняется при продлении.
export function listingDisplayAge(published, created, lang = 'RU', now = Date.now()) {
  if (published) return listingAge(published, lang, now);
  const age = listingAge(created, lang, now);
  const prefix = `${publicationLabel(lang)}:`;
  return age.text.startsWith(prefix)
    ? { ...age, text: `${CREATED_LABEL[lang] || CREATED_LABEL.RU}:${age.text.slice(prefix.length)}` }
    : age;
}

export function listingPublicationStamp(published, created, lang = 'RU') {
  const raw = String(published || created || '').trim();
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const label = published ? publicationLabel(lang) : CREATED_LABEL[lang] || CREATED_LABEL.RU;
  try {
    const formatted = new Intl.DateTimeFormat((WORDS[lang] ? lang : 'RU').toLowerCase(), {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).format(date);
    return `${label}: ${formatted}`;
  } catch {
    return `${label}: ${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
}

export function listingAge(value, lang = 'RU', now = Date.now()) {
  const language = WORDS[lang] ? lang : 'RU';
  const [label, justNow, yesterday, unknown] = WORDS[language];
  if (!value) return { text: unknown, fresh: false };
  const raw = String(value).trim();
  // SQLite CURRENT_TIMESTAMP is UTC despite the absence of a zone suffix.
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp) || timestamp > now) return { text: unknown, fresh: false };
  const elapsed = now - timestamp;
  const fresh = elapsed < 86400000;
  if (elapsed < 60000) return { text: `${label}: ${justNow}`, fresh };
  const index = elapsed < 3600000 ? 0 : elapsed < 86400000 ? 1 : 2;
  const count = Math.floor(elapsed / [60000, 3600000, 86400000][index]);
  if (index === 2 && count === 1) return { text: `${label}: ${yesterday}`, fresh };
  let relative;
  if (language === 'RU') {
    const plural = (one, few, many) => count % 10 === 1 && count % 100 !== 11 ? one
      : count % 10 >= 2 && count % 10 <= 4 && !(count % 100 >= 12 && count % 100 <= 14) ? few : many;
    const unit = index === 0 ? 'мин' : index === 1 ? plural('час', 'часа', 'часов') : plural('день', 'дня', 'дней');
    relative = `${count} ${unit} назад`;
  }
  try {
    if (!relative) relative = new Intl.RelativeTimeFormat(language.toLowerCase(), { numeric: 'always', style: 'short' })
      .format(-count, ['minute', 'hour', 'day'][index]);
  } catch {
    relative = language === 'ZH' ? `${count}${FALLBACK[language][index]}` : `${count} ${FALLBACK[language][index]}`;
  }
  return { text: `${label}: ${relative}`, fresh };
}

export function listingEventLabel(kind, lang = 'RU') {
  const labels = {
    RU: ['Погрузка', 'Готовность'], EN: ['Loading', 'Ready'],
    KK: ['Тиеу', 'Дайындық'], ZH: ['装货', '就绪'], TR: ['Yükleme', 'Hazır'],
    UZ: ['Yuklash', 'Tayyor'], KY: ['Жүктөө', 'Даяр'],
    TG: ['Боркунӣ', 'Омодагӣ'], BE: ['Пагрузачны дзень', 'Гатоўнасць'],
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
