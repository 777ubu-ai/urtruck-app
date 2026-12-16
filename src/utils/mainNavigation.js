// Названия нижней панели одинаковы для обеих ролей. Содержимое MyWork остаётся ролевым.
/** @type {Record<string, {home: string, search: string}>} */
const labels = {
  RU: { home: 'Главная', search: 'Поиск' },
  KK: { home: 'Басты', search: 'Іздеу' },
  ZH: { home: '首页', search: '搜索' },
  EN: { home: 'Home', search: 'Search' },
  TR: { home: 'Ana sayfa', search: 'Arama' },
  UZ: { home: 'Bosh sahifa', search: 'Qidiruv' },
  KY: { home: 'Башкы', search: 'Издөө' },
  TG: { home: 'Асосӣ', search: 'Ҷустуҷӯ' },
  BE: { home: 'Галоўная', search: 'Пошук' },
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
  if (name === 'MyWork') return t('tab_my_work_driver');
  if (name === 'Deals') return t('tab_deals');
  if (name === 'Queue') return t('tab_border');
  return name;
}
