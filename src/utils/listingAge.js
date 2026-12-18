// Дата публикации хранится отдельно от продления и даты рейса.
const WORDS = {
  RU: ['Размещено', 'Только что', 'Вчера', 'Дата неизвестна'],
  EN: ['Published', 'Just now', 'Yesterday', 'Date unknown'],
  KK: ['Жарияланды', 'Жаңа ғана', 'Кеше', 'Күні белгісіз'],
  ZH: ['发布时间', '刚刚', '昨天', '日期未知'],
  TR: ['Yayınlandı', 'Az önce', 'Dün', 'Tarih bilinmiyor'],
  UZ: ['Joylashtirilgan', 'Hozirgina', 'Kecha', 'Sana nomaʼlum'],
  KY: ['Жарыяланган', 'Азыр эле', 'Кечээ', 'Күнү белгисиз'],
  TG: ['Нашр шуд', 'Ҳозир', 'Дирӯз', 'Сана номаълум'],
  BE: ['Размешчана', 'Толькі што', 'Учора', 'Дата невядомая'],
};
const FALLBACK = {
  RU: ['мин назад', 'ч назад', 'дн назад'], EN: ['min ago', 'h ago', 'd ago'],
  KK: ['мин бұрын', 'сағ бұрын', 'күн бұрын'], ZH: ['分钟前', '小时前', '天前'],
  TR: ['dk önce', 'sa önce', 'gün önce'], UZ: ['daq oldin', 'soat oldin', 'kun oldin'],
  KY: ['мүн мурун', 'саат мурун', 'күн мурун'], TG: ['дақ пеш', 'соат пеш', 'рӯз пеш'],
  BE: ['хв таму', 'г таму', 'дз таму'],
};

const ADDED_TO_URTRUCK = {
  RU: 'Добавлено в UrTruck', EN: 'Added to UrTruck', KK: 'UrTruck-қа қосылды',
  ZH: '已添加到 UrTruck', TR: "UrTruck'a eklendi", UZ: 'UrTruck’ga qo‘shildi',
  KY: 'UrTruckка кошулду', TG: 'Ба UrTruck илова шуд', BE: 'Дададзена ў UrTruck',
};

function parseListingTimestamp(value) {
  if (value == null || value === '') return NaN;
  const raw = String(value).trim();
  // SQLite CURRENT_TIMESTAMP is UTC despite the absence of a zone suffix.
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  return Date.parse(iso);
}

export function isValidListingTimestamp(value, now = Date.now()) {
  const timestamp = parseListingTimestamp(value);
  return Number.isFinite(timestamp) && timestamp <= now;
}

export function externalFreightPublicationDate(item, lang = 'RU', now = Date.now()) {
  const language = ADDED_TO_URTRUCK[lang] ? lang : 'RU';
  const words = WORDS[language];
  if (isValidListingTimestamp(item?.source_published_at, now)) {
    return {
      value: item.source_published_at,
      source: 'source_published_at',
      addedLabel: ADDED_TO_URTRUCK[language],
      age: listingAge(item.source_published_at, language, now),
    };
  }
  if (isValidListingTimestamp(item?.ingested_at, now)) {
    return {
      value: item.ingested_at,
      source: 'ingested_at',
      addedLabel: ADDED_TO_URTRUCK[language],
      age: listingAge(item.ingested_at, language, now, ADDED_TO_URTRUCK[language]),
    };
  }
  return {
    value: null,
    source: null,
    addedLabel: ADDED_TO_URTRUCK[language],
    age: listingAge(null, language, now),
  };
}

export function listingAge(value, lang = 'RU', now = Date.now(), labelOverride = null) {
  const language = WORDS[lang] ? lang : 'RU';
  const [label, justNow, yesterday, unknown] = WORDS[language];
  const displayLabel = labelOverride || label;
  if (!value) return { text: `${displayLabel}: ${unknown}`, fresh: false };
  const timestamp = parseListingTimestamp(value);
  if (!Number.isFinite(timestamp) || timestamp > now) return { text: `${displayLabel}: ${unknown}`, fresh: false };
  const elapsed = now - timestamp;
  const fresh = elapsed < 86400000;
  if (elapsed < 60000) return { text: `${displayLabel}: ${justNow}`, fresh };
  const index = elapsed < 3600000 ? 0 : elapsed < 86400000 ? 1 : 2;
  const count = Math.floor(elapsed / [60000, 3600000, 86400000][index]);
  if (index === 2 && count === 1) return { text: `${displayLabel}: ${yesterday}`, fresh };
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
  return { text: `${displayLabel}: ${relative}`, fresh };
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
