import { withAdditionalLanguageTree, } from './additionalLocales.js';
const RU = {
  searchDeals: 'Поиск рейса по маршруту или ID', search: 'Найти', noDealsFound: 'Рейсы не найдены',
  title: 'Мои финансы', financeSubtitle: 'Доходы, расходы и расчёты по рейсам', tripTitle: 'Расходы рейса', add: 'Добавить расход', edit: 'Изменить расход', save: 'Сохранить расход',
  amount: 'Сумма', currency: 'Валюта', category: 'На что потратил?', description: 'Описание — необязательно', placeholder: 'Например, купил хлеб и жвачку',
  date: 'Дата (ГГГГ-ММ-ДД)', vehicle: 'Машина', deal: 'Рейс', allVehicles: 'Все машины', allDeals: 'Все рейсы', noVehicle: 'Без машины', noDeal: 'Без рейса',
  privacy: 'Личные записи. Грузоотправитель их не видит, в чат они не отправляются.', total: 'Итого по выбранным фильтрам',
  empty: 'Расходов пока нет', error: 'Не удалось загрузить расходы. Повторите.', unavailable: 'Сервис расходов пока недоступен на этом сервере.',
  sessionError: 'Сессия не подтверждена. Проверьте вход в приложение и повторите.', accessError: 'У этого аккаунта нет доступа к расходам водителя.',
  networkError: 'Нет соединения с сервером. Проверьте сеть и повторите.', serverError: 'Сервер расходов временно недоступен. Повторите позже.',
  saveNetworkError: 'Не удалось связаться с сервером. Запись осталась в форме; можно повторить.', saveServerError: 'Сервер временно недоступен. Запись осталась в форме; повторите позже.',
  saveError: 'Не удалось сохранить. Запись осталась в форме; можно повторить.', conflict: 'Запись изменилась или уже сохранена. Обновите список перед повтором.',
  invalid: 'Укажите сумму больше нуля (до двух знаков после запятой) и дату ГГГГ-ММ-ДД.', retry: 'Обновить', more: 'Показать ещё',
  remove: 'Удалить', removeTitle: 'Удалить расход?', removeMessage: 'Запись исчезнет из вашего списка расходов.', cancel: 'Отмена', close: 'Закрыть',
  driverOnly: 'Расходы доступны после входа в аккаунт водителя.', fuel: 'Топливо', food: 'Еда', parking: 'Стоянка', daily: 'Суточные', repair: 'Ремонт', other: 'Другое',
};
const EN = {
  searchDeals: 'Search trips by route or ID', search: 'Search', noDealsFound: 'No trips found',
  title: 'My finances', financeSubtitle: 'Income, expenses and trip settlements', tripTitle: 'Trip expenses', add: 'Add expense', edit: 'Edit expense', save: 'Save expense',
  amount: 'Amount', currency: 'Currency', category: 'What did you spend on?', description: 'Description — optional', placeholder: 'For example, bread and chewing gum',
  date: 'Date (YYYY-MM-DD)', vehicle: 'Vehicle', deal: 'Trip', allVehicles: 'All vehicles', allDeals: 'All trips', noVehicle: 'No vehicle', noDeal: 'No trip',
  privacy: 'Private notes. The shipper cannot see them; nothing is sent to chat.', total: 'Total for selected filters',
  empty: 'No expenses yet', error: 'Could not load expenses. Please retry.', unavailable: 'Expenses are not available on this server yet.',
  sessionError: 'Your session could not be verified. Check that you are signed in, then retry.', accessError: 'This account does not have access to driver expenses.',
  networkError: 'Could not reach the server. Check your connection and retry.', serverError: 'The expenses server is temporarily unavailable. Try again later.',
  saveNetworkError: 'Could not reach the server. Your entry is still in the form; you can retry.', saveServerError: 'The server is temporarily unavailable. Your entry is still in the form; retry later.',
  saveError: 'Could not save. Your entry remains in the form; you can retry.', conflict: 'This entry changed or was already saved. Refresh the list before retrying.',
  invalid: 'Enter an amount above zero (up to two decimal places) and a YYYY-MM-DD date.', retry: 'Refresh', more: 'Load more',
  remove: 'Delete', removeTitle: 'Delete expense?', removeMessage: 'This entry will disappear from your expenses.', cancel: 'Cancel', close: 'Close',
  driverOnly: 'Sign in to a driver account to use expenses.', fuel: 'Fuel', food: 'Food', parking: 'Parking', daily: 'Daily allowance', repair: 'Repairs', other: 'Other',
};
const KK = {
  searchDeals: 'Рейсті бағыт немесе ID бойынша іздеу', search: 'Іздеу', noDealsFound: 'Рейстер табылмады',
  title: 'Менің қаржым', financeSubtitle: 'Рейстер бойынша кірістер, шығыстар және есеп айырысу', tripTitle: 'Рейс шығындары', add: 'Шығын қосу', edit: 'Шығынды өзгерту', save: 'Шығынды сақтау',
  amount: 'Сома', currency: 'Валюта', category: 'Не үшін жұмсалды?', description: 'Сипаттама — міндетті емес', placeholder: 'Мысалы, нан мен сағыз сатып алдым',
  date: 'Күні (ЖЖЖЖ-АА-КК)', vehicle: 'Көлік', deal: 'Рейс', allVehicles: 'Барлық көліктер', allDeals: 'Барлық рейстер', noVehicle: 'Көліксіз', noDeal: 'Рейссіз',
  privacy: 'Жеке жазбалар. Жүк иесіне көрінбейді және чатқа жіберілмейді.', total: 'Таңдалған сүзгілер бойынша барлығы',
  empty: 'Шығындар әзірге жоқ', error: 'Шығындарды жүктеу мүмкін болмады. Қайталаңыз.', unavailable: 'Бұл серверде шығындар қызметі әлі қолжетімсіз.',
  sessionError: 'Сессия расталмады. Қосымшаға кіргеніңізді тексеріп, қайталап көріңіз.', accessError: 'Бұл аккаунтта жүргізуші шығындарына қолжетімділік жоқ.',
  networkError: 'Серверге қосылу мүмкін болмады. Желіні тексеріп, қайталап көріңіз.', serverError: 'Шығындар сервері уақытша қолжетімсіз. Кейінірек қайталаңыз.',
  saveNetworkError: 'Серверге қосылу мүмкін болмады. Жазба пішінде сақталды, қайталауға болады.', saveServerError: 'Сервер уақытша қолжетімсіз. Жазба пішінде сақталды, кейінірек қайталаңыз.',
  saveError: 'Сақтау мүмкін болмады. Жазба нысанда қалды; қайталауға болады.', conflict: 'Жазба өзгертілді немесе сақталды. Тізімді жаңартыңыз.',
  invalid: 'Нөлден үлкен соманы (үтірден кейін екі таңбаға дейін) және ЖЖЖЖ-АА-КК күнін енгізіңіз.', retry: 'Жаңарту', more: 'Тағы көрсету',
  remove: 'Жою', removeTitle: 'Шығынды жою керек пе?', removeMessage: 'Жазба шығындар тізімінен жойылады.', cancel: 'Бас тарту', close: 'Жабу',
  driverOnly: 'Шығындар жүргізуші аккаунтына кіргеннен кейін қолжетімді.', fuel: 'Жанармай', food: 'Тамақ', parking: 'Тұрақ', daily: 'Тәуліктік', repair: 'Жөндеу', other: 'Басқа',
};
const ZH = {
  searchDeals: '按路线或 ID 搜索行程', search: '搜索', noDealsFound: '未找到行程',
  title: '我的财务', financeSubtitle: '行程收入、支出和结算', tripTitle: '行程支出', add: '添加支出', edit: '修改支出', save: '保存支出',
  amount: '金额', currency: '币种', category: '支出类别', description: '备注（选填）', placeholder: '例如：购买面包和口香糖',
  date: '日期（YYYY-MM-DD）', vehicle: '车辆', deal: '行程', allVehicles: '所有车辆', allDeals: '所有行程', noVehicle: '未关联车辆', noDeal: '未关联行程',
  privacy: '私人记录，货主不可见，也不会发送到聊天中。', total: '当前筛选条件下的合计',
  empty: '暂无支出', error: '无法加载支出，请重试。', unavailable: '此服务器暂未开通支出功能。',
  sessionError: '无法验证登录状态。请检查应用登录状态后重试。', accessError: '此账户无权使用司机支出。',
  networkError: '无法连接服务器。请检查网络后重试。', serverError: '支出服务器暂时不可用，请稍后重试。',
  saveNetworkError: '无法连接服务器，内容仍保留在表单中，可以重试。', saveServerError: '服务器暂时不可用，内容仍保留在表单中，请稍后重试。',
  saveError: '保存失败，内容仍保留在表单中，可以重试。', conflict: '记录已更改或已保存，请先刷新列表。',
  invalid: '请输入大于零的金额（最多两位小数）及 YYYY-MM-DD 格式的日期。', retry: '刷新', more: '加载更多',
  remove: '删除', removeTitle: '删除此支出？', removeMessage: '此记录将从您的支出列表中移除。', cancel: '取消', close: '关闭',
  driverOnly: '请登录司机账号以使用支出功能。', fuel: '燃料', food: '餐饮', parking: '停车', daily: '每日补贴', repair: '维修', other: '其他',
};
export const EXPENSE_COPY = { RU, EN, KK, ZH };
Object.assign(EXPENSE_COPY, withAdditionalLanguageTree(EXPENSE_COPY));
Object.assign(EXPENSE_COPY.TR, { title: 'Finansım', financeSubtitle: 'Sefer gelirleri, giderleri ve hesaplaşmalar' });
Object.assign(EXPENSE_COPY.UZ, { title: 'Moliyam', financeSubtitle: 'Reyslar bo‘yicha daromadlar, xarajatlar va hisob-kitoblar' });
Object.assign(EXPENSE_COPY.KY, { title: 'Каржым', financeSubtitle: 'Рейстер боюнча киреше, чыгаша жана эсептешүү' });
Object.assign(EXPENSE_COPY.TG, { title: 'Молияи ман', financeSubtitle: 'Даромад, хароҷот ва ҳисоббаробаркунӣ аз рӯи рейсҳо' });
Object.assign(EXPENSE_COPY.BE, { title: 'Мае фінансы', financeSubtitle: 'Даходы, выдаткі і разлікі па рэйсах' });
export const getExpenseCopy = (lang) => EXPENSE_COPY[String(lang).toUpperCase()] || EN;

export function getExpenseFailureMessage(result, lang, saving = false) {
  const copy = getExpenseCopy(lang);
  const status = Number(result?.status || 0);
  if (status === 409) return copy.conflict;
  if (status === 401) return copy.sessionError;
  if (status === 403) return copy.accessError;
  if (status === 404) return copy.unavailable;
  if (status === 0) return saving ? copy.saveNetworkError : copy.networkError;
  if (status >= 500) return saving ? copy.saveServerError : copy.serverError;
  return saving ? copy.saveError : copy.error;
}
