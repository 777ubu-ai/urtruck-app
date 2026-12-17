// Названия нижней панели одинаковы для обеих ролей. Содержимое MyWork остаётся ролевым.
/** @type {Record<string, {home: string, search: string, messages: string, trip: string, cargo: string}>} */
const labels = {
  RU: { home: 'Главная', search: 'Поиск', messages: 'Сообщения', trip: 'Разместить рейс', cargo: 'Разместить груз' },
  KK: { home: 'Басты', search: 'Іздеу', messages: 'Хабарлар', trip: 'Рейс жариялау', cargo: 'Жүк орналастыру' },
  ZH: { home: '首页', search: '搜索', messages: '消息', trip: '发布行程', cargo: '发布货源' },
  EN: { home: 'Home', search: 'Search', messages: 'Messages', trip: 'Post a trip', cargo: 'Post a load' },
  TR: { home: 'Ana sayfa', search: 'Arama', messages: 'Mesajlar', trip: 'Sefer ekle', cargo: 'Yük ekle' },
  UZ: { home: 'Bosh sahifa', search: 'Qidiruv', messages: 'Xabarlar', trip: 'Reys qo‘shish', cargo: 'Yuk qo‘shish' },
  KY: { home: 'Башкы', search: 'Издөө', messages: 'Билдирүүлөр', trip: 'Каттам кошуу', cargo: 'Жүк кошуу' },
  TG: { home: 'Асосӣ', search: 'Ҷустуҷӯ', messages: 'Паёмҳо', trip: 'Иловаи сафар', cargo: 'Иловаи бор' },
  BE: { home: 'Галоўная', search: 'Пошук', messages: 'Паведамленні', trip: 'Размясціць рэйс', cargo: 'Размясціць груз' },
};

export const MAIN_TAB_NAMES = ['Feed', 'Search', 'MyWork', 'Deals', 'Queue'];

/**
 * @param {string} name
 * @param {string} lang
 * @param {(key: string) => string} t
 */
export function mainNavigationLabel(name, lang, t) {
  const copy = labels[lang] || labels.EN;
  if (name === 'Feed') return copy.home;
  if (name === 'Search') return copy.search;
  if (name === 'MyWork') return '+';
  if (name === 'Deals') return copy.messages;
  if (name === 'Queue') return t('tab_border');
  return name;
}

export function publishLabel(lang, role) {
  const copy = labels[lang] || labels.EN;
  return role === 'driver' ? copy.trip : copy.cargo;
}
