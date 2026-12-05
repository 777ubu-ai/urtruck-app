import { withAdditionalLanguageTree, localizeUiText } from '../utils/additionalLocales.js';
import { GPS_TRACKING_PAUSED, pausedLocationCopy } from '../utils/locationPolicy';
import { getExpenseCopy } from '../utils/expenseCopy';
import useDealLocationBroadcast from '../hooks/useDealLocationBroadcast';
import { setForegroundInterval as setInterval, clearForegroundInterval as clearInterval } from '../utils/foregroundPolling';
import { FOREGROUND_LOCATION_ONLY } from '../utils/backgroundLocation';
import { foregroundLocationCopy } from '../utils/locationModeCopy';
import React from 'react';
import { keyboardHostOffset } from '../utils/keyboardHostOffset';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import Feather from '@expo/vector-icons/Feather';
import FontAwesome5 from '@expo/vector-icons/FontAwesome5';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';

import LiveTruckMap from '../components/TruckMap';
import PlannedRouteSummary from '../components/PlannedRouteSummary';
import RouteCountryClarification from '../components/RouteCountryClarification';
const TruckMap = GPS_TRACKING_PAUSED ? PlannedRouteSummary : LiveTruckMap;
import TripMapInfoSheet from '../components/deal/TripMapInfoSheet';
import DealStatusTimeline from '../components/deal/DealStatusTimeline';
import DealSystemEventCard from '../components/deal/DealSystemEventCard';
import PdfPreviewModal from '../components/deal/PdfPreviewModal';
import ProtectedChatPhoto from '../components/deal/ProtectedChatPhoto';
import { downloadPrivateAttachment } from '../utils/privateFileDownload';
import { openPrivateChatAttachment } from '../utils/openPrivateChatAttachment';
import AppConfirmModal from '../components/ui/AppConfirmModal';
import RatingModal from '../components/RatingModal';
import Button from '../components/ui/v1/Button';
import { useKeyboardDockInset } from '../components/ui/v1/KeyboardSafeLayout';
import { chatAPI, documentKindFromFile } from '../utils/chatAPI';
import { sendPhotoWithRecovery } from '../utils/chatMediaRecovery';
import { displayAttachmentFilename } from '../utils/attachmentFilename';
import { marketAPI } from '../utils/marketAPI';
import { parseRouteCities } from '../utils/geo';
import { localizeCargoName, localizePlace, localizeSystemMessage } from '../utils/places';
import { getLanguage, formatStatus, formatTruckType } from '../utils/i18n';
import { useI18n } from '../utils/useI18n';
import { useAuth } from '../utils/AuthContext';
import { useToast } from '../components/Toast';
import { useV1Colors, getBubbleColors, withAlpha } from '../theme/designV1';
import { useTheme } from '../utils/ThemeContext';
import { formatPrice } from '../utils/normalizers';
import { pickDealStatus, userFacingDealStatus } from '../utils/dealStatusOrder';
import { getAvailableDealActions } from '../utils/dealActionResolver';
import {
  ensureBackgroundLocationPermission,
  getCurrentLocationPayload,
  getLocationHealth,
  requestForegroundLocationPermission,
} from '../utils/backgroundLocation';
import { compressImage } from '../utils/imageCompress';
import { voice } from '../utils/voiceRecorder';
import VoiceMessageBubble from '../components/deal/ProtectedVoiceMessageBubble';
import { createVoiceTranscriptState } from '../utils/voiceTranscriptState';
import { createManualTextTranslationState } from '../utils/manualTextTranslationState';
import { routeMetricValues } from '../utils/routeMetricValues';
import { enqueueOutbox, flushOutbox } from '../utils/outbox';
import { storage } from '../utils/storage';
import { createChatDraft } from '../utils/chatDraft';
import { createChatHistoryPages } from '../utils/chatHistoryPages';
import { cacheIssuedAttachmentUrl } from '../utils/attachmentUrlCache';
import { setActiveRoom } from '../utils/activeRoom';
import { notifyChatRead } from '../utils/unreadEvents';
import { refreshAppIconBadge } from '../utils/appBadge';
import { dismissReadChatNotifications } from '../utils/readChatNotifications';
import { SERVER_URL } from '../config/env';
import { reviewsAPI } from '../utils/reviews';
import { isOwnDocument, normalizeComposerHeight, reconcileChatMessages, selectVoiceDurationSeconds } from '../utils/chatMessageListState';
import { measureComposerLines } from '../utils/composerTextLayout';

const LIVE_TRACKING_STATUSES = ['in_progress', 'at_border'];
const LOCATION_HISTORY_STATUSES = [...LIVE_TRACKING_STATUSES, 'delivered', 'received', 'completed'];
const MAP_WORK_STATUSES = ['accepted', 'in_progress', 'at_border'];
const TERMINAL_STATUSES = ['completed', 'cancelled', 'rejected', 'expired'];
// Keep the native multiline input in a compact, stable range.  The wrapper
// owns the row width; the TextInput owns only this explicit vertical height.
// This prevents iOS from oscillating between flex measurement and its native
// content-size measurement while the keyboard is animating.
const COMPOSER_INPUT_MIN_HEIGHT = 44;
const COMPOSER_INPUT_MAX_HEIGHT = 104;

// Декоративные метки живут только под сообщениями: без изображений,
// сетевых запросов и влияния на карту/жесты/доступность.
const CHAT_WALLPAPER_MARKS = Object.freeze([
  { name: 'truck-outline', top: '5%', left: '8%', size: 23, rotate: '-8deg' },
  { name: 'map-marker-outline', top: '10%', left: '47%', size: 20, rotate: '7deg' },
  { name: 'package-variant-closed', top: '4%', left: '82%', size: 20, rotate: '9deg' },
  { name: 'road-variant', top: '24%', left: '24%', size: 24, rotate: '-12deg' },
  { name: 'warehouse', top: '28%', left: '68%', size: 21, rotate: '5deg' },
  { name: 'map-marker-path', top: '42%', left: '6%', size: 25, rotate: '8deg' },
  { name: 'shield-check-outline', top: '45%', left: '46%', size: 20, rotate: '-6deg' },
  { name: 'truck-outline', top: '41%', left: '84%', size: 22, rotate: '10deg' },
  { name: 'package-variant-closed', top: '61%', left: '18%', size: 20, rotate: '-7deg' },
  { name: 'map-marker-outline', top: '66%', left: '61%', size: 21, rotate: '8deg' },
  { name: 'road-variant', top: '78%', left: '4%', size: 24, rotate: '11deg' },
  { name: 'warehouse', top: '82%', left: '39%', size: 21, rotate: '-5deg' },
  { name: 'truck-outline', top: '76%', left: '79%', size: 23, rotate: '-9deg' },
  { name: 'map-marker-path', top: '93%', left: '58%', size: 23, rotate: '6deg' },
]);
const COMPOSER_INPUT_VERTICAL_PADDING = 8;
const VOICE_MAX_DURATION_SEC = 60;
// Stop slightly before the contract boundary: native stop/unload is async and
// can otherwise make a nominal 60s recording persist as 60.xs / 61s.
const VOICE_AUTO_STOP_GUARD_MS = 500;

// Язык в строках истории старых версий backend не сохранялся. Нам не нужна
// стопроцентная лингвистическая классификация: эта эвристика лишь решает,
// показывать ли явную кнопку перевода у входящего текста. Неизвестный и
// смешанный текст остаётся переводимым по нажатию.
function inferChatTextLanguage(text) {
  const value = String(text || '');
  const han = (value.match(/[\u3400-\u9fff]/g) || []).length;
  const cyrillic = (value.match(/[\u0400-\u04ff]/g) || []).length;
  const latin = (value.match(/[A-Za-z]/g) || []).length;
  if (han > 0 && han >= cyrillic && han >= latin) return 'zh';
  if (cyrillic > 0 && cyrillic >= latin) return 'ru';
  if (latin > 0) return 'en';
  return null;
}

// WhatsApp-style chat is the default view; the trip map is a deliberate,
// button-triggered secondary view (PR #255 review: "map-first бардак" was the
// prior design — chat must never be pushed off-screen by the map again).
const VIEW_CHAT = 'chat';
const VIEW_MAP = 'map';

const DOC_ATTACH_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
  'application/vnd.ms-excel', // .xls
  'text/csv', 'text/comma-separated-values', 'application/csv', // .csv
];

const EMOJI_MENU = ['😀', '😂', '✅', '👍', '🙏', '🤝', '🚚', '📍', '📦', '⏱️', '💰', '❤️', '👌', '🔥', '👏', '💯'];

const COPY = {
  RU: {
    messages: 'Сообщения',
    write: 'Написать водителю…', writeShipper: 'Написать грузоотправителю…',
    distance: 'Расстояние', remaining: 'Осталось', travelTime: 'Время', eta: 'ETA',
    updatedNow: 'Обновлено сейчас', updated: 'Обновлено', ago: 'назад', min: 'мин', hour: 'ч', day: 'д',
    cargo: 'Груз', driver: 'Водитель', shipper: 'Грузоотправитель',
    noMessages: 'Сообщений пока нет', attachPhoto: 'Фото', attachCamera: 'Камера', attachShare: 'Поделиться', attachDocument: 'Документ',
    attachLocation: 'Локация', attachQuickReply: 'Ответ', attachCall: 'Звонок', attachTranslate: 'Перевод', attachContact: 'Контакт',
    dealShareTitle: 'Рейс UrTruck', contactCardTitle: 'Контакт по рейсу',
    callAudio: 'Аудиозвонок', callVideo: 'Видеозвонок', callSendLink: 'Отправить ссылку на звонок',
    callSchedule: 'Запланировать звонок', comingSoon: 'Скоро добавим',
    recording: 'Идёт запись…', voiceMessage: 'Голосовое сообщение',
    cancelDeal: 'Отменить сделку', cancelDealConfirm: 'Отменить эту сделку?', loading: 'Загрузка сделки…',
    loadingDate: 'Загрузка', deliveryDate: 'Доставка', expandMap: 'Развернуть карту', collapseMap: 'Свернуть карту', tripNumber: 'Рейс №', progress: 'Прогресс маршрута', totalDistance: 'Общее расстояние', drivingTime: 'За рулём (оценка)', totalTravelTime: 'С отдыхом (оценка)', passed: 'Пройдено', lastGps: 'Последнее GPS', weatherNow: 'Погода сейчас', weatherAhead: 'Впереди по маршруту', weatherUnavailable: 'Погода временно недоступна', nextPoint: 'Следующая точка', nextPointUnavailable: 'Данные о следующей точке недоступны',
    tripFinished: 'Сделка завершена', tripDelivered: 'Груз доставлен', awaitingReceiptStatus: 'Ожидает подтверждения', tripAwaitingReceipt: 'Ожидаем подтверждения грузоотправителя', tripAwaitingReceiptHint: 'Водитель отметил груз как доставленный. Сделка завершится после подтверждения получения.', tripReceived: 'Получение подтверждено', mapFinishedHint: 'Live GPS для этого рейса больше не используется.',
    jumpLatest: 'Новые сообщения', statuses: 'Статусы и история',
    dealNotFound: 'Сделка не найдена или недоступна', dealLoadFailed: 'Не удалось загрузить сделку. Проверьте соединение и повторите.', backToDeals: 'К сделкам',
  },
  EN: {
    messages: 'Messages',
    write: 'Message driver…', writeShipper: 'Message shipper…',
    distance: 'Distance', remaining: 'Remaining', travelTime: 'Time', eta: 'ETA',
    updatedNow: 'Updated now', updated: 'Updated', ago: 'ago', min: 'min', hour: 'h', day: 'd',
    cargo: 'Cargo', driver: 'Driver', shipper: 'Shipper',
    noMessages: 'No messages yet', attachPhoto: 'Photo', attachCamera: 'Camera', attachShare: 'Share', attachDocument: 'Document',
    attachLocation: 'Location', attachQuickReply: 'Reply', attachCall: 'Call', attachTranslate: 'Translate', attachContact: 'Contact',
    dealShareTitle: 'UrTruck trip', contactCardTitle: 'Trip contact',
    callAudio: 'Audio call', callVideo: 'Video call', callSendLink: 'Send call link',
    callSchedule: 'Schedule a call', comingSoon: 'Coming soon',
    recording: 'Recording…', voiceMessage: 'Voice message',
    cancelDeal: 'Cancel deal', cancelDealConfirm: 'Cancel this deal?', loading: 'Loading deal…',
    loadingDate: 'Pickup', deliveryDate: 'Delivery', expandMap: 'Expand map', collapseMap: 'Collapse map', tripNumber: 'Trip №', progress: 'Route progress', totalDistance: 'Total distance', drivingTime: 'Driving time (est.)', totalTravelTime: 'With rest (est.)', passed: 'Passed', lastGps: 'Last GPS', weatherNow: 'Weather now', weatherAhead: 'Ahead on route', weatherUnavailable: 'Weather temporarily unavailable', nextPoint: 'Next point', nextPointUnavailable: 'Next point data unavailable',
    tripFinished: 'Deal completed', tripDelivered: 'Cargo delivered', awaitingReceiptStatus: 'Awaiting confirmation', tripAwaitingReceipt: 'Awaiting shipper confirmation', tripAwaitingReceiptHint: 'The driver marked the cargo as delivered. The deal is completed after receipt is confirmed.', tripReceived: 'Receipt confirmed', mapFinishedHint: 'Live GPS is no longer used for this trip.',
    jumpLatest: 'New messages', statuses: 'Status & history',
    dealNotFound: 'Deal not found or unavailable', dealLoadFailed: 'Could not load the deal. Check your connection and retry.', backToDeals: 'Back to deals',
  },
  ZH: {
    messages: '消息',
    write: '给司机发消息…', writeShipper: '给货主发消息…',
    distance: '距离', remaining: '剩余', travelTime: '时间', eta: '预计时间',
    updatedNow: '刚刚更新', updated: '更新于', ago: '前', min: '分钟', hour: '小时', day: '天',
    cargo: '货物', driver: '司机', shipper: '货主',
    noMessages: '暂无消息', attachPhoto: '照片', attachCamera: '相机', attachShare: '分享', attachDocument: '文件',
    attachLocation: '位置', attachQuickReply: '回复', attachCall: '通话', attachTranslate: '翻译', attachContact: '联系人',
    dealShareTitle: 'UrTruck 运输', contactCardTitle: '运输联系人',
    callAudio: '语音通话', callVideo: '视频通话', callSendLink: '发送通话链接',
    callSchedule: '安排通话', comingSoon: '即将推出',
    recording: '正在录音…', voiceMessage: '语音消息',
    cancelDeal: '取消交易', cancelDealConfirm: '确认取消这笔交易？', loading: '正在加载交易…',
    loadingDate: '装货', deliveryDate: '送达', expandMap: '展开地图', collapseMap: '收起地图', tripNumber: '行程 №', progress: '路线进度', totalDistance: '总距离', drivingTime: '预计行驶时间', totalTravelTime: '含休息预计时间', passed: '已行驶', lastGps: '最后 GPS', weatherNow: '当前天气', weatherAhead: '路线前方', weatherUnavailable: '天气暂时不可用', nextPoint: '下一站', nextPointUnavailable: '暂无下一站数据',
    tripFinished: '交易已完成', tripDelivered: '货物已送达', awaitingReceiptStatus: '等待确认', tripAwaitingReceipt: '等待货主确认收货', tripAwaitingReceiptHint: '司机已标记货物送达。货主确认收货后，交易才能完成。', tripReceived: '已确认收货', mapFinishedHint: '本次运输已停止实时 GPS。',
    jumpLatest: '新消息', statuses: '状态与历史',
    dealNotFound: '交易未找到或无法访问', dealLoadFailed: '无法加载交易，请检查网络后重试。', backToDeals: '返回交易列表',
  },
  KK: {
    messages: 'Хабарламалар',
    write: 'Жүргізушіге жазу…', writeShipper: 'Жүк иесіне жазу…',
    distance: 'Қашықтық', remaining: 'Қалды', travelTime: 'Уақыт', eta: 'ETA',
    updatedNow: 'Қазір жаңартылды', updated: 'Жаңартылды', ago: 'бұрын', min: 'мин', hour: 'сағ', day: 'күн',
    cargo: 'Жүк', driver: 'Жүргізуші', shipper: 'Жүк иесі',
    noMessages: 'Әзірге хабарлама жоқ', attachPhoto: 'Фото', attachCamera: 'Камера', attachShare: 'Бөлісу', attachDocument: 'Құжат',
    attachLocation: 'Локация', attachQuickReply: 'Жауап', attachCall: 'Қоңырау', attachTranslate: 'Аудару', attachContact: 'Контакт',
    dealShareTitle: 'UrTruck рейсі', contactCardTitle: 'Рейс контакті',
    callAudio: 'Аудиоқоңырау', callVideo: 'Бейнеқоңырау', callSendLink: 'Қоңырау сілтемесін жіберу',
    callSchedule: 'Қоңырауды жоспарлау', comingSoon: 'Жақында қосамыз',
    recording: 'Жазылып жатыр…', voiceMessage: 'Дауыстық хабарлама',
    cancelDeal: 'Мәмілені болдырмау', cancelDealConfirm: 'Осы мәмілені болдырмау керек пе?', loading: 'Мәміле жүктелуде…',
    loadingDate: 'Тиеу', deliveryDate: 'Жеткізу', expandMap: 'Картаны жаю', collapseMap: 'Картаны жию', tripNumber: 'Рейс №', progress: 'Бағыт прогресі', totalDistance: 'Жалпы қашықтық', drivingTime: 'Жүргізу уақыты (болжам)', totalTravelTime: 'Демалыспен (болжам)', passed: 'Өтілді', lastGps: 'Соңғы GPS', weatherNow: 'Қазіргі ауа райы', weatherAhead: 'Бағыт бойынша алда', weatherUnavailable: 'Ауа райы уақытша қолжетімсіз', nextPoint: 'Келесі нүкте', nextPointUnavailable: 'Келесі нүкте дерегі жоқ',
    tripFinished: 'Мәміле аяқталды', tripDelivered: 'Жүк жеткізілді', awaitingReceiptStatus: 'Растауды күтуде', tripAwaitingReceipt: 'Жүк иесінің қабылдауды растауын күтеміз', tripAwaitingReceiptHint: 'Жүргізуші жүкті жеткізілді деп белгіледі. Жүк иесі қабылдауды растағаннан кейін мәміле аяқталады.', tripReceived: 'Қабылдау расталды', mapFinishedHint: 'Бұл рейсте live GPS енді қолданылмайды.',
    jumpLatest: 'Жаңа хабарламалар', statuses: 'Мәртебе және тарих',
    dealNotFound: 'Мәміле табылмады немесе қолжетімсіз', dealLoadFailed: 'Мәмілені жүктеу мүмкін болмады. Қосылымды тексеріп, қайталап көріңіз.', backToDeals: 'Мәмілелерге',
  },
};
Object.assign(COPY, withAdditionalLanguageTree(COPY));

const resolveAttachment = (value) =>
  value && typeof value === 'string' && value.startsWith('/') ? `${SERVER_URL}${value}` : value;

// SQLite stores naive-UTC TEXT timestamps (no timezone suffix). Both
// chat_messages.created_at and message_attachments.created_at use the same
// CURRENT_TIMESTAMP format, so one normalizer covers formatting AND the
// merge-sort that interleaves text/photo/voice messages with document
// attachments into a single chronological feed.
const parseServerDate = (raw) => {
  if (!raw) return null;
  let value = String(raw);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) && !/[zZ]|[+\-]\d{2}:?\d{2}$/.test(value)) {
    value = value.replace(' ', 'T') + 'Z';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const fmtMessageTime = (raw) => {
  const date = parseServerDate(raw);
  return date ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : String(raw || '').slice(11, 16);
};

const dedupePoints = (points) => {
  const seen = new Set();
  return points.filter((point) => {
    if (!Array.isArray(point) || point.length < 2) return false;
    const key = `${point[0]}:${point[1]}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const text = (...values) => {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return '';
};

const compactDate = (raw, lang) => {
  if (!raw) return '';
  const value = String(raw).trim();
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value.slice(0, 10);
  const locale = lang === 'ZH' ? localizeUiText('zh-CN', lang) : lang === 'EN' ? localizeUiText('en-GB', lang) : lang === 'KK' ? localizeUiText('kk-KZ', lang) : localizeUiText('ru-RU', lang);
  try {
    return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' }).format(new Date(`${match[1]}-${match[2]}-${match[3]}T12:00:00`));
  } catch { return `${match[3]}.${match[2]}`; }
};

// ── Date separators (Commit 5): render-level day grouping of the existing
// message list — the data model is untouched. A centered pill is drawn
// between messages whose server day differs from the previous one.
const dayKeyOf = (message) => {
  const date = parseServerDate(message?.createdAt);
  return (date || new Date()).toDateString();
};

const formatDayLabel = (message, { t, lang }) => {
  const key = dayKeyOf(message);
  const now = new Date();
  if (key === now.toDateString()) return t('chat_day_today');
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  if (key === yesterday) return t('chat_day_yesterday');
  return compactDate(message?.createdAt, lang) || key;
};

const formatWeight = (value, lang) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  const amount = Number.isInteger(n) ? n : n.toFixed(1);
  if (lang === 'ZH') return `${amount} 吨`;
  if (lang === 'EN') return `${amount} t`;
  return `${amount} т`;
};

const formatBytes = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
};

const nowTime = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const newClientId = (prefix = 'c') => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

// A CGR-style Yandex Maps deep link. Real, openable pin — not a promise of an
// in-app live-location feature the "Местопол." button never claimed to be.
const yandexMapsLink = (lat, lng) => `https://yandex.ru/maps/?pt=${lng},${lat}&z=16&l=map`;

const ChatWallpaperPattern = React.memo(function ChatWallpaperPattern({ color, visible }) {
  if (!visible) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={s.chatWallpaper}
      testID="deal-chat-wallpaper"
    >
      {CHAT_WALLPAPER_MARKS.map((mark, index) => (
        <MaterialCommunityIcons
          key={`${mark.name}-${index}`}
          name={mark.name}
          size={mark.size}
          color={color}
          style={[
            s.chatWallpaperMark,
            { top: mark.top, left: mark.left, transform: [{ rotate: mark.rotate }] },
          ]}
        />
      ))}
    </View>
  );
});

export default function DealWorkspaceScreenV2({ navigation, route }) {
  const isFocused = useIsFocused();
  const { t, lang, sp } = useI18n();
  const ui = COPY[lang] || COPY.RU;
  const colors = useV1Colors();
  const { isDark } = useTheme();
  // Chat bubble canon (Commit 5): outgoing = WhatsApp-family green from
  // getBubbleColors, incoming = surface + hairline border. Everything that
  // lives ON a bubble (text, timestamps, translate link, doc icons) derives
  // from these — no standalone hardcoded fork.
  const bubbleMineColors = getBubbleColors(true, !!isDark);
  const bubbleSurfaceFor = React.useCallback((mine) => (mine
    ? { backgroundColor: bubbleMineColors.backgroundColor, borderColor: bubbleMineColors.borderColor }
    : { backgroundColor: colors.surface, borderColor: colors.border }), [bubbleMineColors, colors]);
  const { session } = useAuth();
  const photoSessionRef = React.useRef(null);
  const { toast } = useToast();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  // The dock is positioned in the SafeAreaView's content coordinate space.
  // Passing insets.top here applies the top safe-area twice on Android 15/16:
  // the IME overlap is already measured in screen coordinates by the shared
  // hook, while this screen starts below the top safe area. The second offset
  // creates the blank band seen between the composer and the keyboard.
  const keyboardDockInset = useKeyboardDockInset(window.height);
  const keyboardHostRef = React.useRef(null);
  const [keyboardHostTop, setKeyboardHostTop] = React.useState(0);
  const measureKeyboardHost = React.useCallback(() => {
    if (Platform.OS !== 'ios') return;
    keyboardHostRef.current?.measureInWindow?.((_x, y) => {
      const top = keyboardHostOffset(y);
      setKeyboardHostTop((previous) => previous === top ? previous : top);
    });
  }, []);
  const params = route?.params || {};

  const [dealId, setDealId] = React.useState(params.dealId || null);
  const [roomId, setRoomId] = React.useState(params.roomId || null);
  photoSessionRef.current = session?.user?.id ? JSON.stringify([session.user.id, roomId]) : null;
  // Deep-link audit P1 (2026-09-14): a `/deals/{id}` or `/chats/{id}` link
  // whose id doesn't resolve to one of the current user's own rooms (foreign
  // id, typo, since-deleted deal) used to fall through silently — dealId/
  // roomId stayed null forever and this rendered a blank-looking chat shell
  // with no messages and no way to tell it apart from a real empty deal.
  // Captured once at mount: only an EXPLICIT deep-link target (dealId or
  // roomId passed in) should ever trip the not-found state below — the
  // legitimate partner-only/support-chat entry (no target at all) is
  // handled separately by ChatScreenV2's blockedPartnerEntry redirect.
  const hadExplicitTargetRef = React.useRef(Boolean(params.dealId || params.roomId));
  const [deal, setDeal] = React.useState(() => ({
    status: params.dealStatus || 'accepted',
    from_city: params.fromCity || null,
    to_city: params.toCity || null,
    cargo_desc: params.cargoDesc || null,
    amount: params.amount ?? null,
    currency: params.currency || null,
    plate: params.plate || null,
    counterparty_name: params.partner?.name || null,
  }));
  const [context, setContext] = React.useState({});
  const [partner, setPartner] = React.useState(params.partner || null);
  const [dealLoading, setDealLoading] = React.useState(!params.dealId);
  const [dealLoadError, setDealLoadError] = React.useState(false);
  const [messages, setMessages] = React.useState([]);
  const [historyState, setHistoryState] = React.useState(null);
  const historyRequestRef = React.useRef(null);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [input, setInput] = React.useState('');
  const [inputHeight, setInputHeight] = React.useState(COMPOSER_INPUT_MIN_HEIGHT);
  const [iosComposerLayout, setIosComposerLayout] = React.useState({ height: COMPOSER_INPUT_MIN_HEIGHT, scroll: false });
  const [composerInputWidth, setComposerInputWidth] = React.useState(0);
  const composerWidthRef = React.useRef(0);
  const composerMeasureScopeRef = React.useRef(null);
  const [keyboardVisible, setKeyboardVisible] = React.useState(false);
  const [textSending, setTextSending] = React.useState(false);
  const [timeline, setTimeline] = React.useState([]);
  const [timelineError, setTimelineError] = React.useState(false);
  const [location, setLocation] = React.useState(null);
  const [locationLoading, setLocationLoading] = React.useState(false);
  const [routeSummary, setRouteSummary] = React.useState(null);
  const [gpsClock, setGpsClock] = React.useState(Date.now);
  React.useEffect(() => {
    if (GPS_TRACKING_PAUSED) return undefined;
    const timer = setInterval(() => setGpsClock(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const [statusLoading, setStatusLoading] = React.useState(false);
  const [trackingLoading, setTrackingLoading] = React.useState(false);
  const [viewMode, setViewMode] = React.useState(VIEW_CHAT);
  const [mapExpanded, setMapExpanded] = React.useState(false);
  const [attachOpen, setAttachOpen] = React.useState(false);
  const [callMenuOpen, setCallMenuOpen] = React.useState(false);
  const [statusModalOpen, setStatusModalOpen] = React.useState(false);
  const [ratingModalOpen, setRatingModalOpen] = React.useState(false);
  React.useEffect(() => {
    if (!isFocused) setRatingModalOpen(false);
  }, [isFocused]);
  const [reviewEligibility, setReviewEligibility] = React.useState('idle');
  const promptedReviewRef = React.useRef(null);
  const [recording, setRecording] = React.useState(false);
  const [emojiOpen, setEmojiOpen] = React.useState(false);
  const [recordSecs, setRecordSecs] = React.useState(0);
  const [confirmDialog, setConfirmDialog] = React.useState(null);
  const confirmDialogRef = React.useRef(null);
  const [showJumpLatest, setShowJumpLatest] = React.useState(false);
  const [fullImage, setFullImage] = React.useState(null);
  const [pdfPreview, setPdfPreview] = React.useState(null);
  const [locationSending, setLocationSending] = React.useState(false);
  const translationScope = JSON.stringify([roomId, session?.user?.id || null, lang.toLowerCase()]);
  const textTranslation = React.useMemo(() => createManualTextTranslationState(chatAPI, storage, {
    roomId, userId: session?.user?.id, language: lang,
  }), [translationScope]);
  const [textTranslationRevision, setTextTranslationRevision] = React.useState(0);
  const [voiceRevision, setVoiceRevision] = React.useState(0);
  const voiceScope = JSON.stringify([roomId, session?.user?.id || null]);
  React.useEffect(() => () => { try { voice.stop?.(); } catch {} }, [voiceScope]);
  const historyPages = React.useMemo(() => createChatHistoryPages(), [voiceScope]);
  const [hasOlderMessages, setHasOlderMessages] = React.useState(false);
  const [olderMessagesLoading, setOlderMessagesLoading] = React.useState(false);
  const historyStatus = historyState?.scope === voiceScope ? historyState.status : 'loading';
  const voiceText = React.useMemo(() => createVoiceTranscriptState(chatAPI), [voiceScope]);
  const voiceStateRef = React.useRef(voiceText);
  voiceStateRef.current = voiceText;
  const voiceTranscripts = React.useMemo(() => Object.fromEntries(messages
    .filter((item) => item.voice && item.voiceScope === voiceScope)
    .map((item) => [item.id, voiceText.view(item.id, lang, t)])),
  [messages, voiceText, voiceScope, voiceRevision, lang, t]);

  const listRef = React.useRef(null);
  const inputRef = React.useRef(null);
  const inputValueRef = React.useRef('');
  const inputHeightRef = React.useRef(COMPOSER_INPUT_MIN_HEIGHT);
  const setComposerHeight = React.useCallback((value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) return;
    const next = Math.max(
      COMPOSER_INPUT_MIN_HEIGHT,
      Math.min(COMPOSER_INPUT_MAX_HEIGHT, Math.round(numeric)),
    );
    if (inputHeightRef.current === next) return;
    inputHeightRef.current = next;
    setInputHeight(next);
  }, []);
  const mounted = React.useRef(true);
  const chatFocusedRef = React.useRef(false);
  const chatAppActiveRef = React.useRef(AppState.currentState === 'active');
  const tripActionScope = React.useRef({ focused: false, generation: 0 });
  const tripStartBusy = React.useRef(false);
  useFocusEffect(React.useCallback(() => {
    tripActionScope.current.focused = true;
    return () => {
      tripActionScope.current.focused = false;
      tripActionScope.current.generation++;
      // Уход/смена identity отменяет ожидающий пользовательский ответ.
      const pending = confirmDialogRef.current;
      confirmDialogRef.current = null;
      pending?.resolve?.(false);
      setConfirmDialog(null);
      setStatusModalOpen(false);
    };
  }, [dealId, roomId, session?.user?.id]));
  const recordStartRef = React.useRef(0);
  const recordStopRequestedRef = React.useRef(false);
  const recordAutoStoppedRef = React.useRef(false);
  const textSendBusyRef = React.useRef(false);
  const finishRecordingRef = React.useRef(null);
  const nearBottomRef = React.useRef(true);
  const userScrolledAwayRef = React.useRef(false);
  const pendingAutoScrollRef = React.useRef(false);
  // Let the next FlatList measurement consume a single pending receiver
  // update. Repeating delayed scrolls on every poll caused a visible iOS
  // flicker and displaced a user who was reading earlier history.
  const scheduleAutoScrollRef = React.useRef(null);
  scheduleAutoScrollRef.current = () => {
    if (!mounted.current || (userScrolledAwayRef.current && !nearBottomRef.current)) return;
    listRef.current?.scrollToEnd?.({ animated: false });
  };
  const initialMessagesLoadedRef = React.useRef(false);
  const lastCountRef = React.useRef(0);
  // Keep a valid source stable, but allow renewed private URLs before expiry.
  const attachmentUrlCache = React.useRef(new Map());
  const role = params.role || session?.user?.role || 'client';
  const isDriver = role === 'driver';
  const isShipper = !isDriver;
  const language = getLanguage();

  // iOS keeps KAV padding below. Android 15/16 can keep the React root at full
  // height despite adjustResize. Reserve the measured IME overlap for the
  // entire chat viewport, including its list and composer. Zero on resized
  // windows and on iOS, avoiding a second inset.
  React.useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  const askConfirm = React.useCallback((title, message = '', confirmLabel = t('confirm'), destructive = false) => {
    if (!mounted.current || !tripActionScope.current.focused || confirmDialogRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      const dialog = { title, message, confirmLabel, destructive, resolve,
        generation: tripActionScope.current.generation };
      confirmDialogRef.current = dialog;
      setConfirmDialog(dialog);
    });
  }, [t]);
  const settleConfirm = React.useCallback((answer, expected = confirmDialogRef.current) => {
    const current = confirmDialogRef.current;
    if (!current || current !== expected) return;
    confirmDialogRef.current = null;
    setConfirmDialog(null);
    const isCurrent = mounted.current && tripActionScope.current.focused
      && current.generation === tripActionScope.current.generation;
    current.resolve(Boolean(answer) && isCurrent);
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; try { voice.stop?.(); } catch {} };
  }, []);

  const chatDraft = React.useMemo(() => createChatDraft(storage, session?.user?.id, roomId), [session?.user?.id, roomId]);
  composerMeasureScopeRef.current = chatDraft;
  const iosComposerHeight = input.length ? iosComposerLayout.height : COMPOSER_INPUT_MIN_HEIGHT;
  React.useEffect(() => {
    inputValueRef.current = '';
    setInput('');
    setComposerHeight(COMPOSER_INPUT_MIN_HEIGHT);
    chatDraft.connect((value) => {
      inputValueRef.current = value;
      setInput(value);
    });
    return () => chatDraft.disconnect();
  }, [chatDraft, setComposerHeight]);

  // Section 2: focusing the composer must close every overlay that could
  // otherwise sit on top of it (attach menu, call menu). The map itself
  // cannot be open while the composer is mounted — it only renders in
  // viewMode === 'chat' — so this already satisfies "закрывать карту" by
  // construction, not by an extra branch.
  const onComposerFocus = React.useCallback(() => {
    setAttachOpen(false);
    setCallMenuOpen(false);
    setEmojiOpen(false);
  }, []);

  const collapseComposer = React.useCallback(() => {
    setEmojiOpen(false);
    if (recording || input.trim()) return;
    setAttachOpen(false);
    setCallMenuOpen(false);
    inputRef.current?.blur?.();
    Keyboard.dismiss();
  }, [input, recording]);

  React.useEffect(() => {
    if (!recording) { setRecordSecs(0); return undefined; }
    const timer = globalThis.setInterval(() => {
      const elapsedMs = Math.max(0, Date.now() - recordStartRef.current);
      const elapsed = Math.floor(elapsedMs / 1000);
      setRecordSecs(Math.min(VOICE_MAX_DURATION_SEC, elapsed));
      if (elapsedMs >= (VOICE_MAX_DURATION_SEC * 1000) - VOICE_AUTO_STOP_GUARD_MS
        && !recordStopRequestedRef.current) {
        recordAutoStoppedRef.current = true;
        recordStopRequestedRef.current = true;
        finishRecordingRef.current?.();
      }
    }, 500);
    return () => globalThis.clearInterval(timer);
  }, [recording]);

  React.useEffect(() => {
    let cancelled = false;
    const resolve = async () => {
      if (dealId) {
        // An explicit deal ID is enough to load the authorized deal. Resolve
        // its room from that deal response instead of blocking on /rooms.
        setDealLoading(false);
        return;
      }
      try {
        const data = await chatAPI.rooms();
        if (cancelled) return;
        const rooms = data?.rooms || [];
        let room = roomId ? rooms.find((item) => item.id === roomId) : null;
        if (!room && dealId) room = rooms.find((item) => item.deal_id === dealId);
        if (room) {
          if (!roomId) setRoomId(room.id);
          if (!dealId && room.deal_id) setDealId(room.deal_id);
          setPartner((prev) => ({
            id: prev?.id || room.partner_id || null,
            name: prev?.name || room.partner_name || null,
            role: prev?.role || room.partner_role || null,
          }));
          setUnreadCount(Number(room.unread_count || room.unread || 0));
        }
      } catch { /* keep navigation data */ }
      if (!cancelled) setDealLoading(false);
    };
    resolve();
    return () => { cancelled = true; };
  }, [dealId, roomId]);

  const refreshDeal = React.useCallback(async () => {
    if (!dealId) return;
    try {
      const server = await marketAPI.getDeal(dealId);
      if (!mounted.current) return;
      if (!server || server.ok === false) { setDealLoadError(true); return; }
      setDealLoadError(false);
      if (server.chat_room_id && !roomId) setRoomId(server.chat_room_id);
      setDeal((prev) => ({
        ...prev, ...server,
        status: pickDealStatus(prev?.status, server.status || 'accepted'),
        from_city: server.from_city || prev?.from_city,
        to_city: server.to_city || prev?.to_city,
        cargo_desc: server.cargo_desc || prev?.cargo_desc,
        amount: server.amount ?? prev?.amount,
        currency: server.currency || prev?.currency,
        plate: server.plate || prev?.plate,
        counterparty_name: server.counterparty_name || prev?.counterparty_name,
      }));
      if (server.counterparty_name) setPartner((prev) => ({ ...(prev || {}), name: server.counterparty_name }));

      const detail = {};
      if (server.cargo_id) {
        try { detail.cargo = await marketAPI.getCargo(server.cargo_id); } catch {}
      }
      if (server.trip_id) {
        try { detail.trip = await marketAPI.getTrip(server.trip_id); } catch {}
      }
      if (mounted.current) setContext(detail);
    } catch { if (mounted.current) setDealLoadError(true); }
  }, [dealId, roomId]);

  const refreshTimeline = React.useCallback(async () => {
    if (!dealId) return;
    try {
      const result = await chatAPI.dealTimeline(dealId);
      if (mounted.current) {
        setTimeline(Array.isArray(result?.events) ? result.events : []);
        setTimelineError(false);
      }
    } catch { if (mounted.current) setTimelineError(true); }
  }, [dealId]);

  React.useEffect(() => {
    refreshDeal();
    refreshTimeline();
    if (!dealId) return undefined;
    // Both participants must see the authoritative FSM history without
    // needing a local action or a remount. Keep it on the same cadence as
    // deal status so the header and timeline cannot drift apart.
    const timer = setInterval(() => {
      refreshDeal();
      refreshTimeline();
    }, 15000);
    return () => clearInterval(timer);
  }, [dealId, refreshDeal, refreshTimeline]);

  const openStatusModal = React.useCallback(() => {
    setStatusModalOpen(true);
    refreshDeal();
    refreshTimeline();
  }, [refreshDeal, refreshTimeline]);

  // Documents render as ordinary bubbles in the same list as text/photo/voice
  // (PR #255 review item 5: "не отдельной нижней панелью, а как обычное
  // сообщение в ленте"). The backend keeps documents in message_attachments,
  // separate from chat_messages, so each poll merges both by created_at —
  // deliberately NOT a chat_messages schema change (see commit message).
  const loadMessages = React.useCallback(async (older = false) => {
    if (!roomId || !chatFocusedRef.current || !chatAppActiveRef.current) return;
    // Один poll на комнату/сессию: медленный storage не создаёт очередь
    // параллельных запросов и ответов, перезаписывающих свежую историю.
    if (historyRequestRef.current?.owner === voiceText) return;
    const loadingOlder = older === true;
    if (loadingOlder && !historyPages.hasOlder()) return;
    if (loadingOlder) setOlderMessagesLoading(true);
    const request = { owner: voiceText, readBefore: Date.now() };
    historyRequestRef.current = request;
    try {
      const [result, attachResult] = await Promise.all([
        chatAPI.messages(roomId, 100, loadingOlder ? historyPages.offset() : 0),
        chatAPI.listAttachments(roomId).catch(() => ({ attachments: [] })),
      ]);
      // Ответ старой комнаты/сессии не восстанавливает приватный voice cache.
      if (!mounted.current || !chatFocusedRef.current || !chatAppActiveRef.current || voiceStateRef.current !== voiceText) return;
      if (!Array.isArray(result?.messages)) throw new Error('Invalid chat history response');
      const history = historyPages.merge(result.messages, loadingOlder);
      setHasOlderMessages(historyPages.hasOlder());
      const mapped = history.map((message) => {
        const mine = typeof message.mine === 'boolean' ? message.mine : message.sender_id === session?.user?.id;
        const isVoice = !!message.is_voice;
        const system = message.sender_id === 'system';
        const cacheKey = `${isVoice ? 'voice' : 'photo'}:${message.id}`;
        const issuedUrl = resolveAttachment(message.photo_url);
        const mediaUrl = cacheIssuedAttachmentUrl(attachmentUrlCache.current, cacheKey, issuedUrl);
        return {
          id: String(message.id),
          clientMsgId: message.client_msg_id || null,
          mine, system,
          text: system ? localizeSystemMessage(message.text || '', lang) : (message.text || ''),
          photo: (!!message.photo_url || !!message.private_media_available || !!message.attachment_unavailable) && !isVoice,
          attachmentUnavailable: !!message.attachment_unavailable,
          voice: isVoice,
          voiceScope: isVoice ? voiceScope : null,
          mediaUrl,
          voiceDuration: Number(message.voice_duration || 0),
          // Polling receives only hidden-STT readiness metadata. Text itself
          // is fetched on the user's explicit "Показать текст" action.
          voiceProcessingStatus: message.voice_processing_status || null,
          voiceTranscriptReady: !!message.voice_transcript_ready,
          time: fmtMessageTime(message.created_at),
          createdAt: message.created_at,
          read: !!message.is_read,
        };
      });
      // hydrate только восстанавливает сохранённые результаты. Он не должен
      // сам запускать STT/перевод при polling или после перезапуска чата.
      voiceText.hydrate(mapped);
      const serverDocs = (attachResult?.attachments || [])
        .filter((a) => a.kind === 'document')
        .map((a) => {
          const cacheKey = `doc:${a.id}`;
          const issuedUrl = resolveAttachment(a.url);
          const docUrl = cacheIssuedAttachmentUrl(attachmentUrlCache.current, cacheKey, issuedUrl);
          const docName = displayAttachmentFilename(a.original_name) || a.id;
          return {
            id: `doc_${a.id}`,
            attachmentId: a.id,
            clientUploadId: a.client_upload_id || null,
            mine: isOwnDocument(a, session?.user?.id),
            kind: 'document',
            docName,
            docSize: a.size_bytes,
            docKind: documentKindFromFile(a.mime_type, docName),
            docUrl,
            docDownloadUrl: a.download_url || docUrl,
            docStatus: 'uploaded',
            time: fmtMessageTime(a.created_at),
            createdAt: a.created_at,
          };
        });
      setMessages((previous) => {
        const next = reconcileChatMessages(previous, mapped, serverDocs);
        if (!loadingOlder && next !== previous && next.length > previous.length
          && (!userScrolledAwayRef.current || nearBottomRef.current)) pendingAutoScrollRef.current = true;
        return next;
      });
      // The first server payload can trigger FlatList's scroll callback before
      // its content height is known, leaving nearBottomRef=false even though
      // the user has not scrolled. Anchor an opened chat to its latest message
      // once, so a new receiver message is visible without a manual swipe.
      if (!initialMessagesLoadedRef.current) {
        initialMessagesLoadedRef.current = true;
        userScrolledAwayRef.current = false;
        nearBottomRef.current = true;
        setShowJumpLatest(false);
        scheduleAutoScrollRef.current?.();
      }
      dismissReadChatNotifications(roomId, {
        readBefore: request.readBefore,
        isCurrent: () => mounted.current && chatFocusedRef.current
          && chatAppActiveRef.current && voiceStateRef.current === voiceText,
      });
      setUnreadCount(0);
      notifyChatRead();
      refreshAppIconBadge();
      setHistoryState({ scope: voiceScope, status: 'ready' });
    } catch {
      // Сохраняем уже загруженное, но не выдаём ошибку за пустую комнату.
      if (mounted.current && voiceStateRef.current === voiceText) {
        setHistoryState({ scope: voiceScope, status: 'error' });
      }
    } finally {
      if (historyRequestRef.current === request) historyRequestRef.current = null;
      if (mounted.current && voiceStateRef.current === voiceText) setOlderMessagesLoading(false);
    }
  }, [roomId, session?.user?.id, lang, voiceText, voiceScope, historyPages]);

  // GET /messages marks the room read: poll only while it is visible.
  useFocusEffect(
    React.useCallback(() => {
      if (!roomId) return undefined;
      chatFocusedRef.current = true;
      chatAppActiveRef.current = AppState.currentState === 'active';
      setActiveRoom(chatAppActiveRef.current ? roomId : null);
      loadMessages();
      const timer = setInterval(loadMessages, 3000);
      const appState = AppState.addEventListener('change', (state) => {
        chatAppActiveRef.current = state === 'active';
        setActiveRoom(chatAppActiveRef.current ? roomId : null);
        if (chatAppActiveRef.current) loadMessages();
      });
      return () => {
        chatFocusedRef.current = false;
        clearInterval(timer);
        appState?.remove?.();
        setActiveRoom(null);
      };
    }, [roomId, loadMessages]),
  );

  // P0 30.08.2026: комната сделки — единственный реальный чат обеих ролей
  // (CLAUDE.md: переписка живёт внутри «Сделок»), но она только КЛАЛА
  // неотправленный текст в outbox и никогда его не разгружала: flushOutbox
  // звался лишь из App.js (старт/возврат в active) и из старого ChatScreen.
  // На вебе, пока страницу не перезагрузят, flush мог не случиться за всю
  // сессию — текст висел в очереди, до собеседника не доходил, а после
  // обновления пузырь пропадал. Прогоняем очередь при входе в комнату и при
  // возврате приложения в active; onDrop помечает пузырь «не отправлено»,
  // чтобы недоставленное не исчезало молча.
  React.useEffect(() => {
    if (!roomId) return undefined;
    const doFlush = async () => {
      try {
        const sent = await flushOutbox((p, guard) => chatAPI.send(p, guard), session?.user?.id, {
          onDrop: (item) => {
            if (!mounted.current) return;
            setMessages((items) => items.map((m) => (m.id === item.clientId
              ? { ...m, sendStatus: 'failed', sendError: t('chat_send_failed') }
              : m)));
          },
        });
        if (sent > 0 && mounted.current) loadMessages();
      } catch { /* следующий flush повторит */ }
    };
    doFlush();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') doFlush(); });
    return () => sub?.remove?.();
  }, [roomId, session?.user?.id, loadMessages, t]);

  React.useEffect(() => { lastCountRef.current = messages.length; }, [messages.length]);

  React.useEffect(() => textTranslation.connect(() => setTextTranslationRevision((value) => value + 1)), [textTranslation]);
  React.useEffect(() => { void textTranslation.hydrate(); }, [textTranslation]);

  React.useEffect(() => voiceText.connect(() => setVoiceRevision((value) => value + 1)), [voiceText]);

  const toggleVoiceTranscript = React.useCallback(async (item) => {
    if (item.voiceScope !== voiceScope) return;
    await voiceText.toggle(item, lang);
  }, [voiceText, voiceScope, lang]);

  const toggleVoiceOriginal = React.useCallback((item) => {
    if (item.voiceScope !== voiceScope) return;
    voiceText.toggleOriginal(item.id, lang);
  }, [voiceText, voiceScope, lang]);

  const translateVoiceTranscript = React.useCallback(async (item) => {
    if (item.voiceScope !== voiceScope) return;
    await voiceText.retry(item, lang);
  }, [voiceText, voiceScope, lang]);

  const retryVoiceTranscript = React.useCallback(async (item) => {
    if (item.voiceScope !== voiceScope) return;
    await voiceText.retry(item, lang);
  }, [voiceText, voiceScope, lang]);

  const trackingActive = !GPS_TRACKING_PAUSED && Boolean(dealId && LIVE_TRACKING_STATUSES.includes(deal?.status));
  const locationReadable = !GPS_TRACKING_PAUSED && Boolean(dealId && LOCATION_HISTORY_STATUSES.includes(deal?.status));
  useDealLocationBroadcast(dealId ? [dealId] : [], { enabled: isFocused && viewMode === VIEW_MAP && role === 'driver' && trackingActive });
  const refreshLocation = React.useCallback(async () => {
    if (!locationReadable || !dealId) {
      setLocation(null);
      setLocationLoading(false);
      return;
    }
    setLocationLoading(true);
    try {
      const result = await marketAPI.getDealLocation(dealId);
      if (!mounted.current) return;
      if (result?.has_location && result.location) setLocation(result.location);
      // P1 (аудит 2026-08-21): раньше ветки else не было — если сервер
      // авторитетно отвечал has_location:false (водитель остановил трекинг,
      // согласие отозвано, запись удалена), последняя точка навсегда
      // оставалась на карте грузоотправителя со счётчиком «обновлено N минут
      // назад». Гасим ТОЛЬКО по успешному ответу (result.ok === true):
      // сетевая ошибка отдаёт ok:false и не должна стирать валидную позицию.
      else if (result?.ok === true) setLocation(null);
    } finally {
      if (mounted.current) setLocationLoading(false);
    }
  }, [dealId, locationReadable]);
  React.useEffect(() => {
    refreshLocation();
    if (!trackingActive) return undefined;
    const timer = setInterval(refreshLocation, 10000);
    return () => clearInterval(timer);
  }, [trackingActive, refreshLocation]);

  const from = deal?.from_city || params.fromCity || '—';
  const to = deal?.to_city || params.toCity || '—';
  const routePoints = React.useMemo(() => dedupePoints([...parseRouteCities(from), ...parseRouteCities(to)]), [from, to]);
  // Track B / B1 fix: this embedded map used to render TruckMap with no
  // `vehicle` prop at all, silently dropping the payload-aware road-routing
  // wiring that RouteMap.js/TrackTruckScreen.js carry (see
  // tests/frontend/test_vehicle_weight_routing.mjs and its 3-round review
  // history). Mirrors RouteMap.js exactly: payload_t (cargo capacity), never
  // weight_t (full vehicle mass) — we don't collect the latter anywhere.
  const vehicle = React.useMemo(() => {
    const tons = Number(deal?.trip_capacity_tons);
    return Number.isFinite(tons) && tons > 0 ? { payload_t: tons } : null;
  }, [deal?.trip_capacity_tons]);
  const lat = location?.lat != null ? Number(location.lat) : null;
  const lng = location?.lng != null ? Number(location.lng) : null;
  const hasCoordinates = Number.isFinite(lat) && Number.isFinite(lng);
  const hasLivePoint = trackingActive && hasCoordinates;
  const onRouteSummary = React.useCallback((summary) => setRouteSummary(summary || null), []);

  const updatedText = React.useMemo(() => {
    const capturedMs = Number(location?.captured_at_ms);
    const date = Number.isFinite(capturedMs) && capturedMs > 0
      ? new Date(capturedMs)
      : parseServerDate(location?.updated_at);
    if (!date) return null;
    const minutes = Math.max(0, Math.round((gpsClock - date.getTime()) / 60000));
    if (minutes === 0) return ui.updatedNow;
    if (minutes < 60) return `${ui.updated} ${minutes} ${ui.min} ${ui.ago}`;
    if (minutes < 1440) return `${ui.updated} ${Math.floor(minutes / 60)} ${ui.hour} ${ui.ago}`;
    return `${ui.updated} ${Math.floor(minutes / 1440)} ${ui.day} ${ui.ago}`;
  }, [location?.captured_at_ms, location?.updated_at, ui, gpsClock]);
  const capturedMs = Number(location?.captured_at_ms) || parseServerDate(location?.updated_at)?.getTime();
  const metrics = routeMetricValues(routeSummary, hasLivePoint && capturedMs > 0
    && gpsClock - capturedMs >= -5000 && gpsClock - capturedMs <= 180000);

  const changeDealStatus = React.useCallback(async (nextStatus, captureMode = null) => {
    if (!dealId || statusLoading) return null;
    setStatusLoading(true);
    try {
      const result = await marketAPI.updateDealStatus(dealId, nextStatus, captureMode);
      if (result?.ok === false) toast(result.detail || t('update_failed'), 'error');
      await refreshDeal();
      await refreshTimeline();
      return result;
    } catch { toast(t('no_connection'), 'error'); return null; }
    finally { setStatusLoading(false); }
  }, [dealId, statusLoading, refreshDeal, refreshTimeline, toast, t]);

  const startTrip = React.useCallback(async () => {
    if (!dealId || trackingLoading || statusLoading || tripStartBusy.current || !tripActionScope.current.focused) return;
    const generation = tripActionScope.current.generation;
    const isCurrent = () => mounted.current && tripActionScope.current.focused
      && tripActionScope.current.generation === generation;
    tripStartBusy.current = true;
    setTrackingLoading(true);
    try {
      if (GPS_TRACKING_PAUSED) {
        // Старый backend не должен молча включить continuous/watchdog.
        const capability = await marketAPI.activeTrackingDeals();
        if (!isCurrent()) return;
        if (capability?.snapshot_location_supported !== true) {
          toast(t('gps_snapshot_server_unavailable'), 'error');
          return;
        }
        await changeDealStatus('in_progress', 'snapshot');
        return;
      }
      const permission = await ensureBackgroundLocationPermission();
      if (!isCurrent()) return;
      if (!permission.ok) { toast(t('track_permission_needed'), 'error'); return; }
      const health = await getLocationHealth({ requestPosition: !FOREGROUND_LOCATION_ONLY });
      if (!isCurrent()) return;
      if (health.state !== 'ready') {
        const message = health.state === 'system_disabled' ? t('gps_system_disabled')
          : health.state === 'no_fix' ? t('gps_no_fix')
            : t('track_permission_needed');
        toast(message, 'error');
        return;
      }
      if (FOREGROUND_LOCATION_ONLY) {
        const capability = await marketAPI.activeTrackingDeals();
        if (!isCurrent()) return;
        if (capability?.snapshot_location_supported !== true) {
          toast(t('gps_snapshot_server_unavailable'), 'error');
          return;
        }
      }
      const result = await changeDealStatus('in_progress', FOREGROUND_LOCATION_ONLY ? 'snapshot' : null);
      if (!isCurrent()) return;
      if (result?.ok && !FOREGROUND_LOCATION_ONLY) {
        const point = await getCurrentLocationPayload();
        if (!isCurrent()) return;
        if (point) {
          await marketAPI.sendDealLocation(dealId, point);
          if (isCurrent()) setLocation(point);
        }
      }
    } catch {
      if (isCurrent()) toast(t('no_connection'), 'error');
    } finally {
      tripStartBusy.current = false;
      if (mounted.current) setTrackingLoading(false);
    }
  }, [dealId, trackingLoading, statusLoading, changeDealStatus, toast, t]);

  const nextAction = React.useMemo(() => (
    getAvailableDealActions({
      role,
      status: deal?.status,
      isInternational: deal?.is_international,
      t,
    })[0] || null
  ), [role, deal?.status, deal?.is_international, t]);

  const runNextAction = React.useCallback(async () => {
    if (!nextAction || nextAction.disabled || !mounted.current || !tripActionScope.current.focused) return;
    const generation = tripActionScope.current.generation;
    if (nextAction.key === 'in_progress') { await startTrip(); return; }
    if (['delivered', 'received', 'completed'].includes(nextAction.key)) {
      const message = nextAction.key === 'delivered'
        ? t('confirm_mark_delivered')
        : nextAction.key === 'received'
          ? t('confirm_receipt')
          : t('confirm_complete_deal');
      const ok = await askConfirm(nextAction.label, message, nextAction.label);
      if (!ok) return;
    }
    if (!mounted.current || !tripActionScope.current.focused || tripActionScope.current.generation !== generation) return;
    await changeDealStatus(nextAction.key);
  }, [nextAction, startTrip, askConfirm, t, changeDealStatus]);

  const recipientId = partner?.id || (isDriver ? deal?.shipper_id : deal?.driver_id) || null;

  // A completed transport must end with a visible two-sided review step.
  // Check the server so an already submitted review is not requested again;
  // when talking to an older backend without the eligibility endpoint, keep
  // the completion CTA available and let POST /reviews enforce deduplication.
  React.useEffect(() => {
    if (deal?.status !== 'completed' || !recipientId || !dealId) {
      setReviewEligibility('idle');
      return undefined;
    }
    let cancelled = false;
    setReviewEligibility('loading');
    reviewsAPI.eligibility(recipientId, dealId)
      .then((result) => {
        if (cancelled) return;
        const next = result?.eligible ? 'eligible' : result?.already_reviewed ? 'submitted' : 'unavailable';
        setReviewEligibility(next);
      })
      .catch((error) => {
        if (cancelled) return;
        const fallback = error?.status === 404 ? 'eligible' : 'error';
        setReviewEligibility(fallback);
      });
    return () => { cancelled = true; };
  }, [deal?.status, recipientId, dealId, isFocused]);

  // The rating dialog is another native Modal. Keep it behind the open
  // status/history sheet and present it only after that host has closed.
  React.useEffect(() => {
    if (reviewEligibility !== 'eligible' || !isFocused || statusModalOpen || !dealId
        || promptedReviewRef.current === dealId) return;
    promptedReviewRef.current = dealId;
    setRatingModalOpen(true);
  }, [reviewEligibility, isFocused, statusModalOpen, dealId]);

  // Shared by the composer, quick-reply, and call-link — every "send a fixed
  // string" action funnels through here so error handling (section 6) is
  // written once. Returns the local optimistic id so callers can retry.
  const sendRawText = React.useCallback(async (body, retryId = null) => {
    if (!body || (!roomId && !recipientId)) return;
    const clientId = retryId || newClientId();
    setMessages((items) => retryId
      ? items.map((item) => item.id === retryId ? { ...item, sendStatus: 'sending', sendError: null } : item)
      : [...items, {
        id: clientId, clientMsgId: clientId, mine: true, text: body, time: nowTime(), optimistic: true, sendStatus: 'sending',
      }]);
    setAttachOpen(false);
    setCallMenuOpen(false);
    setEmojiOpen(false);
    nearBottomRef.current = true;
    setShowJumpLatest(false);
    setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 60);
    const payload = {
      roomId, toUserId: recipientId, text: body,
      cargoId: deal?.cargo_id || params.cargoId || null,
      tripId: deal?.trip_id || params.tripId || null,
      clientMsgId: clientId,
    };
    try {
      const result = await chatAPI.send(payload);
      if (result?.room_id && !roomId) setRoomId(result.room_id);
      setTimeout(loadMessages, 120);
    } catch (error) {
      if (error?.isNetwork) {
        try {
          await enqueueOutbox({ clientId, payload }, session?.user?.id);
        } catch {
          const sendError = t('chat_send_failed');
          setMessages((items) => items.map((m) => m.id === clientId ? { ...m, sendStatus: 'failed', sendError } : m));
          toast(sendError, 'error');
          return;
        }
        toast(t('chat_queued'), 'info', 2200);
        setMessages((items) => items.map((m) => (m.id === clientId ? { ...m, sendStatus: 'queued' } : m)));
        return;
      }
      // Section 6: never silently drop the bubble — surface the real reason.
      // 403 is a known, finite case (chat gated until deal accepted) so it
      // gets a fully localized message; 400 varies per input and the owner
      // explicitly asked to show backend detail for it (accepted trade-off:
      // backend error strings are Russian-only, same as the rest of the API —
      // see CLAUDE.md's known non-blocking findings).
      const errorText = error?.status === 403
        ? t('chat_error_403')
        : error?.status === 400 && error?.detail
          ? `${t('chat_error_prefix')}: ${error.detail}`
          : t('chat_send_failed');
      toast(errorText, 'error');
      setMessages((items) => items.map((m) => (m.id === clientId ? { ...m, sendStatus: 'failed', sendError: errorText } : m)));
    }
  }, [roomId, recipientId, deal?.cargo_id, deal?.trip_id, params.cargoId, params.tripId, loadMessages, session?.user?.id, toast, t]);

  const sendText = React.useCallback(async () => {
    if (textSendBusyRef.current) return;
    const body = input.trim();
    if (!body) return;
    textSendBusyRef.current = true;
    setTextSending(true);
    setInput('');
    inputValueRef.current = '';
    chatDraft.set('');
    setComposerHeight(COMPOSER_INPUT_MIN_HEIGHT);
    setEmojiOpen(false);
    try {
      await sendRawText(body);
    } finally {
      textSendBusyRef.current = false;
      setTextSending(false);
    }
  }, [input, sendRawText, setComposerHeight, chatDraft]);

  const retryFailedText = React.useCallback((item) => {
    if (item.sendStatus !== 'failed') return;
    return sendRawText(item.text, item.clientMsgId || item.id);
  }, [sendRawText]);

  const sendQuickReply = React.useCallback(() => {
    setAttachOpen(false);
    sendRawText(t('deal_chat_quick_reply'));
  }, [sendRawText, t]);

  const sendCallLink = React.useCallback(() => {
    setCallMenuOpen(false);
    setAttachOpen(false);
    sendRawText(t('deal_chat_call_link_text'));
  }, [sendRawText, t]);

  const sendLocation = React.useCallback(async () => {
    setAttachOpen(false);
    if (GPS_TRACKING_PAUSED || locationSending) return;
    setLocationSending(true);
    try {
      const permission = await requestForegroundLocationPermission();
      if (!permission.ok) { toast(t('location_denied'), 'error'); return; }
      const point = await getCurrentLocationPayload();
      if (!point) { toast(t('location_denied'), 'error'); return; }
      const link = yandexMapsLink(point.lat, point.lng);
      await sendRawText(`📍 ${t('deal_chat_my_location')}: ${link}`);
    } finally {
      if (mounted.current) setLocationSending(false);
    }
  }, [locationSending, sendRawText, toast, t]);

  const photoSendingRef = React.useRef(new Set());
  const uploadPhoto = React.useCallback(async (item) => {
    if (photoSendingRef.current.has(item.id)) return;
    photoSendingRef.current.add(item.id);
    const photoSession = photoSessionRef.current;
    const guard = { isCurrent: () => !!photoSession && photoSessionRef.current === photoSession };
    setMessages((items) => items.map((m) => (m.id === item.id ? { ...m, sendStatus: 'uploading', sendError: null } : m)));
    try {
      await sendPhotoWithRecovery({
        previousKey: item.photoKey, localUri: item.mediaUrl, isCurrent: guard.isCurrent,
        upload: async (uri) => (await chatAPI.uploadChatPhoto(uri, guard))?.photo_key,
        onKey: (photoKey) => setMessages((items) => items.map((m) => (m.id === item.id ? { ...m, photoKey, sendStatus: 'sending' } : m))),
        send: (photoKey) => chatAPI.send({
          roomId, toUserId: recipientId, photoUrl: photoKey,
          cargoId: deal?.cargo_id || params.cargoId || null,
          tripId: deal?.trip_id || params.tripId || null,
          clientMsgId: item.id,
        }, guard),
      });
      if (!guard.isCurrent()) return;
      setMessages((items) => items.map((m) => (m.id === item.id ? { ...m, sendStatus: 'sent' } : m)));
      setTimeout(loadMessages, 120);
    } catch (error) {
      if (!guard.isCurrent()) return;
      const sendError = error?.isNetwork ? t('no_connection') : t('chat_send_failed');
      setMessages((items) => items.map((m) => (m.id === item.id ? { ...m, sendStatus: 'failed', sendError } : m)));
    } finally {
      photoSendingRef.current.delete(item.id);
    }
  }, [roomId, recipientId, deal?.cargo_id, deal?.trip_id, params.cargoId, params.tripId, loadMessages, t]);

  const sendPhoto = React.useCallback(async (camera) => {
    try {
      if (camera) {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (permission.status !== 'granted') return;
      } else {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (permission.status !== 'granted') return;
      }
      const pick = camera
        ? await ImagePicker.launchCameraAsync({ quality: 1 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 1 });
      if (pick.canceled || !pick.assets?.[0]?.uri) return;
      const source = pick.assets[0].uri;
      let uri = source;
      try { uri = await compressImage(source, { preset: 'chat' }); } catch {}
      const clientId = newClientId();
      const item = {
        id: clientId, mine: true, text: '', photo: true, mediaUrl: uri,
        time: nowTime(), optimistic: true, sendStatus: 'uploading',
      };
      setMessages((items) => [...items, item]);
      setAttachOpen(false);
      await uploadPhoto(item);
    } catch (error) {
      toast(error?.isNetwork ? t('no_connection') : t('chat_send_failed'), 'error');
    }
  }, [uploadPhoto, toast, t]);

  const sendGalleryPhoto = React.useCallback(() => sendPhoto(false), [sendPhoto]);
  const sendCameraPhoto = React.useCallback(() => sendPhoto(true), [sendPhoto]);

  // Documents: one clientUploadId drives both the initial attempt and any
  // Retry, mirroring DealAttachments.js's idempotency pattern so a double
  // tap on Retry cannot create a duplicate durable file server-side.
  const uploadDocument = React.useCallback(async (docItem) => {
    setMessages((items) => items.map((m) => (m.id === docItem.id ? { ...m, docStatus: 'uploading', docErrorText: null } : m)));
    try {
      await chatAPI.uploadAttachment(roomId, {
        uri: docItem.docUri, kind: 'document', name: docItem.docName, type: docItem.docMime,
        clientUploadId: docItem.id,
      });
      setTimeout(loadMessages, 120);
    } catch (error) {
      const key = error?.isNetwork ? 'doc_error_network'
        : error?.status === 413 ? 'doc_error_too_large'
          : error?.status === 415 ? 'doc_error_unsupported'
            : (error?.status === 401 || error?.status === 403) ? 'doc_error_forbidden'
              : error?.status >= 500 ? 'doc_error_server'
                : 'doc_error_failed';
      setMessages((items) => items.map((m) => (m.id === docItem.id ? { ...m, docStatus: 'failed', docErrorText: t(key) } : m)));
    }
  }, [roomId, loadMessages, t]);

  const retryDocument = React.useCallback((item) => {
    uploadDocument({ ...item, docStatus: 'retrying' });
  }, [uploadDocument]);

  const pickAndSendDocument = React.useCallback(async () => {
    setAttachOpen(false);
    setEmojiOpen(false);
    if (!roomId) return;
    const res = await DocumentPicker.getDocumentAsync({
      type: DOC_ATTACH_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (res?.canceled) return;
    const file = res?.assets?.[0];
    if (!file?.uri) return;
    const kind = documentKindFromFile(file.mimeType, file.name);
    const localId = newClientId('doc');
    const docItem = {
      id: localId, mine: true, kind: 'document', optimistic: true,
      docName: file.name || `document.${kind.ext}`,
      docSize: file.size || null,
      docKind: kind,
      docStatus: 'uploading',
      docUri: file.uri,
      docMime: kind.mime,
      time: nowTime(),
    };
    setMessages((items) => [...items, docItem]);
    await uploadDocument(docItem);
  }, [roomId, uploadDocument]);

  const cancelRecording = React.useCallback(async () => {
    setRecording(false);
    try { await voice.stopRecording(); } catch {}
  }, []);

  const appendOptimisticVoice = React.useCallback((uri, duration) => {
    const clientId = newClientId('voice');
    setMessages((items) => [...items, {
      id: clientId,
      clientMsgId: clientId,
      mine: true,
      text: `🎤 ${ui.voiceMessage}`,
      voice: true,
      mediaUrl: uri,
      voiceDuration: duration,
      time: nowTime(),
      optimistic: true,
      sendStatus: 'uploading',
    }]);
    nearBottomRef.current = true;
    setShowJumpLatest(false);
    setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 60);
    return clientId;
  }, [ui.voiceMessage]);

  const toggleVoice = React.useCallback(async () => {
    if (!recording) {
      try {
        setAttachOpen(false);
        setCallMenuOpen(false);
        setEmojiOpen(false);
        const ok = await voice.startRecording();
        if (!ok) { toast(t('voice_error_record'), 'error'); return; }
        recordStartRef.current = Date.now();
        recordStopRequestedRef.current = false;
        recordAutoStoppedRef.current = false;
        setRecording(true);
      } catch { toast(t('voice_permission'), 'warn'); }
      return;
    }
    setRecording(false);
    const wasAutoStopped = recordAutoStoppedRef.current;
    recordStopRequestedRef.current = true;
    let result;
    try {
      result = await voice.stopRecording();
    } catch { toast(t('voice_error_record'), 'error'); return; }
    if (!result?.uri) { toast(t('voice_error_record'), 'error'); return; }
    const measuredDuration = selectVoiceDurationSeconds({
      elapsedMs: Math.max(0, Date.now() - recordStartRef.current),
      durationMillis: result.durationMillis,
      durationSeconds: result.duration,
      maximum: VOICE_MAX_DURATION_SEC,
    });
    // expo-av may report codec/container tail time slightly above the actual
    // file duration after our guarded auto-stop. That file is already below
    // the boundary; keep it accepted without allowing a manual 60.1s stop to
    // round down into the contract.
    const duration = wasAutoStopped
      ? Math.min(VOICE_MAX_DURATION_SEC, measuredDuration)
      : measuredDuration;
    const clientId = newClientId('voice');
    const voiceItem = {
      id: clientId,
      clientMsgId: clientId,
      mine: true,
      text: '',
      voice: true,
      mediaUrl: result.uri,
      voiceDuration: duration,
      time: nowTime(),
      optimistic: true,
      sendStatus: 'sending',
      voiceUri: result.uri,
      voiceBlob: result.blob || null,
      voiceMime: result.blob?.type || null,
    };
    setMessages((items) => [...items, voiceItem]);
    // Upload-first voice path keeps the bubble visible immediately:
    // const clientId = appendOptimisticVoice(result.uri, duration)
    nearBottomRef.current = true;
    setShowJumpLatest(false);
    setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 40);

    const failVoice = (message) => {
      setMessages((items) => items.map((m) => (m.id === clientId ? { ...m, sendStatus: 'failed', sendError: message } : m)));
    };

    let upload;
    try {
      upload = await chatAPI.uploadChatVoice(result.uri, {
        blob: result.blob || null,
        type: result.blob?.type || null,
      });
    } catch (error) {
      // Mirror uploadDocument's precise-cause mapping (P0 2026-08-21): the
      // backend now distinguishes "storage unreachable" (503) from "storage
      // rejected the file" (502) instead of one flat error, and 413 is real
      // (voice/backend.py enforces a 10MB cap) — surface all of it instead of
      // one generic message regardless of cause.
      const key = error?.isNetwork ? null
        : error?.status === 413 ? 'doc_error_too_large'
          : error?.status >= 500 ? 'doc_error_server'
            : 'voice_error_upload';
      const message = key ? t(key) : t('no_connection');
      failVoice(message);
      toast(message, 'error');
      return;
    }
    if (!upload?.voice_key) {
      const message = t('voice_error_upload');
      failVoice(message);
      toast(message, 'error');
      return;
    }
    try {
      await chatAPI.send({
        roomId, toUserId: recipientId, text: `🎤 ${ui.voiceMessage}`, photoUrl: upload.voice_key,
        isVoice: true, voiceDuration: duration,
        cargoId: deal?.cargo_id || params.cargoId || null, tripId: deal?.trip_id || params.tripId || null,
        clientMsgId: clientId,
      });
      setMessages((items) => items.map((m) => (m.id === clientId ? { ...m, sendStatus: 'sent' } : m)));
      setTimeout(loadMessages, 120);
    } catch {
      const message = t('voice_error_send');
      failVoice(message);
      toast(message, 'error');
    }
  }, [recording, roomId, recipientId, deal?.cargo_id, deal?.trip_id, params.cargoId, params.tripId, ui.voiceMessage, loadMessages, toast, t]);

  const retryFailedVoice = React.useCallback(async (item) => {
    if (!item?.voiceUri || !roomId || !recipientId) return;
    setMessages((items) => items.map((message) => (
      message.id === item.id ? { ...message, sendStatus: 'sending', sendError: null } : message
    )));
    try {
      const upload = await chatAPI.uploadChatVoice(item.voiceUri, {
        blob: item.voiceBlob || null,
        type: item.voiceMime || null,
      });
      if (!upload?.voice_key) throw new Error('voice upload did not return a key');
      await chatAPI.send({
        roomId,
        toUserId: recipientId,
        text: `🎤 ${ui.voiceMessage}`,
        photoUrl: upload.voice_key,
        isVoice: true,
        voiceDuration: item.voiceDuration,
        cargoId: deal?.cargo_id || params.cargoId || null,
        tripId: deal?.trip_id || params.tripId || null,
        clientMsgId: item.clientMsgId || item.id,
      });
      setMessages((items) => items.map((message) => (
        message.id === item.id ? { ...message, sendStatus: 'sent', sendError: null } : message
      )));
      setTimeout(loadMessages, 120);
    } catch (error) {
      const message = error?.isNetwork ? t('no_connection') : t('voice_error_send');
      setMessages((items) => items.map((current) => (
        current.id === item.id ? { ...current, sendStatus: 'failed', sendError: message } : current
      )));
      toast(message, 'error');
    }
  }, [roomId, recipientId, deal?.cargo_id, deal?.trip_id, params.cargoId, params.tripId, ui.voiceMessage, loadMessages, toast, t]);

  // The timer effect uses a ref so the 60-second hard stop always invokes the
  // latest callback without restarting the timer on every render.
  finishRecordingRef.current = toggleVoice;

  const toggleAttachMenu = React.useCallback(() => {
    setCallMenuOpen(false);
    setEmojiOpen(false);
    // The attachment sheet replaces the composer interaction. Leaving the
    // native IME focused makes the sheet render behind it on Android, so it
    // uses the same ownership handoff as the emoji sheet.
    Keyboard.dismiss();
    inputRef.current?.blur?.();
    setAttachOpen((value) => !value);
  }, []);

  const toggleEmojiMenu = React.useCallback(() => {
    setAttachOpen(false);
    setCallMenuOpen(false);
    Keyboard.dismiss();
    inputRef.current?.blur?.();
    setEmojiOpen((value) => !value);
  }, []);

  const insertEmoji = React.useCallback((emoji) => {
    setInput((value) => {
      const next = `${value}${emoji}`;
      inputValueRef.current = next;
      chatDraft.set(next);
      return next;
    });
  }, [chatDraft]);

  const renderMessage = React.useCallback(({ item, index }) => {
    const messageTranslation = textTranslation.view(item.id);
    // Расшифровка — личное действие получателя. Отправитель видит только
    // аудио/длительность: polling не раскрывает текст, а UI не может
    // инициировать отдельный STT или перевод от его имени.
    const voiceTranscriptHandlers = item.voice && !item.mine ? {
      onToggleTranscript: () => toggleVoiceTranscript(item),
      onToggleOriginal: () => toggleVoiceOriginal(item),
      onRetryTranscript: () => retryVoiceTranscript(item),
      onRetryTranslation: () => translateVoiceTranscript(item),
    } : {};
    const datePill = (index === 0 || dayKeyOf(messages[index - 1]) !== dayKeyOf(item)) ? (
      <View style={s.datePillRow} testID="deal-chat-date-separator">
        <View style={[s.datePill, { backgroundColor: colors.surfaceMuted }]} pointerEvents="none">
          <Text style={[s.datePillText, { color: colors.textMuted, fontSize: sp(11) }]}>{formatDayLabel(item, { t, lang })}</Text>
        </View>
      </View>
    ) : null;

    if (item.system) return (
      <React.Fragment>
        {datePill}
        <DealSystemEventCard text={item.text} time={item.time} />
      </React.Fragment>
    );

    if (item.kind === 'document') {
      const meta = item.docKind || {};
      const isBusy = item.docStatus === 'uploading' || item.docStatus === 'queued' || item.docStatus === 'retrying';
      const isFailed = item.docStatus === 'failed';
      const onBubbleMuted = item.mine ? withAlpha(bubbleMineColors.textColor, 0.7) : colors.textMuted;
      return (
        <React.Fragment>
          {datePill}
          <View style={[s.messageRow, item.mine ? s.messageMine : s.messageThem]}>
            <TouchableOpacity
              activeOpacity={item.attachmentId ? 0.72 : 1}
              disabled={!item.attachmentId}
              onPress={async () => {
                if (!roomId || !item.attachmentId) {
                  toast(t('chat_attachment_unavailable'), 'error');
                  return;
                }
                if (meta.ext === 'pdf') {
                  setPdfPreview({ url: '', title: item.docName, secureFile: { roomId, fileId: item.attachmentId } });
                  return;
                }
                try {
                  if (Platform.OS === 'web') {
                    await downloadPrivateAttachment(roomId, item.attachmentId, item.docName);
                  } else {
                    await openPrivateChatAttachment(roomId, item.attachmentId, item.docName);
                  }
                } catch {
                  toast(t('chat_attachment_unavailable'), 'error');
                }
              }}
              style={[s.docBubble, item.mine ? s.bubbleMine : s.bubbleThem, bubbleSurfaceFor(item.mine)]}
              testID="deal-chat-document-bubble"
            >
              <View style={[s.docIconBox, { backgroundColor: item.mine ? withAlpha(bubbleMineColors.textColor, 0.14) : colors.driverGlow }]}>
                <Feather name={meta.icon || 'file'} size={20} color={item.mine ? bubbleMineColors.textColor : colors.driver} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[s.docName, { color: item.mine ? bubbleMineColors.textColor : colors.text }]}>{item.docName}</Text>
                <Text numberOfLines={1} style={[s.docMeta, { color: isFailed ? colors.error : onBubbleMuted }]}>
                  {isFailed
                    ? (item.docErrorText || t('doc_error_failed'))
                    : [formatBytes(item.docSize), isBusy ? t('chat_attach_status_uploading') : t('chat_attach_status_uploaded')].filter(Boolean).join(' · ')}
                </Text>
              </View>
              {isBusy ? <ActivityIndicator size="small" color={item.mine ? bubbleMineColors.textColor : colors.driver} /> : null}
              {isFailed ? (
                <TouchableOpacity onPress={() => retryDocument(item)} style={s.docRetryBtn} testID="deal-chat-document-retry">
                  <Feather name="refresh-cw" size={15} color={item.mine ? bubbleMineColors.textColor : colors.driver} />
                </TouchableOpacity>
              ) : item.docUrl ? <Feather name="chevron-right" size={16} color={onBubbleMuted} /> : null}
            </TouchableOpacity>
            <Text style={[s.messageTime, { color: colors.textMuted, textAlign: item.mine ? 'right' : 'left', fontSize: sp(11) }]}>{item.time}</Text>
          </View>
        </React.Fragment>
      );
    }

    return (
      <React.Fragment>
        {datePill}
        <View style={[s.messageRow, item.mine ? s.messageMine : s.messageThem]}>
          <View style={[s.bubble, item.mine ? s.bubbleMine : s.bubbleThem, bubbleSurfaceFor(item.mine)]}>
            {item.attachmentUnavailable && !((item.photo || item.voice) && !item.optimistic) ? (
              <Text style={[s.messageText, { color: item.mine ? bubbleMineColors.textColor : colors.text }]}>
                {t('chat_attachment_unavailable')}
              </Text>
            ) : null}
            {item.photo && (item.mediaUrl || (Platform.OS === 'web' && !item.optimistic)) ? (
              <ProtectedChatPhoto roomId={roomId} messageId={item.id} uri={item.mediaUrl} optimistic={item.optimistic}
                style={s.photo} textColor={item.mine ? bubbleMineColors.textColor : colors.text} onOpen={setFullImage} unavailableText={t('chat_attachment_unavailable')}
                retryText={t('chat_attach_retry')} testID="deal-chat-photo-bubble" />
            ) : null}
            {item.voice ? (
              <VoiceMessageBubble
                uri={item.mediaUrl}
                roomId={roomId}
                messageId={item.id}
                optimistic={item.optimistic}
                unavailableText={t('chat_attachment_unavailable')}
                retryText={t('chat_attach_retry')}
                textColor={item.mine ? bubbleMineColors.textColor : colors.text}
                fallbackDurationSec={item.voiceDuration}
                mine={item.mine}
                transcript={item.mine ? undefined : voiceTranscripts[item.id]}
                transcribing={!item.mine && !!voiceTranscripts[item.id]?.transcribing}
                {...voiceTranscriptHandlers}
                t={t}
                onError={() => toast(t('voice_play_fail'), 'error')}
              />
            ) : item.text ? (
              <>
                <Text style={[s.messageText, { color: item.mine ? bubbleMineColors.textColor : colors.text }]}>
                  {item.text}
                </Text>
                {!item.mine && !item.system && (!inferChatTextLanguage(item.text) || inferChatTextLanguage(item.text) !== lang.toLowerCase()) ? (
                  <>
                  <TouchableOpacity
                    style={s.translateBtn}
                    disabled={messageTranslation.pending || !!messageTranslation.translation}
                    onPress={() => textTranslation.translate(item.id)}
                    testID="deal-chat-message-translate"
                  >
                    <Feather name="globe" size={11} color={colors.info} />
                    <Text style={[s.translateText, { color: colors.info }]}>
                      {messageTranslation.pending ? '...' : messageTranslation.translation ? t('translation_ready') : messageTranslation.error ? t('repeat_action') : t('translate')}
                    </Text>
                  </TouchableOpacity>
                  {messageTranslation.translation ? (
                    <Text style={[s.translatedText, { color: item.mine ? bubbleMineColors.textColor : colors.text }]} testID="deal-chat-message-translation">
                      {messageTranslation.translation.text}
                    </Text>
                  ) : null}
                  {messageTranslation.error ? (
                    <Text style={[s.translateError, { color: colors.textMuted }]} testID="deal-chat-translation-error">
                      {t('translation_failed')}
                    </Text>
                  ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            <Text style={[s.messageTime, { color: item.mine ? withAlpha(bubbleMineColors.textColor, 0.62) : colors.textMuted, fontSize: sp(11) }]}>{item.time}</Text>
          </View>
          {item.photo && ['uploading', 'sending'].includes(item.sendStatus) ? (
            <ActivityIndicator size="small" color={colors.textMuted} testID="deal-chat-photo-uploading" />
          ) : null}
          {item.sendStatus === 'queued' ? (
            <View style={s.queuedRow} testID="deal-chat-message-queued">
              <Feather name="clock" size={12} color="#B7791F" />
              <Text style={s.queuedText} numberOfLines={2}>{t('chat_queued')}</Text>
            </View>
          ) : item.sendStatus === 'failed' && !item.voice ? (
            <TouchableOpacity
              onPress={() => item.photo ? uploadPhoto(item) : retryFailedText(item)}
              style={s.errorRow}
              testID={item.voice ? 'deal-chat-voice-error' : 'deal-chat-message-retry'}
            >
              <Feather name="alert-circle" size={12} color="#EF4444" />
              <Text style={s.errorText} numberOfLines={2}>
                {item.sendError || t('chat_send_failed')} · {t('chat_attach_retry')}
              </Text>
            </TouchableOpacity>
          ) : item.sendStatus === 'failed' && item.voice ? (
            <TouchableOpacity
              onPress={() => retryFailedVoice(item)}
              style={s.errorRow}
              testID={item.voice ? 'deal-chat-voice-error' : 'deal-chat-message-retry'}
            >
              <Feather name="alert-circle" size={12} color="#EF4444" />
              <Text style={s.errorText} numberOfLines={2}>
                {item.sendError || t('voice_error_send')} · {t('chat_attach_retry')}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </React.Fragment>
    );
  }, [colors, textTranslation, textTranslationRevision, voiceTranscripts, t, lang, toast, retryDocument, retryFailedText, retryFailedVoice, uploadPhoto, toggleVoiceTranscript, toggleVoiceOriginal, translateVoiceTranscript, retryVoiceTranscript, messages, bubbleMineColors, bubbleSurfaceFor, roomId]);

  const latestMessage = messages.length ? messages[messages.length - 1] : null;
  const latestPreview = latestMessage
    ? (latestMessage.kind === 'document' ? `📎 ${latestMessage.docName}` : latestMessage.text || (latestMessage.voice ? ui.voiceMessage : latestMessage.photo ? ui.attachPhoto : ''))
    : ui.noMessages;
  const cargo = context.cargo || {};
  const trip = context.trip || {};
  const routeLabel = `${localizePlace(from, language)} → ${localizePlace(to, language)}`;
  // «Сделка №…» — бэкенд отдаёт реальный числовой id сделки (getDeal/
  // my_dashboard), он же пробрасывается через params.dealId. Рендерим только
  // реальный id — ничего не выдумываем.
  const dealNumber = deal?.id || dealId;
  const dealPrice = deal?.amount != null
    ? formatPrice(deal.amount, deal.currency || cargo?.currency || trip?.currency || 'USD', t)
    : null;
  const dealNoLine = [
    dealNumber ? `${t('deal_no')} ${dealNumber}` : null,
    dealPrice,
  ].filter(Boolean).join(' · ');
  const visibleDealStatus = userFacingDealStatus(deal?.status || 'accepted');
  const statusLabel = visibleDealStatus === 'delivered' ? ui.awaitingReceiptStatus : formatStatus(visibleDealStatus);
  const statusActionIcon = 'list';
  const partnerName = text(partner?.name, deal?.counterparty_name, isDriver ? cargo?.owner_name : trip?.driver_display_name);

  const rawCargoName = text(deal?.cargo_desc, cargo?.cargo_desc);
  const rawTruckType = text(deal?.cargo_type, cargo?.cargo_type, deal?.truck_type, trip?.truck_type);
  const cargoMeta = [
    localizeCargoName(rawCargoName, lang) || rawCargoName,
    formatWeight(text(deal?.weight_tons, cargo?.weight_tons), lang),
    rawTruckType ? formatTruckType(rawTruckType) : null,
  ].filter(Boolean).join(' · ');

  const pickup = text(deal?.pickup_date, deal?.departure, cargo?.pickup_date, trip?.departure);
  const delivery = text(deal?.delivery_date, deal?.delivery_deadline, deal?.arrival, trip?.arrival);
  const scheduleMeta = [
    pickup ? `${ui.loadingDate}: ${compactDate(pickup, lang)}` : null,
    delivery ? `${ui.deliveryDate}: ${compactDate(delivery, lang)}` : null,
  ].filter(Boolean).join(' · ');

  const counterpartyMeta = [
    `${isDriver ? ui.shipper : ui.driver}: ${partnerName || '—'}`,
    isDriver ? text(cargo?.company_name, deal?.shipper_company) : text(trip?.vehicle_brand, deal?.vehicle_brand),
    isDriver ? text(cargo?.country, deal?.shipper_country) : text(deal?.plate, trip?.vehicle_plate),
  ].filter(Boolean).join(' · ');

  const mapWorking = MAP_WORK_STATUSES.includes(visibleDealStatus);
  const showLiveMap = !TERMINAL_STATUSES.includes(visibleDealStatus) && visibleDealStatus !== 'delivered' && visibleDealStatus !== 'received' && mapWorking;
  const inactiveTitle = visibleDealStatus === 'delivered'
    ? ui.tripDelivered
    : visibleDealStatus === 'received'
      ? ui.tripReceived
      : ui.tripFinished;
  const inactiveSubtitle = visibleDealStatus === 'delivered' ? ui.tripAwaitingReceipt : '';
  const inactiveHint = visibleDealStatus === 'delivered' ? ui.tripAwaitingReceiptHint : '';
  const weatherSource = deal?.weather || trip?.weather || params.weather || null;
  const mapWeather = weatherSource?.localized?.[lang] || (weatherSource?.current ? weatherSource : null);
  const checkpointSource = deal?.next_checkpoint || trip?.next_checkpoint || params.nextCheckpoint || null;
  const localizedCheckpoint = checkpointSource?.localized?.[lang] || checkpointSource;
  const mapMetrics = [
    { key: 'total', icon: 'navigation', label: ui.totalDistance, value: metrics.total },
    { key: 'remaining', icon: 'refresh-cw', label: ui.remaining, value: metrics.remaining, accent: true },
    { key: 'time', icon: 'clock', label: ui.drivingTime, value: metrics.estimatedTime },
    { key: 'total-time', icon: 'clock', label: ui.totalTravelTime, value: metrics.totalTravelTime },
    { key: 'eta', icon: 'calendar', label: ui.eta, value: metrics.eta },
    { key: 'passed', icon: 'map-pin', label: ui.passed, value: metrics.passed, accent: true },
    { key: 'gps', icon: 'activity', label: ui.lastGps, value: updatedText || '—', accent: true },
  ];
  const mapWeatherCard = mapWeather ? {
    current: mapWeather.current_label || mapWeather.current || mapWeather.now || null,
    ahead: mapWeather.ahead_label || mapWeather.ahead || mapWeather.next || null,
  } : null;
  const mapNextPointCard = localizedCheckpoint ? {
    name: localizedCheckpoint.name || localizedCheckpoint.label || localizedCheckpoint,
    meta: localizedCheckpoint.meta || localizedCheckpoint.distance || '',
  } : null;

  const cancelDeal = async () => {
    const generation = tripActionScope.current.generation;
    const ok = await askConfirm(ui.cancelDeal, ui.cancelDealConfirm, ui.cancelDeal, true);
    if (!mounted.current || !tripActionScope.current.focused || tripActionScope.current.generation !== generation) return;
    if (ok) { setStatusModalOpen(false); await changeDealStatus('cancelled'); }
  };

  const openMap = () => { setAttachOpen(false); setCallMenuOpen(false); setMapExpanded(false); setViewMode(VIEW_MAP); };
  const closeMap = () => { setMapExpanded(false); setViewMode(VIEW_CHAT); };

  // GPS deep-link P1 fix: backend's tracking-request/approved/declined/
  // stopped pushes set url=/deals/{id}?action=tracking
  // (backend/api/marketplace.py:_tracking_notify) so the app knows to
  // surface GPS context immediately, not leave the tapper to find it
  // themselves in a plain chat view. App.js/NotificationsScreen.js now
  // thread `action` through unchanged; this is where it actually lands.
  // No separate "approve/decline GPS" banner exists on this screen yet
  // (marketAPI.requestTracking/respondTracking have no live UI caller —
  // flagged separately, out of scope for this fix per "don't create a
  // second DealWorkspace route / don't invent new product UI"), so the
  // most accurate thing this screen can honestly do today is open the
  // live map, which is where any tracking state is actually visible.
  // Runs once, reacting to the deep-link's initial intent — not on every
  // params identity change React Navigation may produce afterward.
  React.useEffect(() => {
    if (params.action === 'tracking') openMap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (params.action === 'status-history' && isFocused && dealId) openStatusModal();
  }, [params.action, isFocused, dealId, openStatusModal]);

  const sendDealShare = React.useCallback(() => {
    const parts = [
      ui.dealShareTitle,
      routeLabel,
      cargoMeta,
      scheduleMeta,
      counterpartyMeta,
    ].filter(Boolean);
    sendRawText(parts.join('\n'));
  }, [ui.dealShareTitle, routeLabel, cargoMeta, scheduleMeta, counterpartyMeta, sendRawText]);

  const sendContactCard = React.useCallback(() => {
    const parts = [
      ui.contactCardTitle,
      counterpartyMeta,
      routeLabel,
    ].filter(Boolean);
    sendRawText(parts.join('\n'));
  }, [ui.contactCardTitle, counterpartyMeta, routeLabel, sendRawText]);

  const jumpLatest = () => {
    nearBottomRef.current = true;
    setShowJumpLatest(false);
    listRef.current?.scrollToEnd?.({ animated: true });
  };

  const nextActionTestId = nextAction ? (
    nextAction.key === 'in_progress' ? 'deal-action-start-delivery'
      : nextAction.key === 'delivered' ? 'deal-action-mark-arrived'
        : nextAction.key === 'received' ? 'deal-action-confirm-receipt'
          : nextAction.key === 'completed' ? 'deal-action-complete'
            : 'deal-action-next'
  ) : null;

  const PLUS_MENU = [
    { key: 'photo', icon: 'image', label: ui.attachPhoto, onPress: sendGalleryPhoto, testID: 'deal-chat-attach-photo' },
    { key: 'camera', icon: 'camera', label: ui.attachCamera, onPress: sendCameraPhoto, testID: 'deal-chat-attach-camera' },
    { key: 'share', icon: 'share', label: ui.attachShare, onPress: sendDealShare, testID: 'deal-chat-attach-share' },
    { key: 'status', icon: 'tasks', label: ui.statuses, onPress: () => { setAttachOpen(false); openStatusModal(); }, testID: 'deal-chat-attach-status' },
    ...(!GPS_TRACKING_PAUSED ? [{ key: 'location', icon: 'map-marker-alt', label: ui.attachLocation, onPress: sendLocation, busy: locationSending, testID: 'deal-chat-attach-location' }] : []),
    { key: 'document', icon: 'file-alt', label: ui.attachDocument, onPress: pickAndSendDocument, testID: 'deal-chat-attach-document' },
    { key: 'contact', icon: 'user-alt', label: ui.attachContact, onPress: sendContactCard, testID: 'deal-chat-attach-contact' },
    ...(session?.user?.role === 'driver' && dealId ? [{ key: 'expenses', icon: 'receipt', label: getExpenseCopy(lang).tripTitle, onPress: () => { setAttachOpen(false); navigation.navigate('DriverExpenses', { dealId }); }, testID: 'deal-chat-attach-expenses' }] : []),
  ];

  const hasComposerText = input.length > 0;

  const compactHeader = (
    <View style={[s.compactHeader, { borderBottomColor: colors.border, backgroundColor: colors.bg }]} testID="deal-compact-header">
      <TouchableOpacity onPress={() => navigation.goBack()} style={s.backButton} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} testID="deal-workspace-back">
        <Feather name="chevron-left" size={28} color={colors.text} />
      </TouchableOpacity>
      <View style={s.headerText}>
        <View style={s.routeHeaderRow}>
          <Text style={[s.routeTitle, { color: colors.text }]} numberOfLines={1}>{routeLabel}</Text>
        </View>
        {cargoMeta ? <Text style={[s.metaPrimary, { color: colors.text }]} numberOfLines={1}>{cargoMeta}</Text> : null}
        {scheduleMeta ? <Text style={[s.metaSecondary, { color: colors.textMuted }]} numberOfLines={1}>{scheduleMeta}</Text> : null}
        <Text style={[s.partnerText, { color: colors.textMuted }]} numberOfLines={1}>{counterpartyMeta}</Text>
      </View>
      <View style={s.headerActions}>
        <TouchableOpacity
          onPress={openMap}
          style={[s.headerIconBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
          testID="deal-header-map"
          accessibilityLabel={t('deal_map_card_title')}
        >
          <Feather name="map" size={20} color={colors.text} />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={openStatusModal}
          style={[s.headerIconBtn, s.statusIconBtn, { backgroundColor: colors.driverSoft, borderColor: colors.success }]}
          testID="deal-status-open"
          accessibilityLabel={ui.statuses}
        >
          <Feather name={statusActionIcon} size={22} color={colors.success} />
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: colors.bg }]} edges={['top']} testID="deal-workspace-screen">
      <View ref={keyboardHostRef} style={s.safe} onLayout={measureKeyboardHost} collapsable={false}>
      <KeyboardAvoidingView style={s.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={keyboardHostTop}>
        {viewMode === VIEW_CHAT ? (
          <View style={[s.chatFullscreen, { paddingBottom: keyboardDockInset }]} testID="deal-chat-fullscreen">
            {/* Navigation chrome is fixed OUTSIDE the scrolling message list.
                A long chat must never scroll the only Back control off-screen. */}
            {compactHeader}
            <RouteCountryClarification kind="deal" entity={{ ...deal, id: dealId }} onChanged={refreshDeal} />
            {dealLoading && !dealId ? (
              <View style={[s.center, { backgroundColor: colors.bg }]}>
                <ActivityIndicator color="#168759" />
                <Text style={[s.loadingText, { color: colors.textMuted }]}>{ui.loading}</Text>
              </View>
            ) : dealLoadError ? (
              <View style={[s.center, { backgroundColor: colors.bg }]} testID="deal-chat-load-error">
                <Text style={[s.loadingText, { color: colors.textMuted, marginTop: 8 }]}>{ui.dealLoadFailed}</Text>
                <TouchableOpacity onPress={refreshDeal} accessibilityRole="button" testID="deal-chat-deal-retry"><Text style={{ color: '#168759', fontSize: 14, fontWeight: '700', marginTop: 14 }}>↻ {t('chat_attach_retry')}</Text></TouchableOpacity>
                <TouchableOpacity onPress={() => navigation.navigate('Deals', { role: params.role })} accessibilityRole="button"><Text style={{ color: '#168759', fontSize: 14, fontWeight: '700', marginTop: 10 }}>← {ui.backToDeals}</Text></TouchableOpacity>
              </View>
            ) : !dealId && hadExplicitTargetRef.current ? (
              // Deep-link audit P1: the room/deal-resolution effect below
              // finished (dealLoading is false) but never found a matching
              // room for the id this screen was explicitly opened with —
              // foreign id, typo, or a since-deleted deal. Fail closed with
              // a clear state instead of a blank chat shell; no other
              // user's data is ever fetched (chatAPI.rooms() only returns
              // rooms this user participates in), so this is a UX fix, not
              // an access-control one — access is already enforced server-
              // side (chat.py/deal_room.py return 403/404 to a direct API
              // call for a room the caller isn't a participant of).
              <View style={[s.center, { backgroundColor: colors.bg }]} testID="deal-chat-not-found">
                <Text style={{ fontSize: 40 }}>🔍</Text>
                <Text style={[s.loadingText, { color: colors.textMuted, marginTop: 8 }]}>{ui.dealNotFound}</Text>
                <TouchableOpacity
                  onPress={() => navigation.navigate('Deals', { role: params.role })}
                  style={{ marginTop: 14 }}
                >
                  <Text style={{ color: '#168759', fontSize: 14, fontWeight: '700' }}>← {ui.backToDeals}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <>
                <View
                  style={[
                    s.chatBody,
                    { backgroundColor: isDark ? colors.bg : colors.chatCanvas },
                  ]}
                >
                  <ChatWallpaperPattern
                    visible={!isDark}
                    color={colors.chatPattern}
                  />
                  {historyStatus === 'error' ? (
                    <TouchableOpacity onPress={loadMessages} style={s.historyNotice} testID="deal-chat-history-retry" accessibilityRole="button">
                      <Text style={[s.loadingText, { color: colors.text }]}>
                        {t('chat_history_load_failed')} · {t('chat_attach_retry')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  <FlatList
                    ref={listRef}
                    data={messages}
                    renderItem={renderMessage}
                    keyExtractor={(item) => item.id}
                    style={s.messageList}
                    contentContainerStyle={s.messageContent}
                    // Do not force-scroll from onLayout: iOS emits repeated layout
                    // passes while the IME animates, which made the composer flash.
                    // New messages remain anchored by the content-size handler below.
                    keyboardShouldPersistTaps="handled"
                    onScroll={(event) => {
                      // Неполное событие при IME/layout не меняет последнее достоверное состояние.
                      const contentHeight = event?.nativeEvent?.contentSize?.height;
                      const offsetY = event?.nativeEvent?.contentOffset?.y;
                      const viewportHeight = event?.nativeEvent?.layoutMeasurement?.height;
                      if (![contentHeight, offsetY, viewportHeight].every(Number.isFinite)
                          || contentHeight < 0 || viewportHeight <= 0) return;
                      const nearBottom = contentHeight - (offsetY + viewportHeight) < 80;
                      nearBottomRef.current = nearBottom;
                      if (nearBottom) userScrolledAwayRef.current = false;
                      if (!nearBottom && userScrolledAwayRef.current) setShowJumpLatest(true);
                      if (nearBottom && showJumpLatest) setShowJumpLatest(false);
                    }}
                    onScrollBeginDrag={() => {
                      userScrolledAwayRef.current = true;
                      pendingAutoScrollRef.current = false;
                    }}
                    scrollEventThrottle={80}
                    onContentSizeChange={() => {
                      if (pendingAutoScrollRef.current && (!userScrolledAwayRef.current || nearBottomRef.current)) {
                        scheduleAutoScrollRef.current?.();
                        pendingAutoScrollRef.current = false;
                      }
                    }}
                    maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
                    ListHeaderComponent={hasOlderMessages ? (
                      <TouchableOpacity
                        onPress={() => loadMessages(true)}
                        disabled={olderMessagesLoading}
                        style={s.historyNotice}
                        accessibilityRole="button"
                        testID="deal-chat-load-older"
                      >
                        <Text style={[s.loadingText, { color: colors.text }]}>
                          {olderMessagesLoading ? t('chat_history_loading') : t('chat_history_load_older')}
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                    ListEmptyComponent={historyStatus === 'error' ? null : (
                      <Text style={[s.emptyText, { color: colors.textMuted }]} testID="deal-chat-history-state">
                        {historyStatus === 'ready' ? ui.noMessages : t('chat_history_loading')}
                      </Text>
                    )}
                  />
                  {showJumpLatest ? (
                    <TouchableOpacity style={s.jumpLatest} onPress={jumpLatest} testID="deal-chat-jump-latest">
                      <Feather name="arrow-down" size={14} color="#FFFFFF" />
                      <Text style={s.jumpLatestText}>{ui.jumpLatest}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>

                {reviewEligibility === 'eligible' ? (
                  <TouchableOpacity
                    style={[s.reviewPrompt, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    onPress={() => setRatingModalOpen(true)}
                    testID="deal-review-prompt"
                    accessibilityRole="button"
                  >
                    <Feather name="star" size={20} color="#D97706" />
                    <View style={{ flex: 1 }}>
                      <Text style={[s.reviewPromptTitle, { color: colors.text }]}>{t('leave_review')}</Text>
                      <Text style={[s.reviewPromptText, { color: colors.textMuted }]}>{t('review_after_trip')}</Text>
                    </View>
                    <Feather name="chevron-right" size={20} color={colors.textMuted} />
                  </TouchableOpacity>
                ) : null}

                {recording ? (
                  <View style={[s.recordBar, { backgroundColor: colors.surfaceMuted, borderColor: colors.border }]} testID="deal-chat-recording-bar">
                    <View style={s.recordDot} />
                    <View style={s.recordWave} pointerEvents="none">
                      {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                        <View key={i} style={[s.recordWaveBar, { height: 5 + (i % 4) * 4 }]} />
                      ))}
                    </View>
                    <Text style={[s.recordText, { color: colors.text }]}>{ui.recording} 0:{String(recordSecs % 60).padStart(2, '0')}</Text>
                    <TouchableOpacity onPress={cancelRecording} style={[s.recordCancelBtn, { backgroundColor: colors.surface }]} testID="deal-chat-recording-cancel" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <Feather name="trash-2" size={15} color="#B91C1C" />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={toggleVoice} style={s.recordSendBtn} testID="deal-chat-recording-send">
                      <FontAwesome5 name="paper-plane" size={13} color="#FFFFFF" solid />
                    </TouchableOpacity>
                  </View>
                ) : null}

                <View
                  style={[
                    s.composerDock,
                    {
                      backgroundColor: colors.bg,
                      borderTopColor: colors.border,
                      paddingBottom: keyboardDockInset > 0
                        ? 0
                        : (attachOpen || emojiOpen || keyboardVisible ? 6 : Math.max(insets.bottom, 8)),
                    },
                  ]}
                  testID="deal-chat-composer-dock"
                >
                  {/* While recording, the empty composer row is hidden entirely —
                      only the recording bar above is visible (Commit 5 canon). */}
                  {!recording ? (
                    <View
                      style={[
                        s.composer,
                        { backgroundColor: colors.surface, borderColor: colors.border },
                      ]}
                      testID="deal-chat-composer"
                    >
                      <TouchableOpacity
                        style={[s.composerCircle, { borderColor: colors.border, backgroundColor: colors.surfaceMuted }]}
                        onPress={toggleAttachMenu}
                        testID="deal-chat-plus"
                        accessibilityLabel={ui.attachPhoto}
                        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                      >
                        <Feather name="plus" size={27} color={colors.text} />
                      </TouchableOpacity>
                      <View style={[s.inputShell, { backgroundColor: colors.surface, ...(Platform.OS === 'ios' ? { maxHeight: undefined } : {}) }]}>
                        <TextInput
                          ref={inputRef}
                          value={input}
                          onChangeText={(value) => {
                            inputValueRef.current = value;
                            chatDraft.set(value);
                            setInput(value);
                            if (!value.trim()) setComposerHeight(COMPOSER_INPUT_MIN_HEIGHT);
                            if (roomId) chatAPI.typing(roomId);
                          }}
                          onFocus={onComposerFocus}
                          onLayout={Platform.OS === 'ios' ? (event) => {
                            const width = event?.nativeEvent?.layout?.width;
                            if (!Number.isFinite(width) || width <= 20 || width === composerWidthRef.current) return;
                            composerWidthRef.current = width;
                            setComposerInputWidth(width);
                          } : undefined}
                          onContentSizeChange={(event) => {
                            // iOS измеряется независимым Text ниже: contentSize
                            // рамки UITextView не управляет собственной высотой.
                            if (Platform.OS === 'ios') return;
                            // Web can report the textarea's max content box
                            // for the initial empty multiline control. Do not
                            // let that transient measurement turn the idle
                            // composer into a tall white panel.
                            const currentText = inputValueRef.current;
                            if (!currentText.trim()) {
                              setComposerHeight(COMPOSER_INPUT_MIN_HEIGHT);
                              return;
                            }
                            // Native TextInput can emit a partial event while mounting,
                            // returning from background, or reconciling an IME. Keep the
                            // last valid composer height instead of crashing the deal room.
                            const reportedHeight = event?.nativeEvent?.contentSize?.height;
                            const nextHeight = normalizeComposerHeight(
                              currentText,
                              reportedHeight,
                              COMPOSER_INPUT_MIN_HEIGHT,
                              COMPOSER_INPUT_MAX_HEIGHT,
                              // Fabric iOS уже включает textContainerInset в contentSize.
                              // Повторное добавление отступа превращает измерение frame
                              // в следующий, больший height даже без изменения текста.
                              Platform.OS === 'ios' ? 0 : COMPOSER_INPUT_VERTICAL_PADDING,
                            );
                            // Пропускаем повреждённое измерение; одинаковую высоту
                            // отсекает setComposerHeight без нового render.
                            if (nextHeight != null) setComposerHeight(nextHeight);
                          }}
                          multiline
                          scrollEnabled={Platform.OS === 'ios' ? input.length > 0 && iosComposerLayout.scroll : inputHeight >= COMPOSER_INPUT_MAX_HEIGHT}
                          style={[s.input, { height: Platform.OS === 'ios' ? iosComposerHeight : inputHeight, color: colors.text }, Platform.OS === 'ios' && { maxHeight: undefined }]}
                          returnKeyType="default"
                          blurOnSubmit={false}
                          accessibilityLabel={isDriver ? ui.writeShipper : ui.write}
                          accessibilityHint={t('chat_message_input_hint')}
                          testID="deal-chat-input"
                        />
                        {Platform.OS === 'ios' && composerInputWidth > 20 ? (
                          <Text
                            accessible={false}
                            accessibilityElementsHidden
                            pointerEvents="none"
                            style={[s.composerMeasure, { width: composerInputWidth - 20 }]}
                            onTextLayout={(event) => {
                              // Запоздавшие замеры другой комнаты, текста или ширины
                              // не должны менять текущий composer.
                              if (composerMeasureScopeRef.current !== chatDraft
                                || inputValueRef.current !== input
                                || composerWidthRef.current !== composerInputWidth) return;
                              const layout = measureComposerLines(input, event?.nativeEvent?.lines);
                              if (!layout) return;
                              setIosComposerLayout((previous) => previous.height === layout.height && previous.scroll === layout.scroll ? previous : layout);
                            }}
                            testID="deal-chat-input-measure"
                          >{input + '\u200b'}</Text>
                        ) : null}
                        {!hasComposerText ? (
                          <TouchableOpacity
                            style={s.inputEmojiButton}
                            onPress={toggleEmojiMenu}
                            testID="deal-chat-emoji"
                            accessibilityLabel={t('emoji')}
                            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                          >
                            <Feather name="smile" size={22} color={colors.text} />
                          </TouchableOpacity>
                        ) : null}
                      </View>
                      {!hasComposerText ? (
                        <TouchableOpacity
                          style={[s.composerCircle, { borderColor: colors.border, backgroundColor: colors.surfaceMuted }]}
                          onPress={toggleVoice}
                          testID="deal-chat-voice"
                          accessibilityLabel={ui.voiceMessage}
                          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                        >
                          <Feather name="mic" size={22} color={colors.text} />
                        </TouchableOpacity>
                      ) : null}
                      {hasComposerText ? (
                        <TouchableOpacity
                          style={[s.sendButton, { backgroundColor: colors.driver }]}
                          onPress={sendText}
                          disabled={textSending}
                          testID="deal-chat-send"
                          accessibilityLabel={t('send')}
                          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                        >
                          {textSending
                            ? <ActivityIndicator size="small" color="#FFFFFF" />
                            : <FontAwesome5 name="paper-plane" size={15} color="#FFFFFF" solid />}
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ) : null}
                </View>

                {emojiOpen ? (
                  <View style={[s.emojiMenu, { backgroundColor: colors.bg, borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom + 14, 22) }]} testID="deal-chat-emoji-menu">
                    <View style={s.emojiGrid}>
                      {EMOJI_MENU.map((emoji, index) => (
                        <TouchableOpacity
                          key={`${emoji}-${index}`}
                          style={s.emojiItem}
                          onPress={() => insertEmoji(emoji)}
                          testID={`deal-chat-emoji-option-${index}`}
                        >
                          <Text style={s.emojiText}>{emoji}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                ) : null}

                {attachOpen ? (
                  <ScrollView style={[s.attachMenu, { backgroundColor: colors.bg, borderTopColor: colors.border, maxHeight: window.height * 0.6 }]}
                    contentContainerStyle={[s.attachMenuContent, { paddingBottom: Math.max(insets.bottom + 18, 26) }]}
                    keyboardShouldPersistTaps="handled" testID="deal-chat-attach-menu">
                    <TouchableOpacity style={s.attachHandleHit} onPress={collapseComposer} testID="deal-chat-attach-collapse" activeOpacity={0.8}>
                      <View style={[s.attachHandle, { backgroundColor: colors.border }]} />
                    </TouchableOpacity>
                    {PLUS_MENU.map((item) => (
                      <TouchableOpacity key={item.key} style={[s.attachItem, window.fontScale > 1.2 && s.attachItemLarge]}
                        accessibilityRole="button" accessibilityLabel={item.label}
                        onPress={item.onPress} testID={item.testID} disabled={item.busy}>
                        <View style={[s.attachIcon, { backgroundColor: colors.surface }]}>
                          {item.busy ? <ActivityIndicator size="small" color="#168759" /> : <FontAwesome5 name={item.icon} size={30} color={colors.textMuted} solid />}
                        </View>
                        <Text style={[s.attachLabel, { color: colors.textMuted }]}>{item.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                ) : null}
              </>
            )}
          </View>
        ) : (
          <View style={[s.mapFullscreen, { backgroundColor: colors.bg }]} testID="deal-map-fullscreen">
            <View style={[s.mapArea, { backgroundColor: colors.driverSoft, flex: mapExpanded ? 1 : 0.42 }]} testID="deal-map-first-area">
              {showLiveMap ? (
                <TruckMap
                  enabled={isFocused && viewMode === VIEW_MAP}
                  lat={hasLivePoint ? lat : undefined}
                  lng={hasLivePoint ? lng : undefined}
                  title={partnerName || t('track_truck_marker')}
                  routePoints={routePoints}
                  startLabel={localizePlace(from, language)}
                  endLabel={localizePlace(to, language)}
                  planned={!hasLivePoint}
                  showBadge={false}
                  onRouteSummary={onRouteSummary}
                  vehicle={vehicle}
                />
              ) : (
                <View style={[s.finishedMap, { backgroundColor: colors.surface }]} testID="deal-inactive-map-summary">
                  <View style={[s.finishedIcon, { backgroundColor: colors.driverSoft }]}><Feather name={visibleDealStatus === 'delivered' ? 'package' : 'check-circle'} size={28} color="#168759" /></View>
                  <Text style={[s.finishedTitle, { color: colors.text }]}>{inactiveTitle}</Text>
                  <Text style={[s.finishedRoute, { color: colors.text }]}>{routeLabel}</Text>
                  {inactiveSubtitle ? <Text style={[s.finishedSubtitle, { color: colors.text }]}>{inactiveSubtitle}</Text> : null}
                  {inactiveHint ? <Text style={[s.finishedHint, { color: colors.textMuted }]}>{inactiveHint}</Text> : null}
                  <Text style={[s.finishedGpsHint, { color: colors.textMuted }]}>{ui.mapFinishedHint}</Text>
                </View>
              )}

              <TouchableOpacity style={[s.mapBack, { backgroundColor: colors.surface, borderColor: colors.border }]} onPress={closeMap} testID="deal-map-back" accessibilityLabel={ui.messages}>
                <Feather name="arrow-left" size={17} color={colors.text} />
              </TouchableOpacity>

              <TouchableOpacity style={[s.mapCollapse, { backgroundColor: colors.surface, borderColor: colors.border }]} onPress={() => setMapExpanded((value) => !value)} testID="deal-map-collapse">
                <Feather name={mapExpanded ? 'minimize-2' : 'maximize-2'} size={17} color={colors.text} />
                <Text style={[s.mapCollapseText, { color: colors.text }]}>{mapExpanded ? ui.collapseMap : ui.expandMap}</Text>
              </TouchableOpacity>

              {showLiveMap && updatedText ? (
                <View style={[s.updatedPill, { backgroundColor: colors.surface, borderColor: colors.border }]} pointerEvents="none">
                  <Feather name="refresh-cw" size={12} color="#168759" />
                  <Text style={[s.updatedText, { color: colors.text }]}>{updatedText}</Text>
                </View>
              ) : showLiveMap && locationLoading && trackingActive ? (
                <View style={[s.updatedPill, { backgroundColor: colors.surface, borderColor: colors.border }]} pointerEvents="none"><ActivityIndicator size="small" color="#168759" /></View>
              ) : null}

              {mapExpanded ? (
                <TripMapInfoSheet
                  compact
                  copy={ui}
                  colors={{ surface: colors.surface, surfaceMuted: colors.surfaceMuted, border: colors.border, text: colors.text, textMuted: colors.textMuted, accent: colors.driver }}
                  tripNumber={dealNumber || '—'}
                  routeLabel={routeLabel}
                  statusLabel={statusLabel}
                  metrics={mapMetrics}
                />
              ) : null}
            </View>
            {FOREGROUND_LOCATION_ONLY ? <Text style={[s.finishedGpsHint, { color: colors.textMuted }]} testID="deal-gps-foreground-only-notice">{GPS_TRACKING_PAUSED ? (pausedLocationCopy[language] || pausedLocationCopy.RU) : (foregroundLocationCopy[language] || foregroundLocationCopy.RU).background}</Text> : null}
            {!mapExpanded ? (
              <TripMapInfoSheet
                copy={ui}
                colors={{ bg: colors.bg, surface: colors.surface, surfaceMuted: colors.surfaceMuted, border: colors.border, text: colors.text, textMuted: colors.textMuted, accent: colors.driver }}
                tripNumber={dealNumber || '—'}
                routeLabel={routeLabel}
                statusLabel={statusLabel}
                progress={metrics.progress}
                metrics={mapMetrics}
                weather={mapWeatherCard}
                nextPoint={mapNextPointCard}
              />
            ) : null}
          </View>
        )}

        {/* Photo full-screen viewer — explicit close button, not a reliance on
            the platform's own long-press "save image" menu (section 4). */}
        <Modal visible={!!fullImage} transparent animationType="fade" onRequestClose={() => setFullImage(null)}>
          <Pressable style={s.fullBackdrop} onPress={() => setFullImage(null)} testID="deal-chat-photo-fullscreen">
            {fullImage ? <ProtectedChatPhoto {...fullImage} style={s.fullImage} fullscreen
              unavailableText={t('chat_attachment_unavailable')} retryText={t('chat_attach_retry')} /> : null}
            <TouchableOpacity style={s.fullClose} onPress={() => setFullImage(null)} testID="deal-chat-photo-close" hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
              <Feather name="x" size={26} color="#fff" />
            </TouchableOpacity>
          </Pressable>
        </Modal>
        <PdfPreviewModal
          visible={Boolean(pdfPreview)}
          url={pdfPreview?.url}
          secureFile={pdfPreview?.secureFile}
          title={pdfPreview?.title}
          onClose={() => setPdfPreview(null)}
        />

        {/* Call menu — only "send call link" is real. Audio/video/schedule are
            explicitly disabled with a "coming soon" label rather than looking
            active (section 9: WebRTC calling does not exist yet). */}
        <Modal visible={callMenuOpen} transparent animationType="fade" onRequestClose={() => setCallMenuOpen(false)}>
          <Pressable style={s.modalBackdrop} onPress={() => setCallMenuOpen(false)}>
            <Pressable style={[s.callMenuCard, { backgroundColor: colors.bg }]} onPress={() => {}} testID="deal-call-menu">
              {[
                { key: 'audio', icon: 'phone', label: ui.callAudio, disabled: true },
                { key: 'video', icon: 'video', label: ui.callVideo, disabled: true },
                { key: 'link', icon: 'link', label: ui.callSendLink, disabled: false, onPress: sendCallLink, testID: 'deal-call-send-link' },
                { key: 'schedule', icon: 'calendar', label: ui.callSchedule, disabled: true },
              ].map((item) => (
                <TouchableOpacity
                  key={item.key}
                  onPress={item.onPress}
                  disabled={item.disabled}
                  style={[s.callMenuRow, { borderBottomColor: colors.border }]}
                  testID={item.testID}
                >
                  <Feather name={item.icon} size={18} color={item.disabled ? colors.textMuted : '#168759'} />
                  <Text style={[s.callMenuLabel, { color: item.disabled ? colors.textMuted : colors.text }]}>{item.label}</Text>
                  {item.disabled ? (
                    <View style={s.comingSoonPill}><Text style={s.comingSoonText}>{ui.comingSoon}</Text></View>
                  ) : null}
                </TouchableOpacity>
              ))}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Status/history — a single icon-triggered modal instead of a
            permanent second tab (section 12: no redundant tabs when chat is
            already fullscreen). */}
        <Modal
          visible={isFocused && (statusModalOpen || !!confirmDialog)}
          transparent
          animationType="slide"
          onRequestClose={() => confirmDialog ? settleConfirm(false, confirmDialog) : setStatusModalOpen(false)}
        >
          {confirmDialog ? (
            <AppConfirmModal
              embedded
              visible
              title={confirmDialog.title}
              message={confirmDialog.message}
              cancelLabel={t('cancel')}
              confirmLabel={confirmDialog.confirmLabel || t('confirm')}
              destructive={!!confirmDialog.destructive}
              onCancel={() => settleConfirm(false, confirmDialog)}
              onConfirm={() => settleConfirm(true, confirmDialog)}
              testID="deal-workspace-confirm"
            />
          ) : (
          <Pressable style={s.modalBackdrop} onPress={() => setStatusModalOpen(false)}>
            <Pressable style={[s.statusModalCard, { backgroundColor: colors.bg, maxHeight: window.height * 0.75, paddingBottom: insets.bottom + 12 }]} onPress={() => {}} testID="deal-status-panel">
              <View style={s.statusModalHeader}>
                <Text style={[s.sheetTitle, { color: colors.text }]}>{ui.statuses}</Text>
                <TouchableOpacity onPress={() => setStatusModalOpen(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} testID="deal-status-close">
                  <Feather name="x" size={20} color={colors.text} />
                </TouchableOpacity>
              </View>
              {timelineError ? <TouchableOpacity onPress={refreshTimeline} style={s.historyNotice} accessibilityRole="button" testID="deal-status-history-retry"><Text style={[s.loadingText, { color: colors.text }]}>{t('chat_history_load_failed')} · {t('chat_attach_retry')}</Text></TouchableOpacity> : null}
              <FlatList
                data={[{ id: 'timeline' }]}
                keyExtractor={(item) => item.id}
                renderItem={() => <DealStatusTimeline events={timeline} fallbackStatus={statusLabel} />}
                contentContainerStyle={{ paddingBottom: 12 }}
              />
              {nextAction ? (
                <Button
                  title={statusLoading || trackingLoading ? '…' : nextAction.label}
                  icon={nextAction.icon}
                  onPress={runNextAction}
                  disabled={nextAction.disabled || statusLoading || trackingLoading}
                  testID={nextActionTestId || 'deal-status-next-action'}
                  fullWidth
                  style={{ marginBottom: 8 }}
                />
              ) : null}
              {deal?.status === 'accepted' ? (
                <TouchableOpacity style={s.cancelLink} onPress={cancelDeal} testID="deal-cancel-link"><Text style={s.cancelLinkText}>{ui.cancelDeal}</Text></TouchableOpacity>
              ) : null}
            </Pressable>
          </Pressable>
          )}
        </Modal>

        <RatingModal
          visible={ratingModalOpen && isFocused}
          onClose={() => setRatingModalOpen(false)}
          onSubmitted={() => {
            setReviewEligibility('submitted');
            setRatingModalOpen(false);
          }}
          targetId={recipientId}
          targetRole={isDriver ? 'client' : 'driver'}
          targetName={partnerName}
          tripId={dealId}
        />
      </KeyboardAvoidingView>
      </View>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  historyNotice: { minHeight: 44, paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center' },
  reviewPrompt: { minHeight: 58, marginHorizontal: 10, marginBottom: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  reviewPromptTitle: { fontSize: 14, lineHeight: 18, fontWeight: '800' },
  reviewPromptText: { fontSize: 11.5, lineHeight: 15, fontWeight: '500', marginTop: 1 },
  safe: { flex: 1 },
  compactHeader: { minHeight: 96, flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 8, paddingTop: 6, paddingBottom: 7, borderBottomWidth: StyleSheet.hairlineWidth, zIndex: 20 },
  backButton: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center', marginTop: 3 },
  headerText: { flex: 1, minWidth: 0, paddingRight: 6 },
  headerActions: { flexDirection: 'row', gap: 5, marginTop: 3 },
  // Design v1 Commit 4: canonical chrome — 44dp target, surface bg,
  // hairline border, textSecondary icon (third style, replaces the
  // 32dp #F7F7F7/#202020 hardcoded fork).
  headerIconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  statusIconBtn: { borderWidth: 1.5 },
  routeHeaderRow: { flexDirection: 'row', alignItems: 'center', minHeight: 25 },
  // Design v1 Commit 4: compact header canon — route 16/900, second line
  // «Сделка №… · price» 12/600.
  routeTitle: { flex: 1, fontSize: 16, fontWeight: '900', letterSpacing: -0.05 },
  dealNoLine: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  metaPrimary: { fontSize: 11.7, fontWeight: '800', marginTop: 1 },
  metaSecondary: { fontSize: 10.8, fontWeight: '650', marginTop: 2 },
  partnerText: { fontSize: 10.8, fontWeight: '650', marginTop: 2 },

  chatFullscreen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 9 },
  loadingText: { fontSize: 13, fontWeight: '700' },

  chatBody: { flex: 1, position: 'relative' },
  chatWallpaper: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  chatWallpaperMark: { position: 'absolute', opacity: 0.065 },
  messageList: { flex: 1 },
  messageContent: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12 },
  messageRow: { marginBottom: 10 },
  messageMine: { alignItems: 'flex-end' },
  messageThem: { alignItems: 'flex-start' },
  bubble: { maxWidth: '84%', borderRadius: 16, paddingHorizontal: 11, paddingVertical: 8 },
  // Bubble fills come from getBubbleColors via the inline bubbleSurfaceFor
  // override — these static styles only own the corner radius canon.
  bubbleMine: { borderBottomRightRadius: 5 },
  bubbleThem: { borderWidth: 1, borderBottomLeftRadius: 5 },
  messageText: { fontSize: 14.5, lineHeight: 20 },
  // Timestamp canon: micro token 11/14·600 (was 10.5). Colour is applied
  // inline — outgoing uses the bubble text colour at ~62% alpha, incoming
  // uses textMuted, so both match their surface.
  messageTime: { fontSize: 11, lineHeight: 14, fontWeight: '600', letterSpacing: 0.2, marginTop: 4, textAlign: 'right' },
  datePillRow: { alignItems: 'center', marginTop: 2, marginBottom: 10 },
  datePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  datePillText: { fontSize: 11, lineHeight: 14, fontWeight: '600', letterSpacing: 0.2 },
  photo: { width: 210, height: 150, borderRadius: 11, marginBottom: 4 },
  translateBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 },
  translateText: { fontSize: 11, fontWeight: '700' },
  translatedText: { marginTop: 4, fontSize: 14, lineHeight: 20, fontStyle: 'italic' },
  translateError: { marginTop: 2, fontSize: 11, lineHeight: 15 },
  emptyText: { textAlign: 'center', marginTop: 24, fontSize: 13 },
  jumpLatest: { position: 'absolute', right: 14, bottom: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#168759', paddingHorizontal: 11, height: 34, borderRadius: 17, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, elevation: 3 },
  jumpLatestText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '800' },

  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3, maxWidth: '84%' },
  errorText: { color: '#EF4444', fontSize: 11, fontWeight: '700', flexShrink: 1 },
  queuedRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3, maxWidth: '84%' },
  queuedText: { color: '#B7791F', fontSize: 11, fontWeight: '700', flexShrink: 1 },

  docBubble: { maxWidth: '84%', minWidth: 220, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 16, paddingHorizontal: 11, paddingVertical: 9 },
  docIconBox: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  docName: { fontSize: 13, fontWeight: '800' },
  docMeta: { fontSize: 11, fontWeight: '650', marginTop: 2 },
  docRetryBtn: { padding: 4 },

  recordBar: { flexDirection: 'row', alignItems: 'center', gap: 9, marginHorizontal: 10, marginBottom: 7, paddingHorizontal: 12, minHeight: 44, borderRadius: 22, borderWidth: 1 },
  recordDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#168759' },
  recordWave: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 22 },
  recordWaveBar: { width: 2.5, borderRadius: 2, backgroundColor: '#168759', opacity: 0.58 },
  recordText: { fontSize: 12.5, fontWeight: '800', flex: 1 },
  recordCancelBtn: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  recordSendBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#168759', alignItems: 'center', justifyContent: 'center' },

  attachMenu: { position: 'relative', flexGrow: 0, flexShrink: 1, borderTopWidth: StyleSheet.hairlineWidth },
  attachMenuContent: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', minHeight: 252, paddingHorizontal: 24, paddingTop: 30 },
  attachHandleHit: { position: 'absolute', top: 0, left: 0, right: 0, height: 28, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  attachHandle: { width: 48, height: 5, borderRadius: 3 },
  attachItem: { width: '25%', alignItems: 'center', gap: 11, marginBottom: 24 },
  attachItemLarge: { width: '50%' },
  attachIcon: { width: 64, height: 64, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  attachLabel: { fontSize: 13.5, fontWeight: '400', textAlign: 'center', maxWidth: '100%', paddingHorizontal: 4 },

  emojiMenu: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingTop: 12 },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10 },
  emojiItem: { width: '12.5%', height: 42, alignItems: 'center', justifyContent: 'center' },
  emojiText: { fontSize: 26, lineHeight: 32 },

  // Composer surfaces take their colours from designV1 tokens inline below so
  // the dock/pill/input stay canonical in dark mode (P2-1). Geometry untouched.
  composerDock: { paddingHorizontal: 8, paddingTop: 5, borderTopWidth: StyleSheet.hairlineWidth },
  composer: { minHeight: 52, flexDirection: 'row', alignItems: 'flex-end', gap: 7, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 30, borderWidth: 1, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 4 },
  // Action circles: 40dp visual + 4dp hitSlop (48dp total target, ≥44 canon).
  // The legacy 2px #202020 ring is a 1px hairline token border now; the fill
  // and icon colours come from tokens inline (surfaceMuted / text).
  composerCircle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  // Android renders a multiline TextInput as a native surface above absolute
  // siblings, even with zIndex/elevation. Keep the emoji in the same visual
  // input area but make it a flex sibling instead: it can never be painted
  // over by four lines of text and stays visibly available at every height.
  inputShell: { flex: 1, minHeight: 44, maxHeight: 104, borderRadius: 999, flexDirection: 'row', alignItems: 'flex-end' },
  // flexGrow/flexShrink are horizontal width constraints in this row.  The
  // vertical axis is intentionally controlled only by the explicit height
  // supplied from native contentSize, so iOS cannot run a flex/height loop.
  composerMeasure: { position: 'absolute', left: 12, top: 8, opacity: 0, fontSize: 15, lineHeight: 20 },
  input: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 44, maxHeight: 104, paddingLeft: 12, paddingRight: 8, paddingTop: 8, paddingBottom: 8, fontSize: 15, lineHeight: 20, textAlignVertical: 'top' },
  inputEmojiButton: { flexShrink: 0, marginRight: 4, marginBottom: 3, width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  sendButton: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },

  mapFullscreen: { flex: 1 },
  mapArea: { flex: 1, position: 'relative', overflow: 'hidden' },
  updatedPill: { position: 'absolute', left: 12, top: 12, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  updatedText: { fontSize: 11.5, fontWeight: '800' },
  mapBack: { position: 'absolute', left: 12, top: 12, width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 14, borderWidth: 1, boxShadow: '0 2px 8px rgba(20,34,28,0.10)', zIndex: 8 },
  mapCollapse: { position: 'absolute', right: 12, top: 12, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 40, height: 40, paddingHorizontal: 13, borderRadius: 14, borderWidth: 1, boxShadow: '0 2px 8px rgba(20,34,28,0.10)', zIndex: 8 },
  mapCollapseText: { fontSize: 12.5, fontWeight: '800' },
  metricsCard: { position: 'absolute', left: 12, right: 12, bottom: 12, minHeight: 68, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 4 },
  metricCell: { flex: 1, minWidth: 0 },
  metricLabel: { fontSize: 10.5, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.35, marginBottom: 3 },
  metricValue: { fontSize: 18, fontWeight: '900' },
  metricDivider: { width: 1, alignSelf: 'stretch', marginHorizontal: 14 },
  finishedMap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  finishedIcon: { width: 58, height: 58, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  finishedTitle: { fontSize: 20, fontWeight: '900', marginTop: 14 },
  finishedRoute: { fontSize: 14, fontWeight: '800', textAlign: 'center', marginTop: 6 },
  finishedSubtitle: { fontSize: 15, fontWeight: '800', textAlign: 'center', lineHeight: 20, marginTop: 13 },
  finishedHint: { fontSize: 12, textAlign: 'center', lineHeight: 17, marginTop: 7, maxWidth: 420 },
  finishedGpsHint: { fontSize: 11, textAlign: 'center', lineHeight: 16, marginTop: 8, opacity: 0.82 },

  chatDock: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 66, paddingHorizontal: 14, borderTopWidth: 1 },
  chatIconBox: { width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  sheetTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sheetTitle: { fontSize: 16, fontWeight: '900' },
  newCount: { color: '#168759', fontSize: 12, fontWeight: '800' },
  preview: { fontSize: 12.5, lineHeight: 17, marginTop: 2 },

  fullBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center' },
  fullImage: { width: '100%', height: '80%' },
  fullClose: { position: 'absolute', top: 44, right: 20, width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  callMenuCard: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingTop: 8, paddingBottom: 24 },
  callMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, paddingHorizontal: 18, borderBottomWidth: StyleSheet.hairlineWidth },
  callMenuLabel: { flex: 1, fontSize: 14.5, fontWeight: '750' },
  comingSoonPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: 'rgba(124,139,130,0.14)' },
  comingSoonText: { fontSize: 10, fontWeight: '800', color: '#7C8B82' },

  statusModalCard: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 14, paddingTop: 14 },
  statusModalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  cancelLink: { alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 10, marginTop: 4, marginBottom: 8 },
  cancelLinkText: { color: '#EF4444', fontSize: 12.5, fontWeight: '750' },
});
