import { withAdditionalLanguageTree, withAdditionalLanguages, localizeUiText } from '../utils/additionalLocales.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  FlatList,
  Keyboard,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { useTheme } from '../utils/ThemeContext';
import { useI18n } from '../utils/useI18n';
import { useV1Colors, useDriverCeramicColors } from '../theme/designV1';
import RootHeader from '../components/ui/v1/RootHeader';
import CountryFlag from '../components/ui/v1/CountryFlag';
import { API_BASE, IS_ISOLATED_TESTFLIGHT } from '../config/env';
import { localizeCheckpointName } from '../utils/checkpointNames';
import { localizePlace } from '../utils/places';
import { storage } from '../utils/storage';
import { vehicleAPI } from '../utils/vehicleAPI';
import { marketAPI } from '../utils/marketAPI';
import { routingAPI } from '../utils/routingAPI';
import { useVerificationGate } from '../components/VerificationGate';
import { LEVELS } from '../utils/AuthContext';
import { push } from '../utils/push';
import { useAuth } from '../utils/AuthContext';
import { sessionRole } from '../utils/publicationSession';
import { failedBorderLookup } from '../utils/borderLookupState.js';
import { hasWatchableBooking, isBookingWatchActive, notificationWatches, plateWatchRequest } from '../utils/borderPlateWatch.js';
import { calendarMonthCells, calendarWeekdays, BORDER_CALENDAR_TEXT } from '../utils/borderCalendar.js';

const BASE = `${API_BASE}/borders`;
const FAVORITES_KEY = 'ur_border_favorites_v2';
const TRACKED_PLATE_TYPE = 'border_plate';
const favoritesUrl = `${API_BASE}/favorites`;
const trackedPlatesUrl = `${favoritesUrl}?item_type=${TRACKED_PLATE_TYPE}`;
const RECENT_LOOKUPS_KEY = 'ur_border_recent_lookups_v1';
const DEFAULT_COUNTRY = 'CN';
const COUNTRY_ORDER = ['CN', 'KG', 'RU', 'UZ', 'TM', 'CASPIAN'];

const COUNTRY = {
  CN: { RU: 'Китай', KK: 'Қытай', EN: 'China', ZH: '中国' },
  KG: { RU: 'Кыргызстан', KK: 'Қырғызстан', EN: 'Kyrgyzstan', ZH: '吉尔吉斯斯坦' },
  RU: { RU: 'Россия', KK: 'Ресей', EN: 'Russia', ZH: '俄罗斯' },
  UZ: { RU: 'Узбекистан', KK: 'Өзбекстан', EN: 'Uzbekistan', ZH: '乌兹别克斯坦' },
  TM: { RU: 'Туркменистан', KK: 'Түрікменстан', EN: 'Turkmenistan', ZH: '土库曼斯坦' },
  CASPIAN: { RU: 'Каспий', KK: 'Каспий', EN: 'Caspian', ZH: '里海' },
};
Object.assign(COUNTRY, withAdditionalLanguageTree(COUNTRY));

const COPY = {
  RU: {
    title: 'Граница', subtitle: 'Реальная загрузка и доступная бронь CGR', where: 'Куда едете?', all: 'Все',
    myCarsTab: 'Мои машины', checkpointsTab: 'Пункты пропуска', searchCars: 'Поиск по госномеру', statusNotChecked: 'Нажмите, чтобы проверить очередь', sideKz: 'Казахстан', sideCn: 'Китай',
    choose: 'Выберите КПП', hint: 'Листайте и нажмите нужный пункт — данные загрузятся только для него',
    tap: 'Нажмите на КПП, чтобы увидеть реальную обстановку', loading: 'Получаем данные CGR…',
    nearest: 'Ближайшая свободная бронь', places: 'свободных мест', standard: '1 МРП', premium: '100 МРП',
    premiumNearest: 'Ближайшая бронь за 100 МРП', noStandard: 'Свободных мест за 1 МРП в доступном календаре нет',
    board: 'Сейчас на табло', openBoard: 'Открыть табло', boardTabTitle: 'Онлайн-табло', boardApply: 'Применить', boardFind: 'Найти', boardFound: 'Найдено:', rangeOf: 'из', trackedPlates: 'Сохранённые номера', savedLabel: 'Номер сохранён', savePlate: 'Сохранить номер', removePlate: 'Убрать из сохранённых', savedPlateError: 'Не удалось обновить сохранённые номера', boardNoMatches: 'На онлайн-табло пока нет записи', bookingFound: 'Бронь найдена в публичном реестре', registrySourceError: 'Не удалось загрузить публичный реестр', boardPrevious: 'Предыдущая страница', boardNext: 'Следующая страница', boardClear: 'Очистить', limit: 'Лимит', perDay: '/сутки', calendar: 'Календарь загрузки', noPlaces: 'Нет мест', noData: 'Нет данных',
    dayOff: 'Выходной', updated: 'CGR обновлено', refresh: 'Обновить', details: 'Бронирование в CarGoRuqsat', favorite: 'В избранное',
    favorited: 'В избранном', sourceError: 'Не удалось получить данные CGR. Повторите.', checkQueue: 'Проверить свою очередь',
    lookupIncomplete: 'Поиск проверил не все даты. Проверьте бронь в CarGoRuqsat.', platePlaceholder: 'Госномер', notFound: 'Активная очередь не найдена',
    lookupError: 'Не удалось проверить номер', checkpoint: 'КПП', queueTime: 'Время очереди', status: 'Статус',
    cached: 'из кэша UrTruck', live: 'живые данные', selected: 'Выбрано', tapToOpen: 'Нажать', allDates: 'Все даты', collapseDates: 'Свернуть',
  },
  KK: {
    title: 'Шекара', subtitle: 'CGR нақты жүктемесі және қолжетімді бронь', where: 'Қайда барасыз?', all: 'Барлығы',
    myCarsTab: 'Менің көліктерім', checkpointsTab: 'Өткізу бекеттері', searchCars: 'Мемлекеттік нөмір бойынша іздеу', statusNotChecked: 'Кезекті тексеру үшін басыңыз', sideKz: 'Қазақстан', sideCn: 'Қытай',
    choose: 'Өткізу бекетін таңдаңыз', hint: 'Жылжытып, қажет бекетті басыңыз — деректер тек сол бекетке жүктеледі',
    tap: 'Нақты жағдайды көру үшін бекетті басыңыз', loading: 'CGR деректері жүктелуде…', nearest: 'Ең жақын бос бронь',
    places: 'бос орын', standard: '1 АЕК', premium: '100 АЕК', premiumNearest: '100 АЕК бойынша жақын бронь',
    noStandard: 'Қолжетімді күнтізбеде 1 АЕК бойынша бос орын жоқ', board: 'Қазір таблода', openBoard: 'Таблоны ашу', boardTabTitle: 'Онлайн табло', boardApply: 'Қолдану', boardFind: 'Іздеу', boardFound: 'Табылды:', rangeOf: 'ішінен', trackedPlates: 'Сақталған нөмірлер', savedLabel: 'Нөмір сақталды', savePlate: 'Нөмірді сақтау', removePlate: 'Сақтағандардан өшіру', savedPlateError: 'Сақталған нөмірлерді жаңарту мүмкін болмады', boardNoMatches: 'Онлайн-таблода әзірге жазба жоқ', bookingFound: 'Бронь ашық тізілімнен табылды', registrySourceError: 'Ашық тізілім жүктелмеді', boardPrevious: 'Алдыңғы бет', boardNext: 'Келесі бет', boardClear: 'Тазалау', limit: 'Лимит', perDay: '/тәулік',
    calendar: 'Жүктеме күнтізбесі', noPlaces: 'Орын жоқ', noData: 'Дерек жоқ', dayOff: 'Демалыс', updated: 'CGR жаңартылды', refresh: 'Жаңарту',
    details: 'CarGoRuqsat арқылы брондау', favorite: 'Таңдаулыға', favorited: 'Таңдаулыда', sourceError: 'CGR деректерін алу мүмкін болмады.',
    checkQueue: 'Өз кезегіңізді тексеру', platePlaceholder: 'Мемлекеттік нөмір',
    lookupIncomplete: 'Іздеуде барлық күндер тексерілмеді. Броньді CarGoRuqsat-та тексеріңіз.', notFound: 'Белсенді кезек табылмады', lookupError: 'Нөмірді тексеру мүмкін болмады', checkpoint: 'Бекет', queueTime: 'Кезек уақыты',
    status: 'Күйі', cached: 'UrTruck кэшінен', live: 'нақты дерек', selected: 'Таңдалды', tapToOpen: 'Басу', allDates: 'Барлық күндер', collapseDates: 'Жию',
  },
  EN: {
    title: 'Border', subtitle: 'Real CGR load and booking availability', where: 'Where are you going?', all: 'All',
    myCarsTab: 'My vehicles', checkpointsTab: 'Checkpoints', searchCars: 'Search by plate', statusNotChecked: 'Tap to check queue', sideKz: 'Kazakhstan', sideCn: 'China',
    choose: 'Choose checkpoint', hint: 'Swipe and tap a checkpoint — data loads only for that checkpoint',
    tap: 'Tap a checkpoint to see the real situation', loading: 'Loading CGR data…', nearest: 'Nearest free booking',
    places: 'free slots', standard: '1 MCI', premium: '100 MCI', premiumNearest: 'Nearest 100 MCI booking',
    noStandard: 'No 1 MCI slots in the published calendar', board: 'On live board now', openBoard: 'Open board', boardTabTitle: 'Online board', boardApply: 'Apply', boardFind: 'Search', boardFound: 'Found:', rangeOf: 'of', trackedPlates: 'Saved numbers', savedLabel: 'Plate saved', savePlate: 'Save number', removePlate: 'Remove from saved', savedPlateError: 'Could not update saved plates', boardNoMatches: 'No record on the online board yet', bookingFound: 'Booking found in the public register', registrySourceError: 'Could not load the public register', boardPrevious: 'Previous page', boardNext: 'Next page', boardClear: 'Clear', limit: 'Limit', perDay: '/day',
    calendar: 'Load calendar', noPlaces: 'No slots', noData: 'No data', dayOff: 'Day off', updated: 'CGR updated', refresh: 'Refresh', details: 'Book in CarGoRuqsat',
    favorite: 'Favorite', favorited: 'Favorited', sourceError: 'Could not load CGR data. Try again.', checkQueue: 'Check your queue',
    lookupIncomplete: 'Not all dates were checked. Check your booking in CarGoRuqsat.', platePlaceholder: 'Plate number', notFound: 'No active queue found', lookupError: 'Could not check plate',
    checkpoint: 'Checkpoint', queueTime: 'Queue time', status: 'Status', cached: 'UrTruck cache', live: 'live data', selected: 'Selected', tapToOpen: 'Tap',
    allDates: 'All dates', collapseDates: 'Collapse',
  },
  ZH: {
    title: '边境', subtitle: 'CGR 实时负载与预约空位', where: '您要去哪里？', all: '全部', choose: '选择口岸',
    hint: '左右滑动并点击口岸 — 只加载所选口岸的数据', tap: '点击口岸查看实时情况', loading: '正在获取 CGR 数据…',
    nearest: '最近可预约日期', places: '个空位', standard: '1 MCI', premium: '100 MCI', premiumNearest: '最近 100 MCI 预约',
    myCarsTab: '我的车辆', checkpointsTab: '口岸', searchCars: '按车牌搜索', statusNotChecked: '点击查询排队状态', sideKz: '哈萨克斯坦', sideCn: '中国',
    noStandard: '公开日历内暂无 1 MCI 空位', board: '当前电子屏', openBoard: '打开电子屏', boardTabTitle: '在线电子屏', boardApply: '应用', boardFind: '查找', boardFound: '找到：', rangeOf: '共', trackedPlates: '已保存的车牌', savedLabel: '车牌已保存', savePlate: '保存车牌', removePlate: '从收藏中移除', savedPlateError: '无法更新已保存的车牌', boardNoMatches: '在线电子屏暂时没有记录', bookingFound: '已在公开登记册中找到预约', registrySourceError: '无法加载公开登记册', boardPrevious: '上一页', boardNext: '下一页', boardClear: '清除', limit: '每日限额', perDay: '/天', calendar: '负载日历',
    noPlaces: '无空位', noData: '无数据', dayOff: '休息日', updated: 'CGR 更新时间', refresh: '刷新', details: '在 CarGoRuqsat 预约', favorite: '收藏',
    favorited: '已收藏', sourceError: '无法获取 CGR 数据，请重试。', checkQueue: '查询我的排队', platePlaceholder: '车牌号',
    lookupIncomplete: '未检查所有日期，请在 CarGoRuqsat 中核实预约。', notFound: '未找到有效排队', lookupError: '无法查询车牌', checkpoint: '口岸', queueTime: '排队时间', status: '状态',
    cached: 'UrTruck 缓存', live: '实时数据', selected: '已选择', tapToOpen: '点击查看', allDates: '所有日期', collapseDates: '收起',
  },
};
Object.assign(COPY, withAdditionalLanguageTree(COPY));

const ROLE_COPY = {
  RU: {
    myVehicle: 'Моя машина', change: 'Сменить', myBorderDeals: 'Мои перевозки на границе',
    active: 'активных', cgrOnline: 'CGR online', cgrUnchecked: 'Не проверено', cgrChecking: 'Проверяем CGR', cgrUnavailable: 'CGR недоступен', selectedShipment: 'Выбранная перевозка',
    toCheckpoint: 'До КПП', trackingOn: 'Отслеживание включено', openDeal: 'Открыть сделку', notificationsBlocked: 'Уведомления отключены в настройках телефона.', openPhoneSettings: 'Открыть настройки телефона',
    history: 'История статусов', messageDriver: 'Написать водителю', borderSituation: 'Обстановка на границе',
    checkOther: 'Проверить другой номер', addVehicle: 'Добавить машину', noVehicle: 'Добавьте машину, чтобы UrTruck сам проверял очередь по госномеру.',
    noActiveShipments: 'Активных перевозок на границе пока нет.', liveStatus: 'Статус CGR',
    gpsOnline: 'GPS включён', gpsUnavailable: 'GPS пока недоступен', late: 'Опаздывает', onTime: 'Не опаздывает',
    gpsTitle: 'GPS UrTruck', etaPending: 'ETA уточняется', routeUnavailable: 'Маршрут пока недоступен', lastGps: 'Последний GPS', distanceLabel: 'До КПП', bookingCountdown: 'До окна брони', queueTimeline: 'Статус очереди',
    paymentStep: 'Оплата', reviewStep: 'Проверка', queueStep: 'В очереди', calledStep: 'Вызван', crossedStep: 'Пересёк',
    checking: 'Проверяем', updateFailed: 'Не удалось обновить', retry: 'Повторить проверку', lastChecked: 'Последняя проверка', updateStatuses: 'Обновить статусы', openBooking: 'Открыть бронь', manageVehicle: 'Управлять машиной', undo: 'Отменить', clearHistory: 'Очистить историю', removeHistory: 'Убрать из истории', savedRemoved: 'Номер убран из сохранённых.', recent: 'Недавние поиски', followStatus: 'Следить за изменением статуса', following: 'Уведомления включены', disableNotifications: 'Выключить уведомления', openShipment: 'Открыть перевозку',
  },
  KK: {
    myVehicle: 'Менің көлігім', change: 'Ауыстыру', myBorderDeals: 'Шекарадағы тасымалдарым',
    active: 'белсенді', cgrOnline: 'CGR online', cgrUnchecked: 'Тексерілмеген', cgrChecking: 'CGR тексерілуде', cgrUnavailable: 'CGR қолжетімсіз', selectedShipment: 'Таңдалған тасымал',
    toCheckpoint: 'Бекетке дейін', trackingOn: 'Бақылау қосулы', openDeal: 'Мәмілені ашу', notificationsBlocked: 'Телефон баптауларында хабарландырулар өшірулі.', openPhoneSettings: 'Телефон баптауларын ашу',
    history: 'Күй тарихы', messageDriver: 'Жүргізушіге жазу', borderSituation: 'Шекарадағы жағдай',
    checkOther: 'Басқа нөмірді тексеру', addVehicle: 'Көлік қосу', noVehicle: 'Кезекті автоматты тексеру үшін көлік қосыңыз.',
    noActiveShipments: 'Шекарада белсенді тасымалдар жоқ.', liveStatus: 'CGR күйі',
    gpsOnline: 'GPS қосулы', gpsUnavailable: 'GPS әзірге қолжетімсіз', late: 'Кешігуде', onTime: 'Кешікпейді',
    gpsTitle: 'GPS UrTruck', etaPending: 'ETA нақтылануда', routeUnavailable: 'Бағыт әзірше қолжетімсіз', lastGps: 'Соңғы GPS', distanceLabel: 'Бекетке дейін', bookingCountdown: 'Бронь терезесіне дейін', queueTimeline: 'Кезек күйі',
    paymentStep: 'Төлем', reviewStep: 'Тексеру', queueStep: 'Кезекте', calledStep: 'Шақырылды', crossedStep: 'Өтті',
    checking: 'Тексерілуде', updateFailed: 'Жаңарту мүмкін болмады', retry: 'Қайталап тексеру', lastChecked: 'Соңғы тексеру', updateStatuses: 'Күйлерді жаңарту', openBooking: 'Броньді ашу', manageVehicle: 'Көлікті басқару', undo: 'Қайтару', clearHistory: 'Тарихты тазарту', removeHistory: 'Тарихтан өшіру', savedRemoved: 'Нөмір сақталғандардан алынды.', recent: 'Соңғылар', followStatus: 'Күй өзгерісін бақылау', following: 'Хабарландырулар қосулы', disableNotifications: 'Хабарландыруларды өшіру', openShipment: 'Тасымалды ашу',
  },
  EN: {
    myVehicle: 'My vehicle', change: 'Change', myBorderDeals: 'My border shipments',
    active: 'active', cgrOnline: 'CGR online', cgrUnchecked: 'Not checked', cgrChecking: 'Checking CGR', cgrUnavailable: 'CGR unavailable', selectedShipment: 'Selected shipment',
    toCheckpoint: 'To checkpoint', trackingOn: 'Tracking on', openDeal: 'Open deal', notificationsBlocked: 'Notifications are disabled in phone settings.', openPhoneSettings: 'Open phone settings',
    history: 'Status history', messageDriver: 'Message driver', borderSituation: 'Border situation',
    checkOther: 'Check another plate', addVehicle: 'Add vehicle', noVehicle: 'Add a vehicle so UrTruck can check the queue automatically.',
    noActiveShipments: 'No active border shipments yet.', liveStatus: 'CGR status',
    gpsOnline: 'GPS on', gpsUnavailable: 'GPS unavailable', late: 'Late', onTime: 'On time',
    gpsTitle: 'GPS UrTruck', etaPending: 'ETA pending', routeUnavailable: 'Route currently unavailable', lastGps: 'Last GPS', distanceLabel: 'To checkpoint', bookingCountdown: 'Until booking window', queueTimeline: 'Queue status',
    paymentStep: 'Payment', reviewStep: 'Review', queueStep: 'In queue', calledStep: 'Called', crossedStep: 'Crossed',
    checking: 'Checking', updateFailed: 'Could not refresh', retry: 'Check again', lastChecked: 'Last checked', updateStatuses: 'Refresh statuses', openBooking: 'Open booking', manageVehicle: 'Manage vehicle', undo: 'Undo', clearHistory: 'Clear history', removeHistory: 'Remove from history', savedRemoved: 'Plate removed from saved numbers.', recent: 'Recent', followStatus: 'Track status changes', following: 'Notifications on', disableNotifications: 'Turn notifications off', openShipment: 'Open shipment',
  },
  ZH: {
    myVehicle: '我的车辆', change: '切换', myBorderDeals: '我的边境运输',
    active: '进行中', cgrOnline: 'CGR 在线', cgrUnchecked: '未检查', cgrChecking: '正在检查 CGR', cgrUnavailable: 'CGR 暂不可用', selectedShipment: '已选运输',
    toCheckpoint: '距口岸', trackingOn: '跟踪已开启', openDeal: '打开交易', notificationsBlocked: '手机设置中已关闭通知。', openPhoneSettings: '打开手机设置',
    history: '状态记录', messageDriver: '联系司机', borderSituation: '边境情况',
    checkOther: '查询其他车牌', addVehicle: '添加车辆', noVehicle: '添加车辆后，UrTruck 可自动查询排队状态。',
    noActiveShipments: '暂无边境运输。', liveStatus: 'CGR 状态',
    gpsOnline: 'GPS 已开启', gpsUnavailable: 'GPS 暂不可用', late: '已延误', onTime: '未延误',
    gpsTitle: 'UrTruck GPS', etaPending: 'ETA 计算中', routeUnavailable: '路线暂不可用', lastGps: '最近 GPS', distanceLabel: '距口岸', bookingCountdown: '距预约时间', queueTimeline: '排队状态',
    paymentStep: '支付', reviewStep: '审核', queueStep: '排队中', calledStep: '已叫号', crossedStep: '已过境',
    checking: '正在查询', updateFailed: '更新失败', retry: '重新查询', lastChecked: '上次查询', updateStatuses: '更新状态', openBooking: '打开预约', manageVehicle: '管理车辆', undo: '撤销', clearHistory: '清空历史', removeHistory: '从历史中移除', savedRemoved: '车牌已从收藏中移除。', recent: '最近查询', followStatus: '跟踪状态变化', following: '通知已开启', disableNotifications: '关闭通知', openShipment: '打开运输',
  },
};
Object.assign(ROLE_COPY, withAdditionalLanguageTree(ROLE_COPY));

// The plate lookup (/borders/lookup) returns `status_raw` scraped verbatim
// from CGR's public registry HTML — always Russian, e.g. "В очереди", "Вызван".
// It also returns a fixed, finite `status` code (backend/cgr/parsers.py's
// _STATUS_MAP) that the raw text was normalized into. Displaying status_raw
// showed untranslatable Russian to every non-RU user; the code has a known,
// enumerable set of values, so it can be mapped per locale like any other
// enum instead of round-tripping CGR's scraped copy.
const LOOKUP_STATUS = {
  in_queue: { RU: 'В очереди', KK: 'Кезекте', EN: 'In queue', ZH: '排队中' },
  called: { RU: 'Вызван', KK: 'Шақырылды', EN: 'Called', ZH: '已叫号' },
  entered: { RU: 'Въехал на КПП', KK: 'КПП-ға кірді', EN: 'Entered checkpoint', ZH: '已进入口岸' },
  crossed: { RU: 'Пересёк границу', KK: 'Шекарадан өтті', EN: 'Crossed the border', ZH: '已过境' },
  revoked: { RU: 'Бронь отозвана', KK: 'Брон қайтарылды', EN: 'Booking revoked', ZH: '预约已撤销' },
  annulled: { RU: 'Бронь аннулирована', KK: 'Бронь жойылды', EN: 'Booking annulled', ZH: '预约已作废' },
  overdue: { RU: 'Бронь просрочена', KK: 'Бронь мерзімі өтті', EN: 'Booking overdue', ZH: '预约已过期' },
  waitlist_revoked: { RU: 'Отозван из листа ожидания', KK: 'Күту тізімінен алынды', EN: 'Removed from waitlist', ZH: '已从候补名单撤回' },
  waitlist_expired: { RU: 'Снят с листа ожидания по сроку', KK: 'Күту тізімінен мерзімі бойынша алынды', EN: 'Removed from waitlist after expiry', ZH: '候补资格已到期' },
  payment: { RU: 'Производится оплата', KK: 'Төлем жүргізілуде', EN: 'Payment in progress', ZH: '支付处理中' },
  not_paid: { RU: 'Оплата не произведена', KK: 'Төлем жасалмады', EN: 'Not paid', ZH: '尚未支付' },
  validating: { RU: 'Производится проверка', KK: 'Тексеру жүргізілуде', EN: 'Under review', ZH: '审核中' },
  review_failed: { RU: 'Проверка провалена', KK: 'Тексеру сәтсіз аяқталды', EN: 'Review failed', ZH: '审核未通过' },
  unknown: { RU: 'Статус уточняется', KK: 'Күйі нақтылануда', EN: 'Status pending', ZH: '状态待定' },
};
Object.assign(LOOKUP_STATUS, withAdditionalLanguageTree(LOOKUP_STATUS));
const BORDER_V3 = {
  RU: { unchecked:'Показать очередь, места и лимит', pending:'Ожидают по данным CGR', waitingArea:'Очередь на площадке', checked:'Проверено', records:'Записей по фильтру', calendar:'Календарь', retry:'Повторить проверку' },
  KK: { unchecked:'Кезек, орындар мен лимитті көрсету', pending:'CGR дерегі бойынша күтуде', waitingArea:'Алаңдағы кезек', checked:'Тексерілді', records:'Сүзгідегі жазбалар', calendar:'Күнтізбе', retry:'Қайта тексеру' },
  EN: { unchecked:'Show queue, available slots and limit', pending:'Pending in CGR', waitingArea:'Waiting-area queue', checked:'Checked', records:'Matching records', calendar:'Calendar', retry:'Check again' },
  ZH: { unchecked:'查看排队、空位和限额', pending:'CGR 待通行', waitingArea:'等候区排队', checked:'已检查', records:'筛选结果', calendar:'日历', retry:'重新检查' },
  TR: { unchecked:'Sırayı, boş yerleri ve limiti göster', pending:'CGR’de bekleyen', waitingArea:'Bekleme alanı sırası', checked:'Kontrol edildi', records:'Filtrelenen kayıtlar', calendar:'Takvim', retry:'Tekrar kontrol et' },
  UZ: { unchecked:'Navbat, bo‘sh joylar va limitni ko‘rsatish', pending:'CGR bo‘yicha kutilmoqda', waitingArea:'Kutish maydonidagi navbat', checked:'Tekshirildi', records:'Filtrdagi yozuvlar', calendar:'Taqvim', retry:'Qayta tekshirish' },
  KY: { unchecked:'Кезекти, бош орундарды жана лимитти көрсөтүү', pending:'CGR боюнча күтүп жаткандар', waitingArea:'Аянтчадагы кезек', checked:'Текшерилди', records:'Чыпкадагы жазуулар', calendar:'Календарь', retry:'Кайра текшерүү' },
  TG: { unchecked:'Навбат, ҷойҳои холӣ ва лимитро нишон диҳед', pending:'Мунтазирон аз рӯи CGR', waitingArea:'Навбати майдонча', checked:'Санҷида шуд', records:'Сабтҳои филтршуда', calendar:'Тақвим', retry:'Аз нав санҷидан' },
  BE: { unchecked:'Паказаць чаргу, вольныя месцы і ліміт', pending:'Чакаюць паводле CGR', waitingArea:'Чарга на пляцоўцы', checked:'Праверана', records:'Запісы паводле фільтра', calendar:'Каляндар', retry:'Праверыць зноў' },
};
const PLATE_WATCH_COPY = {
  RU: { on: 'Отслеживать номер', off: 'Отключить отслеживание номера', help: 'Уведомления зависят от полноты данных CGR. Если броней несколько, выберите нужную.', error: 'Не удалось подтвердить состояние отслеживания. Обновите экран.' },
  KK: { on: 'Нөмірді қадағалау', off: 'Нөмірді қадағалауды өшіру', help: 'Хабарламалар CGR деректерінің толықтығына байланысты. Бірнеше бронь болса, керектісін таңдаңыз.', error: 'Қадағалау күйін растау мүмкін болмады. Бетті жаңартыңыз.' },
  EN: { on: 'Track plate', off: 'Stop tracking plate', help: 'Alerts depend on the completeness of CGR data. If there are multiple bookings, select one.', error: 'Could not confirm tracking status. Refresh the screen.' },
  ZH: { on: '跟踪车牌', off: '停止跟踪车牌', help: '通知取决于 CGR 数据的完整性。如有多个预约，请选择具体预约。', error: '无法确认跟踪状态，请刷新页面。' },
  TR: { on: 'Plakayı takip et', off: 'Plaka takibini kapat', help: 'Bildirimler CGR verilerinin eksiksizliğine bağlıdır. Birden fazla rezervasyon varsa birini seçin.', error: 'Takip durumu doğrulanamadı. Ekranı yenileyin.' },
  UZ: { on: 'Raqamni kuzatish', off: 'Raqam kuzatuvini o‘chirish', help: 'Bildirishnomalar CGR ma’lumotlari to‘liqligiga bog‘liq. Bir nechta bron bo‘lsa, keraklisini tanlang.', error: 'Kuzatuv holatini tasdiqlab bo‘lmadi. Sahifani yangilang.' },
  KY: { on: 'Номерди көзөмөлдөө', off: 'Номерди көзөмөлдөөнү өчүрүү', help: 'Билдирүүлөр CGR маалыматтарынын толуктугуна көз каранды. Бир нече бронь болсо, керектүүсүн тандаңыз.', error: 'Көзөмөлдүн абалын ырастоо мүмкүн болгон жок. Баракты жаңыртыңыз.' },
  TG: { on: 'Пайгирии рақам', off: 'Хомӯш кардани пайгирии рақам', help: 'Огоҳиномаҳо аз пуррагии маълумоти CGR вобастаанд. Агар бронҳо чандто бошанд, яки лозимиро интихоб кунед.', error: 'Ҳолати пайгирӣ тасдиқ нашуд. Саҳифаро нав кунед.' },
  BE: { on: 'Адсочваць нумар', off: 'Выключыць адсочванне нумара', help: 'Апавяшчэнні залежаць ад паўнаты даных CGR. Калі броняў некалькі, выберыце патрэбную.', error: 'Не ўдалося пацвердзіць стан адсочвання. Абнавіце экран.' },
};
const BOARD_STATUS_CODES = { Pending:'in_queue', Called:'called', LetIned:'entered', AllowedToCross:'crossed', Cancelled:'revoked', Annuled:'annulled', Overdue:'overdue', WaitCancelled:'waitlist_revoked', WaitExpired:'waitlist_expired', WaitingPayment:'payment', NotPaid:'not_paid', Validating:'validating', ReviewFailed:'review_failed' };
function boardStatusCode(raw, options) {
  const match = options.find(item => item.label === raw || item.code === raw);
  return BOARD_STATUS_CODES[match?.code] || 'unknown';
}
function statusColors(code, dark) {
  if (code === 'crossed') return dark ? ['#234233','#83E6AE'] : ['#E3F1E9','#126B4A'];
  if (['called','entered'].includes(code)) return dark ? ['#23354B','#A6CFFF'] : ['#E7F0FF','#245BA2'];
  if (['revoked','annulled','overdue','waitlist_revoked','waitlist_expired','review_failed','not_paid'].includes(code)) return dark ? ['#4A2927','#FFB4A9'] : ['#FBEAE6','#9B3C29'];
  if (['in_queue','payment'].includes(code)) return dark ? ['#453521','#FFD29B'] : ['#FFF0D9','#87530F'];
  return dark ? ['#333C38','#D1DBD5'] : ['#EFF2EF','#526B69'];
}
function lookupStatusLabel(code, lang) {
  const entry = LOOKUP_STATUS[code] || LOOKUP_STATUS.unknown;
  return entry[lang] || entry.RU;
}

function normalizePlate(value) { return String(value || '').trim().toUpperCase().replace(/[\s-]+/g, ''); }
function jsonArray(raw) { if (!raw) return []; try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; } }
// Only the configured isolated TEST ingress requires a real session for
// public catalogue reads. Preserve production and explicitly scoped tokens.
async function fetchWithBorderTestAuth(url, options) {
  if (!IS_ISOLATED_TESTFLIGHT || !url.startsWith(`${API_BASE}/`)) return fetch(url, options);
  const headers = new Headers(options?.headers);
  if (headers.has('Authorization')) return fetch(url, options);
  const token = await storage.get('ur_reg_token').catch(() => null);
  if (!token) return fetch(url, options);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(url, { ...options, headers });
}
async function fetchJson(url, options) {
  const response = await fetchWithBorderTestAuth(url, options);
  let body = {};
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new Error(body?.detail || `HTTP ${response.status}`);
  return body;
}
function localeFor(lang) { return lang === 'KK' ? localizeUiText('kk-KZ', lang) : lang === 'EN' ? localizeUiText('en-GB', lang) : lang === 'ZH' ? localizeUiText('zh-CN', lang) : localizeUiText('ru-RU', lang); }
function formatDate(iso, lang) {
  if (!iso) return '—';
  const date = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(date.getTime())) return iso;
  try { return new Intl.DateTimeFormat(localeFor(lang), { day: 'numeric', month: 'long' }).format(date); } catch { return iso; }
}
function formatShortDate(iso, lang) {
  if (!iso) return '—';
  const date = new Date(`${iso}T12:00:00`);
  try { return new Intl.DateTimeFormat(localeFor(lang), { day: 'numeric', month: 'short' }).format(date); } catch { return iso; }
}
// Keep the checkpoint's wall-clock time and timezone, not the device's local offset.
function formatQueueWindow(value) {
  if (!value) return '—';
  const raw = String(value);
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/);
  if (!iso) return raw;
  const [, year, month, day, hour, minute, offset] = iso;
  return `${day}.${month}.${year} · ${hour}:${minute}${offset ? ' UTC' + (offset === 'Z' ? '+00:00' : offset) : ''}`;
}
function formatSourceTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
function formatUtcSourceTimestamp(value, lang) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  try { return `${new Intl.DateTimeFormat(localeFor(lang), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date)} UTC`; } catch { return `${date.toISOString()} UTC`; }
}
function formatDistance(distanceM, lang = 'RU') {
  const value = Number(distanceM);
  if (!Number.isFinite(value) || value <= 0) return null;
  const units = lang === 'EN' ? { m: localizeUiText('m', lang), km: localizeUiText('km', lang) } : lang === 'ZH' ? { m: localizeUiText('米', lang), km: localizeUiText('公里', lang) } : { m: localizeUiText('м', lang), km: localizeUiText('км', lang) };
  return value < 1000 ? `${Math.round(value)} ${units.m}` : `${Math.round(value / 100) / 10} ${units.km}`;
}
function formatDuration(durationS, lang = 'RU') {
  const minutes = Math.max(1, Math.round(Number(durationS) / 60));
  if (!Number.isFinite(minutes)) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const unit = withAdditionalLanguages({
    RU: { h: 'ч', m: 'мин' }, KK: { h: 'сағ', m: 'мин' },
    EN: { h: 'h', m: 'min' }, ZH: { h: '小时', m: '分钟' },
  })[lang] || { h: 'ч', m: 'мин' };
  return hours ? `${hours} ${unit.h}${rest ? ` ${rest} ${unit.m}` : ''}` : `${rest} ${unit.m}`;
}
function parseQueueWindowStart(value) {
  if (!value) return null;
  const raw = String(value).trim();
  const cgr = raw.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
  if (cgr) {
    const [, day, month, year, hour, minute] = cgr;
    const parsed = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
function bookingCountdown(value, lang, now = Date.now()) {
  const target = parseQueueWindowStart(value);
  if (!target) return null;
  const seconds = Math.round((target.getTime() - now) / 1000);
  return seconds > 0 ? formatDuration(seconds, lang) : null;
}

// The nearest booking fields are also official backend data. Defensively merge
// them into the horizontal calendar so the hero can never say "20 Sep" while
// the carousel visually ends on "17 Sep" because an upstream grid omitted a row.
export function completeBookingCalendar(live) {
  if (!live) return [];
  const byDate = new Map();
  for (const row of Array.isArray(live.booking_calendar) ? live.booking_calendar : []) {
    if (row?.date) byDate.set(row.date, { ...row });
  }
  if (live.nearest_booking && !byDate.has(live.nearest_booking)) {
    byDate.set(live.nearest_booking, {
      date: live.nearest_booking,
      standard_free: live.nearest_booking_free ?? null,
      premium_free: null,
      is_day_off: false,
    });
  }
  if (live.nearest_premium_booking) {
    const current = byDate.get(live.nearest_premium_booking) || {
      date: live.nearest_premium_booking, standard_free: null, premium_free: null, is_day_off: false,
    };
    if (current.premium_free == null) current.premium_free = live.nearest_premium_free ?? null;
    byDate.set(live.nearest_premium_booking, current);
  }
  return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export default function QueueScreenLazyV2({ navigation, route }) {
  const { theme: themeBase, isDark } = useTheme();
  const v1Base = useV1Colors();
  const ceramic = useDriverCeramicColors();
  const { t, lang, sp } = useI18n();
  const L = COPY[lang] || COPY.RU;
  const R = ROLE_COPY[lang] || ROLE_COPY.RU;
  const V = BORDER_V3[lang] || BORDER_V3.EN;
  const PW = PLATE_WATCH_COPY[lang] || PLATE_WATCH_COPY.EN;
  const calendarActions = BORDER_CALENDAR_TEXT.actions[lang] || BORDER_CALENDAR_TEXT.actions.EN;
  const { session } = useAuth();
  // Stack/tab routes can retain the previous role after a profile switch.
  // Use the authenticated account's role, as Profile and My Work already do.
  const role = sessionRole(session, route?.params?.role || 'driver');
  const isDriver = role === 'driver';
  const activeColor = isDark ? '#55D69D' : '#13845D';
  const primaryColor = '#13845D';
  const selectedTabBackground = isDark ? '#233D30' : '#E3F1E9';
  const v1 = isDark ? v1Base : { ...(isDriver ? ceramic : v1Base), bg: '#F4F0E8', surfaceMuted: '#F4F0E8' };
  const theme = isDriver ? {
    ...themeBase,
    bg: ceramic.bg,
    card: ceramic.surface,
    surface: ceramic.surface,
    text: ceramic.text,
    textMuted: ceramic.textMuted,
    textDim: ceramic.textDim,
    border: ceramic.border,
  } : themeBase;
  const borderTheme = isDark ? themeBase : { ...theme, bg: '#F4F0E8', card: '#FFFFFF', surface: '#FFFFFF', text: '#183C3D', textMuted: '#526B69', textDim: '#617673', border: '#DCE4DE' };
  const { requireLevel } = useVerificationGate();
  const accountScope = session?.user?.id ? `${String(session.user.id)}:${role}` : null;
  const accountScopeRef = useRef(accountScope);
  accountScopeRef.current = accountScope;
  const scopedFavoritesKey = accountScope ? `${FAVORITES_KEY}:${accountScope}` : null;
  const scopedRecentKey = accountScope ? `${RECENT_LOOKUPS_KEY}:${accountScope}` : null;

  const [catalog, setCatalog] = useState([]);
  const [countries, setCountries] = useState([]);
  const [selectedCountry, setSelectedCountry] = useState(DEFAULT_COUNTRY);
  const [selectedId, setSelectedId] = useState(null);
  const [liveById, setLiveById] = useState({});
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState('');
  const [liveStatus, setLiveStatus] = useState('unchecked');
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [favorites, setFavorites] = useState([]);
  const [plate, setPlate] = useState('');
  const [lookup, setLookup] = useState(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [vehicleLookupByPlate, setVehicleLookupByPlate] = useState({});
  const [vehicleLookupLoading, setVehicleLookupLoading] = useState({});
  const [manualLookup, setManualLookup] = useState(null);
  const [manualLookupLoading, setManualLookupLoading] = useState(false);
  const [privateContext, setPrivateContext] = useState({ vehicles: [], deals: [], trips: [] });
  const [contextToken, setContextToken] = useState(null);
  const contextTokenRef = useRef(contextToken);
  contextTokenRef.current = contextToken;
  const [contextLoading, setContextLoading] = useState(true);
  const [canonicalContext, setCanonicalContext] = useState(false);
  const [watchEnabled, setWatchEnabled] = useState(false);
  const [watchPlates, setWatchPlates] = useState([]);
  const [watchBookingByPlate, setWatchBookingByPlate] = useState({});
  const [plateWatchBusy, setPlateWatchBusy] = useState(false);
  const [plateWatchError, setPlateWatchError] = useState('');
  const plateWatchOperation = useRef(null);
  const watchLoadGeneration = useRef(0);
  const [notificationPermission, setNotificationPermission] = useState('unknown');
  const [selectedVehicleId, setSelectedVehicleId] = useState(null);
  const [selectedDealId, setSelectedDealId] = useState(null);
  const [showManualLookup, setShowManualLookup] = useState(false);
  const [screenMode, setScreenMode] = useState('vehicles');
  const [showCheckpointDetail, setShowCheckpointDetail] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState(null);
  const [driverChecklist, setDriverChecklist] = useState({});
  const [clockNow, setClockNow] = useState(Date.now());
  const [detailReturnMode, setDetailReturnMode] = useState('vehicles');
  const [notificationBooking, setNotificationBooking] = useState(null);
  const [bookingTariff, setBookingTariff] = useState('standard');
  const [calendarMonth, setCalendarMonth] = useState(null);
  const [expandedCalendar, setExpandedCalendar] = useState(false);
  const [boardResult, setBoardResult] = useState(null);
  const [boardBooking, setBoardBooking] = useState(null);
  const [boardBookingLoading, setBoardBookingLoading] = useState(false);
  const [boardOptions, setBoardOptions] = useState([]);
  const [boardPicker, setBoardPicker] = useState(null);
  const [boardDraft, setBoardDraft] = useState([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState('');
  const [boardQuery, setBoardQuery] = useState({ checkpoint: null, plate: '', statuses: [], page: 1 });
  const [boardPlate, setBoardPlate] = useState('');
  const [boardRefresh, setBoardRefresh] = useState(0);
  const boardRequest = useRef(0);
  const [reminderPrefs, setReminderPrefs] = useState(null);
  const [reminderError, setReminderError] = useState('');
  const [reminderBusy, setReminderBusy] = useState(false);
  const reminderRequest = useRef(0);

  useEffect(() => {
    if (screenMode !== 'bookingDetail') return undefined;
    const timer = setInterval(() => setClockNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [screenMode]);

  useEffect(() => {
    const bookingId = selectedBooking?.booking_id;
    if (!accountScope || !bookingId) {
      setDriverChecklist({});
      return undefined;
    }
    let active = true;
    setDriverChecklist({});
    storage.get(`ur_border_driver_checklist_v1:${accountScope}:${bookingId}`)
      .then((raw) => {
        if (!active) return;
        try { setDriverChecklist(raw ? JSON.parse(raw) : {}); } catch { setDriverChecklist({}); }
      }).catch(() => { if (active) setDriverChecklist({}); });
    return () => { active = false; };
  }, [accountScope, selectedBooking?.booking_id]);


  const [recentLookups, setRecentLookups] = useState([]);
  const [savedPlates, setSavedPlates] = useState(null);
  const [savedPlateError, setSavedPlateError] = useState(false);
  const [savedPlateBusy, setSavedPlateBusy] = useState(false);
  const [removedSavedPlate, setRemovedSavedPlate] = useState(null);
  const savedPlateScope = useRef(null);

  useEffect(() => {
    const scope = { busy: false };
    savedPlateScope.current = scope;
    setSavedPlates(null);
    setSavedPlateError(false);
    setSavedPlateBusy(false);
    if (contextToken) {
      fetchJson(trackedPlatesUrl, { headers: { Authorization: `Bearer ${contextToken}` } }).then((data) => {
        if (savedPlateScope.current === scope) {
          setSavedPlates({ token: contextToken, plates: data.favorites.map((item) => normalizePlate(item.item_id)).filter(Boolean) });
        }
      }).catch(() => {
        if (savedPlateScope.current === scope) setSavedPlateError(true);
      });
    }
    return () => { savedPlateScope.current = null; };
  }, [contextToken]);

  const currentSavedPlates = savedPlates?.token === contextToken ? savedPlates.plates : null;
  const toggleSavedPlate = async (number) => {
    const scope = savedPlateScope.current;
    if (!currentSavedPlates || !scope || scope.busy || number.length < 3) return false;
    scope.busy = true;
    setSavedPlateBusy(true);
    setSavedPlateError(false);
    const saved = currentSavedPlates.includes(number);
    try {
      const headers = { Authorization: `Bearer ${contextToken}`, 'Content-Type': 'application/json' };
      if (saved) {
        await fetchJson(`${trackedPlatesUrl}&item_id=${encodeURIComponent(number)}`, { method: 'DELETE', headers });
      } else {
        await fetchJson(favoritesUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ item_type: TRACKED_PLATE_TYPE, item_id: number }),
        });
      }
    } catch {
      if (savedPlateScope.current === scope) setSavedPlateError(true);
      return false;
    } finally {
      if (savedPlateScope.current === scope) {
        scope.busy = false;
        setSavedPlateBusy(false);
      }
    }
    if (savedPlateScope.current !== scope) return false;
    setSavedPlates({
      token: contextToken,
      plates: saved ? currentSavedPlates.filter((item) => item !== number) : [number, ...currentSavedPlates],
    });
    return true;
  };

  const renderSavedPlateButton = (number, allowRemove = false) => {
    if (!currentSavedPlates || number.length < 3) return null;
    const saved = currentSavedPlates.includes(number);
    const disabled = savedPlateBusy || (saved && !allowRemove);
    return <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={saved ? (allowRemove ? L.removePlate : L.savedLabel) : L.savePlate}
      accessibilityState={{ selected: saved, disabled }}
      disabled={disabled}
      onPress={() => { toggleSavedPlate(number).then((ok) => { if (ok) setRemovedSavedPlate(saved ? number : null); }); }}
      style={[s.secondaryDealAction, { minHeight: 40, marginTop: 6, borderColor: borderTheme.border, alignSelf: "flex-start" }]}
      testID="border-save-plate"
    ><Feather name="map-pin" size={16} color={saved ? activeColor : borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: saved ? activeColor : borderTheme.text }]}>{saved ? (allowRemove ? L.removePlate : L.savedLabel) : L.savePlate}</Text></TouchableOpacity>;
  };
  const [roadRoute, setRoadRoute] = useState(null);
  const [roadRouteLoading, setRoadRouteLoading] = useState(false);
  const liveRequest = useRef(0);
  const lookupRequest = useRef({});
  const initialVehicleChecks = useRef('');
  const manualRequest = useRef(0);
  const scrollRef = useRef(null);

  const countryName = useCallback((code) => {
    const normalizedCode = String(code || '').trim().toUpperCase();
    const meta = COUNTRY[normalizedCode] || withAdditionalLanguages({ RU: normalizedCode, KK: normalizedCode, EN: normalizedCode, ZH: normalizedCode });
    return meta[lang] || meta.RU || normalizedCode;
  }, [lang]);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError('');
    try {
      const data = await fetchJson(`${BASE}/catalog`);
      const nextCatalog = Array.isArray(data?.checkpoints) ? data.checkpoints : [];
      setCatalog(nextCatalog);
      setCountries(Array.isArray(data?.countries) ? data.countries : []);
      if (!nextCatalog.length) setCatalogError(L.sourceError);
    } catch {
      setCatalogError(L.sourceError);
    } finally { setCatalogLoading(false); }
  }, [L.sourceError]);

  useEffect(() => {
    loadCatalog().catch(() => setCatalogLoading(false));
  }, [loadCatalog]);

  useEffect(() => {
    const bookingId = route?.params?.borderBookingId;
    if (!bookingId || !contextToken) return undefined;
    const ownerScope = accountScopeRef.current;
    let active = true;
    fetchJson(BASE + '/booking-reminders/' + encodeURIComponent(bookingId), {
      headers: { Authorization: `Bearer ${contextToken}` },
    }).then((data) => {
      if (!active || ownerScope !== accountScopeRef.current || data?.booking_id !== bookingId || !data?.plate || !data?.checkpoint || !data?.queue_datetime) return;
      const booking = {
        booking_id: data.booking_id, plate: data.plate, checkpoint: data.checkpoint,
        queue_datetime: data.queue_datetime, status: data.status || 'unknown',
        checked_at: null, checked_range: null, source: 'cgr_public_registry',
      };
      setSelectedBooking(booking);
      setNotificationBooking(booking);
      setDetailReturnMode('vehicles');
      setScreenMode('bookingDetail');
      navigation.setParams({ borderBookingId: undefined });
    }).catch(() => {
      if (active && ownerScope === accountScopeRef.current) setReminderError(({ RU: 'Не удалось повторно проверить доступ к брони.', KK: 'Броньге қолжетімділікті қайта тексеру мүмкін болмады.', EN: 'Could not re-check access to this booking.', ZH: '无法重新验证此预约的访问权限。' })[lang]);
    });
    return () => { active = false; };
  }, [route?.params?.borderBookingId, contextToken, accountScope, lang, navigation]);

  useEffect(() => {
    if (screenMode !== 'notifications' || !notificationBooking?.booking_id || !contextToken) {
      setReminderPrefs(null);
      setReminderError('');
      return undefined;
    }
    const requestId = ++reminderRequest.current;
    const ownerScope = accountScopeRef.current;
    setReminderPrefs(null);
    setReminderError('');
    fetchJson(BASE + '/booking-reminders/' + encodeURIComponent(notificationBooking.booking_id), {
      headers: { Authorization: `Bearer ${contextToken}` },
    }).then((data) => {
      if (requestId === reminderRequest.current && ownerScope === accountScopeRef.current) setReminderPrefs(data);
    }).catch(() => {
      if (requestId === reminderRequest.current && ownerScope === accountScopeRef.current) setReminderError(({ RU: 'Не удалось загрузить настройки с сервера', KK: 'Серверден параметрлерді жүктеу мүмкін болмады', EN: 'Could not load settings from server', ZH: '无法从服务器加载设置' })[lang] || 'Could not load settings');
    });
    return () => { if (requestId === reminderRequest.current) reminderRequest.current += 1; };
  }, [screenMode, notificationBooking?.booking_id, contextToken, accountScope, lang]);

  const saveBookingReminderChoice = async (minutes) => {
    if (!contextToken || !notificationBooking?.booking_id || reminderBusy) return;
    const currentOptions = reminderPrefs?.options || [];
    const enabled = new Set(currentOptions.filter((option) => option.enabled).map((option) => option.minutes));
    if (enabled.has(minutes)) enabled.delete(minutes); else enabled.add(minutes);
    const ownerScope = accountScopeRef.current;
    setReminderBusy(true);
    setReminderError('');
    try {
      const confirmed = await fetchJson(BASE + '/booking-reminders', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${contextToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          booking_id: notificationBooking.booking_id,
          plate: notificationBooking.plate,
          checkpoint: notificationBooking.checkpoint,
          queue_datetime: notificationBooking.queue_datetime,
          status: notificationBooking.status,
          lead_minutes: [...enabled],
        }),
      });
      if (ownerScope === accountScopeRef.current && confirmed?.booking_id === notificationBooking.booking_id) setReminderPrefs(confirmed);
    } catch {
      if (ownerScope === accountScopeRef.current) setReminderError(({ RU: 'Не удалось сохранить. Серверные настройки не изменены.', KK: 'Сақтау мүмкін болмады. Сервер параметрлері өзгерген жоқ.', EN: 'Could not save. Server settings were not changed.', ZH: '保存失败，服务器设置未更改。' })[lang] || 'Could not save settings');
    } finally {
      if (ownerScope === accountScopeRef.current) setReminderBusy(false);
    }
  };

  const reminderLabels = {
    10080: { RU: 'За 7 дней', KK: '7 күн бұрын', EN: '7 days before', ZH: '提前 7 天' },
    2880: { RU: 'За 48 часов', KK: '48 сағат бұрын', EN: '48 hours before', ZH: '提前 48 小时' },
    1440: { RU: 'За 24 часа', KK: '24 сағат бұрын', EN: '24 hours before', ZH: '提前 24 小时' },
    720: { RU: 'За 12 часов', KK: '12 сағат бұрын', EN: '12 hours before', ZH: '提前 12 小时' },
    120: { RU: 'За 2 часа', KK: '2 сағат бұрын', EN: '2 hours before', ZH: '提前 2 小时' },
    60: { RU: 'За 1 час', KK: '1 сағат бұрын', EN: '1 hour before', ZH: '提前 1 小时' },
  };
  const reminderStatusLabels = {
    pending: { RU: 'Сохранено · запланировано', KK: 'Сақталды · жоспарланды', EN: 'Saved · scheduled', ZH: '已保存 · 已计划' },
    queued: { RU: 'В очереди на отправку', KK: 'Жіберу кезегінде', EN: 'Queued for sending', ZH: '等待发送' },
    sent: { RU: 'Принято push-провайдером; доставка на телефон не подтверждена', KK: 'Push провайдері қабылдады; телефонға жеткізу расталмады', EN: 'Accepted by push provider; handset delivery is unconfirmed', ZH: '推送服务商已接收；尚未确认手机送达' },
    disabled: { RU: 'Отключено', KK: 'Өшірулі', EN: 'Off', ZH: '已关闭' },
    cancelled: { RU: 'Отключено', KK: 'Өшірулі', EN: 'Off', ZH: '已关闭' },
    skipped_past: { RU: 'Срок напоминания уже прошёл', KK: 'Еске салу уақыты өтіп кетті', EN: 'Reminder time has passed', ZH: '提醒时间已过' },
    failed: { RU: 'Ошибка отправки', KK: 'Жіберу қатесі', EN: 'Sending failed', ZH: '发送失败' },
  };
  const assistantCopy = {
    title: { RU: 'Помощник водителя', KK: 'Жүргізуші көмекшісі', EN: 'Driver checklist', ZH: '司机准备清单' },
    note: { RU: 'Личные отметки для подготовки. UrTruck не проверяет эти документы.', KK: 'Дайындыққа арналған жеке белгілер. UrTruck бұл құжаттарды тексермейді.', EN: 'Personal preparation notes. UrTruck has not verified these documents.', ZH: '个人准备记录。UrTruck 未核验这些文件。' },
    booking: { RU: 'Проверить бронь в CarGoRuqsat', KK: 'Броньді CarGoRuqsat-та тексеру', EN: 'Check booking in CarGoRuqsat', ZH: '在 CarGoRuqsat 核对预约' },
    vehicle: { RU: 'Документы на машину', KK: 'Көлік құжаттары', EN: 'Vehicle documents', ZH: '车辆文件' },
    cargo: { RU: 'Документы на груз', KK: 'Жүк құжаттары', EN: 'Cargo documents', ZH: '货物文件' },
    insurance: { RU: 'Страхование', KK: 'Сақтандыру', EN: 'Insurance', ZH: '保险' },
    permits: { RU: 'Разрешения', KK: 'Рұқсаттар', EN: 'Permits', ZH: '许可证' },
    trip: { RU: 'Подготовка к выезду', KK: 'Жолға дайындық', EN: 'Pre-departure checks', ZH: '出发准备' },
  };
  const assistantSteps = ['booking', 'vehicle', 'cargo', 'insurance', 'permits', 'trip'];
  const toggleDriverChecklist = async (key) => {
    const next = { ...driverChecklist, [key]: !driverChecklist[key] };
    setDriverChecklist(next);
    if (accountScope && selectedBooking?.booking_id) {
      await storage.set(`ur_border_driver_checklist_v1:${accountScope}:${selectedBooking.booking_id}`, JSON.stringify(next)).catch(() => {});
    }
  };

  useEffect(() => {
    navigation.setParams({ hideBorderGlobalNav: ['bookingDetail', 'calendar', 'notifications'].includes(screenMode) });
  }, [screenMode, navigation]);

  useEffect(() => {
    if (!['bookingDetail', 'calendar', 'notifications'].includes(screenMode)) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setScreenMode(screenMode === 'notifications' ? 'bookingDetail' : screenMode === 'calendar' ? 'checkpoints' : detailReturnMode);
      return true;
    });
    return () => subscription?.remove?.();
  }, [screenMode, detailReturnMode]);

  useLayoutEffect(() => {
    setFavorites([]);
    setRecentLookups([]);
    setVehicleLookupByPlate({});
    setVehicleLookupLoading({});
    setLookup(null);
    setManualLookup(null);
    setSelectedBooking(null);
    setNotificationBooking(null);
    setReminderPrefs(null);
    setReminderError('');
    setScreenMode('vehicles');
    setSavedPlates(null);
    setRemovedSavedPlate(null);
    setBoardBooking(null);
    setBoardResult(null);
    setPrivateContext({ vehicles: [], deals: [], trips: [] });
    setContextToken(null);
    setSelectedVehicleId(null);
    setSelectedDealId(null);
    setWatchPlates([]);
    setWatchBookingByPlate({});
    setManualLookupLoading(false);
    setContextLoading(true);
    lookupRequest.current = {};
    manualRequest.current += 1;
    boardRequest.current += 1;
    if (!accountScope || !scopedFavoritesKey || !scopedRecentKey) return undefined;
    let current = true;
    Promise.all([storage.get(scopedFavoritesKey), storage.get(scopedRecentKey)]).then(([favoriteRaw, recentRaw]) => {
      if (!current || accountScopeRef.current !== accountScope) return;
      setFavorites(jsonArray(favoriteRaw).map(String));
      setRecentLookups(jsonArray(recentRaw).slice(0, 10));
    }).catch(() => {});
    return () => { current = false; };
  }, [accountScope, scopedFavoritesKey, scopedRecentKey]);

  const loadPrivateContext = useCallback(async () => {
    const requestScope = accountScopeRef.current;
    setContextLoading(true);
    setCanonicalContext(false);
    setWatchEnabled(false);
    const applyContext = (next) => {
      if (requestScope !== accountScopeRef.current) return;
      setPrivateContext(next);
      if (isDriver) {
        const firstDeal = next.deals.find((item) => item?.plate) || next.deals[0] || null;
        const preferredVehicle = firstDeal?.vehicle_id || next.vehicles[0]?.id || null;
        setSelectedVehicleId((current) => current || preferredVehicle);
        setSelectedDealId((current) => current || firstDeal?.deal_id || null);
      } else {
        setSelectedDealId((current) => current || next.deals[0]?.deal_id || null);
      }
    };
    try {
      const token = await storage.get('ur_reg_token').catch(() => null);
      if (requestScope !== accountScopeRef.current) return;
      setContextToken(token || null);
      if (!token) {
        applyContext({ vehicles: [], deals: [], trips: [] });
        return;
      }
      try {
        const response = await fetch(`${BASE}/context`, { headers: { Authorization: `Bearer ${token}` } });
        const data = await response.json().catch(() => ({}));
        if (requestScope !== accountScopeRef.current) return;
        if (!response.ok) throw new Error(data?.detail || `HTTP ${response.status}`);
        // During a rolling deploy, the legacy /borders/{border_id} route can
        // catch the literal "context" path and return HTTP 200 with a public
        // checkpoint payload. Accept only the private role-aware contract;
        // otherwise continue into the compatibility fallback below.
        if ((data?.role === 'driver' || data?.role === 'client') && data.role !== role) {
          // A response for another role must never enter this profile's caches.
          setContextToken(null);
          applyContext({ vehicles: [], deals: [], trips: [] });
          return;
        }
        const validContext = (data?.role === 'driver' || data?.role === 'client')
          && Array.isArray(data?.vehicles)
          && Array.isArray(data?.deals)
          && Array.isArray(data?.trips);
        if (!validContext) throw new Error('invalid_border_context_contract');
        setCanonicalContext(true);
        applyContext({
          vehicles: data.vehicles,
          deals: data.deals,
          trips: data.trips,
        });
        return;
      } catch {
        // Rolling-deploy compatibility: a new mobile build may reach production
        // before /borders/context is deployed. Reconstruct the same view from
        // already-live vehicle/market APIs instead of showing an empty screen.
      }

      const activeStatuses = new Set(['accepted', 'in_progress', 'at_border', 'delivered', 'received']);
      const [vehicleResult, dashboard] = await Promise.all([
        isDriver ? vehicleAPI.list().catch(() => ({ ok: false, vehicles: [] })) : Promise.resolve({ ok: true, vehicles: [] }),
        marketAPI.myDashboard({ force: true }).catch(() => ({ my_deals: [], my_trips: [] })),
      ]);
      if (requestScope !== accountScopeRef.current) return;
      const vehicles = vehicleResult?.ok && Array.isArray(vehicleResult.vehicles) ? vehicleResult.vehicles : [];
      const rawDeals = (Array.isArray(dashboard?.my_deals) ? dashboard.my_deals : [])
        .filter((item) => activeStatuses.has(item?.status))
        .slice(0, 30);
      const deals = await Promise.all(rawDeals.map(async (item) => {
        const dealId = item?.deal_id || item?.id;
        let plate = item?.plate || item?.vehicle_plate_snapshot || null;
        let make = item?.vehicle_make_snapshot || null;
        let model = item?.vehicle_model_snapshot || null;
        let vehicleCountry = item?.vehicle_country_snapshot || null;
        if (!plate && item?.driver_id) {
          try {
            const profileResponse = await fetchWithBorderTestAuth(`${API_BASE}/market/driver-profile/${encodeURIComponent(item.driver_id)}`);
            if (profileResponse.ok) {
              const profile = await profileResponse.json();
              plate = profile?.vehicle_plate || plate;
              make = profile?.vehicle_brand || make;
            }
          } catch { /* approved-profile fallback is optional */ }
        }
        return {
          ...item, deal_id: dealId,
          plate, make, model, vehicle_country: vehicleCountry,
          driver_name: item?.driver_name || null,
        };
      }));
      if (requestScope !== accountScopeRef.current) return;
      applyContext({
        vehicles,
        deals,
        trips: Array.isArray(dashboard?.my_trips) ? dashboard.my_trips : [],
      });
    } catch {
      applyContext({ vehicles: [], deals: [], trips: [] });
    } finally {
      if (requestScope === accountScopeRef.current) setContextLoading(false);
    }
  }, [isDriver, accountScope, role]);

  useEffect(() => { loadPrivateContext(); }, [loadPrivateContext]);

  const selectedDeal = useMemo(() => {
    const byId = privateContext.deals.find((item) => String(item.deal_id) === String(selectedDealId));
    if (byId) return byId;
    return isDriver ? null : (privateContext.deals[0] || null);
  }, [privateContext.deals, selectedDealId, isDriver]);

  const selectedVehicle = useMemo(() => {
    const byId = privateContext.vehicles.find((item) => String(item.id) === String(selectedVehicleId));
    return byId || privateContext.vehicles[0] || null;
  }, [privateContext.vehicles, selectedVehicleId]);

  const activePlate = useMemo(() => {
    if (isDriver) return selectedDeal?.plate || selectedVehicle?.license_plate || '';
    return selectedDeal?.plate || '';
  }, [isDriver, selectedDeal, selectedVehicle]);
  // Async responses must compare against the current selection, not the
  // vehicle that was selected when the request started.
  const activePlateRef = useRef(activePlate);
  activePlateRef.current = activePlate;

  const countryCodes = useMemo(() => {
    const available = new Set(countries.map((item) => String(item.country || '').trim().toUpperCase()).filter(Boolean));
    const ordered = COUNTRY_ORDER.filter((code) => available.has(code) || ['CN', 'KG', 'RU'].includes(code));
    for (const code of available) if (!ordered.includes(code)) ordered.push(code);
    return ordered;
  }, [countries]);

  const visible = useMemo(() => {
    const rows = selectedCountry === 'ALL' ? catalog : catalog.filter((item) => String(item.country || '').trim().toUpperCase() === selectedCountry);
    return [...rows].sort((a, b) => {
      const af = favorites.includes(String(a.id)) ? 0 : 1;
      const bf = favorites.includes(String(b.id)) ? 0 : 1;
      return af !== bf ? af - bf
        : localizeCheckpointName(a, lang).localeCompare(localizeCheckpointName(b, lang));
    });
  }, [catalog, selectedCountry, favorites, lang]);

  const selected = useMemo(() => catalog.find((item) => String(item.id) === String(selectedId)) || null, [catalog, selectedId]);
  const live = selectedId ? liveById[String(selectedId)] : null;
  // A selected checkpoint with a failed live request must never retain the
  // optimistic "CGR online" badge. The catalogue can still be usable while
  // the actual public live source is unavailable.
  const cgrLiveAvailable = liveStatus === 'ready' && !!live && !liveError;
  const cgrStatusLabel = cgrLiveAvailable ? R.cgrOnline
    : liveStatus === 'checking' ? R.cgrChecking
      : liveStatus === 'unchecked' ? R.cgrUnchecked
        : R.cgrUnavailable;
  const calendarRows = useMemo(() => completeBookingCalendar(live), [live]);
  const calendarMonths = useMemo(
    () => [...new Set(calendarRows.map((row) => String(row.date || '').slice(0, 7)).filter((month) => /^\d{4}-\d{2}$/.test(month)))].sort(),
    [calendarRows],
  );
  const visibleCalendarRows = useMemo(
    () => calendarRows.filter((row) => !calendarMonth || String(row.date || '').startsWith(calendarMonth)),
    [calendarRows, calendarMonth],
  );
  const monthCells = useMemo(() => calendarMonthCells(calendarMonth, calendarRows), [calendarMonth, calendarRows]);
  const weekdays = useMemo(() => calendarWeekdays(lang), [lang]);
  useEffect(() => {
    if (!calendarMonths.length) { setCalendarMonth(null); return; }
    if (!calendarMonths.includes(calendarMonth)) setCalendarMonth(calendarMonths[0]);
  }, [calendarMonths, calendarMonth]);

  const openBoard = (checkpoint, number = '') => {
    setBoardPlate(number);
    setBoardQuery({ checkpoint, plate: number, statuses: [], page: 1 });
    setBoardPicker(null);
    setScreenMode('board');
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const sameCheckpoint = (first, second) => {
    const key = (name) => String(name || '').toLowerCase().replace(/[\s—–-]+/g, '');
    return key(first) === key(second);
  };
  const openVehicleOnBoard = (result) => {
    setDetailReturnMode(screenMode);
    setSelectedBooking({ ...result, checked_at: result.checked_at || manualLookup?.checked_at || lookup?.checked_at, checked_range: result.checked_range || manualLookup?.checked_range || lookup?.checked_range, plate: normalizePlate(result.plate) });
    setScreenMode('bookingDetail');
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const boardKey = JSON.stringify([boardQuery.checkpoint?.id, boardQuery.plate, boardQuery.statuses, boardQuery.page]);
  const boardData = boardResult?.key === boardKey ? boardResult.data : null;
  useEffect(() => {
    if (screenMode !== 'board' || !boardQuery.checkpoint) return undefined;
    let current = true;
    setBoardLoading(true);
    setBoardError('');
    const params = new URLSearchParams({
      checkpoint: boardQuery.checkpoint.id,
      plate: boardQuery.plate,
      page: String(boardQuery.page),
    });
    boardQuery.statuses.forEach((item) => params.append('statuses', item));
    fetchJson(BASE + '/online-board?' + params.toString())
      .then((data) => {
        if (!current) return;
        if (!Array.isArray(data?.rows) || !Array.isArray(data?.statuses)
          || !Number.isInteger(data.total) || data.page !== boardQuery.page) throw new Error('invalid_board');
        setBoardOptions(data.statuses);
        setBoardResult({ key: boardKey, data });
      })
      .catch(() => { if (current) setBoardError(L.sourceError); })
      .finally(() => { if (current) setBoardLoading(false); });
    return () => { current = false; };
  }, [screenMode, boardQuery, boardKey, L.sourceError, boardRefresh]);

  useEffect(() => {
    if (screenMode !== 'board' || normalizePlate(boardQuery.plate).length < 3) {
      setBoardBooking(null);
      setBoardBookingLoading(false);
      return undefined;
    }
    let current = true;
    setBoardBookingLoading(true);
    fetchJson(`${BASE}/lookup?plate=${encodeURIComponent(normalizePlate(boardQuery.plate))}`)
      .then((data) => { if (current) setBoardBooking(data); })
      .catch(() => { if (current) setBoardBooking({ error: true }); })
      .finally(() => { if (current) setBoardBookingLoading(false); });
    return () => { current = false; };
  }, [screenMode, boardQuery.plate]);

  useEffect(() => {
    const origin = selectedDeal?.location;
    const hasCoordinates = [origin?.lat, origin?.lng, selected?.lat, selected?.lon]
      .every((value) => value != null && String(value).trim() !== '' && Number.isFinite(Number(value)));
    const originLat = Number(origin?.lat);
    const originLng = Number(origin?.lng);
    const checkpointLat = Number(selected?.lat);
    const checkpointLng = Number(selected?.lon);
    if (!hasCoordinates) {
      setRoadRoute(null);
      setRoadRouteLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setRoadRoute(null);
    setRoadRouteLoading(true);
    routingAPI.roadRoute(
      [[originLat, originLng], [checkpointLat, checkpointLng]],
      null,
      { signal: controller.signal },
    ).then((result) => {
      if (!controller.signal.aborted) setRoadRoute(result?.ok ? result : { ok: false, detail: result?.detail });
    }).finally(() => {
      if (!controller.signal.aborted) setRoadRouteLoading(false);
    });
    return () => controller.abort();
  }, [selectedDeal?.location?.lat, selectedDeal?.location?.lng, selected?.lat, selected?.lon]);

  const loadLive = useCallback(async (checkpoint, force = false) => {
    if (!checkpoint) return;
    const request = ++liveRequest.current;
    setSelectedId(checkpoint.id);
    if (!force) setExpandedCalendar(false);
    setLiveLoading(true);
    setLiveError('');
    setLiveStatus('checking');
    try {
      const data = await fetchJson(`${BASE}/live/${encodeURIComponent(checkpoint.id)}${force ? '?force=true' : ''}`);
      if (!data || typeof data !== 'object') throw new Error('invalid_cgr_live_payload');
      if (request !== liveRequest.current) return;
      setLiveById((previous) => ({ ...previous, [String(checkpoint.id)]: data }));
      setLiveStatus('ready');
    } catch {
      if (request === liveRequest.current) { setLiveError(L.sourceError); setLiveStatus('unavailable'); }
    } finally {
      if (request === liveRequest.current) setLiveLoading(false);
    }
  }, [L.sourceError]);

  const selectCountry = useCallback((code) => {
    liveRequest.current += 1;
    setLiveLoading(false);
    setSelectedCountry(code);
    setSelectedId(null);
    setLiveError('');
    setLiveStatus('unchecked');
  }, []);

  const toggleFavoriteForId = useCallback(async (value) => {
    const id = String(value || '');
    if (!id) return;
    const next = favorites.includes(id) ? favorites.filter((value) => value !== id) : [id, ...favorites.filter((value) => value !== id)].slice(0, 12);
    if (!accountScope || !scopedFavoritesKey) return;
    setFavorites(next);
    await storage.set(scopedFavoritesKey, JSON.stringify(next));
  }, [favorites, accountScope, scopedFavoritesKey]);

  const toggleFavorite = useCallback(() => toggleFavoriteForId(selectedId), [selectedId, toggleFavoriteForId]);

  const lookupPlateValue = useCallback(async (value) => {
    const normalized = normalizePlate(value);
    if (normalized.length < 3) return null;
    const request = (lookupRequest.current[normalized] || 0) + 1;
    lookupRequest.current[normalized] = request;
    const requestScope = accountScopeRef.current;
    setVehicleLookupLoading((current) => ({ ...current, [normalized]: true }));
    if (normalizePlate(activePlateRef.current) === normalized) setLookupLoading(true);
    try {
      const result = await fetchJson(`${BASE}/lookup?plate=${encodeURIComponent(normalized)}`);
      if (request !== lookupRequest.current[normalized] || requestScope !== accountScopeRef.current) return null;
      const checked = { ...result, plate: normalized, checkedAt: new Date().toISOString(), error: false };
      setVehicleLookupByPlate((current) => ({ ...current, [normalized]: checked }));
      if (normalizePlate(activePlateRef.current) === normalized) setLookup(checked);
      return checked;
    } catch {
      if (request !== lookupRequest.current[normalized] || requestScope !== accountScopeRef.current) return null;
      setVehicleLookupByPlate((current) => {
        const previous = current[normalized];
        return { ...current, [normalized]: failedBorderLookup(previous, normalized) };
      });
      if (normalizePlate(activePlateRef.current) === normalized) setLookup((previous) => failedBorderLookup(previous, normalized));
      return null;
    } finally {
      if (request === lookupRequest.current[normalized] && requestScope === accountScopeRef.current) {
        setVehicleLookupLoading((current) => ({ ...current, [normalized]: false }));
        if (normalizePlate(activePlateRef.current) === normalized) setLookupLoading(false);
      }
    }
  }, [activePlate]);

  const searchPlate = useCallback(async (requestedPlate = plate) => {
    const normalized = normalizePlate(requestedPlate);
    if (normalized.length < 3) return;
    Keyboard.dismiss();
    const request = ++manualRequest.current;
    const requestScope = accountScopeRef.current;
    setPlate(normalized);
    const saved = privateContext.vehicles.find((item) => normalizePlate(item.license_plate || item.plate) === normalized);
    if (isDriver && saved) {
      setSelectedVehicleId(saved.id);
      setSelectedDealId(privateContext.deals.find((item) => normalizePlate(item.plate) === normalized)?.deal_id || null);
      setManualLookupLoading(true);
      const checked = await lookupPlateValue(normalized);
      if (request === manualRequest.current && requestScope === accountScopeRef.current) {
        setManualLookup(checked || vehicleLookupByPlate[normalized] || { plate: normalized, error: true });
        setManualLookupLoading(false);
      }
      return checked;
    }
    setManualLookupLoading(true);
    setManualLookup(null);
    let result;
    try { result = await fetchJson(`${BASE}/lookup?plate=${encodeURIComponent(normalized)}`); }
    catch { result = { error: true }; }
    if (request !== manualRequest.current || requestScope !== accountScopeRef.current) return;
    setManualLookup(result);
    if (result?.error) { setManualLookupLoading(false); return; }
    const nextRecent = [{ plate: normalized, status: result?.status || null, checkpoint: result?.checkpoint || null, found: Boolean(result?.found), checked_at: new Date().toISOString() }, ...recentLookups.filter((item) => normalizePlate(item?.plate) !== normalized)].slice(0, 10);
    setRecentLookups(nextRecent);
    if (scopedRecentKey) storage.set(scopedRecentKey, JSON.stringify(nextRecent)).catch(() => {});
    setManualLookupLoading(false);
  }, [plate, recentLookups, privateContext.vehicles, privateContext.deals, isDriver, activePlate, lookupPlateValue, vehicleLookupByPlate, scopedRecentKey]);

  useEffect(() => {
    const normalized = normalizePlate(activePlate);
    if (!normalized) {
      setLookup(null);
      setLookupLoading(false);
      return;
    }
    if (isDriver && vehicleLookupByPlate[normalized]) {
      setLookup(vehicleLookupByPlate[normalized]);
      setLookupLoading(Boolean(vehicleLookupLoading[normalized]));
      return;
    }
    if (isDriver && vehicleLookupLoading[normalized]) {
      setLookupLoading(true);
      return;
    }
    lookupPlateValue(normalized);
  }, [activePlate, isDriver, lookupPlateValue, vehicleLookupByPlate, vehicleLookupLoading]);

  useEffect(() => {
    setWatchEnabled(false);
    if (!contextToken) { setWatchPlates([]); setWatchBookingByPlate({}); return; }
    const requestScope = accountScopeRef.current;
    const requestToken = contextToken;
    const loadGeneration = ++watchLoadGeneration.current;
    let current = true;
    fetch(`${BASE}/watch`, { headers: { Authorization: `Bearer ${requestToken}` } })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error('watch_load_failed')))
      .then((data) => {
        if (!current || requestScope !== accountScopeRef.current || requestToken !== contextTokenRef.current || loadGeneration !== watchLoadGeneration.current) return;
        const { plates, byPlate } = notificationWatches(data?.watches);
        setWatchPlates(plates);
        setWatchBookingByPlate(byPlate);
        setWatchEnabled(plates.includes(normalizePlate(activePlate)));
      }).catch(() => { if (current && requestScope === accountScopeRef.current && requestToken === contextTokenRef.current && loadGeneration === watchLoadGeneration.current) { setWatchPlates([]); setWatchBookingByPlate({}); } });
    return () => { current = false; };
  }, [contextToken, activePlate]);

  useEffect(() => {
    let current = true;
    const refreshPermission = async () => {
      const permission = push.isNative() ? await push.nativePermission() : await push.permission();
      if (current) setNotificationPermission(permission || 'unknown');
    };
    refreshPermission().catch(() => { if (current) setNotificationPermission('unknown'); });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshPermission().catch(() => {});
    });
    return () => { current = false; subscription?.remove?.(); };
  }, []);

  useEffect(() => {
    if (!lookup?.found || !lookup?.checkpoint || !catalog.length || selectedId) return;
    const target = String(lookup.checkpoint).trim().toLowerCase();
    const match = catalog.find((item) => String(item.name_ru || item.name || '').trim().toLowerCase() === target);
    if (match) loadLive(match).catch(() => {});
  }, [lookup, catalog, selectedId, loadLive]);

  const manualOwnDeal = useMemo(() => {
    const checkedPlate = normalizePlate(manualLookup?.plate || plate);
    if (!checkedPlate) return null;
    return privateContext.deals.find((item) => normalizePlate(item?.plate) === checkedPlate) || null;
  }, [manualLookup, plate, privateContext.deals]);

  const toggleWatchForPlate = useCallback(async (value, booking = null) => {
    const normalized = normalizePlate(value);
    const requestScope = accountScopeRef.current;
    const token = contextToken;
    if (!token || normalized.length < 3 || plateWatchOperation.current) return;
    const requested = booking ? { checkpoint: String(booking.checkpoint || '').trim(), queue_datetime: String(booking.queue_datetime || '').trim() } : null;
    if (!requested?.checkpoint || !requested?.queue_datetime) return;
    const operation = {};
    plateWatchOperation.current = operation;
    watchLoadGeneration.current += 1;
    setPlateWatchBusy(true);
    setPlateWatchError('');
    const existing = watchBookingByPlate[normalized] || [];
    const rows = Array.isArray(existing) ? existing : [existing];
    const index = rows.findIndex((item) => item?.checkpoint === requested.checkpoint && item?.queue_datetime === requested.queue_datetime);
    const remove = index >= 0;
    try {
      const url = remove
        ? `${BASE}/watch?plate=${encodeURIComponent(normalized)}&checkpoint=${encodeURIComponent(requested.checkpoint)}&queue_datetime=${encodeURIComponent(requested.queue_datetime)}`
        : `${BASE}/watch`;
      const response = remove
        ? await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
        : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ plate: normalized, ...requested }) });
      if (!response.ok) throw new Error('booking_watch_failed');
      if (requestScope !== accountScopeRef.current || token !== contextTokenRef.current || plateWatchOperation.current !== operation) return;
      watchLoadGeneration.current += 1;
      const nextRows = remove ? rows.filter((_, rowIndex) => rowIndex !== index) : [...rows, requested];
      setWatchPlates((current) => nextRows.length ? [...new Set([...current, normalized])] : current.filter((item) => item !== normalized));
      setWatchBookingByPlate((current) => { const next = { ...current }; if (nextRows.length) next[normalized] = nextRows; else delete next[normalized]; return next; });
      if (normalizePlate(activePlateRef.current) === normalized) setWatchEnabled(nextRows.length > 0);
    } catch {
      if (requestScope === accountScopeRef.current && token === contextTokenRef.current && plateWatchOperation.current === operation) setPlateWatchError(PW.error);
    } finally {
      if (plateWatchOperation.current === operation) {
        plateWatchOperation.current = null;
        if (requestScope === accountScopeRef.current && token === contextTokenRef.current) setPlateWatchBusy(false);
      }
    }
  }, [contextToken, watchBookingByPlate, activePlate, PW.error]);

  useEffect(() => {
    plateWatchOperation.current = null;
    setPlateWatchBusy(false);
    setPlateWatchError('');
    return () => { plateWatchOperation.current = null; };
  }, [accountScope, contextToken]);

  const togglePlateWatch = useCallback(async (value) => {
    const number = normalizePlate(value);
    const token = contextToken;
    const requestScope = accountScopeRef.current;
    if (!token || number.length < 3 || plateWatchOperation.current) return;
    const rows = Array.isArray(watchBookingByPlate[number]) ? watchBookingByPlate[number] : [];
    const remove = rows.some((row) => !row?.checkpoint && !row?.queue_datetime);
    const operation = {};
    plateWatchOperation.current = operation;
    watchLoadGeneration.current += 1;
    setPlateWatchBusy(true);
    setPlateWatchError('');
    try {
      const request = plateWatchRequest(BASE, token, number, remove);
      const response = await fetch(request.url, request.options);
      if (!response.ok) throw new Error('plate_watch_failed');
      const data = await response.json();
      if (!Array.isArray(data?.watches)) throw new Error('plate_watch_invalid_response');
      if (requestScope !== accountScopeRef.current || token !== contextTokenRef.current || plateWatchOperation.current !== operation) return;
      watchLoadGeneration.current += 1;
      const { plates, byPlate } = notificationWatches(data.watches);
      setWatchPlates(plates);
      setWatchBookingByPlate(byPlate);
      setWatchEnabled(plates.includes(normalizePlate(activePlateRef.current)));
    } catch {
      if (requestScope === accountScopeRef.current && token === contextTokenRef.current && plateWatchOperation.current === operation) setPlateWatchError(PW.error);
    } finally {
      if (plateWatchOperation.current === operation) {
        plateWatchOperation.current = null;
        if (requestScope === accountScopeRef.current && token === contextTokenRef.current) setPlateWatchBusy(false);
      }
    }
  }, [contextToken, watchBookingByPlate, activePlate, PW.error]);

  const enableManualWatch = useCallback(() => {
    const booking = manualLookup?.bookings?.[0] || manualLookup;
    return toggleWatchForPlate(manualLookup?.plate || plate, booking);
  }, [toggleWatchForPlate, manualLookup, plate]);

  const beginVehicleSetup = useCallback(async () => {
    await storage.remove('ur_vehicle_setup_draft');
    navigation.navigate('VehicleSetupCountry', { role: 'driver', origin: 'Border' });
  }, [navigation]);

  const nearestText = live?.nearest_booking ? formatDate(live.nearest_booking, lang) : '—';
  const selectedPairParts = selected?.country === 'CN'
    ? localizeCheckpointName({ ...selected, name: live?.name || selected.name }, lang).split(/\s+[—–-]\s+/).map((part) => part.trim()).filter(Boolean)
    : [];
  const vehicleRows = isDriver
    ? (() => {
      const rows = [...privateContext.vehicles];
      const activeDealPlate = normalizePlate(selectedDeal?.plate);
      if (activeDealPlate && !rows.some((item) => normalizePlate(item?.license_plate || item?.plate) === activeDealPlate)) {
        rows.unshift({ id: selectedDeal.vehicle_id || selectedDeal.deal_id, license_plate: selectedDeal.plate, make: selectedDeal.make, model: selectedDeal.model });
      }
      return rows;
    })()
    : privateContext.deals;

  useEffect(() => {
    if (!isDriver || contextLoading) return;
    const plates = [...new Set(vehicleRows.map((item) => normalizePlate(item?.license_plate || item?.plate)).filter((value) => value.length >= 3))];
    const signature = `${contextToken || 'anonymous'}:${plates.join(',')}`;
    if (!plates.length || initialVehicleChecks.current === signature) return;
    initialVehicleChecks.current = signature;
    (async () => {
      for (let index = 0; index < plates.length; index += 3) {
        await Promise.all(plates.slice(index, index + 3).map((value) => lookupPlateValue(value)));
      }
    })();
  }, [isDriver, contextLoading, vehicleRows, contextToken, lookupPlateValue]);

  const refreshVehicleStatuses = useCallback(async () => {
    const plates = [...new Set(vehicleRows.map((item) => normalizePlate(item?.license_plate || item?.plate)).filter((value) => value.length >= 3))];
    for (let index = 0; index < plates.length; index += 3) {
      await Promise.all(plates.slice(index, index + 3).map((value) => lookupPlateValue(value)));
    }
  }, [vehicleRows, lookupPlateValue]);

  const premiumText = live?.nearest_premium_booking ? formatDate(live.nearest_premium_booking, lang) : null;

  const renderCalendarDate = (item, compact = false) => {
    if (item.blank) return <View key={item.key} style={s.dateCell}><View style={s.dateCellBlank} testID="border-calendar-empty-cell" /></View>;
    const row = item.row || item;
    const free = bookingTariff === 'standard' ? row?.standard_free : row?.premium_free;
    const numericFree = free == null ? null : Number(free);
    const hasCount = Number.isFinite(numericFree);
    const available = hasCount && numericFree > 0;
    const unavailable = hasCount && numericFree === 0;
    const content = <>
      <Text style={[s.dateText, { color: borderTheme.text }]}>{compact ? formatShortDate(item.date, lang) : Number(item.date.slice(-2))}</Text>
      {row?.is_day_off ? <Text style={[s.dateState, { fontSize: sp(10.5), color: borderTheme.textDim }]}>{compact ? L.dayOff : '×'}</Text>
        : item.missing ? <Text style={[s.dateState, { fontSize: sp(10.5), color: borderTheme.textDim }]}>{compact ? (BORDER_CALENDAR_TEXT.missing[lang] || BORDER_CALENDAR_TEXT.missing.EN) : '—'}</Text>
          : !hasCount ? <Text style={[s.dateState, { fontSize: sp(10.5), color: borderTheme.textDim }]}>{compact ? L.noData : '?'}</Text>
            : available ? <><Text style={[s.dateFree, { color: isDark ? '#72E0AE' : '#0F6B47' }]}>{numericFree}</Text>{compact ? <Text style={[s.dateState, { fontSize: sp(10.5), color: borderTheme.textMuted }]}>{L.places}</Text> : null}</>
              : <Text style={[s.dateState, { fontSize: sp(10.5), color: isDark ? '#FFB4A9' : '#9B3C29' }]}>{compact ? L.noPlaces : '0'}</Text>}
    </>;
    if (compact) return <View key={item.date} style={[s.dateCard, s.dateCardCompact, { borderColor: available ? activeColor : unavailable ? (isDark ? '#A65A52' : '#C98B8B') : borderTheme.border, backgroundColor: row?.is_day_off ? v1.bg : available ? selectedTabBackground : unavailable ? (isDark ? '#4A2927' : '#FBEAE6') : borderTheme.card }]} testID="border-booking-date-card">{content}</View>;
    return (
      <View key={item.key} style={s.dateCell}>
        {item.blank ? <View style={s.dateCellBlank} testID="border-calendar-empty-cell" /> : <View accessible accessibilityLabel={`${item.date} · ${row?.is_day_off ? L.dayOff : item.missing ? (BORDER_CALENDAR_TEXT.missing[lang] || BORDER_CALENDAR_TEXT.missing.EN) : !hasCount ? L.noData : available ? numericFree + ' ' + L.places : L.noPlaces}`} style={[s.dateCard, { borderColor: available ? activeColor : unavailable ? (isDark ? '#A65A52' : '#C98B8B') : borderTheme.border, backgroundColor: item.row?.is_day_off ? v1.bg : available ? selectedTabBackground : unavailable ? (isDark ? '#4A2927' : '#FBEAE6') : borderTheme.card }]} testID="border-booking-date-card">
          {content}
        </View>}
      </View>
    );
  };

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: v1.bg }]} edges={['top']} testID="border-screen-v2">
      {/* Plain, readable Border canvas; other sections retain their route backdrop. */}
      <RootHeader compact ceramic={isDriver} navigation={navigation} role={role} testID="queue-root-header" menuTestID="queue-root-header-menu" />
      {!["bookingDetail", "calendar", "notifications"].includes(screenMode) ? <View style={[s.screenTabs, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-screen-tabs">
        <TouchableOpacity onPress={() => setScreenMode('vehicles')} style={[s.screenTab, screenMode === 'vehicles' && { borderColor: activeColor, backgroundColor: selectedTabBackground }]} accessibilityRole="tab" accessibilityState={{ selected: screenMode === 'vehicles' }} testID="border-tab-vehicles">
          <Feather name="truck" size={18} color={screenMode === 'vehicles' ? activeColor : borderTheme.textMuted} /><Text style={[s.screenTabText, { color: screenMode === 'vehicles' ? activeColor : borderTheme.text }]}>{L.myCarsTab}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setScreenMode('checkpoints')} style={[s.screenTab, screenMode === 'checkpoints' && { borderColor: activeColor, backgroundColor: selectedTabBackground }]} accessibilityRole="tab" accessibilityState={{ selected: screenMode === 'checkpoints' }} testID="border-tab-checkpoints">
          <Feather name="map-pin" size={18} color={screenMode === 'checkpoints' ? activeColor : borderTheme.textMuted} /><Text style={[s.screenTabText, { color: screenMode === 'checkpoints' ? activeColor : borderTheme.text }]}>{L.checkpointsTab}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => { if (!boardQuery.checkpoint && selected) openBoard(selected); else setScreenMode('board'); }} style={[s.screenTab, screenMode === 'board' && { borderColor: activeColor, backgroundColor: selectedTabBackground }]} accessibilityRole="tab" accessibilityState={{ selected: screenMode === 'board' }} testID="border-tab-board"><Feather name="list" size={18} color={screenMode === 'board' ? activeColor : borderTheme.textMuted} /><Text style={[s.screenTabText, { color: screenMode === 'board' ? activeColor : borderTheme.text }]}>{({ RU: 'Табло', KK: 'Табло', EN: 'Board', ZH: '电子屏' })[lang] || 'Табло'}</Text></TouchableOpacity>
      </View> : null}

      <ScrollView ref={scrollRef} contentContainerStyle={s.content} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {screenMode === 'calendar' && selected ? <View testID="border-calendar-screen">
          <TouchableOpacity accessibilityRole="button" onPress={() => setScreenMode('checkpoints')} style={[s.secondaryDealAction, { borderColor: borderTheme.border, alignSelf: 'flex-start', marginBottom: 10 }]}><Feather name="arrow-left" size={17} color={borderTheme.text} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{calendarActions.back}</Text></TouchableOpacity>
          <Text style={[s.sectionTitle, { color: borderTheme.text }]}>{L.calendar} · {localizeCheckpointName(selected, lang)}</Text>
          <View style={[s.calendarMonthBar, { borderColor: borderTheme.border }]}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={calendarActions.previous} disabled={calendarMonths.indexOf(calendarMonth) <= 0} onPress={() => setCalendarMonth(calendarMonths[Math.max(0, calendarMonths.indexOf(calendarMonth) - 1)])} style={s.calendarMonthButton}>
              <Feather name="chevron-left" size={20} color={calendarMonths.indexOf(calendarMonth) <= 0 ? borderTheme.textDim : activeColor} />
            </TouchableOpacity>
            <Text style={[s.sectionTitleSmall, { color: borderTheme.text }]}>
              {calendarMonth ? new Intl.DateTimeFormat(localeFor(lang), { month: 'long', year: 'numeric' }).format(new Date(`${calendarMonth}-01T12:00:00`)) : L.noData}
            </Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={calendarActions.next} disabled={calendarMonths.indexOf(calendarMonth) < 0 || calendarMonths.indexOf(calendarMonth) >= calendarMonths.length - 1} onPress={() => setCalendarMonth(calendarMonths[calendarMonths.indexOf(calendarMonth) + 1])} style={s.calendarMonthButton}>
              <Feather name="chevron-right" size={20} color={calendarMonths.indexOf(calendarMonth) < 0 || calendarMonths.indexOf(calendarMonth) >= calendarMonths.length - 1 ? borderTheme.textDim : activeColor} />
            </TouchableOpacity>
          </View>
          <View style={s.chips}>{[['standard', L.standard], ['premium', L.premium]].map(([value, label]) => <TouchableOpacity key={value} accessibilityRole="button" accessibilityState={{ selected: bookingTariff === value }} onPress={() => setBookingTariff(value)} style={[s.countryChip, { borderColor: bookingTariff === value ? activeColor : borderTheme.border }]}><Text style={{ color: borderTheme.text }}>{label}</Text></TouchableOpacity>)}</View>
          {liveLoading ? <ActivityIndicator color={activeColor} testID="border-calendar-loading"/> : null}
          {liveError ? <View style={[s.errorCard,{backgroundColor:borderTheme.card}]}><Text style={[s.errorText,{color:borderTheme.textMuted}]}>{liveError}</Text><TouchableOpacity accessibilityRole="button" testID="border-calendar-retry" onPress={() => loadLive(selected,true)}><Text style={{color:activeColor}}>{V.retry}</Text></TouchableOpacity></View> : null}
          {visibleCalendarRows.length ? <>
            <View style={s.calendarGrid} testID="border-booking-calendar">
              {weekdays.map((day, index) => <View key={`weekday-${index}`} style={s.dateCell}><Text style={[s.weekdayText, { color: borderTheme.textMuted }]} testID="border-calendar-weekday">{day}</Text></View>)}
              {monthCells.map((item) => renderCalendarDate(item))}
            </View>
            <View style={s.calendarLegend}><Text style={[s.legendItem, { color: activeColor }]}>● {L.places}</Text><Text style={[s.legendItem, { color: isDark ? '#FFB4A9' : '#9B3C29' }]}>0 {L.noPlaces}</Text><Text style={[s.legendItem, { color: borderTheme.textMuted }]}>? {L.noData}</Text><Text style={[s.legendItem, { color: borderTheme.textMuted }]}>— {BORDER_CALENDAR_TEXT.missing[lang] || BORDER_CALENDAR_TEXT.missing.EN}</Text><Text style={[s.legendItem, { color: borderTheme.textDim }]}>× {L.dayOff}</Text></View>
          </> : !liveLoading && !liveError ? <Text style={[s.hint, { color: borderTheme.textMuted }]}>{L.noData}</Text> : null}
          <View style={s.contextHeader}><Text style={[s.hint, { color: borderTheme.textMuted }]}>{L.updated}: {formatUtcSourceTimestamp(live?.source_updated_at || live?.fetched_at, lang)} · CGR</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={L.refresh} testID="border-calendar-refresh" disabled={liveLoading} onPress={() => loadLive(selected,true)} style={s.iconButton}><Feather name="refresh-cw" size={18} color={activeColor} /></TouchableOpacity></View>
          <TouchableOpacity accessibilityRole="button" onPress={() => Linking.openURL('https://cgr.qoldau.kz/ru/start').catch(() => {})} style={[s.primaryDealAction, { backgroundColor: primaryColor, marginTop: 10 }]}><Feather name="external-link" size={17} color="#FFFFFF" /><Text style={s.primaryDealActionText}>{L.details}</Text></TouchableOpacity>
        </View> : null}
        {screenMode === 'notifications' && notificationBooking ? <View testID="border-notifications-screen">
          <TouchableOpacity accessibilityRole="button" onPress={() => setScreenMode('bookingDetail')} style={[s.secondaryDealAction, { borderColor: borderTheme.border, alignSelf: 'flex-start', marginBottom: 10 }]}><Feather name="arrow-left" size={17} color={borderTheme.text} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{calendarActions.back}</Text></TouchableOpacity>
          <Text style={[s.sectionTitle, { color: borderTheme.text }]}>{({ RU: 'Уведомления', KK: 'Хабарландырулар', EN: 'Notifications', ZH: '通知' })[lang] || 'Notifications'}</Text>
          <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border, marginTop: 10 }]}><Text style={[s.vehicleName, { color: borderTheme.text }]}>{notificationBooking.plate}</Text><Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{localizeCheckpointName(notificationBooking.checkpoint, lang)} · {formatQueueWindow(notificationBooking.queue_datetime)}</Text>
            <TouchableOpacity accessibilityRole="switch" disabled={plateWatchBusy} accessibilityState={{ disabled: plateWatchBusy, checked: (watchBookingByPlate[notificationBooking.plate] || []).some((saved) => saved.checkpoint === notificationBooking.checkpoint && saved.queue_datetime === notificationBooking.queue_datetime) }} onPress={() => toggleWatchForPlate(notificationBooking.plate, notificationBooking)} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 12 }]}><Feather name="bell" size={17} color={activeColor} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.followStatus}</Text></TouchableOpacity>
            {plateWatchError ? <Text style={[s.hint, { color: '#B42318' }]}>{plateWatchError}</Text> : null}
            <Text style={[s.hint, { color: borderTheme.textMuted }]}>{R.followStatus}. {notificationPermission === 'denied' ? R.notificationsBlocked : ''}</Text>
            <Text style={[s.sectionTitleSmall, { color: borderTheme.text, marginTop: 16 }]}>{({ RU: 'Напомнить о заезде', KK: 'Кіруді еске салу', EN: 'Remind me before arrival', ZH: '预约前提醒' })[lang]}</Text>
            {!notificationBooking.booking_id || !contextToken ? <Text style={[s.hint, { color: borderTheme.textMuted }]}>{({ RU: 'Для этой записи нельзя подтвердить серверную настройку напоминаний.', KK: 'Бұл жазба үшін серверлік еске салуды растау мүмкін емес.', EN: 'Server reminders cannot be confirmed for this record.', ZH: '无法为此记录确认服务器提醒。' })[lang]}</Text>
              : reminderError ? <Text accessibilityRole="alert" style={[s.hint, { color: '#A33A2B' }]}>{reminderError}</Text>
                : !reminderPrefs ? <ActivityIndicator color={activeColor} testID="border-reminders-loading" />
                  : reminderPrefs.options.map((option) => {
                    const label = reminderLabels[option.minutes]?.[lang] || reminderLabels[option.minutes]?.EN;
                    const next = option.due_at ? new Date(option.due_at).toLocaleString(localeFor(lang), { timeZone: 'Asia/Almaty', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
                    return <TouchableOpacity key={option.minutes} accessibilityRole="switch" aria-checked={!!option.enabled} accessibilityState={{ checked: !!option.enabled, disabled: reminderBusy }} disabled={reminderBusy} onPress={() => saveBookingReminderChoice(option.minutes)} style={[s.contextHeader, { minHeight: 56, borderBottomWidth: 1, borderColor: borderTheme.border }]} testID={`border-reminder-${option.minutes}`}>
                      <View style={{ flex: 1 }}>
                        <Text style={[s.lookupText, { color: borderTheme.text }]}>{label}{option.enabled && next ? ` · ${next} UTC+05:00` : ''}</Text>
                        <Text style={[s.reminderStatus, { color: option.status === 'failed' ? (isDark ? '#FFB4A9' : '#9B3C29') : borderTheme.textMuted }]}>{reminderStatusLabels[option.status]?.[lang] || reminderStatusLabels[option.status]?.EN || reminderStatusLabels.disabled[lang] || 'Off'}</Text>
                      </View>
                      <Feather name={option.enabled ? 'check-square' : 'square'} size={20} color={option.enabled ? activeColor : borderTheme.textMuted} />
                    </TouchableOpacity>;
                  })}
            {reminderBusy ? <Text style={[s.hint, { color: borderTheme.textMuted }]}>{({ RU: 'Сохраняем на сервере…', KK: 'Серверге сақталуда…', EN: 'Saving on server…', ZH: '正在保存到服务器…' })[lang]}</Text> : null}
            {notificationPermission === 'denied' ? <TouchableOpacity accessibilityRole="button" onPress={() => push.openNativeNotificationSettings()} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 8 }]}><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.openPhoneSettings}</Text></TouchableOpacity> : null}
            {push.isNative() && notificationPermission === 'denied' ? <Text style={[s.reminderStatus, { color: borderTheme.textMuted }]}>{({ RU: 'Системные push отключены.', KK: 'Жүйелік push өшірулі.', EN: 'System push notifications are disabled.', ZH: '系统推送通知已关闭。' })[lang]}</Text> : null}
          </View>
        </View> : null}
        {screenMode === 'bookingDetail' && selectedBooking ? <View testID="border-booking-detail">
          <TouchableOpacity accessibilityRole="button" onPress={() => setScreenMode(detailReturnMode)} style={[s.secondaryDealAction, { borderColor: borderTheme.border, alignSelf: 'flex-start', marginBottom: 10 }]}><Feather name="arrow-left" size={17} color={borderTheme.text} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{calendarActions.back}</Text></TouchableOpacity>
          <Text style={[s.sectionTitle, { color: borderTheme.text }]}>{R.openBooking}</Text>
          <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border, marginTop: 10 }]}>
            <Text style={[s.vehicleName, { color: borderTheme.text }]}>{selectedBooking.plate}</Text>
            {(() => { const [statusBg, statusFg] = statusColors(selectedBooking.status, isDark); return <View style={[s.statusPill, s.detailStatusPill, { backgroundColor: statusBg, alignSelf: 'flex-start' }]}><Text style={[s.statusPillText, { color: statusFg }]}>{lookupStatusLabel(selectedBooking.status, lang)}</Text></View>; })()}
            <Text style={[s.detailCheckpoint, { color: borderTheme.text }]}>{localizeCheckpointName(selectedBooking.checkpoint, lang)}</Text>
            <Text style={[s.detailBookingTime, { color: borderTheme.textMuted }]}>{formatQueueWindow(selectedBooking.queue_datetime)}</Text>
            <Text style={[s.detailCountdown, { color: borderTheme.text }]} testID="border-booking-countdown">
              {['revoked', 'annulled', 'overdue', 'entered', 'crossed'].includes(String(selectedBooking.status || '').toLowerCase())
                ? lookupStatusLabel(selectedBooking.status, lang)
                : parseQueueWindowStart(selectedBooking.queue_datetime)?.getTime() <= clockNow
                  ? (BORDER_CALENDAR_TEXT.startReached[lang] || BORDER_CALENDAR_TEXT.startReached.EN)
                  : bookingCountdown(selectedBooking.queue_datetime, lang, clockNow) || '—'}
            </Text>
            <Text style={[s.hint, { color: borderTheme.textMuted }]}>{({ RU: 'Последняя проверка', KK: 'Соңғы тексеру', EN: 'Last checked', ZH: '上次检查' })[lang] || 'Last checked'}: {formatUtcSourceTimestamp(selectedBooking.checked_at, lang)}</Text>
            <Text style={[s.hint, { color: borderTheme.textMuted }]}>{L.lookupIncomplete} {selectedBooking.checked_range ? (selectedBooking.checked_range.from + ' — ' + selectedBooking.checked_range.to) : ''}</Text>
          </View>
          <Text style={[s.hint, { color: borderTheme.textMuted }]}>{({ RU: 'Оригинальная выписка недоступна через интеграцию. Откройте официальный кабинет CarGoRuqsat.', KK: 'Түпнұсқа үзінді интеграцияда қолжетімсіз. CarGoRuqsat ресми кабинетін ашыңыз.', EN: 'The original extract is unavailable through this integration. Open the official CarGoRuqsat account.', ZH: '当前集成无法获取原始凭证，请打开 CarGoRuqsat 官方账户。' })[lang]}</Text>
          <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border, marginTop: 10 }]} testID="border-driver-assistant">
            <Text style={[s.sectionTitleSmall, { color: borderTheme.text }]}>{assistantCopy.title[lang] || assistantCopy.title.EN}</Text>
            <Text style={[s.hint, { color: borderTheme.textMuted }]}>{assistantCopy.note[lang] || assistantCopy.note.EN}</Text>
            {assistantSteps.map((key) => <TouchableOpacity key={key} accessibilityRole="checkbox" accessibilityState={{ checked: !!driverChecklist[key] }} onPress={() => toggleDriverChecklist(key)} style={[s.assistantRow, { borderBottomColor: borderTheme.border }]}>
              <Feather name={driverChecklist[key] ? 'check-square' : 'square'} size={20} color={driverChecklist[key] ? activeColor : borderTheme.textMuted} />
              <Text style={[s.lookupText, { color: borderTheme.text, flex: 1 }]}>{assistantCopy[key][lang] || assistantCopy[key].EN}</Text>
            </TouchableOpacity>)}
          </View>
          <TouchableOpacity accessibilityRole="button" onPress={() => { setNotificationBooking(selectedBooking); setScreenMode('notifications'); }} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 10 }]}><Feather name="bell" size={17} color={activeColor} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.followStatus}</Text></TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" onPress={() => { const cp = catalog.find((item) => sameCheckpoint(item.name_ru || item.name, selectedBooking.checkpoint)); if (cp) openBoard(cp, selectedBooking.plate); }} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 8 }]}><Feather name="list" size={17} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{L.openBoard}</Text></TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" onPress={() => Linking.openURL('https://cgr.qoldau.kz/ru/start').catch(() => {})} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 8 }]}><Feather name="external-link" size={17} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>CarGoRuqsat</Text></TouchableOpacity>
        </View> : null}
        {screenMode === 'board' ? <View testID="border-board-screen">
          <Text style={[s.sectionTitle, { color: borderTheme.text }]}>{L.boardTabTitle}</Text>
          <Text style={[s.source, { color: borderTheme.textMuted }]}>CarGoRuqsat</Text>
          <TouchableOpacity accessibilityRole="button" testID="border-board-checkpoint" onPress={() => setBoardPicker(boardPicker === 'checkpoint' ? null : 'checkpoint')} style={[s.vehicleSearchWrap, { borderColor: borderTheme.border }]}>
            <Text style={{ flex: 1, color: borderTheme.text }}>{boardQuery.checkpoint ? localizeCheckpointName(boardQuery.checkpoint, lang) : L.checkpoint}</Text>
            <Feather name="chevron-down" size={18} color={borderTheme.textMuted} />
          </TouchableOpacity>
          {boardPicker === 'checkpoint' ? <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={[s.boardCheckpointPicker, { borderColor: borderTheme.border, backgroundColor: borderTheme.card }]}>
            {[...new Set(catalog.map((cp) => cp.country))].map((code) => <View key={code}>
              <Text style={[s.metricLabel, s.boardPickerCountry, { color: borderTheme.textMuted }]}>{countryName(code)}</Text>
              {catalog.filter((cp) => cp.country === code).map((cp) => <TouchableOpacity key={cp.id} accessibilityRole="button" onPress={() => { setBoardQuery((value) => ({ ...value, checkpoint: cp, plate: normalizePlate(boardPlate), page: 1 })); setBoardPicker(null); }} style={[s.boardPickerOption, { borderColor: borderTheme.border }]}>
                <Text style={{ color: borderTheme.text, flex: 1 }}>{localizeCheckpointName(cp, lang)}</Text>
                <Feather name="chevron-right" size={17} color={borderTheme.textMuted} />
              </TouchableOpacity>)}
            </View>)}
          </ScrollView> : null}
          {boardQuery.checkpoint ? <>
            {boardOptions.some(item => item.code === 'Pending') ? <View style={s.boardQuickFilters}>
              {[['',L.all],['Pending',V.pending],['Called',lookupStatusLabel('called',lang)]].filter(([code])=>!code || boardOptions.some(item=>item.code===code)).map(([code,label])=>{
                const active = code ? boardQuery.statuses.length===1 && boardQuery.statuses[0]===code : !boardQuery.statuses.length;
                return <TouchableOpacity key={code||'all'} accessibilityRole="button" accessibilityState={{selected:active}} onPress={()=>setBoardQuery(value=>({...value,statuses:code?[code]:[],page:1}))} style={[s.quickFilter,{backgroundColor:active?selectedTabBackground:borderTheme.card,borderColor: active?activeColor:borderTheme.border}]}><Text style={{color:active?activeColor:borderTheme.text,fontSize:12,fontWeight:'700'}}>{label}</Text></TouchableOpacity>;
              })}
            </View> : null}
            <TouchableOpacity accessibilityRole="button" testID="border-board-statuses" disabled={!boardOptions.length} onPress={() => { setBoardDraft(boardQuery.statuses.length ? boardQuery.statuses : boardOptions.map((item) => item.code)); setBoardPicker(boardPicker === 'status' ? null : 'status'); }} style={[s.vehicleSearchWrap, { borderColor: borderTheme.border }]}>
              <Text style={{ flex: 1, color: borderTheme.text }}>{L.status} · {boardQuery.statuses.length || L.all}</Text>
              <Feather name="chevron-down" size={18} color={borderTheme.textMuted} />
            </TouchableOpacity>
            {boardPicker === 'status' ? <View>
              <TouchableOpacity accessibilityRole="button" onPress={() => setBoardDraft(boardOptions.map((item) => item.code))} style={s.vehicleListRow}><Text style={{ color: borderTheme.text }}>{L.all}</Text></TouchableOpacity>
              {boardOptions.map((item) => {
                const checked = boardDraft.includes(item.code);
                return <TouchableOpacity key={item.code} accessibilityRole="checkbox" accessibilityState={{ checked }} style={s.vehicleListRow} onPress={() => setBoardDraft((current) => {
                  return current.includes(item.code) ? current.filter((code) => code !== item.code) : [...current, item.code];
                })}>
                  <Feather name={checked ? 'check-square' : 'square'} size={18} color={activeColor} />
                  <Text style={{ flex: 1, color: borderTheme.text }}>{lang === 'RU' || !BOARD_STATUS_CODES[item.code] ? item.label : lookupStatusLabel(BOARD_STATUS_CODES[item.code],lang)}</Text>
                </TouchableOpacity>;
              })}
              <TouchableOpacity accessibilityRole="button" testID="border-board-apply" disabled={!boardDraft.length} onPress={() => { setBoardQuery((value) => ({ ...value, statuses: boardDraft.length === boardOptions.length ? [] : boardDraft, plate: normalizePlate(boardPlate), page: 1 })); setBoardPicker(null); }} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]}><Text style={{ color: borderTheme.text }}>{L.boardApply}</Text></TouchableOpacity>
            </View> : null}
            <View style={[s.vehicleSearchWrap, { borderColor: borderTheme.border }]}>
              <TextInput value={boardPlate} onChangeText={setBoardPlate} onSubmitEditing={() => setBoardQuery((value) => ({ ...value, plate: normalizePlate(boardPlate), page: 1 }))} placeholder={L.platePlaceholder} placeholderTextColor={borderTheme.textDim} autoCapitalize="characters" autoCorrect={false} maxLength={32} returnKeyType="search" style={[s.vehicleSearchInput, { color: borderTheme.text }]} testID="border-board-search" />
              <TouchableOpacity accessibilityRole="button" onPress={() => setBoardQuery((value) => ({ ...value, plate: normalizePlate(boardPlate), page: 1 }))} style={[s.secondaryDealAction, { borderColor: activeColor }]}><Text style={{ color: activeColor }}>{L.boardFind}</Text></TouchableOpacity>
            </View>
            {boardBookingLoading ? <ActivityIndicator color={activeColor} /> : null}
            {boardBooking?.error ? <Text style={[s.hint, { color: '#B42318' }]}>{L.registrySourceError}</Text> : null}
            {boardBooking?.found ? <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: activeColor }]} testID="border-board-register-booking">
              <Text style={[s.contextTitle, { color: borderTheme.text }]}>{L.bookingFound}</Text>
              {(Array.isArray(boardBooking.bookings) && boardBooking.bookings.length ? boardBooking.bookings : [boardBooking]).map((booking, index) => <View key={`${booking.checkpoint || 'checkpoint'}-${booking.queue_datetime || index}`} style={{ paddingVertical: 6 }}>
                <Text style={[s.vehicleName, { color: borderTheme.text }]}>{boardBooking.plate || boardQuery.plate} · {lookupStatusLabel(booking.status, lang)}</Text>
                <Text style={{ color: borderTheme.textMuted }}>{localizeCheckpointName(booking.checkpoint, lang)} · {formatQueueWindow(booking.queue_datetime)}</Text>
              </View>)}
            </View> : null}
            {boardLoading ? <ActivityIndicator color={activeColor} /> : null}
            {boardError ? <Text style={[s.hint, { color: '#B42318' }]}>{boardError}</Text> : null}
            {boardData ? <>
              <View style={s.contextHeader}>
                <Text style={{ color: borderTheme.text }}>{V.records}: {boardData.total} · {V.checked}: {formatSourceTime(boardData.updated_at)}</Text>
                <TouchableOpacity onPress={() => setBoardRefresh((value) => value + 1)} style={s.iconButton} accessibilityRole="button" accessibilityLabel={L.refresh}><Feather name="refresh-cw" size={17} color={activeColor} /></TouchableOpacity>
              </View>
              {!boardData.total && !boardError ? <Text style={[s.hint, { color: borderTheme.textMuted }]}>{L.boardNoMatches}</Text> : null}
              {boardData.rows.map((row, index) => { const code = boardStatusCode(row.status, boardData.statuses); const [bg, fg] = statusColors(code, isDark); return <View key={row.plate + '-' + index} style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: boardQuery.plate && normalizePlate(row.plate) === boardQuery.plate ? activeColor : borderTheme.border }]}>
                <Text style={[s.vehicleName, { color: borderTheme.text }]}>{row.plate}</Text>
                <Text style={{ color: borderTheme.textMuted }}>{localizeCheckpointName(row.checkpoint, lang)} · {row.date} · {row.slot}</Text>
                <View style={[s.statusPill, { backgroundColor: bg, alignSelf: 'flex-start', marginTop: 8 }]}><Text style={[s.statusPillText, { color: fg }]}>{code === 'unknown' ? row.status : lookupStatusLabel(code, lang)}</Text></View>
              </View>; })}
              {boardData.range_start > 0 ? <Text style={[s.source, { color: borderTheme.textMuted }]} testID="border-board-range">
                {boardData.range_start}–{boardData.range_end} {L.rangeOf} {boardData.total}
              </Text> : null}
              {boardData.page > 1 || boardData.has_next ? <View style={s.contextHeader}>
                <TouchableOpacity disabled={boardLoading || boardData.page <= 1} accessibilityLabel={L.boardPrevious} onPress={() => setBoardQuery((value) => ({ ...value, page: value.page - 1 }))} style={s.iconButton}><Feather name="chevron-left" size={20} color={borderTheme.text} /></TouchableOpacity>
                <Text style={{ color: borderTheme.text }}>{boardData.page}</Text>
                <TouchableOpacity disabled={boardLoading || !boardData.has_next} testID="border-board-next" accessibilityLabel={L.boardNext} onPress={() => setBoardQuery((value) => ({ ...value, page: value.page + 1 }))} style={s.iconButton}><Feather name="chevron-right" size={20} color={borderTheme.text} /></TouchableOpacity>
              </View> : null}
            </> : boardError ? <TouchableOpacity onPress={() => setBoardRefresh((value) => value + 1)}><Text style={{ color: activeColor }}>{L.refresh}</Text></TouchableOpacity> : null}
          </> : null}
        </View> : null}
        {screenMode === 'vehicles' ? (<>
        {isDriver ? (
          <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-driver-vehicle-card">
            <View style={[s.contextHeader, { flexDirection: 'column', alignItems: 'stretch' }]}><View style={s.contextTitleRow}><Feather name="truck" size={20} color={borderTheme.textMuted} /><Text style={[s.contextTitle, { color: borderTheme.text }]}>{L.myCarsTab}</Text></View><View style={[s.headerPills, { flexShrink: 1, width: '100%', justifyContent: 'space-between' }]}><TouchableOpacity accessibilityRole="button" onPress={refreshVehicleStatuses} style={[s.iconButton, { width: '48%', minHeight: 44, flexDirection: 'row', paddingHorizontal: 8, gap: 6 }]} testID="border-refresh-all"><Feather name="refresh-cw" size={16} color={activeColor} /><Text style={[s.source, { color: activeColor, flexShrink: 1 }]}>{R.updateStatuses}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" onPress={() => navigation.navigate('VehicleChooser', { role: 'driver', origin: 'Border' })} style={[s.iconButton, { width: '48%', minHeight: 44, flexDirection: 'row', paddingHorizontal: 8, gap: 6 }]} testID="border-manage-vehicles"><Feather name="settings" size={16} color={borderTheme.textMuted} /><Text style={[s.source, { color: borderTheme.text, flexShrink: 1 }]}>{R.manageVehicle}</Text></TouchableOpacity></View></View>

            {push.isNative() && notificationPermission === 'denied' && watchPlates.length > 0 ? <View style={[s.contextHeader, { backgroundColor: '#FFF4E5', borderRadius: 10, padding: 10, marginBottom: 8 }]} testID="border-notifications-blocked"><Text style={[s.shipmentMeta, { color: '#8A4B08', flex: 1 }]}>{R.notificationsBlocked}</Text><TouchableOpacity accessibilityRole="button" onPress={() => push.openNativeNotificationSettings()}><Text style={{ color: activeColor, fontWeight: '700' }}>{R.openPhoneSettings}</Text></TouchableOpacity></View> : null}
            {contextLoading ? <ActivityIndicator color={activeColor} style={{ marginVertical: 14 }} /> : vehicleRows.length ? vehicleRows.map((item) => {
              const itemPlate = normalizePlate(item?.license_plate || item?.plate);
              const isSelectedVehicle = itemPlate && itemPlate === normalizePlate(activePlate);
              const itemDeal = privateContext.deals.find((deal) => normalizePlate(deal?.plate) === itemPlate);
              const currentLookup = vehicleLookupByPlate[itemPlate] || null;
              const currentBookings = Array.isArray(currentLookup?.bookings) && currentLookup.bookings.length
                ? currentLookup.bookings
                : currentLookup?.found ? [currentLookup] : [];
              const currentLoading = Boolean(vehicleLookupLoading[itemPlate]);
              const plateWatchActive = (watchBookingByPlate[itemPlate] || []).some((row) => !row?.checkpoint && !row?.queue_datetime);
              return <View key={String(item?.id || item?.deal_id || itemPlate)}><TouchableOpacity onPress={() => {
                if (item?.deal_id) { setSelectedDealId(item.deal_id); setSelectedVehicleId(item.vehicle_id || null); }
                else { setSelectedVehicleId(item.id || null); setSelectedDealId(itemDeal?.deal_id || null); }
                setManualLookup(null);
                setPlateWatchError('');
                manualRequest.current += 1;
                setManualLookupLoading(false);
              }} style={[s.vehicleListRow, { borderColor: isSelectedVehicle ? activeColor : borderTheme.border, backgroundColor: isSelectedVehicle ? activeColor + '0D' : v1.surfaceMuted }]} accessibilityRole="button" testID="border-vehicle-row">
                <View style={[s.shipmentTruck, { backgroundColor: borderTheme.card }]}><Feather name="truck" size={25} color={activeColor} /></View>
                <View style={{ flex: 1 }}>
                  {(itemDeal?.make || item?.make || itemDeal?.model || item?.model) ? <Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{[itemDeal?.make || item?.make, itemDeal?.model || item?.model].filter(Boolean).join(' ')}</Text> : null}
                  <Text style={[s.vehicleName, { color: borderTheme.text }]}>{itemPlate || '—'}</Text>
                  <View style={s.vehicleStatusLine}><View style={[s.onlineDot, { backgroundColor: currentLookup?.found ? (currentLookup.status === 'revoked' ? '#D64545' : currentLookup.status === 'called' ? '#3478D4' : '#168759') : '#9AA7A0' }]} /><Text style={[s.shipmentMeta, { color: currentLookup?.found ? borderTheme.text : borderTheme.textMuted }]}>{currentLookup?.found ? lookupStatusLabel(currentLookup.status, lang) : currentLoading ? R.checking : currentLookup?.error ? R.updateFailed : currentLookup ? L.lookupIncomplete : R.checking}</Text></View>
                  {currentLookup?.found && currentLookup.checkpoint && currentBookings.length <= 1 ? <Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{localizeCheckpointName(currentLookup.checkpoint, lang)}{currentLookup.queue_datetime ? ` · ${formatQueueWindow(currentLookup.queue_datetime)}` : ''}</Text> : itemDeal ? <Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{localizePlace(itemDeal.from_city, lang)} → {localizePlace(itemDeal.to_city, lang)}</Text> : null}
                </View>
                {currentLoading ? <ActivityIndicator size="small" color={activeColor} /> : <Feather name="chevron-right" size={20} color={borderTheme.textDim} />}
              </TouchableOpacity>
              {isSelectedVehicle ? renderSavedPlateButton(itemPlate) : null}
              {isSelectedVehicle && contextToken && (!currentBookings.some(hasWatchableBooking) || plateWatchActive) ? <View style={{ marginTop: 8 }}>
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: plateWatchBusy }} disabled={plateWatchBusy} onPress={() => togglePlateWatch(itemPlate)} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]} testID="border-plate-watch">
                  <Feather name={plateWatchActive ? 'check-circle' : 'bell'} size={16} color={plateWatchActive ? activeColor : borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: plateWatchActive ? activeColor : borderTheme.text }]}>{plateWatchActive ? PW.off : PW.on}</Text>
                </TouchableOpacity>
                <Text style={[s.hint, { color: borderTheme.textMuted }]}>{PW.help}</Text>
              </View> : null}
              {isSelectedVehicle && plateWatchError ? <Text style={[s.hint, { color: '#B42318' }]}>{plateWatchError}</Text> : null}
              {currentLookup ? <View style={s.contextHeader}>
                <Text style={[s.source, { color: borderTheme.textMuted }]}>{currentLookup.error ? `${R.updateFailed} · ${R.lastChecked}: ${formatSourceTime(currentLookup.checkedAt)}` : `${R.lastChecked}: ${formatSourceTime(currentLookup.checkedAt)}`}</Text>
                {currentLookup.error ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={R.retry} onPress={() => lookupPlateValue(itemPlate)} style={s.iconButton}><Feather name="refresh-cw" size={16} color={activeColor} /></TouchableOpacity> : null}
              </View> : null}
              {currentBookings.map((booking, bookingIndex) => {
                const watched = Boolean(watchPlates.includes(itemPlate)
                  && (Array.isArray(watchBookingByPlate[itemPlate]) ? watchBookingByPlate[itemPlate] : [watchBookingByPlate[itemPlate]])
                    .some((saved) => saved?.checkpoint === booking.checkpoint && saved?.queue_datetime === booking.queue_datetime));
                const canOpenBooking = catalog.some((checkpoint) => sameCheckpoint(checkpoint.name_ru || checkpoint.name, booking.checkpoint));
                return <View key={`${booking.checkpoint || 'checkpoint'}-${booking.queue_datetime || bookingIndex}`} style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border, marginTop: 7, padding: 10 }]} testID={`border-vehicle-booking-${itemPlate}-${bookingIndex}`}>
                  {currentBookings.length > 1 ? <><Text style={[s.shipmentMeta, { color: borderTheme.text }]}>{lookupStatusLabel(booking.status, lang)}</Text><Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{localizeCheckpointName(booking.checkpoint, lang)} · {formatQueueWindow(booking.queue_datetime)}</Text></> : null}
                  {canOpenBooking ? <TouchableOpacity accessibilityRole="button" onPress={() => openVehicleOnBoard({ ...booking, plate: itemPlate })} style={[s.secondaryDealAction, { backgroundColor: borderTheme.card, borderColor: borderTheme.border, marginTop: 6 }]}><Feather name="calendar" size={18} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.openBooking}</Text></TouchableOpacity> : null}
                  {contextToken && hasWatchableBooking(booking) ? <TouchableOpacity accessibilityRole="button" disabled={plateWatchBusy} onPress={() => toggleWatchForPlate(itemPlate, booking)} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 6 }]} testID={`border-vehicle-notifications-${itemPlate}-${bookingIndex}`}><Feather name={watched ? 'check-circle' : 'bell'} size={16} color={watched ? activeColor : borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: watched ? activeColor : borderTheme.text }]}>{watched ? R.disableNotifications : R.followStatus}</Text></TouchableOpacity> : null}
                </View>;
              })}
              </View>;
            }) : <View style={s.emptyVehicleState} testID="border-driver-empty-vehicle"><Text style={[s.emptyContext, { color: borderTheme.textMuted }]}>{R.noVehicle}</Text></View>}
            {!contextLoading && privateContext.vehicles.length === 0 && !selectedDeal?.plate ? <TouchableOpacity onPress={beginVehicleSetup} style={[s.emptyVehiclePrimary, { backgroundColor: primaryColor }]} accessibilityRole="button" testID="border-add-vehicle"><Feather name="plus" size={18} color="#FFFFFF"/><Text style={s.emptyVehiclePrimaryText}>{R.addVehicle}</Text></TouchableOpacity> : null}
            {privateContext.vehicles.length > 0 ? <TouchableOpacity onPress={beginVehicleSetup} style={[s.emptyVehicleSecondary, { borderColor: borderTheme.border }]} accessibilityRole="button" testID="border-add-vehicle"><Feather name="plus" size={17} color={activeColor} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.addVehicle}</Text></TouchableOpacity> : null}
          </View>
        ) : (
          <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-shipper-deals-card">
            <View style={s.contextHeader}>
              <View style={s.contextTitleRow}><Feather name="truck" size={20} color={borderTheme.textMuted} /><Text style={[s.contextTitle, { color: borderTheme.text }]}>{R.myBorderDeals}</Text></View>
              <View style={s.headerPills}><View style={s.countPill}><Text style={s.countPillText}>{privateContext.deals.length} {R.active}</Text></View><View style={[s.onlinePill, !cgrLiveAvailable && s.unavailablePill]}><View style={[s.onlineDot, !cgrLiveAvailable && s.unavailableDot]} /><Text style={[s.onlineText, !cgrLiveAvailable && s.unavailableText]}>{cgrStatusLabel}</Text></View></View>
            </View>
            {contextLoading ? <ActivityIndicator color={activeColor} style={{ marginVertical: 14 }} /> : privateContext.deals.length ? privateContext.deals.slice(0, 4).map((item) => {
              const activeDeal = String(item.deal_id) === String(selectedDeal?.deal_id);
              return <TouchableOpacity key={item.deal_id} onPress={() => setSelectedDealId(item.deal_id)} style={[s.shipmentRow, { borderColor: activeDeal ? activeColor : borderTheme.border, backgroundColor: activeDeal ? activeColor + '0D' : v1.surfaceMuted }]} testID="border-shipper-deal-row">
                <View style={[s.shipmentTruck, { backgroundColor: borderTheme.card }]}><Feather name="truck" size={26} color={activeColor} /></View>
                <View style={{ flex: 1 }}><Text style={[s.shipmentRoute, { color: borderTheme.text }]}>{localizePlace(item.from_city, lang)} → {localizePlace(item.to_city, lang)}</Text><Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{item.driver_name || '—'} · {[item.make, item.model].filter(Boolean).join(' ') || '—'} · {normalizePlate(item.plate) || '—'}</Text></View>
                <Feather name="chevron-right" size={20} color={borderTheme.textDim} />
              </TouchableOpacity>;
            }) : <Text style={[s.emptyContext, { color: borderTheme.textMuted }]}>{R.noActiveShipments}</Text>}
            <TouchableOpacity onPress={() => setShowManualLookup((value) => !value)} style={[s.manualToggle, { borderColor: borderTheme.border, backgroundColor: v1.surfaceMuted }]} accessibilityRole="button" testID="border-shipper-manual-toggle"><Feather name="search" size={18} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.checkOther}</Text><Feather name={showManualLookup ? 'chevron-up' : 'chevron-down'} size={17} color={borderTheme.textMuted} /></TouchableOpacity>
          </View>
        )}

        {(isDriver || showManualLookup) ? <View style={[s.searchCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-plate-search">
          <Text style={[s.sectionTitle, { color: borderTheme.text }]}>{L.searchCars}</Text>
          <View style={s.searchRow}>
            <View style={[s.inputWrap, { backgroundColor: v1.bg, borderColor: borderTheme.border }]}><Feather name="truck" size={17} color={borderTheme.textMuted} /><TextInput value={plate} onChangeText={(value) => { manualRequest.current += 1; setManualLookupLoading(false); setPlate(value.toUpperCase()); setManualLookup(null); }} onSubmitEditing={() => searchPlate()} placeholder={L.platePlaceholder} placeholderTextColor={borderTheme.textDim} autoCapitalize="characters" autoCorrect={false} style={[s.input, { color: borderTheme.text }]} testID="border-plate-input" returnKeyType="search" maxLength={32} />{plate ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={L.boardClear} onPress={() => { manualRequest.current += 1; setPlate(""); setManualLookup(null); setManualLookupLoading(false); }} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Feather name="x" size={17} color={borderTheme.textMuted} /></TouchableOpacity> : null}</View>
            <TouchableOpacity onPress={() => searchPlate()} disabled={normalizePlate(plate).length < 3 || manualLookupLoading} style={[s.checkButton, { borderColor: primaryColor, backgroundColor: primaryColor }, (normalizePlate(plate).length < 3 || manualLookupLoading) && s.disabled]} testID="border-plate-check">{manualLookupLoading ? <ActivityIndicator color={activeColor} /> : <Text style={[s.checkText, { color: '#FFFFFF' }]}>{L.boardFind}</Text>}</TouchableOpacity>
          </View>
          {manualLookup ? <View style={[s.lookup, { borderTopColor: borderTheme.border }]}>
            {manualLookup.error ? <Text style={[s.lookupText, { color: '#B42318' }]}>{L.lookupError}</Text> : manualLookup.found ? <>
              <Text style={[s.lookupPlate, { color: borderTheme.text }]}>{manualLookup.plate || normalizePlate(plate)}</Text>
              {Array.isArray(manualLookup.bookings) && manualLookup.bookings.length > 1 ? <View style={{ gap: 7, marginVertical: 8 }} testID="border-lookup-bookings">{manualLookup.bookings.map((booking, index) => { const number = normalizePlate(manualLookup.plate || plate); const watched = watchPlates.includes(number) && (Array.isArray(watchBookingByPlate[number]) ? watchBookingByPlate[number] : [watchBookingByPlate[number]]).some((saved) => saved?.checkpoint === booking.checkpoint && saved?.queue_datetime === booking.queue_datetime); return <View key={`${booking.checkpoint || 'checkpoint'}-${booking.queue_datetime || index}`} style={[s.contextCard, { backgroundColor: v1.surfaceMuted, borderColor: borderTheme.border }]}><Text style={[s.shipmentMeta, { color: borderTheme.text }]}>{lookupStatusLabel(booking.status, lang)}</Text><Text style={[s.shipmentMeta, { color: borderTheme.textMuted }]}>{localizeCheckpointName(booking.checkpoint, lang)} · {formatQueueWindow(booking.queue_datetime)}</Text><TouchableOpacity onPress={() => openVehicleOnBoard({ ...booking, plate: number })} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 6 }]}><Text style={{ color: borderTheme.text }}>{R.openBooking}</Text></TouchableOpacity>{contextToken && hasWatchableBooking(booking) ? <TouchableOpacity accessibilityRole="button" disabled={plateWatchBusy} onPress={() => toggleWatchForPlate(number, booking)} style={[s.secondaryDealAction, { borderColor: borderTheme.border, marginTop: 6 }]}><Feather name={watched ? 'check-circle' : 'bell'} size={16} color={watched ? activeColor : borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: watched ? activeColor : borderTheme.text }]}>{watched ? R.disableNotifications : R.followStatus}</Text></TouchableOpacity> : null}</View>; })}</View> : null}
              {manualLookup.status ? <Text style={[s.lookupText, { color: borderTheme.textMuted }]}>{L.status}: {lookupStatusLabel(manualLookup.status, lang)}</Text> : null}
              {manualLookup.checkpoint ? <Text style={[s.lookupText, { color: borderTheme.textMuted }]}>{L.checkpoint}: {localizeCheckpointName(manualLookup.checkpoint, lang)}</Text> : null}
              {manualLookup.queue_datetime ? <Text style={[s.lookupText, { color: borderTheme.textMuted }]}>{L.queueTime}: {formatQueueWindow(manualLookup.queue_datetime)}</Text> : null}
              <View style={s.dealActions}>
                {manualLookup.bookings?.length === 1 ? <TouchableOpacity accessibilityRole="button" onPress={() => openVehicleOnBoard({ ...manualLookup.bookings[0], plate: manualLookup.plate || plate })} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]} testID="border-manual-open-booking"><Text style={{ color: borderTheme.text }}>{R.openBooking}</Text></TouchableOpacity> : null}
                {manualLookup.checkpoint && catalog.some((item) => sameCheckpoint(item.name_ru || item.name, manualLookup.checkpoint)) ? <TouchableOpacity onPress={() => { const cp = catalog.find((item) => sameCheckpoint(item.name_ru || item.name, manualLookup.checkpoint)); if (cp) openBoard(cp, normalizePlate(manualLookup.plate || plate)); }} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]}><Text style={{ color: borderTheme.text }}>{L.openBoard}</Text></TouchableOpacity> : null}
                {manualOwnDeal ? <TouchableOpacity onPress={() => navigation.navigate('Chat', { roomId: manualOwnDeal.chat_room_id, dealId: manualOwnDeal.deal_id, role })} style={[s.primaryDealAction, { backgroundColor: primaryColor }]} testID="border-manual-open-own-deal"><Feather name="file-text" size={17} color="#fff" /><Text style={s.primaryDealActionText}>{R.openShipment}</Text></TouchableOpacity> : null}
                {contextToken && !(manualLookup.bookings?.length > 1) && hasWatchableBooking(manualLookup.bookings?.[0] || manualLookup) ? <TouchableOpacity disabled={plateWatchBusy} onPress={enableManualWatch} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]} testID="border-manual-watch"><Feather name={isBookingWatchActive(watchBookingByPlate[normalizePlate(manualLookup?.plate || plate)], manualLookup.bookings?.[0] || manualLookup) ? 'check-circle' : 'bell'} size={17} color={isBookingWatchActive(watchBookingByPlate[normalizePlate(manualLookup?.plate || plate)], manualLookup.bookings?.[0] || manualLookup) ? '#168759' : borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: isBookingWatchActive(watchBookingByPlate[normalizePlate(manualLookup?.plate || plate)], manualLookup.bookings?.[0] || manualLookup) ? '#168759' : borderTheme.text }]}>{isBookingWatchActive(watchBookingByPlate[normalizePlate(manualLookup?.plate || plate)], manualLookup.bookings?.[0] || manualLookup) ? R.disableNotifications : R.followStatus}</Text></TouchableOpacity> : null}
              </View>
              {plateWatchError ? <Text style={[s.hint, { color: '#B42318' }]}>{plateWatchError}</Text> : null}
            </> : <Text style={[s.lookupText, { color: borderTheme.textMuted }]}>{L.lookupIncomplete}</Text>}
            {!manualLookup.error && manualLookup.found ? <Text style={[s.hint, { color: borderTheme.textMuted }]}>{L.lookupIncomplete}{manualLookup.checked_range ? ` · ${manualLookup.checked_range.from} — ${manualLookup.checked_range.to}` : ''}{manualLookup.checked_at ? ` · ${manualLookup.checked_at}` : ''}</Text> : null}
          </View> : null}
          {manualLookup && !manualLookup.error ? renderSavedPlateButton(normalizePlate(plate)) : null}

        </View> : null}

        {savedPlateError ? <Text style={[s.hint, { color: '#B42318' }]}>{L.savedPlateError}</Text> : null}
        {removedSavedPlate ? <View style={[s.contextHeader, { padding: 10 }]}><Text style={[s.source, { color: borderTheme.text }]}>{R.savedRemoved}</Text><TouchableOpacity accessibilityRole="button" onPress={async () => { const restored = await toggleSavedPlate(removedSavedPlate); if (restored) setRemovedSavedPlate(null); }}><Text style={{ color: activeColor }}>{R.undo}</Text></TouchableOpacity></View> : null}
        {currentSavedPlates?.length ? <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-tracked-plates">
          <Text style={[s.contextTitle, { color: borderTheme.text }]}>{L.trackedPlates} · {currentSavedPlates.length}</Text>
          {currentSavedPlates.map((number) => <View key={number} style={s.contextHeader}>
            <TouchableOpacity accessibilityRole="button" onPress={() => searchPlate(number)}>
              <Text style={[s.vehicleName, { color: borderTheme.text }]}>{number}</Text>
            </TouchableOpacity>
            {renderSavedPlateButton(number, true)}
          </View>)}
        </View> : null}


        {(isDriver || showManualLookup) && recentLookups.length ? <View style={[s.contextCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]}>{recentLookups.length ? <View style={s.recentWrap}><View style={s.contextHeader}><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{R.recent}</Text><TouchableOpacity accessibilityRole="button" onPress={() => { setRecentLookups([]); if (scopedRecentKey) storage.set(scopedRecentKey, "[]").catch(() => {}); }}><Text style={[s.source, { color: activeColor }]}>{R.clearHistory}</Text></TouchableOpacity></View><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.recentRow}>{recentLookups.map((item) => <View key={item.plate} style={[s.recentChip, { borderColor: borderTheme.border, backgroundColor: v1.surfaceMuted }]}><TouchableOpacity onPress={() => searchPlate(item.plate)}><Text style={[s.recentPlate, { color: borderTheme.text }]}>{item.plate}</Text><Text style={[s.recentStatus, { color: borderTheme.textMuted }]}>{item.status ? lookupStatusLabel(item.status, lang) : L.lookupIncomplete}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={R.removeHistory} onPress={() => { const next = recentLookups.filter((entry) => normalizePlate(entry.plate) !== normalizePlate(item.plate)); setRecentLookups(next); if (scopedRecentKey) storage.set(scopedRecentKey, JSON.stringify(next)).catch(() => {}); }} style={{ position: "absolute", right: 0, top: 0, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Feather name="x" size={14} color={borderTheme.textMuted} /></TouchableOpacity></View>)}</ScrollView></View> : null}</View> : null}

        {!isDriver && activePlate ? <View style={[s.personalStatusCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-personal-cgr-status">
          <View style={s.contextHeader}><View style={s.contextTitleRow}><Feather name="activity" size={19} color={activeColor} /><Text style={[s.contextTitle, { color: borderTheme.text }]}>{R.liveStatus}</Text></View>{lookup?.found && lookup?.status ? <View style={[s.statusPill, { backgroundColor: lookup.status === 'called' ? '#E8F1FF' : lookup.status === 'revoked' ? '#FDECEC' : '#E9F8EE' }]}><Text style={[s.statusPillText, { color: lookup.status === 'revoked' ? '#B42318' : lookup.status === 'called' ? '#1769E0' : '#168759' }]}>{lookupStatusLabel(lookup.status, lang)}</Text></View> : null}</View>
          {lookupLoading ? <ActivityIndicator color={activeColor} style={{ marginVertical: 12 }} /> : lookup?.error ? <Text style={[s.lookupText, { color: '#B42318' }]}>{L.lookupError}</Text> : lookup?.found ? <>
            <Text style={[s.personalCheckpoint, { color: borderTheme.text }]}>{localizeCheckpointName(lookup.checkpoint, lang)}</Text>
            <View style={s.personalMetaRow}><Feather name="calendar" size={15} color={borderTheme.textMuted} /><Text style={[s.lookupText, { color: borderTheme.textMuted }]}>{L.queueTime}: {formatQueueWindow(lookup.queue_datetime)}</Text></View>
            <View style={s.personalMetaRow}><Feather name={lookup.is_late ? 'alert-circle' : 'check-circle'} size={15} color={lookup.is_late ? '#B7791F' : '#168759'} /><Text style={[s.lookupText, { color: lookup.is_late ? '#B7791F' : '#168759' }]}>{lookup.is_late ? R.late : R.onTime}</Text></View>
          </> : <Text style={[s.lookupText, { color: borderTheme.textMuted }]}>{L.lookupIncomplete}</Text>}
          {selectedDeal && !isDriver ? <View style={s.dealActions}><TouchableOpacity onPress={() => navigation.navigate('Chat', { roomId: selectedDeal.chat_room_id, dealId: selectedDeal.deal_id, role })} style={[s.primaryDealAction, { backgroundColor: primaryColor }]}><Feather name="file-text" size={17} color="#fff" /><Text style={s.primaryDealActionText}>{R.openDeal}</Text></TouchableOpacity><TouchableOpacity onPress={() => navigation.navigate('Chat', { roomId: selectedDeal.chat_room_id, dealId: selectedDeal.deal_id, role, action: 'status-history' })} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]}><Feather name="clock" size={17} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.history}</Text></TouchableOpacity><TouchableOpacity onPress={() => navigation.navigate('Chat', { roomId: selectedDeal.chat_room_id, dealId: selectedDeal.deal_id, role })} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]}><Feather name="message-circle" size={17} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.messageDriver}</Text></TouchableOpacity></View> : null}
        </View> : null}

        {selectedDeal ? <View style={[s.gpsCard, { backgroundColor: borderTheme.card, borderColor: borderTheme.border }]} testID="border-gps-card">
          <View style={s.contextHeader}><View style={s.contextTitleRow}><Feather name="navigation" size={20} color={activeColor} /><Text style={[s.contextTitle, { color: borderTheme.text }]}>{R.gpsTitle}</Text></View><View style={[s.statusPill, { backgroundColor: selectedDeal.location ? '#E9F8EE' : v1.surfaceMuted }]}><Text style={[s.statusPillText, { color: selectedDeal.location ? '#168759' : borderTheme.textMuted }]}>{selectedDeal.location ? R.gpsOnline : R.gpsUnavailable}</Text></View></View>
          <View style={s.gpsMetrics}>
            <View><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{R.lastGps}</Text><Text style={[s.gpsValue, { color: borderTheme.text }]}>{selectedDeal.location ? formatSourceTime(selectedDeal.location.updated_at) : '—'}</Text></View>
            <View><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{R.distanceLabel}</Text><Text style={[s.gpsValue, { color: borderTheme.text }]}>{roadRouteLoading ? R.etaPending : roadRoute?.ok ? formatDistance(roadRoute.distance_m, lang) : R.routeUnavailable}</Text></View>
            <View><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>ETA</Text><Text style={[s.gpsValue, { color: borderTheme.text }]}>{roadRouteLoading ? R.etaPending : roadRoute?.ok ? formatDuration(roadRoute.duration_s, lang) : R.routeUnavailable}</Text></View>
            <View><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{R.bookingCountdown}</Text><Text style={[s.gpsValue, { color: borderTheme.text }]}>{bookingCountdown(lookup?.queue_datetime, lang) || '—'}</Text></View>
          </View>
        </View> : null}

        {isDriver && (selectedVehicle || selectedDeal) ? <View style={s.driverActions} testID="border-driver-actions">
          {watchEnabled ? <View style={[s.primaryDealAction, { backgroundColor: primaryColor }]}><Feather name="radio" size={17} color="#fff" /><Text style={s.primaryDealActionText}>{R.trackingOn}</Text></View> : null}
          {selectedDeal ? <TouchableOpacity onPress={() => navigation.navigate('Chat', { roomId: selectedDeal.chat_room_id, dealId: selectedDeal.deal_id, role })} style={[s.secondaryDealAction, { borderColor: borderTheme.border, backgroundColor: borderTheme.card }]} testID="border-driver-open-deal"><Feather name="list" size={17} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{R.openDeal}</Text></TouchableOpacity> : null}
        </View> : null}






        </>) : null}

        {screenMode === 'checkpoints' ? (<>
        {!showCheckpointDetail ? (<>
        <View style={s.sectionHeadingRow}><Text style={[s.sectionTitle, { color: borderTheme.text }]}>{R.borderSituation}</Text><Text style={[s.source, { color: borderTheme.textDim }]}>CGR</Text></View>
        <Text style={[s.label, { color: borderTheme.text }]}>{L.where}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} testID="border-country-filter">
          {countryCodes.map((code) => {
            const active = selectedCountry === code;
            return (
              <TouchableOpacity key={code} onPress={() => selectCountry(code)} style={[s.countryChip, { borderColor: active ? activeColor : borderTheme.border, backgroundColor: active ? selectedTabBackground : borderTheme.card }]} testID={`border-country-${code}`}>
                <CountryFlag code={code} width={24} />
                <Text style={[s.countryText, { color: active && !isDark ? '#14221C' : borderTheme.text }]}>{countryName(code)}</Text>
              </TouchableOpacity>
            );
          })}
          <TouchableOpacity onPress={() => selectCountry('ALL')} style={[s.countryChip, { borderColor: selectedCountry === 'ALL' ? activeColor : borderTheme.border, backgroundColor: selectedCountry === 'ALL' ? selectedTabBackground : borderTheme.card }]} testID="border-country-ALL">
            <Text style={[s.countryText, { color: selectedCountry === 'ALL' && !isDark ? '#14221C' : borderTheme.text }]}>🌐 {L.all}</Text>
          </TouchableOpacity>
        </ScrollView>

        <View style={s.selectorHead}>
          <View style={{ flex: 1 }}><Text style={[s.sectionTitle, { color: borderTheme.text }]}>{L.choose}</Text></View>
        </View>

        {catalogLoading ? <View style={s.center}><ActivityIndicator color={activeColor} /></View> : catalogError ? (
          <View style={[s.errorCard, { backgroundColor: borderTheme.card }]} testID="border-catalog-error">
            <Feather name="alert-circle" size={20} color="#B42318" />
            <Text style={[s.errorText, { color: borderTheme.textMuted }]}>{catalogError}</Text>
            <TouchableOpacity onPress={() => loadCatalog()} testID="border-catalog-retry"><Text style={s.retry}>{L.refresh}</Text></TouchableOpacity>
          </View>
        ) : (
          <View style={s.checkpointList} testID="border-checkpoint-list">
            {visible.map((checkpoint) => {
              const active = String(selectedId) === String(checkpoint.id);
              const loaded = liveById[String(checkpoint.id)];
              const failed = active && liveStatus === 'unavailable';
              const checking = active && liveLoading;
              const boardCount = loaded?.current_board_count;
              const capacity = loaded?.daily_capacity;
              return (
                <View key={String(checkpoint.id)} style={[s.checkpointCompareCard, { backgroundColor: borderTheme.card, borderColor: active ? activeColor : borderTheme.border }]} testID="border-checkpoint-card">
                  <TouchableOpacity accessibilityRole="button" onPress={() => { setShowCheckpointDetail(true); loadLive(checkpoint); scrollRef.current?.scrollTo({ y: 0, animated: false }); }} style={s.checkpointCompareMain}>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.cpName, { color: borderTheme.text }]}>{localizeCheckpointName(checkpoint, lang).split(' - ')[0]}</Text>
                      <Text style={[s.cpRoute, { color: borderTheme.textDim, fontSize: sp(10.5) }]}>{localizeCheckpointName(checkpoint, lang)}</Text>
                      <Feather name="chevron-down" size={18} color={activeColor} accessibilityElementsHidden />
                      {!loaded ? <Text style={[s.checkpointSummary, { color: borderTheme.textMuted }]}>{checking ? L.loading : failed ? L.sourceError : V.unchecked}</Text> : <>
                        <View style={s.compareTiers}>
                          <View style={[s.compareTier, { backgroundColor: selectedTabBackground }]}>
                            <Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{L.standard}</Text>
                            <Text style={[s.compareDate, { color: activeColor }]}>{formatShortDate(loaded.nearest_booking, lang)}</Text>
                            <Text style={[s.compareMeta, { color: borderTheme.textMuted }]}>{loaded.nearest_booking_free == null ? L.noStandard : loaded.nearest_booking_free + ' ' + L.places}</Text>
                          </View>
                          <View style={[s.compareTier, { backgroundColor: isDark ? '#453521' : '#FFF0D9' }]}>
                            <Text style={[s.metricLabel, { color: isDark ? '#FFD29B' : '#87530F' }]}>{L.premium}</Text>
                            <Text style={[s.compareDate, { color: isDark ? '#FFD29B' : '#87530F' }]}>{formatShortDate(loaded.nearest_premium_booking, lang)}</Text>
                            <Text style={[s.compareMeta, { color: borderTheme.textMuted }]}>{loaded.nearest_premium_free == null ? L.noData : loaded.nearest_premium_free + ' ' + L.places}</Text>
                          </View>
                        </View>
                        <View style={s.compareTiers}>
                          <View style={s.compareTier}><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{V.pending}</Text><Text style={[s.compareDate, { color: borderTheme.text }]}>{boardCount ?? '—'}</Text></View>
                          <View style={s.compareTier}><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{L.limit}</Text><Text style={[s.compareDate, { color: borderTheme.text }]}>{capacity == null ? '—' : capacity + L.perDay}</Text></View>
                        </View>
                        <Text style={[s.source, { color: borderTheme.textMuted }]}>{failed ? L.sourceError + ' · ' : ''}{V.checked}: {formatSourceTime(loaded.fetched_at)}</Text>
                      </>}
                    </View>
                  </TouchableOpacity>
                  <View style={s.checkpointCompareActions}>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y_toggle_favorite')} accessibilityState={{ selected: favorites.includes(String(checkpoint.id)) }} onPress={() => toggleFavoriteForId(String(checkpoint.id))} style={s.pinButton}>
                      <Feather name="map-pin" size={20} color={favorites.includes(String(checkpoint.id)) ? '#168759' : '#617067'} />
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" onPress={() => { loadLive(checkpoint); setScreenMode('calendar'); }} style={[s.secondaryDealAction, { borderColor: borderTheme.border, alignSelf: 'flex-start' }]}>
                      <Feather name="calendar" size={16} color={activeColor} /><Text style={[s.secondaryDealActionText, { color: activeColor }]}>{V.calendar}</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </View>
        )}

        </>) : (
          <TouchableOpacity accessibilityRole="button" testID="border-back-to-checkpoints" onPress={() => { setShowCheckpointDetail(false); scrollRef.current?.scrollTo({ y: 0, animated: false }); }} style={[s.secondaryDealAction, { borderColor: borderTheme.border, alignSelf: 'flex-start', marginBottom: 10 }]}><Feather name="arrow-left" size={17} color={borderTheme.text} /><Text style={[s.secondaryDealActionText, { color: borderTheme.text }]}>{calendarActions.back}</Text></TouchableOpacity>
        )}

        {showCheckpointDetail && selected && liveLoading && !live ? <View style={[s.liveCard, { backgroundColor: borderTheme.card, borderColor: ceramic.border }]} testID="border-live-loading"><ActivityIndicator color={activeColor} size="large" /><Text style={[s.loadingText, { color: borderTheme.textMuted }]}>{L.loading}</Text></View> : null}
        {showCheckpointDetail && selected && liveError ? <View style={[s.errorCard, { backgroundColor: borderTheme.card }]}><Feather name="alert-circle" size={20} color="#B42318" /><Text style={[s.errorText, { color: borderTheme.textMuted }]}>{liveError}</Text><TouchableOpacity onPress={() => loadLive(selected, true)}><Text style={s.retry}>{L.refresh}</Text></TouchableOpacity></View> : null}

        {showCheckpointDetail && selected && live ? (
          <View style={[s.liveCard, { backgroundColor: borderTheme.card, borderColor: ceramic.border }]} testID="border-selected-card">
            <View style={s.liveHeader}>
              <View style={{ flex: 1, paddingRight: 8 }}><Text style={[s.liveTitle, { color: borderTheme.text }]}>{localizeCheckpointName({ ...selected, name: live.name || selected.name }, lang)}</Text><View style={s.liveCountryRow}>{selected.country ? <CountryFlag code={selected.country} width={20} /> : null}<Text style={[s.liveCountry, { color: borderTheme.textMuted }]}>{selected.country ? countryName(selected.country) : ''}</Text></View>{selectedPairParts.length >= 2 ? <Text style={[s.pairSides, { color: borderTheme.textMuted }]}>{L.sideKz}: {selectedPairParts[0]}  ·  {L.sideCn}: {selectedPairParts[1]}</Text> : null}</View>
              <TouchableOpacity onPress={toggleFavorite} style={[s.iconButton, { borderColor: borderTheme.border }]} accessibilityRole="button" accessibilityLabel={t('a11y_toggle_favorite')} accessibilityState={{ selected: favorites.includes(String(selectedId)) }}><Feather name="map-pin" size={20} color={favorites.includes(String(selectedId)) ? '#168759' : '#617067'} /></TouchableOpacity>
            </View>

            <View style={s.bookingTiers}>
            <View style={[s.heroBooking, s.bookingTier, { backgroundColor: v1.surfaceMuted }]}>
              <Text style={[s.heroLabel, { color: borderTheme.textMuted }]}>{L.nearest}</Text>
              <Text style={[s.heroDate, { color: borderTheme.text }]}>{nearestText}</Text>
              {live.nearest_booking_free != null ? <View style={s.freeBadge}><Text style={s.freeBadgeText}>{live.nearest_booking_free} {L.places} · {L.standard}</Text></View> : <Text style={[s.noBooking, { color: borderTheme.textMuted }]}>{L.noStandard}</Text>}
            </View>

            <View style={[s.heroBooking, s.bookingTier, { backgroundColor: v1.surfaceMuted }]}>
              <Text style={[s.heroLabel, { color: borderTheme.textMuted }]}>{L.premiumNearest}</Text>
              <Text style={[s.heroDate, { color: borderTheme.text }]}>{premiumText || '—'}</Text>
              <Text style={[s.noBooking, { color: borderTheme.textMuted }]}>{live.nearest_premium_free == null ? L.noData : live.nearest_premium_free + ' · ' + L.premium}</Text>
            </View>
            </View>

            <View style={[s.metrics, { borderColor: borderTheme.border }]}>
              <View style={s.metric}><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{V.pending}</Text><Text style={[s.metricValue, { color: borderTheme.text }]}>{live.current_board_count ?? '—'}</Text></View>
              <View style={[s.metricDivider, { backgroundColor: borderTheme.border }]} />
              <View style={s.metric}><Text style={[s.metricLabel, { color: borderTheme.textMuted }]}>{L.limit}</Text><Text style={[s.metricValue, { color: borderTheme.text }]}>{live.daily_capacity != null ? `${live.daily_capacity}${L.perDay}` : '—'}</Text></View>
            </View>

            <Text style={[s.source, { color: borderTheme.textMuted, marginTop: 8 }]}>{V.waitingArea}: {live.waiting_area_supported && Number.isFinite(live.waiting_area_count) ? live.waiting_area_count : L.noData}</Text>

            <View style={s.calendarHead}><Text style={[s.sectionTitleSmall, { color: borderTheme.text }]}>{L.calendar}</Text><TouchableOpacity accessibilityRole="button" onPress={() => setScreenMode('calendar')} style={s.calendarToggle}><Text style={{ color: activeColor }}>{L.allDates}</Text></TouchableOpacity></View>
            <View style={s.chips}>
              {[['standard', L.standard], ['premium', L.premium]].map(([value, label]) => <TouchableOpacity key={value} accessibilityRole="button" accessibilityState={{ selected: bookingTariff === value }} onPress={() => setBookingTariff(value)} style={[s.countryChip, { borderColor: bookingTariff === value ? activeColor : borderTheme.border }]}><Text style={{ color: borderTheme.text }}>{label}</Text></TouchableOpacity>)}
            </View>
            {expandedCalendar ? <View style={s.calendarGrid} testID="border-booking-calendar">
              {calendarRows.map((item) => renderCalendarDate(item, true))}
            </View> : <FlatList
              horizontal
              data={calendarRows}
              keyExtractor={(item) => item.date}
              renderItem={({ item }) => renderCalendarDate(item, true)}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={s.dateStrip}
              ListFooterComponent={<View style={{ width: 30 }} />}
              removeClippedSubviews={false}
              nestedScrollEnabled
              directionalLockEnabled
              style={s.calendarList}
              testID="border-booking-calendar"
            />}

            <View style={s.sourceRow}><Text style={[s.source, { color: borderTheme.textDim }]}>{L.updated}: {formatSourceTime(live.source_updated_at || live.fetched_at)}</Text><TouchableOpacity onPress={() => loadLive(selected, true)} disabled={liveLoading} style={s.refreshButton}>{liveLoading ? <ActivityIndicator size="small" color={activeColor} /> : <Feather name="refresh-cw" size={16} color={activeColor} />}<Text style={s.refreshText}>{L.refresh}</Text></TouchableOpacity></View>
            <TouchableOpacity onPress={() => Linking.openURL(live.official_url || 'https://cgr.qoldau.kz/ru/start').catch(() => {})} style={[s.secondaryDealAction, { borderColor: borderTheme.border }]}><Feather name="external-link" size={16} color={borderTheme.textMuted} /><Text style={[s.secondaryDealActionText, { color: borderTheme.textMuted }]}>{L.details}</Text></TouchableOpacity>
          </View>
        ) : null}
        </>) : null}

        <View style={{ height: 34 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1 },
  content: { paddingHorizontal: 14, paddingTop: 0, paddingBottom: 18 },
  screenTabs: { flexDirection: 'row', marginHorizontal: 14, marginTop: 7, marginBottom: 10, padding: 4, borderWidth: 1, borderRadius: 15, gap: 4 },
  screenTab: { flex: 1, minHeight: 58, borderWidth: 1, borderColor: 'transparent', borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4, paddingVertical: 6 },
  screenTabText: { fontSize: 12, lineHeight: 16, fontWeight: '700', flexShrink: 1, textAlign: 'center' },
  boardQuickFilters: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  boardCheckpointPicker: { maxHeight: 280, borderWidth: 1, borderRadius: 12, marginTop: 8, paddingHorizontal: 12 },
  boardPickerCountry: { marginTop: 10, marginBottom: 4 },
  boardPickerOption: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  quickFilter: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
  vehicleSearchWrap: { minHeight: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 11 },
  vehicleSearchInput: { flex: 1, fontSize: 14, minHeight: 42 },
  vehicleListRow: { minHeight: 69, borderWidth: 1, borderRadius: 14, padding: 8, marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 9 },
  vehicleStatusLine: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  pairSides: { fontSize: 11.5, lineHeight: 16, fontWeight: '650', marginTop: 3 },
  secondaryCycle: { alignItems: 'center', paddingTop: 8 },
  contextCard: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 10 },
  contextHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  contextTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  contextTitle: { fontSize: 18, lineHeight: 24, fontWeight: '700', flexShrink: 1 },
  smallAction: { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 4 },
  smallActionText: { fontSize: 12.5, fontWeight: '750' },
  vehicleBody: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 11 },
  vehicleIconWrap: { width: 68, height: 58, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  vehicleName: { fontSize: 18, fontWeight: '900' },
  plateRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 5 },
  plateBadge: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 4, fontSize: 15, fontWeight: '900', letterSpacing: 0.4 },
  countryBadge: { fontSize: 11.5, fontWeight: '800' },
  routeLine: { fontSize: 13, marginTop: 6, fontWeight: '650' },
  emptyContext: { fontSize: 13, lineHeight: 19, marginTop: 10, textAlign: 'center' },
  emptyVehicleState: { alignItems: 'center', paddingTop: 8 },
  emptyVehicleIcon: { width: 82, height: 68, borderRadius: 20, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  emptyVehiclePlus: { position: 'absolute', right: 5, bottom: 3, width: 27, height: 27, borderRadius: 14, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  emptyVehiclePrimary: { width: '100%', minHeight: 48, borderRadius: 12, marginTop: 16, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  emptyVehiclePrimaryText: { color: '#fff', fontSize: 14, fontWeight: '850' },
  emptyVehicleSecondary: { width: '100%', minHeight: 48, borderRadius: 12, borderWidth: 1, marginTop: 9, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  headerPills: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', flexShrink: 1, gap: 6, alignItems: 'center' },
  countPill: { backgroundColor: '#E9F2FF', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5 },
  countPillText: { color: '#1769E0', fontSize: 11.5, fontWeight: '800' },
  onlinePill: { backgroundColor: '#E9F8EE', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 5 },
  onlineDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#168759' },
  onlineText: { color: '#168759', fontSize: 11.5, fontWeight: '800' },
  unavailablePill: { backgroundColor: '#FFF4E5' },
  unavailableDot: { backgroundColor: '#B7791F' },
  unavailableText: { color: '#8A4B08' },
  shipmentRow: { borderWidth: 1, borderRadius: 14, padding: 10, marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 9 },
  shipmentTruck: { width: 48, height: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  shipmentRoute: { fontSize: 14.5, fontWeight: '850' },
  shipmentMeta: { fontSize: 11.5, marginTop: 4 },
  personalStatusCard: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 10 },
  statusPill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  statusPillText: { fontSize: 11.5, fontWeight: '850' },
  personalCheckpoint: { fontSize: 19, fontWeight: '900', marginTop: 10, marginBottom: 6 },
  personalMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 5 },
  manualToggle: { minHeight: 44, borderWidth: 1, borderRadius: 12, marginTop: 10, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  gpsCard: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 10 },
  gpsMetrics: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12, columnGap: 18, marginTop: 12 },
  gpsValue: { fontSize: 14, fontWeight: '850', marginTop: 4 },
  timelineCard: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 10 },
  timelineRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginTop: 14 },
  timelineItem: { flex: 1, alignItems: 'center', gap: 6 },
  timelineDot: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  timelineLabel: { fontSize: 10.5, lineHeight: 13, fontWeight: '750', textAlign: 'center' },
  dealActions: { flexDirection: 'row', gap: 7, marginTop: 12, flexWrap: 'wrap' },
  driverActions: { flexDirection: 'row', gap: 7, marginBottom: 10, flexWrap: 'wrap' },
  primaryDealAction: { minHeight: 44, borderRadius: 11, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  primaryDealActionText: { color: '#fff', fontSize: 12, fontWeight: '850' },
  secondaryDealAction: { minHeight: 44, borderRadius: 11, borderWidth: 1, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  secondaryDealActionText: { fontSize: 11.5, fontWeight: '800' },
  sectionHeadingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 3, marginBottom: 8 },
  label: { fontSize: 15, fontWeight: '800', marginBottom: 9 },
  chips: { gap: 8, paddingRight: 18, paddingBottom: 5 },
  countryChip: { minHeight: 38, borderWidth: 1, borderRadius: 20, paddingHorizontal: 13, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center' },
  countryText: { fontSize: 13, fontWeight: '700' },
  selectorHead: { flexDirection: 'row', alignItems: 'center', marginTop: 18, marginBottom: 10 },
  sectionTitle: { fontSize: 17, fontWeight: '850' },
  sectionTitleSmall: { fontSize: 15, fontWeight: '850' },
  hint: { fontSize: 12, lineHeight: 17, marginTop: 3, paddingRight: 12 },
  checkpointList: { gap: 8 },
  checkpointCompareCard: { borderWidth: 1, borderRadius: 16, padding: 12 },
  checkpointCompareMain: { flexDirection: 'row', alignItems: 'center', minHeight: 48 },
  checkpointCompareActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8 },
  checkpointSummary: { fontSize: 12, lineHeight: 17, marginTop: 6 },
  compareTiers: { flexDirection: 'row', gap: 8, marginTop: 8 },
  compareTier: { flex: 1, minWidth: 0, borderRadius: 12, padding: 10, gap: 4 },
  compareDate: { fontSize: 19, lineHeight: 24, fontWeight: '800' },
  compareMeta: { fontSize: 11, lineHeight: 15 },
  reminderStatus: { fontSize: 11, lineHeight: 15, marginTop: 2 },
  detailStatusPill: { marginTop: 8, paddingHorizontal: 11, paddingVertical: 6 },
  detailCheckpoint: { fontSize: 16, lineHeight: 21, fontWeight: '800', marginTop: 14 },
  detailBookingTime: { fontSize: 14, lineHeight: 20, fontWeight: '700', marginTop: 4 },
  detailCountdown: { fontSize: 15, lineHeight: 21, fontWeight: '800', marginTop: 10 },
  assistantRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1 },
  pinButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  carousel: { gap: 10, paddingRight: 28, paddingBottom: 4 },
  cpCard: { width: 140, minHeight: 94, borderWidth: 1, borderRadius: 16, padding: 12 },
  cpCardActive: { borderWidth: 2, padding: 11, shadowColor: '#738396', shadowOpacity: 0.16, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
  cpTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 5 },
  cpName: { fontSize: 15, fontWeight: '850', flex: 1 },
  cpRoute: { fontSize: 10.5, marginTop: 5 },
  cpLoadedText: { color: '#13845D', fontSize: 12, fontWeight: '800', marginTop: 10 },
  tapText: { fontSize: 11, fontWeight: '700', marginTop: 11 },
  center: { height: 100, alignItems: 'center', justifyContent: 'center' },
  promptCard: { borderWidth: 1, borderRadius: 18, padding: 18, marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  promptText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '650' },
  liveCard: { borderWidth: 1, borderRadius: 20, padding: 17, marginTop: 16, overflow: 'hidden' },
  loadingText: { textAlign: 'center', marginTop: 10, fontSize: 13 },
  liveHeader: { flexDirection: 'row', alignItems: 'flex-start' },
  liveTitle: { fontSize: 20, lineHeight: 25, fontWeight: '900' },
  liveCountryRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  liveCountry: { fontSize: 13 },
  iconButton: { width: 44, height: 44, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  heroBooking: { borderRadius: 14, padding: 14, marginTop: 15, alignItems: 'flex-start' },
  heroLabel: { fontSize: 12.5, fontWeight: '750' },
  heroDate: { fontSize: 28, lineHeight: 34, fontWeight: '900', marginTop: 4 },
  freeBadge: { backgroundColor: '#13845D', borderRadius: 9, paddingVertical: 6, paddingHorizontal: 10, marginTop: 9 },
  freeBadgeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  noBooking: { fontSize: 12, marginTop: 8 },
  premiumRow: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 10 },
  premiumValue: { fontSize: 14, fontWeight: '800', marginTop: 3 },
  metrics: { flexDirection: 'row', alignItems: 'stretch', borderWidth: 1, borderRadius: 15, marginTop: 12, overflow: 'hidden' },
  metric: { flex: 1, paddingVertical: 13, paddingHorizontal: 14 },
  metricDivider: { width: 1 },
  metricLabel: { fontSize: 11.5, fontWeight: '700' },
  metricValue: { fontSize: 22, fontWeight: '900', marginTop: 3 },
  bookingTiers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bookingTier: { flexGrow: 1, flexBasis: 132, minWidth: 0, padding: 12 },
  calendarHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 17, marginBottom: 9 },
  calendarMonthBar: { minHeight: 48, borderWidth: 1, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, marginTop: 10 },
  calendarMonthButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  swipeHint: { fontSize: 10.5, fontWeight: '650' },
  calendarList: { width: '100%', overflow: 'visible' },
  dateStrip: { gap: 8, paddingRight: 4, paddingBottom: 4 },
  calendarToggle: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  calendarGrid: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 },
  dateCell: { width: '14.2857%', minWidth: 0, padding: 1, alignItems: 'stretch', justifyContent: 'center' },
  dateCellBlank: { minHeight: 52 },
  weekdayText: { minHeight: 28, textAlign: 'center', textAlignVertical: 'center', fontSize: 11, fontWeight: '800' },
  dateCard: { width: '100%', minHeight: 52, borderWidth: 1, borderRadius: 9, paddingHorizontal: 2, paddingVertical: 5, alignItems: 'center', justifyContent: 'flex-start', overflow: 'hidden' },
  dateCardCompact: { width: 88, minHeight: 72, paddingHorizontal: 7, paddingVertical: 8, borderRadius: 13, justifyContent: 'center' },
  dateText: { fontSize: 12, fontWeight: '850', textAlign: 'center' },
  dateFree: { color: '#0F6B47', fontSize: 18, lineHeight: 22, fontWeight: '950', marginTop: 2, textAlign: 'center' },
  datePremium: { color: '#87530F', fontSize: 18, fontWeight: '950', marginTop: 5 },
  dateState: { fontSize: 10.5, lineHeight: 13, fontWeight: '700', textAlign: 'center', marginTop: 2 },
  calendarLegend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 10 },
  legendItem: { fontSize: 11, lineHeight: 16, fontWeight: '700' },
  sourceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 15 },
  source: { fontSize: 11 },
  refreshButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  refreshText: { color: '#13845D', fontWeight: '800', fontSize: 12 },
  cgrButton: { minHeight: 46, borderRadius: 10, backgroundColor: '#13845D', flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  cgrButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '850' },
  errorCard: { borderWidth: 1, borderColor: '#F2C7C7', borderRadius: 16, marginTop: 16, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 10 },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18 },
  retry: { color: '#13845D', fontWeight: '850' },
  searchCard: { borderWidth: 1, borderRadius: 16, padding: 15, marginTop: 8, marginBottom: 10 },
  searchRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  inputWrap: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 13, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { flex: 1, fontSize: 14, minHeight: 44 },
  checkButton: { minWidth: 84, minHeight: 48, borderWidth: 1, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 13 },
  checkText: { fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.45 },
  lookup: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 12, paddingTop: 12 },
  lookupPlate: { fontSize: 17, fontWeight: '900', marginBottom: 5 },
  lookupText: { fontSize: 12.5, lineHeight: 19 },
  recentWrap: { marginTop: 14, gap: 8 },
  recentRow: { gap: 8, paddingRight: 12 },
  recentChip: { minHeight: 48, minWidth: 118, borderWidth: 1, borderRadius: 12, paddingLeft: 11, paddingRight: 44, paddingVertical: 7, justifyContent: 'center' },
  recentPlate: { fontSize: 12.5, fontWeight: '900', letterSpacing: 0.3 },
  recentStatus: { fontSize: 10.5, marginTop: 2 },
});
