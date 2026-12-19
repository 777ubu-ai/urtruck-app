import { localeForLanguage } from './languages.js';

export const BORDER_CALENDAR_LANGUAGES = Object.freeze(['RU', 'KK', 'EN', 'ZH', 'TR', 'UZ', 'KY', 'TG', 'BE']);

export const BORDER_CALENDAR_TEXT = Object.freeze({
  missing: {
    RU: 'Даты нет в выдаче', KK: 'Күн деректе жоқ', EN: 'Date not listed', ZH: '未列出日期',
    TR: 'Tarih listede yok', UZ: 'Sana ro‘yxatda yo‘q', KY: 'Күн тизмеде жок', TG: 'Сана дар рӯйхат нест', BE: 'Даты няма ў спісе',
  },
  startReached: {
    RU: 'Время начала окна заезда наступило', KK: 'Кіру уақыты басталды', EN: 'The arrival window has started', ZH: '预约时段已开始',
    TR: 'Varış aralığı başladı', UZ: 'Kirish vaqti boshlandi', KY: 'Кирүү убактысы башталды', TG: 'Вақти воридшавӣ оғоз шуд', BE: 'Час заезду пачаўся',
  },
  actions: {
    RU: { previous: 'Предыдущий месяц', next: 'Следующий месяц', back: 'Назад' },
    KK: { previous: 'Алдыңғы ай', next: 'Келесі ай', back: 'Артқа' },
    EN: { previous: 'Previous month', next: 'Next month', back: 'Back' },
    ZH: { previous: '上个月', next: '下个月', back: '返回' },
    TR: { previous: 'Önceki ay', next: 'Sonraki ay', back: 'Geri' },
    UZ: { previous: 'Oldingi oy', next: 'Keyingi oy', back: 'Orqaga' },
    KY: { previous: 'Мурунку ай', next: 'Кийинки ай', back: 'Артка' },
    TG: { previous: 'Моҳи гузашта', next: 'Моҳи оянда', back: 'Бозгашт' },
    BE: { previous: 'Папярэдні месяц', next: 'Наступны месяц', back: 'Назад' },
  },
});

export function calendarWeekdays(language = 'RU') {
  const locale = localeForLanguage(language);
  // 2024-01-01 was a Monday. Noon avoids locale/date boundary shifts.
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(2024, 0, 1 + index, 12));
    return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(date);
  });
}

export function calendarMonthCells(month, rows = []) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return [];
  const [year, monthNumber] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, monthNumber - 1, 1, 12));
  const days = new Date(Date.UTC(year, monthNumber, 0, 12)).getUTCDate();
  // JavaScript Sunday=0; convert to Monday-first index.
  const leading = (first.getUTCDay() + 6) % 7;
  const byDate = new Map(rows.map((row) => [String(row?.date || ''), row]));
  const cells = Array.from({ length: leading }, (_, index) => ({ key: `leading-${index}`, blank: true }));
  for (let day = 1; day <= days; day += 1) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    cells.push({ key: date, date, row: byDate.get(date) || null, missing: !byDate.has(date) });
  }
  while (cells.length % 7) cells.push({ key: `trailing-${cells.length}`, blank: true });
  return cells;
}
