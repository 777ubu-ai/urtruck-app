const labels = {
  RU: { home: 'Главная', search: 'Поиск', messages: 'Сообщения' },
  KK: { home: 'Басты', search: 'Іздеу', messages: 'Хабарлар' },
  ZH: { home: '首页', search: '搜索', messages: '消息' },
  EN: { home: 'Home', search: 'Search', messages: 'Messages' },
  TR: { home: 'Ana sayfa', search: 'Arama', messages: 'Mesajlar' },
  UZ: { home: 'Bosh sahifa', search: 'Qidiruv', messages: 'Xabarlar' },
  KY: { home: 'Башкы', search: 'Издөө', messages: 'Билдирүүлөр' },
  TG: { home: 'Асосӣ', search: 'Ҷустуҷӯ', messages: 'Паёмҳо' },
  BE: { home: 'Галоўная', search: 'Пошук', messages: 'Паведамленні' },
};

export const MAIN_TAB_NAMES = ['Feed', 'Search', 'MyWork', 'Deals', 'Queue'];

export function mainNavigationLabel(name, lang, t) {
  const copy = labels[lang] || labels.EN;
  if (name === 'Feed') return copy.home;
  if (name === 'Search') return copy.search;
  if (name === 'MyWork') return '+';
  if (name === 'Deals') return copy.messages;
  if (name === 'Queue') return t('tab_border');
  return name;
}
