const COPY = {
  RU: ['Время источника', 'Время источника неизвестно', 'Получено сервером', 'Ответ сформирован', 'часовой пояс не указан', 'Данные CGR доступны'],
  KK: ['Дереккөз уақыты', 'Дереккөз уақыты белгісіз', 'Сервер алған уақыт', 'Жауап жасалған уақыт', 'уақыт белдеуі көрсетілмеген', 'CGR деректері қолжетімді'],
  EN: ['Source time', 'Source time unknown', 'Fetched by server', 'Response generated', 'time zone not specified', 'CGR data available'],
  ZH: ['来源时间', '来源时间未知', '服务器获取时间', '响应生成时间', '未提供时区', 'CGR 数据可用'],
  TR: ['Kaynak zamanı', 'Kaynak zamanı bilinmiyor', 'Sunucunun alma zamanı', 'Yanıt oluşturma zamanı', 'saat dilimi belirtilmedi', 'CGR verileri mevcut'],
  UZ: ['Manba vaqti', 'Manba vaqti noma’lum', 'Server olgan vaqt', 'Javob yaratilgan vaqt', 'vaqt mintaqasi ko‘rsatilmagan', 'CGR ma’lumotlari mavjud'],
  KY: ['Булактын убактысы', 'Булактын убактысы белгисиз', 'Сервер алган убакыт', 'Жооп түзүлгөн убакыт', 'убакыт алкагы көрсөтүлгөн эмес', 'CGR маалыматтары жеткиликтүү'],
  TG: ['Вақти манбаъ', 'Вақти манбаъ номаълум аст', 'Вақти гирифтани сервер', 'Вақти сохтани посух', 'минтақаи вақт нишон дода нашудааст', 'Маълумоти CGR дастрас аст'],
  BE: ['Час крыніцы', 'Час крыніцы невядомы', 'Час атрымання серверам', 'Час стварэння адказу', 'пояс часу не пазначаны', 'Даныя CGR даступныя'],
};

// CGR can return a wall-clock time without a time zone. Preserve it as given.
export function formatBorderTimestamp(value, lang = 'RU') {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '00', zone] = match;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 ||
      date.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  if (zone && zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(-2)) > 59)) return null;
  const copy = COPY[lang] || COPY.RU;
  const offset = zone === 'Z' ? 'UTC' : zone ? `UTC${zone.slice(0, 3)}:${zone.slice(-2)}` : copy[4];
  return `${year}-${month}-${day} ${hour}:${minute} (${offset})`;
}

export function borderTimeText(value, lang = 'RU', kind = 'source') {
  const copy = COPY[lang] || COPY.RU;
  const time = formatBorderTimestamp(value, lang);
  if (kind === 'fetched') return time ? `${copy[2]}: ${time}` : null;
  if (kind === 'response') return time ? `${copy[3]}: ${time}` : null;
  return time ? `${copy[0]}: ${time}` : copy[1];
}

export function borderDataAvailableText(lang = 'RU') {
  return (COPY[lang] || COPY.RU)[5];
}
