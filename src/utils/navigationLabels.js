// Order matches the five controls. The centre action has a role-specific spoken label.
const labels = {
  RU: ['Главная', 'Поиск', 'Разместить рейс', 'Разместить груз', 'Сообщения', 'Граница'],
  KK: ['Басты бет', 'Іздеу', 'Рейс жариялау', 'Жүк орналастыру', 'Хабарлар', 'Шекара'],
  EN: ['Home', 'Search', 'Post a trip', 'Post a load', 'Messages', 'Border'],
  ZH: ['首页', '搜索', '发布行程', '发布货源', '消息', '边境'],
  TR: ['Ana sayfa', 'Ara', 'Sefer ekle', 'Yük ekle', 'Mesajlar', 'Sınır'],
  UZ: ['Asosiy', 'Qidiruv', 'Reys qo‘shish', 'Yuk qo‘shish', 'Xabarlar', 'Chegara'],
  KY: ['Башкы бет', 'Издөө', 'Каттам кошуу', 'Жүк кошуу', 'Билдирүүлөр', 'Чек ара'],
  TG: ['Асосӣ', 'Ҷустуҷӯ', 'Иловаи сафар', 'Иловаи бор', 'Паёмҳо', 'Сарҳад'],
  BE: ['Галоўная', 'Пошук', 'Размясціць рэйс', 'Размясціць груз', 'Паведамленні', 'Мяжа'],
};

export function navigationLabels(lang, driver) {
  const [Home, Search, trip, cargo, Deals, Queue] = labels[lang] || labels.EN;
  return { Home, Search, Publish: driver ? trip : cargo, Deals, Queue };
}
