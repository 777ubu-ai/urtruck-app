import PublicCatalogCount from '../components/market/PublicCatalogCount';
import { withAdditionalLanguageTree, withAdditionalLanguages } from '../utils/additionalLocales.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, BackHandler, FlatList, Keyboard, Linking, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getExternalFeedKeyboardLayout } from '../utils/externalFeedKeyboardLayout';
import * as Network from 'expo-network';
import Feather from '@expo/vector-icons/Feather';
import FontAwesome5 from '@expo/vector-icons/FontAwesome5';
import { useV1Colors } from '../theme/designV1';
import * as Clipboard from 'expo-clipboard';
import DatePicker from '../components/externalFreight/ExternalFeedDatePicker';
import BookmarkButton from '../components/ui/v1/BookmarkButton';
import HeaderMenuButton from '../components/ui/v1/HeaderMenuButton';
import PrimaryButton from '../components/ui/v1/PrimaryButton';
import SecondaryButton from '../components/ui/actions/SecondaryButton';
import ExternalFeedDescription from '../components/externalFreight/ExternalFeedDescription';
import CarrierContactCard from '../components/externalFreight/CarrierDirectory';
import CountryFlag, { isKnownCountryFlag } from '../components/ui/v1/CountryFlag';
import ShareModal from '../components/ShareModal';
import { PUBLIC_WEB_ORIGIN } from '../config/env';
import { externalPhoneURL, externalTelegramContactURL, externalWhatsAppURL } from '../utils/externalFreightContact';
import { externalFreightCardActions, externalFreightWhatsAppDraft } from '../utils/externalFreightCardActions';
import { buildCarrierContactShare, buildExternalFreightShare } from '../utils/externalFreightShare';
// Направления внешней ленты вводятся текстом; общий городской picker не подключаем.
import { useToast } from '../components/Toast';
import { useI18n } from '../utils/useI18n';
import { listingAge, listingEventLabel, listingEventDate } from '../utils/listingAge';
import { useListingClock } from '../utils/useListingClock';
import { useTheme } from '../utils/ThemeContext';
import { useAuth } from '../utils/AuthContext';
import { sessionRole } from '../utils/externalFreightSession';
import { BODY_TYPES } from '../utils/truckConstants';
import { ALL_COUNTRIES, getCountryName } from '../utils/countries';
import { externalFreightAPI, externalFreightFeedCacheKey, readExternalFreightFeedCache, writeExternalFreightFeedCache } from '../utils/externalFreightFeed';
import { externalTelegramPost, mergeLiveFeed, isVisibleExternalItem, appendUnique, buildExternalFeedQuery, externalLocationTextSelection, feedKindForRole, isValidPublicationRange, hasExternalFeedFilters, withExternalTextSearch } from '../utils/externalFreightModel';
import { EXTERNAL_FEED_NAV_COPY as SEARCH_COPY } from '../utils/navigationFeedCopy';

const COPY = {
  RU: { ourTelegram: 'В Telegram UrTruck', telegramContact: 'Открыть контакт в Telegram', noContact: 'Прямой контакт не указан', newListings: 'Новые объявления', mixedCurrency: 'Сортировка по цене доступна, когда в выдаче одна валюта. Сейчас показаны новые объявления.', priceUnavailable: 'В отфильтрованных объявлениях нет цен для сортировки. Сейчас показаны новые объявления.', telegram: 'Объявление в Telegram', direction: 'Направление в тексте объявления', cargoTitle: 'Лента грузов', vehicleTitle: 'Лента машин', from: 'Откуда', to: 'Куда', body: 'Кузов', customBody: 'Или укажите свой тип кузова', date: 'Дата', price: 'Цена', empty: 'Объявлений пока нет', none: 'По фильтрам ничего не найдено', network: 'Нет соединения. Уже загруженные объявления сохранены.', server: 'Сервис ленты временно недоступен.', countUnavailable: 'Счётчик ленты временно недоступен.', retry: 'Повторить', more: 'Показать полностью', less: 'Свернуть', copied: 'Контакт скопирован', today: 'Сегодня', yesterday: 'Вчера', apply: 'Найти', choose: 'Выбрать из списка', reset: 'Сброс', cancel: 'Отмена', negotiable: 'Договорная', unknown: 'Цена не указана', loading: 'Загрузка…', published: 'Опубликовано', weightUnit: 'т', volumeUnit: 'м³', dateFrom: 'С', dateTo: 'По', newest: 'Новые', asc: '↓ Дешевле', desc: '↑ Дороже', retryPage: 'Не удалось загрузить следующую страницу', invalidDate: 'Начало периода не может быть позже окончания.' },
  KK: { ourTelegram: 'UrTruck Telegram-да', telegramContact: 'Telegram байланысын ашу', noContact: 'Тікелей байланыс көрсетілмеген', newListings: 'Жаңа хабарландырулар', mixedCurrency: 'Баға бойынша сұрыптау тек тізімде бір валюта болғанда қолжетімді. Қазір жаңалары көрсетілді.', priceUnavailable: 'Сүзілген хабарландыруларда сұрыптауға арналған баға жоқ. Қазір жаңалары көрсетілді.', telegram: 'Telegram хабарландыруы', direction: 'Бағыт хабарландыру мәтінінде', cargoTitle: 'Жүк лентасы', vehicleTitle: 'Көлік лентасы', from: 'Қайдан', to: 'Қайда', body: 'Шанақ', customBody: 'Немесе өз кузов түрін енгізіңіз', date: 'Күні', price: 'Бағасы', empty: 'Әзірге хабарландыру жоқ', none: 'Сүзгі бойынша нәтиже жоқ', network: 'Желі жоқ. Жүктелген хабарландырулар сақталды.', server: 'Лента қызметі уақытша қолжетімсіз.', countUnavailable: 'Лентадағы сан уақытша қолжетімсіз.', retry: 'Қайталау', more: 'Тағы', less: 'Жию', copied: 'Байланыс көшірілді', today: 'Бүгін', yesterday: 'Кеше', apply: 'Қолдану', choose: 'Тізімнен таңдау', reset: 'Тазарту', cancel: 'Бас тарту', negotiable: 'Келісімді', unknown: 'Бағасы көрсетілмеген', loading: 'Жүктелуде…', published: 'Жарияланған', weightUnit: 'т', volumeUnit: 'м³', dateFrom: 'Бастап', dateTo: 'Дейін', newest: 'Жаңалары', asc: '↓ Арзанырақ', desc: '↑ Қымбатырақ', retryPage: 'Келесі бетті жүктеу мүмкін болмады', invalidDate: 'Жарияланым күндерінің аралығын тексеріңіз.' },
  ZH: { ourTelegram: 'UrTruck 的 Telegram', telegramContact: '打开 Telegram 联系方式', noContact: '未提供直接联系方式', newListings: '新信息', mixedCurrency: '仅当结果中只有一种货币时才能按价格排序。当前显示最新信息。', priceUnavailable: '筛选结果中没有可排序的价格。当前显示最新信息。', telegram: 'Telegram原始信息', direction: '路线见原文', cargoTitle: '货源信息', vehicleTitle: '车辆信息', from: '出发地', to: '目的地', body: '车厢类型', customBody: '或输入其他车厢类型', date: '日期', price: '价格', empty: '暂无公告', none: '没有符合筛选条件的结果', network: '网络不可用，已加载的信息已保留。', server: '信息服务暂时不可用。', countUnavailable: '列表数量暂时不可用。', retry: '重试', more: '更多', less: '收起', copied: '联系方式已复制', today: '今天', yesterday: '昨天', apply: '应用', choose: '从列表选择', reset: '重置', cancel: '取消', negotiable: '价格面议', unknown: '未提供价格', loading: '加载中…', published: '发布时间', weightUnit: '吨', volumeUnit: '立方米', dateFrom: '开始', dateTo: '结束', newest: '最新', asc: '↓ 更便宜', desc: '↑ 更贵', retryPage: '无法加载下一页', invalidDate: '请检查发布日期范围。' },
  EN: { ourTelegram: 'On UrTruck Telegram', telegramContact: 'Open Telegram contact', noContact: 'Direct contact not provided', newListings: 'New listings', mixedCurrency: 'Price sorting is available when results use one currency. Showing newest listings.', priceUnavailable: 'The filtered listings have no prices to sort. Showing newest listings.', telegram: 'Listing on Telegram', direction: 'See original text for direction', cargoTitle: 'Cargo feed', vehicleTitle: 'Truck feed', from: 'From', to: 'To', body: 'Body', customBody: 'Or enter another body type', date: 'Date', price: 'Price', empty: 'No listings yet', none: 'No results for these filters', network: 'No connection. Loaded listings are kept.', server: 'The feed service is temporarily unavailable.', countUnavailable: 'The feed count is temporarily unavailable.', retry: 'Retry', more: 'Show full text', less: 'Collapse', copied: 'Contact copied', today: 'Today', yesterday: 'Yesterday', apply: 'Apply', choose: 'Choose from list', reset: 'Reset', cancel: 'Cancel', negotiable: 'Negotiable', unknown: 'Price not provided', loading: 'Loading…', published: 'Published', weightUnit: 't', volumeUnit: 'm³', dateFrom: 'From', dateTo: 'To', newest: 'Newest', asc: '↓ Cheaper', desc: '↑ Higher', retryPage: 'Could not load the next page', invalidDate: 'Check the publication date range.' },
};
Object.assign(COPY, withAdditionalLanguageTree(COPY));
const bodyLabels = {
  RU: { tent: 'Тент', ref: 'Рефрижератор', izoterm: 'Изотерм', board: 'Борт', tipper: 'Самосвал', lowboy: 'Трал' },
  KK: { tent: 'Тент', ref: 'Рефрижератор', izoterm: 'Изотерм', board: 'Бортты', tipper: 'Өзі аударғыш', lowboy: 'Трал' },
  ZH: { tent: '篷车', ref: '冷藏车', izoterm: '保温车', board: '平板车', tipper: '自卸车', lowboy: '低平板车' },
  EN: { tent: 'Tent', ref: 'Refrigerated', izoterm: 'Insulated', board: 'Flatbed', tipper: 'Tipper', lowboy: 'Lowboy' },
};
Object.assign(bodyLabels, withAdditionalLanguageTree(bodyLabels));
const SAVED_COPY = {
  RU: { saved: 'Сохранённые', save: 'Сохранить', unsave: 'Убрать из сохранённых', expired: 'Устарело', closed: 'Закрыто', unavailable: 'Объявление недоступно' },
  KK: { saved: 'Сақталғандар', save: 'Сақтау', unsave: 'Сақталғаннан алып тастау', expired: 'Ескірген', closed: 'Жабық', unavailable: 'Хабарландыру қолжетімсіз' },
  ZH: { saved: '已收藏', save: '收藏', unsave: '取消收藏', expired: '已过期', closed: '已关闭', unavailable: '信息不可用' },
  EN: { saved: 'Saved', save: 'Save', unsave: 'Remove from saved', expired: 'Expired', closed: 'Closed', unavailable: 'Listing unavailable' },
};
Object.assign(SAVED_COPY, withAdditionalLanguageTree(SAVED_COPY));
const ACCESS_COPY = withAdditionalLanguageTree({
  RU: 'Нет доступа к этой ленте.', KK: 'Бұл лентаға қол жеткізуге рұқсат жоқ.',
  ZH: '无权访问此信息流。', EN: 'You do not have access to this feed.',
});
const COUNT_COPY = {
  RU: { total: 'Всего', offers: 'Предложения машин', carriers: 'Перевозчики и компании' },
  KK: { total: 'Барлығы', offers: 'Көлік ұсыныстары', carriers: 'Тасымалдаушылар мен компаниялар' },
  ZH: { total: '总计', offers: '车辆信息', carriers: '承运商和公司' },
  EN: { total: 'Total', offers: 'Truck offers', carriers: 'Carriers and companies' },
};
Object.assign(COUNT_COPY, withAdditionalLanguageTree(COUNT_COPY));

// Короткий локальный снимок первой страницы изолирован по аккаунту, роли и фильтрам.
const firstPageCache = new Map();
const firstPageCacheKey = (owner, filters, savedOnly) => JSON.stringify([owner, filters, savedOnly]);
function readFirstPageCache(key) {
  const entry = firstPageCache.get(key);
  if (!entry || Date.now() - entry.time > 300000) { firstPageCache.delete(key); return null; }
  const rows = entry.rows.filter(item => isVisibleExternalItem(item));
  return rows.length ? rows : null;
}
function rememberFirstPage(key, rows) {
  firstPageCache.delete(key);
  if (rows.length) firstPageCache.set(key, { time: Date.now(), rows: rows.slice(0, 30) });
  if (firstPageCache.size > 8) firstPageCache.delete(firstPageCache.keys().next().value);
}

export default function ExternalFreightFeedScreen({ navigation, route }) {
  const { session } = useAuth();
  const isHome = route?.name === 'Feed';
  const isSearchTab = route?.name === 'Search' || (isHome && route.params?.search === true);
  const isTab = isHome || isSearchTab;
  const role = sessionRole(session) || 'guest';
  const isDriver = role === 'driver';
  const kind = feedKindForRole(role);
  const { lang, sp, t } = useI18n();
  const now = useListingClock();
  const { theme } = useTheme();
  const bookmarkColors = useV1Colors();
  const { toast } = useToast();
  const l = COPY[lang] || COPY.EN;
  const sl = SAVED_COPY[lang] || SAVED_COPY.EN;
  const [savedOnly, setSavedOnly] = useState(false);
  const [shareTarget, setShareTarget] = useState(null);
  const [whatsappTarget, setWhatsappTarget] = useState(null);
  const [saving, setSaving] = useState({});
  const bookmarkRequestsRef = useRef(new Map());
  const ownerKey = `${session?.user?.id || ''}:${role}`;
  const ownerRef = useRef(ownerKey);
  ownerRef.current = ownerKey;
  const emptyFilters = { origin: '', destination: '', origin_country: '', destination_country: '', body_type: '', body_query: '', published_from: '', published_to: '', sort: 'newest' };
  const [filters, setFilters] = useState(emptyFilters);
  const [searchText, setSearchText] = useState('');
  const [textSearchActive, setTextSearchActive] = useState(false);
  useEffect(() => { setSearchText(filters.body_query || ''); }, [filters.body_query]);
  const [draft, setDraft] = useState(filters);
  const timeline = filters.sort === 'newest';
  const [unseenIds, setUnseenIds] = useState([]);
  const followingRef = useRef(true);
  const followUpdateRef = useRef(false);
  const [modal, setModal] = useState(null);
  const [filterBottom, setFilterBottom] = useState(110);
  const screenRef = useRef(null);
  const [screenTop, setScreenTop] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible?.() || false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    const show = Keyboard.addListener('keyboardWillShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardWillHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const measureScreen = useCallback(() => {
    if (Platform.OS === 'ios') {
      screenRef.current?.measureInWindow?.((_x, y) => setScreenTop(Math.max(0, y)));
    }
  }, []);
  const filterLayout = getExternalFeedKeyboardLayout(Platform.OS, filterBottom, screenTop, keyboardVisible);
  const closeFilter = useCallback(() => { Keyboard.dismiss(); setModal(null); }, []);
  useEffect(() => {
    if (!isHome) return undefined;
    closeFilter();
    if (!isSearchTab) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) return false;
      navigation.setParams({ search: false });
      return true;
    });
    return () => subscription.remove();
  }, [isHome, isSearchTab, navigation, closeFilter]);

  const sheetGesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) => gesture.dy > 8 && Math.abs(gesture.dx) < 24,
    onPanResponderRelease: (_event, gesture) => { if (gesture.dy > 40 || gesture.vy > 0.6) closeFilter(); },
  }), [closeFilter]);
  useEffect(() => {
    if (!modal) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { closeFilter(); return true; });
    return () => subscription.remove();
  }, [modal, closeFilter]);
  const isLocationModal = modal === 'origin' || modal === 'destination';
  const [rows, setRows] = useState([]);
  const [rowsOwner, setRowsOwner] = useState(ownerKey);
  const visibleRows = rowsOwner === ownerKey ? rows : [];
  const [cursor, setCursor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [errorPage, setErrorPage] = useState(false);
  const [feedCounts, setFeedCounts] = useState(null);
  const [countError, setCountError] = useState(false);
  const requestRef = useRef(null);
  const busyRef = useRef(false);
  const paginationPendingRef = useRef(false);
  const consumedCursorsRef = useRef(new Set());
  const listRef = useRef(null);
  const filterScrollRef = useRef(null);
  const viewportRef = useRef({ offset: 0, height: 0, contentHeight: 0 });
  const scrollToLatestRef = useRef(false);
  const latestScrollTimerRef = useRef(null);
  const anchorRef = useRef(null);
  const cardRefs = useRef(new Map());
  const visibleAnchorRef = useRef(null);
  const viewabilityRef = useRef(({ viewableItems }) => { visibleAnchorRef.current = viewableItems[0]?.key || null; });
  const sequenceRef = useRef(0);
  const cacheHydrationRef = useRef(0);
  const lastSuccessfulCacheKeyRef = useRef(null);
  const blurredRef = useRef(false);
  const loadRef = useRef(null);
  const styles = useMemo(() => makeStyles(theme, sp), [theme, lang]);
  const title = isDriver ? l.cargoTitle : l.vehicleTitle;
  const errorMessage = error === 'network_error' ? l.network : error === 'auth_required' ? t('session_expired') : error === 'access_denied' ? (ACCESS_COPY[lang] || ACCESS_COPY.EN) : l.server;
  const persistentCacheKey = useMemo(() => externalFreightFeedCacheKey(ownerKey, filters, savedOnly), [ownerKey, filters, savedOnly]);

  const load = useCallback(async ({ reset = false, background = false, signal: suppliedSignal } = {}) => {
    if (busyRef.current && !reset) return;
    if (reset) {
      requestRef.current?.abort?.();
      sequenceRef.current += 1;
      // Фоновое обновление сохраняет счётчик до ответа, чтобы лента не сдвигалась.
      if (!background) { setFeedCounts(null); setCountError(false); }
    }
    const sequence = sequenceRef.current;
    const controller = suppliedSignal ? null : new AbortController();
    if (controller) requestRef.current = controller;
    const signal = suppliedSignal || controller?.signal;
    busyRef.current = true;
    if (!background) setBusy(true);
    const owner = ownerKey;
    const raw = {
      ...buildExternalFeedQuery(filters, { cursor, limit: 30, reset }),
      saved_only: savedOnly,
      include_counts: false,
      include_price_metadata: false,
    };
    try {
      let result = await listWithTimeout(raw, signal).catch(() => ({ ok: false, error: 'network_error' }));
      // Для цены нельзя склеивать старый порядок с новой головой: обновляем
      // весь загруженный префикс атомарно, как и сохранённые, вместе с cursor.
      if (background && (savedOnly || !timeline) && result.ok) {
        const refreshed = [...(result.items || [])];
        let next = result.next_cursor;
        const pages = Math.max(1, Math.ceil(rows.length / 30));
        for (let page = 1; page < pages && next; page += 1) {
          if (sequence !== sequenceRef.current || signal?.aborted || owner !== ownerRef.current) return;
          const older = await listWithTimeout({ ...raw, cursor: next }, signal).catch(() => ({ ok: false, error: 'network_error' }));
          if (!older.ok) { result = older; break; }
          refreshed.push(...(older.items || []));
          next = older.next_cursor;
        }
        if (result.ok) result = { ...result, items: appendUnique([], refreshed), next_cursor: next };
      }
      if (sequence !== sequenceRef.current || signal?.aborted || owner !== ownerRef.current) return;
      if (!result.ok) {
        if (reset && background) { setFeedCounts(null); setCountError(false); }
        if (result.status === 401 || result.status === 403) {
          firstPageCache.delete(firstPageCacheKey(owner, filters, savedOnly));
          setRows([]); setCursor(null);
        }
        paginationPendingRef.current = false;
        setError(result.status === 401 ? 'auth_required' : result.status === 403 ? 'access_denied' : result.error || 'server_error');
        setErrorPage(!reset && !background);
        return;
      }
      setError(null);
      setErrorPage(false);
      if (reset) {
        // Подсчёт не задерживает первую страницу. Он использует те же фильтры,
        // но собственный запрос и не подменяется числом загруженных карточек.
        const valid = counts => counts && ['total', 'offers', 'carriers'].every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0)
          && counts.total === counts.offers + counts.carriers;
        setCountError(false);
        const unfiltered = !savedOnly && filters.sort === 'newest' && !Object.entries(filters)
          .some(([key, value]) => key !== 'sort' && value !== '' && value != null);
        (async () => {
          const current = () => sequence === sequenceRef.current && owner === ownerRef.current && !signal?.aborted;
          let counts;
          const standalone = unfiltered && typeof externalFreightAPI.count === 'function';
          const reply = standalone ? await countWithTimeout(signal, current) : null;
          if (!current()) return;
          if (reply?.ok && reply.kind === kind) {
            counts = { total: reply.count, offers: reply.offer_count, carriers: reply.carrier_count };
          } else if (!standalone || reply?.status === 404) {
            const page = await listWithTimeout({ ...raw, include_counts: true, limit: 1 }, signal).catch(() => null);
            if (!current()) return;
            counts = page?.ok ? page.counts : null;
          }
          if (valid(counts)) { setFeedCounts(counts); setCountError(false); }
          else { setFeedCounts(null); setCountError(true); }
        })();
      }

      const incoming = Array.isArray(result.items) ? result.items : [];
      if (reset && session?.user?.id && !savedOnly) rememberFirstPage(firstPageCacheKey(owner, filters, savedOnly), incoming);
      if (reset && session?.user?.id) {
        lastSuccessfulCacheKeyRef.current = externalFreightFeedCacheKey(owner, filters, savedOnly);
        void writeExternalFreightFeedCache(lastSuccessfulCacheKeyRef.current, {
          items: incoming.slice(0, 30), nextCursor: result.next_cursor || null, savedAt: Date.now(),
        });
      }
      if (result.sort_error && filters.sort !== 'newest') {
        setFilters(current => ({ ...current, sort: 'newest' }));
        setDraft(current => ({ ...current, sort: 'newest' }));
        toast(result.sort_error === 'mixed_currency' ? l.mixedCurrency : l.priceUnavailable, 'error');
      }
      setRowsOwner(owner);
      anchorRef.current = null;
      if (background && Platform.OS === 'web' && (!timeline || !followingRef.current) && viewportRef.current.offset > 16) {
        const id = visibleAnchorRef.current;
        const rect = cardRefs.current.get(id)?.getBoundingClientRect?.();
        if (rect) anchorRef.current = { id, y: rect.top };
      }
      if (background && timeline) {
        const known = new Set(rows.map(item => String(item.id)));
        const active = mergeLiveFeed(rows, incoming, { sort: filters.sort, hasMore: !!result.next_cursor, savedOnly });
        const activeIds = new Set(active.map(item => String(item.id)));
        const added = incoming.filter(item => !known.has(String(item.id)) && activeIds.has(String(item.id)));
        if (followingRef.current) {
          followUpdateRef.current = added.length > 0;
          scrollToLatestRef.current = added.length > 0;
          setUnseenIds([]);
        } else {
          setUnseenIds(current => [...new Set([...current, ...added.map(item => String(item.id))])].filter(id => activeIds.has(id)));
        }
      }
      setRows(current => background ? mergeLiveFeed(current, incoming, { sort: filters.sort, hasMore: !!result.next_cursor, savedOnly }) : reset ? incoming : appendUnique(current, incoming));
      if (!background || savedOnly || rows.length <= 30 || filters.sort !== 'newest') {
        // Only successful responses for the current owner consume a cursor.
        // A failed request must remain retryable with the same cursor.
        const consumed = consumedCursorsRef.current;
        if (reset) consumed.clear();
        else if (raw.cursor) consumed.add(raw.cursor);
        const next = result.next_cursor && !consumed.has(result.next_cursor) ? result.next_cursor : null;
        setCursor(next);
        // FlatList may never emit another end event for a short or overlapping page.
        // Fill at most one initial window, bounding even a stream of fresh empty cursors.
        const prefix = reset && !background ? [] : rows;
        if (next && incoming.length < raw.limit && prefix.length < raw.limit
          && consumed.size < raw.limit && appendUnique(prefix, incoming).length < raw.limit) {
          paginationPendingRef.current = true;
        }
      }
    } finally {
      // Only the current request may release loading. An aborted old request
      // can settle after a cached filter reset has already started a new one.
      if (sequence === sequenceRef.current && owner === ownerRef.current) {
        busyRef.current = false; setBusy(false); setRefreshing(false);
      }
    }
  }, [filters, cursor, savedOnly, ownerKey, rows, timeline, kind]);
  loadRef.current = load;

  // В браузере виртуальный список может изменить высоту в несколько кадров.
  // Возвращаем ту же карточку на прежнее место после обновления DOM.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !anchorRef.current) return undefined;
    const anchor = anchorRef.current;
    let frame;
    let attempts = 0;
    const restore = () => {
      if (anchorRef.current !== anchor) return;
      const node = cardRefs.current.get(anchor.id);
      const rect = node?.getBoundingClientRect?.();
      let scroll = node?.parentElement;
      while (scroll && (scroll.scrollHeight <= scroll.clientHeight + 1
        || !/auto|scroll/.test(getComputedStyle(scroll).overflowY))) scroll = scroll.parentElement;
      if (rect && scroll) {
        const delta = rect.top - anchor.y;
        if (Math.abs(delta) > 0.5) scroll.scrollTop += delta;
      }
      attempts += 1;
      if (attempts < 5) frame = requestAnimationFrame(restore);
      else anchorRef.current = null;
    };
    restore();
    return () => { if (frame != null) cancelAnimationFrame(frame); };
  }, [rows]);


  useEffect(() => {
    paginationPendingRef.current = false; setFeedCounts(null); setCountError(false); setErrorPage(false); setUnseenIds([]);
    followingRef.current = true; followUpdateRef.current = false; viewportRef.current.offset = 0;
    const cached = session?.user?.id && !savedOnly ? readFirstPageCache(firstPageCacheKey(ownerKey, filters, savedOnly)) : null;
    const hydration = ++cacheHydrationRef.current;
    lastSuccessfulCacheKeyRef.current = null;
    setRowsOwner(ownerKey); setRows(cached || []); setCursor(null);
    if (!cached && session?.user?.id) {
      readExternalFreightFeedCache(persistentCacheKey).then(snapshot => {
        if (!snapshot || cacheHydrationRef.current !== hydration || lastSuccessfulCacheKeyRef.current === persistentCacheKey || ownerKey !== ownerRef.current) return;
        const validRows = snapshot.items.filter(item => isVisibleExternalItem(item));
        if (!validRows.length) return;
        rememberFirstPage(firstPageCacheKey(ownerKey, filters, savedOnly), validRows);
        setRowsOwner(ownerKey); setRows(validRows); setCursor(snapshot.nextCursor || null);
      }).catch(() => {});
    }
    load({ reset: true, background: !!cached });
    return () => requestRef.current?.abort?.();
  }, [filters, savedOnly, ownerKey, persistentCacheKey]);
  useEffect(() => {
    if (!error) return undefined;
    const subscription = Network.addNetworkStateListener(state => {
      if (state.isConnected && state.isInternetReachable !== false) load({ reset: true, background: rows.length > 0 });
    });
    return () => subscription?.remove?.();
  }, [error, load, rows.length]);
  useEffect(() => {
    if (!busy && !busyRef.current && !error && paginationPendingRef.current) {
      paginationPendingRef.current = false;
      if (cursor) loadRef.current?.();
    }
  }, [busy, cursor, rows, error]);
  useEffect(() => () => clearTimeout(latestScrollTimerRef.current), [ownerKey]);
  useEffect(() => {
    setSaving({});
    setShareTarget(null);
    setWhatsappTarget(null);
    return () => {
      bookmarkRequestsRef.current.forEach(controller => controller.abort());
      bookmarkRequestsRef.current.clear();
    };
  }, [ownerKey]);
  useEffect(() => { externalFreightAPI.event('feed_open'); }, []);
  useEffect(() => {
    const cancel = () => {
      setShareTarget(null);
      setWhatsappTarget(null);
      sequenceRef.current += 1;
      paginationPendingRef.current = false;
      anchorRef.current = null;
      requestRef.current?.abort?.();
      requestRef.current = null;
      bookmarkRequestsRef.current.forEach(controller => controller.abort());
      bookmarkRequestsRef.current.clear();
      setSaving({});
      busyRef.current = false;
      setBusy(false);
      setRefreshing(false);
    };
    const blur = navigation.addListener('blur', () => { blurredRef.current = true; closeFilter(); cancel(); });
    const focus = navigation.addListener('focus', () => {
      if (blurredRef.current) { blurredRef.current = false; loadRef.current?.({ reset: true, background: true }); }
    });
    const app = AppState.addEventListener('change', state => {
      if (state !== 'active') cancel();
      else if (!blurredRef.current && navigation.isFocused?.()) loadRef.current?.({ reset: true, background: true });
    });
    return () => { blur(); focus(); app?.remove?.(); cancel(); };
  }, [navigation]);

  const submitTextSearch = (text = searchText) => {
    const next = withExternalTextSearch(filters, text);
    setSearchText(next.body_query);
    setTextSearchActive(Boolean(next.body_query));
    Keyboard.dismiss();
    if (next.body_query === filters.body_query) return;
    setDraft(next); setFilters(next); setCursor(null); setRows([]);
  };
  const applyFilters = () => {
    const next = isLocationModal
      ? { ...draft, ...externalLocationTextSelection(modal, draft[modal] || getCountryName(draft[`${modal}_country`], lang) || '', ALL_COUNTRIES) }
      : { ...draft };
    if (next.body_query) next.body_query = next.body_query.trim();
    if (next.body_query !== filters.body_query) setTextSearchActive(false);
    if (!isValidPublicationRange(next)) {
      Alert.alert(l.date, l.invalidDate);
      return;
    }
    externalFreightAPI.event('filter_apply');
    closeFilter(); setFilters(next); setCursor(null); setRows([]);
  };
  const resetFilters = () => {
    const fields = { origin: ['origin', 'origin_country'], destination: ['destination', 'destination_country'], body: textSearchActive ? ['body_type'] : ['body_type', 'body_query'], date: ['published_from', 'published_to'], price: ['sort'] }[modal] || [];
    const next = { ...filters };
    filterScrollRef.current?.scrollTo({ x: 0, animated: false });
    fields.forEach(field => { next[field] = emptyFilters[field]; });
    setDraft(next); setFilters(next); setCursor(null); setRows([]); closeFilter();
  };
  const resetAllFilters = () => {
    setTextSearchActive(false);
    filterScrollRef.current?.scrollTo({ x: 0, animated: false });
    setDraft({ ...emptyFilters }); setFilters({ ...emptyFilters }); setCursor(null); setRows([]); closeFilter();
  };
  const choosePresetDate = (days) => {
    const d = new Date(); d.setDate(d.getDate() - days);
    const value = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
    setDraft(current => ({ ...current, published_from: value, published_to: value }));
  };
  const copyContact = async (contact) => {
    try { await Clipboard.setStringAsync(String(contact)); externalFreightAPI.event('contact_copy'); toast(l.copied, 'success'); } catch { toast(l.retry, 'error'); }
  };
  const toggleBookmark = async (item) => {
    if (bookmarkRequestsRef.current.has(item.id)) return;
    const owner = ownerRef.current;
    const desired = !item.saved;
    const controller = new AbortController();
    bookmarkRequestsRef.current.set(item.id, controller);
    setSaving(current => ({ ...current, [item.id]: true }));
    try {
      const result = await externalFreightAPI.bookmark(item.id, desired, controller.signal, () => owner === ownerRef.current);
      if (controller.signal.aborted || owner !== ownerRef.current) return;
      if (!result.ok || result.saved !== desired) { toast(l.retry, 'error'); return; }
      setRows(current => savedOnly && !desired ? current.filter(row => row.id !== item.id) : current.map(row => row.id === item.id ? { ...row, saved: desired } : row));
    } catch (error) {
      if (error?.name !== 'AbortError' && owner === ownerRef.current) toast(l.retry, 'error');
    } finally {
      if (bookmarkRequestsRef.current.get(item.id) === controller) {
        bookmarkRequestsRef.current.delete(item.id);
        setSaving(current => ({ ...current, [item.id]: false }));
      }
    }
  };
  const locationLabel = key => filters[key]
    ? `${filters[key]}${filters[`${key}_country`] ? `, ${filters[`${key}_country`]}` : ''}`
    : filters[`${key}_country`] ? getCountryName(filters[`${key}_country`], lang) : '';
  const filterButton = (name, label, value) => (
    <TouchableOpacity key={name} style={[styles.filterButton, value || modal === name ? styles.filterActive : null]} onPress={() => { Keyboard.dismiss(); setDraft(filters); setModal(current => current === name ? null : name); }} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: Boolean(value) }} testID={`external-feed-filter-${name}`}>
      <Text style={[styles.filterText, value ? styles.filterTextActive : null]}>{label}{value ? ` · ${value}` : ''}</Text><Feather name="chevron-down" size={13} color={value ? '#168759' : theme.textMuted} />
    </TouchableOpacity>
  );

  const renderItem = ({ item }) => {
    if (item.kind === 'carrier_contact') {
      const share = buildCarrierContactShare(item, { origin: PUBLIC_WEB_ORIGIN, lang });
      return <CarrierContactCard item={item} shareLabel={t('share')}
        onShare={share ? () => setShareTarget({ ...share, owner: ownerKey }) : undefined} />;
    }
    const age = listingAge(item.source_published_at, lang, now);
    const origin = String(item.origin || '').trim();
    const destination = String(item.destination || '').trim();
    const route = origin && destination ? `${origin} → ${destination}`
      : origin ? `${l.from}: ${origin}` : destination ? `${l.to}: ${destination}` : l.direction;
    const amount = Number(item.amount);
    const hasPrice = item.price_state === 'negotiable'
      || (item.price_state === 'known' && Number.isFinite(amount) && amount > 0 && String(item.currency || '').trim());
    const price = item.price_state === 'negotiable' ? l.negotiable
      : hasPrice ? `${formatNumber(amount)} ${String(item.currency).trim()}` : '';
    const summary = [
      ...(item.body_types || []).map(x => bodyLabels[lang]?.[x] || x),
      item.weight != null ? `${formatNumber(item.weight)} ${l.weightUnit}` : '',
      item.volume != null ? `${formatNumber(item.volume)} ${l.volumeUnit}` : '',
    ].filter(Boolean).join(' · ');
    const share = buildExternalFreightShare(item, { origin: PUBLIC_WEB_ORIGIN, lang, summary, price });
    const cardActions = externalFreightCardActions(lang);
    const whatsappDraft = externalFreightWhatsAppDraft({ ...item, origin, destination }, lang);
    const whatsappContacts = [...new Set((item.contacts || []).filter(contact => externalWhatsAppURL(contact)))];
    const whatsappURL = whatsappContacts.length === 1 ? externalWhatsAppURL(whatsappContacts[0], whatsappDraft) : null;
    const whatsappAccessibilityLabel = whatsappContacts.length
      ? cardActions.whatsapp : `${cardActions.whatsapp}. ${cardActions.unavailable}`;
    const linkedPhones = [...new Set((item.contacts || []).filter(contact => externalPhoneURL(contact)))];
    const primaryPhone = linkedPhones[0] || null;
    const extraContacts = [...new Set([...(item.contacts || []), ...(item.source_contacts || [])])]
      .filter(contact => contact && contact !== primaryPhone);
    return <View ref={node => { if (node) cardRefs.current.set(String(item.id), node); else cardRefs.current.delete(String(item.id)); }} style={styles.card} testID={`external-feed-card-${item.id}`}>
      <View style={styles.cardHeading}>
        {item.status !== 'unavailable' && ((origin && isKnownCountryFlag(item.origin_country)) || (destination && isKnownCountryFlag(item.destination_country))) ?
          <View style={[styles.routeFlex, styles.flaggedRoute]}>
            {origin && !destination ? <Text style={styles.route}>{`${l.from}: `}</Text> : null}
            {origin && isKnownCountryFlag(item.origin_country) ? <CountryFlag code={item.origin_country} width={20} /> : null}
            {origin ? <Text style={styles.route}>{origin}</Text> : null}
            {origin && destination ? <Text style={styles.route}>{' → '}</Text> : null}
            {!origin && destination ? <Text style={styles.route}>{`${l.to}: `}</Text> : null}
            {destination && isKnownCountryFlag(item.destination_country) ? <CountryFlag code={item.destination_country} width={20} /> : null}
            {destination ? <Text style={styles.route}>{destination}</Text> : null}
          </View> : <Text style={[styles.route, styles.routeFlex]}>{item.status === 'unavailable' ? sl.unavailable : route}</Text>}
        <View style={styles.saveSlot}>
          <BookmarkButton saved={item.saved} disabled={Boolean(saving[item.id])} onPress={() => toggleBookmark(item)} accessibilityLabel={item.saved ? sl.unsave : sl.save} testID={`external-feed-bookmark-${item.id}`} />
          {saving[item.id] ? <ActivityIndicator size="small" color="#168759" /> : null}
        </View>
      </View>
      {['expired', 'closed'].includes(item.status) ? <Text style={styles.meta}>{sl[item.status]}</Text> : null}
      <View style={styles.compactMetaRow}>
        <Text style={styles.meta} testID={`external-feed-summary-${item.id}`}>{summary}</Text>
        <Text style={[styles.date, age.fresh && { color: '#168759' }]} testID={`external-feed-short-date-${item.id}`}>{age.text}</Text>
      </View>
      {item.loading_date || item.ready_text ? <Text style={styles.meta}>{listingEventLabel(item.kind, lang)}: {listingEventDate(item.loading_date || item.ready_text, lang)}</Text> : null}
      {item.status !== 'unavailable' && price ? <Text style={styles.price} testID={`external-feed-price-${item.id}`}>{price}</Text> : null}
      {primaryPhone ? <TouchableOpacity onPress={() => copyContact(primaryPhone)} style={styles.primaryContact} accessibilityRole="button"
        accessibilityLabel={`${primaryPhone}, ${cardActions.copyContact}`} testID={`external-feed-copy-${item.id}-0`}>
        <Text style={styles.contactText}>{primaryPhone}</Text><Feather name="copy" size={14} color="#168759" />
      </TouchableOpacity> : <Text style={styles.meta} testID={`external-feed-no-contact-${item.id}`}>{item.source_contacts?.length ? cardActions.sourceContactInOriginal : l.noContact}</Text>}
      {item.status !== 'unavailable' && (item.original_text || (item.ready_text && item.loading_date) || share) ? <ExternalFeedDescription
        key={`${ownerKey}:${item.id}`} text={item.original_text} styles={styles}
        moreLabel={cardActions.show} lessLabel={cardActions.less} itemId={item.id}
        onExpand={() => { followingRef.current = false; externalFreightAPI.event('card_expand'); }}
        actions={<>
          {share ? <TouchableOpacity style={[styles.textAction, styles.shareAction]} accessibilityRole="button" accessibilityLabel={t('share')}
            testID={`external-feed-share-${item.id}`} onPress={() => setShareTarget({ ...share, owner: ownerKey })}>
            <Feather name="share-2" size={14} color="#168759" /><Text style={[styles.link, styles.actionLabel]}>{t('share')}</Text>
          </TouchableOpacity> : null}
          <TouchableOpacity style={[styles.textAction, styles.whatsappAction]} accessibilityRole="button" accessibilityLabel={whatsappAccessibilityLabel}
            accessibilityHint={whatsappContacts.length ? undefined : cardActions.unavailable}
            accessibilityState={{ disabled: whatsappContacts.length === 0 }} disabled={!whatsappContacts.length}
            testID={`external-feed-whatsapp-${item.id}`} onPress={() => {
              if (!whatsappContacts.length) return;
              externalFreightAPI.event('whatsapp_contact_open');
              if (whatsappContacts.length > 1) {
                setWhatsappTarget({ contacts: whatsappContacts, draft: whatsappDraft, itemId: item.id });
              } else {
                Linking.openURL(whatsappURL).catch(() => toast(l.retry, 'error'));
              }
            }}>
            <FontAwesome5 name="whatsapp" size={18} color={whatsappContacts.length ? '#168759' : '#98A19B'} />
          </TouchableOpacity>
        </>}
      >
        {item.kind === 'cargo' && item.cargo_name ? <Text style={styles.strong}>{item.cargo_name}</Text> : null}
        {item.vehicle_count != null ? <Text style={styles.meta}>{vehicleCountLabel(item.vehicle_count, lang, isDriver)}</Text> : null}
        {item.loading_date || item.ready_text ? <Text style={styles.meta}>{item.loading_date || item.ready_text}</Text> : null}
        <Text style={styles.meta} testID={`external-feed-full-date-${item.id}`}>{l.published}: {formatDateTime(item.source_published_at, lang)}</Text>
        {extraContacts.length ? <View testID={`external-feed-additional-contacts-${item.id}`}>
          <Text style={styles.meta}>{cardActions.additionalContacts}</Text>
          {extraContacts.map((contact, index) => <View key={`${item.id}-extra-${index}`} style={styles.contactRow}>
            <TouchableOpacity onPress={() => copyContact(contact)} style={[styles.contact, styles.contactCopy]} accessibilityRole="button" testID={`external-feed-copy-additional-${item.id}-${index}`}><Text style={styles.contactText}>{contact}</Text><Feather name="copy" size={14} color="#168759" /></TouchableOpacity>
            {externalTelegramContactURL(contact) ? <TouchableOpacity style={styles.callButton} accessibilityRole="link" accessibilityLabel={l.telegramContact}
              testID={`external-feed-telegram-contact-${item.id}-${index}`} onPress={() => Linking.openURL(externalTelegramContactURL(contact)).catch(() => toast(t('share_open_failed'), 'error'))}>
              <Feather name="external-link" size={18} color="#168759" />
            </TouchableOpacity> : null}
          </View>)}
        </View> : null}
        {externalTelegramPost(item) ? <TouchableOpacity style={styles.sourceLink} accessibilityRole="link" accessibilityLabel={l.telegram}
          testID={`external-feed-source-${item.id}`} onPress={() => Linking.openURL(externalTelegramPost(item)).catch(() => toast(l.retry, 'error'))}><Text style={styles.sourceText}>{l.telegram}</Text></TouchableOpacity> : null}
      </ExternalFeedDescription> : null}
    </View>;
  };

  const priceModal = modal === 'price';
  const scrollToLatest = () => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    clearTimeout(latestScrollTimerRef.current);
    // Виртуализированные строки уточняют высоту после первого перехода.
    // Сохраняем намерение до завершения перерасчётов, а не до первого scroll.
    latestScrollTimerRef.current = setTimeout(() => { scrollToLatestRef.current = false; }, 200);
  };
  return <SafeAreaView ref={screenRef} onLayout={measureScreen} style={styles.safe} edges={isTab ? ['top', 'left', 'right'] : ['top', 'bottom']} testID="external-freight-feed-screen">
    <View style={styles.header}>
      {!isTab ? <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back} accessibilityRole="button" accessibilityLabel={l.cancel} testID="external-feed-back"><Feather name="arrow-left" size={23} color={theme.text} /></TouchableOpacity> : null}
      <Text style={styles.title} testID="external-feed-title">{savedOnly ? `${title} · ${sl.saved}` : title}</Text>
      <TouchableOpacity style={styles.savedHeader} onPress={() => setSavedOnly(current => !current)} accessibilityRole="button" accessibilityLabel={sl.saved} accessibilityState={{ selected: savedOnly }} aria-pressed={savedOnly} testID="external-feed-saved-only">
        {savedOnly ? <FontAwesome5 name="bookmark" size={18} color={bookmarkColors.driver} solid /> : <Feather name="bookmark" size={20} color={bookmarkColors.textMuted} />}
      </TouchableOpacity>
      {isTab ? <HeaderMenuButton navigation={navigation} role={role} color={theme.text} testID={isSearchTab ? "search-profile-btn" : "feed-menu-btn"} /> : null}
    </View>
    {isSearchTab ? <View style={styles.textSearch}>
      <Feather name="search" size={20} color={theme.textMuted} />
      <TextInput testID="external-feed-text-search" accessibilityLabel={(SEARCH_COPY[lang] || SEARCH_COPY.EN).placeholder}
        style={styles.searchInput} value={searchText} onChangeText={setSearchText} maxLength={80}
        placeholder={(SEARCH_COPY[lang] || SEARCH_COPY.EN).placeholder} placeholderTextColor={theme.textMuted}
        returnKeyType="search" autoCorrect={false} onSubmitEditing={() => submitTextSearch()} />
      {searchText ? <TouchableOpacity testID="external-feed-text-clear" accessibilityRole="button"
        accessibilityLabel={(SEARCH_COPY[lang] || SEARCH_COPY.EN).clear} style={styles.searchAction}
        onPress={() => submitTextSearch('')}><Feather name="x" size={20} color={theme.textMuted} /></TouchableOpacity> : null}
      <TouchableOpacity testID="external-feed-text-submit" accessibilityRole="button"
        accessibilityLabel={(SEARCH_COPY[lang] || SEARCH_COPY.EN).submit} style={styles.searchAction}
        onPress={() => submitTextSearch()}><Feather name="arrow-right" size={20} color="#168759" /></TouchableOpacity>
    </View> : null}
    <ScrollView ref={filterScrollRef} horizontal showsHorizontalScrollIndicator={false} style={styles.filters} contentContainerStyle={styles.filterContent} keyboardShouldPersistTaps="always" onLayout={event => setFilterBottom(event.nativeEvent.layout.y + event.nativeEvent.layout.height)}>
      {filterButton('origin', l.from, locationLabel('origin'))}{filterButton('destination', l.to, locationLabel('destination'))}{filterButton('body', l.body, filters.body_type ? bodyLabels[lang]?.[filters.body_type] || filters.body_type : textSearchActive ? '' : filters.body_query)}{filterButton('date', l.date, filters.published_from ? `${formatFilterDate(filters.published_from, lang)}${filters.published_to ? ` – ${formatFilterDate(filters.published_to, lang)}` : ''}` : '')}{filterButton('price', l.price, filters.sort === 'newest' ? '' : (filters.sort === 'price_asc' ? l.asc : l.desc))}
    </ScrollView>
    {feedCounts ? <Text testID={isDriver ? 'external-feed-cargo-count' : 'external-feed-count-breakdown'} style={styles.countBreakdown}>
      {isDriver ? `${(COUNT_COPY[lang] || COUNT_COPY.EN).total}: ${feedCounts.total}` : `${(COUNT_COPY[lang] || COUNT_COPY.EN).total}: ${feedCounts.total} · ${(COUNT_COPY[lang] || COUNT_COPY.EN).offers}: ${feedCounts.offers} · ${(COUNT_COPY[lang] || COUNT_COPY.EN).carriers}: ${feedCounts.carriers}`}
    </Text> : null}
    {isHome && !isSearchTab && ['driver', 'client'].includes(role) ?
      <PublicCatalogCount role={role} navigation={navigation} link /> : null}
    {countError ? <TouchableOpacity testID="external-feed-count-retry" style={styles.warning} onPress={() => load({ reset: true })}>
      <Text style={styles.warningText}>{l.countUnavailable || l.server} {l.retry}</Text>
    </TouchableOpacity> : null}
    {error && rows.length ? <TouchableOpacity testID="external-feed-page-retry" style={styles.warning} onPress={() => load({ reset: !errorPage })}><Text style={styles.warningText}>{errorMessage} {l.retry}</Text></TouchableOpacity> : null}
    {error && !rows.length ? <View style={styles.center}><Text style={styles.message}>{errorMessage}</Text><PrimaryButton label={l.retry} onPress={() => load({ reset: true })} style={styles.retryButton} /></View> : null}
    {!error || rows.length ? <FlatList key={`${ownerKey}:${savedOnly}:${JSON.stringify(filters)}`} ref={listRef} onViewableItemsChanged={viewabilityRef.current} maintainVisibleContentPosition={Platform.OS === 'web' ? undefined : { minIndexForVisible: 0 }}
      onScrollBeginDrag={() => { scrollToLatestRef.current = false; clearTimeout(latestScrollTimerRef.current); }} onScroll={event => {
        const offset = Math.max(0, event.nativeEvent.contentOffset.y);
        const { contentSize, layoutMeasurement } = event.nativeEvent;
        viewportRef.current.height = layoutMeasurement.height;
        viewportRef.current.contentHeight = contentSize.height;
        const atLatestEdge = offset < 48;
        // Прокрутка от начала отменяет ещё не завершённый автопереход.
        if (offset > viewportRef.current.offset + 1 && scrollToLatestRef.current) {
          scrollToLatestRef.current = false;
          clearTimeout(latestScrollTimerRef.current);
        }
        viewportRef.current.offset = offset;
        followingRef.current = atLatestEdge;
        if (timeline && atLatestEdge) setUnseenIds(current => current.length ? [] : current);
      }} scrollEventThrottle={16}
      onContentSizeChange={(_width, height) => {
        viewportRef.current.contentHeight = height;
        if (timeline && (scrollToLatestRef.current || (followingRef.current && followUpdateRef.current))) {
          followUpdateRef.current = false;
          scrollToLatest();
        }

      }} data={visibleRows} renderItem={renderItem} keyExtractor={item => String(item.id)} contentContainerStyle={rows.length ? styles.list : styles.listEmpty} onRefresh={() => { setRefreshing(true); load({ reset: true }); }} refreshing={refreshing} onEndReached={() => {
        if (error || !visibleRows.length) return;
        if (busyRef.current) { paginationPendingRef.current = true; return; }
        if (cursor) load();
      }} onEndReachedThreshold={0.45} ListEmptyComponent={busy ? <ActivityIndicator color={'#168759'} style={{ marginTop: 40 }} /> : <Text style={styles.message}>{hasExternalFeedFilters(filters) ? l.none : l.empty}</Text>} ListFooterComponent={busy && rows.length ? <ActivityIndicator color={'#168759'} style={{ marginVertical: 14 }} /> : null} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews /> : null}
    {timeline && unseenIds.length > 0 ? <TouchableOpacity style={styles.newListings} accessibilityRole="button" testID="external-feed-new-listings"
      onPress={() => {
        anchorRef.current = null;
        followingRef.current = true;
        scrollToLatestRef.current = true;
        setUnseenIds([]);
        scrollToLatest();
      }}>
      <Feather name="arrow-up" size={16} color={theme.text} /><Text style={styles.newListingsText}>{l.newListings} · {unseenIds.length}</Text>
    </TouchableOpacity> : null}
    {whatsappTarget ? <Modal visible transparent animationType="slide" onRequestClose={() => setWhatsappTarget(null)} testID="external-feed-whatsapp-number-picker">
      <Pressable style={styles.whatsappOverlay} onPress={() => setWhatsappTarget(null)}>
        <Pressable style={styles.whatsappSheet} onPress={event => event.stopPropagation()} accessibilityViewIsModal>
          <Text style={styles.whatsappTitle}>{externalFreightCardActions(lang).choosePhone}</Text>
          {whatsappTarget.contacts.map((contact, index) => <TouchableOpacity key={`${whatsappTarget.itemId}-${contact}-${index}`}
            style={styles.whatsappChoice} accessibilityRole="button" testID={`external-feed-whatsapp-choice-${index}`}
            onPress={() => {
              const url = externalWhatsAppURL(contact, whatsappTarget.draft);
              setWhatsappTarget(null);
              if (url) Linking.openURL(url).catch(() => toast(l.retry, 'error'));
            }}>
            <Text style={styles.contactText}>{contact}</Text>
          </TouchableOpacity>)}
          <TouchableOpacity style={styles.whatsappCancel} accessibilityRole="button" onPress={() => setWhatsappTarget(null)}>
            <Text style={styles.link}>{externalFreightCardActions(lang).cancel}</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal> : null}
    {shareTarget?.owner === ownerKey ? <ShareModal visible onClose={() => setShareTarget(null)}
      shareText={shareTarget.text} url={shareTarget.url} copyLinkText={shareTarget.copyLinkText} /> : null}
    {/* Текстовый поиск не монтирует общий справочник стран/городов. */}
    {modal ? <View style={[styles.modalOverlay, { top: filterLayout.overlayTop }]} testID="external-feed-filter-overlay">
      <Pressable style={styles.scrim} onPress={closeFilter} testID="external-feed-filter-scrim" accessible={false} />
      <KeyboardAvoidingView style={styles.keyboardAvoiding} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={filterLayout.keyboardVerticalOffset} pointerEvents="box-none" testID="external-feed-filter-keyboard-area">
      <Pressable style={styles.sheet} onPress={e => e.stopPropagation()} testID="external-feed-filter-sheet" accessibilityViewIsModal>
        <View {...sheetGesture.panHandlers} style={styles.handleArea} testID="external-feed-filter-handle"><View style={styles.sheetHandle} accessible={false} /></View>
        <View style={styles.sheetHeading}><Text style={[styles.sheetTitle, { flex: 1 }]}>{modal === 'origin' ? l.from : modal === 'destination' ? l.to : modal === 'body' ? l.body : modal === 'date' ? l.date : l.price}</Text><TouchableOpacity onPress={closeFilter} style={styles.callButton} accessibilityRole="button" accessibilityLabel={(withAdditionalLanguages({ RU: 'Закрыть фильтр', KK: 'Сүзгіні жабу', ZH: '关闭筛选', EN: 'Close filter' }))[lang] || 'Close filter'} testID="external-feed-filter-close"><Feather name="x" size={24} color={theme.text} /></TouchableOpacity></View>
        <View style={styles.actions}>
          <SecondaryButton label={l.reset} onPress={resetFilters} role={role} numberOfLines={null} style={styles.filterAction} />
          <SecondaryButton label={l.cancel} onPress={closeFilter} role={role} numberOfLines={null} testID="external-feed-cancel-filters" style={styles.filterAction} />
          <SecondaryButton label={l.apply} onPress={applyFilters} role={role} numberOfLines={null} testID="external-feed-apply-filters" style={styles.filterAction} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.sheetScroll} contentContainerStyle={styles.sheetContent}>
        {isLocationModal ? <TextInput key={modal} value={draft[modal] || (draft[`${modal}_country`] ? getCountryName(draft[`${modal}_country`], lang) : '')} onChangeText={text => setDraft(current => ({ ...current, [modal]: text, [`${modal}_country`]: '' }))} placeholder={modal === 'origin' ? l.from : l.to} placeholderTextColor={theme.textMuted} style={styles.input} maxLength={120} autoFocus autoCorrect={false} autoCapitalize="words" returnKeyType="search" onSubmitEditing={applyFilters} testID="external-feed-location-search" accessibilityLabel={modal === 'origin' ? l.from : l.to} /> : null}
        {modal === 'body' ? <View style={styles.bodyOptions}>
          <ScrollView style={{ maxHeight: 260 }} keyboardShouldPersistTaps="handled">{BODY_TYPES.map(body => <TouchableOpacity key={body} style={styles.option} onPress={() => setDraft(current => ({ ...current, body_type: current.body_type === body ? '' : body }))}><Text style={styles.optionText}>{bodyLabels[lang]?.[body] || body}</Text><Text style={styles.optionText}>{draft.body_type === body ? '✓' : ''}</Text></TouchableOpacity>)}</ScrollView>
          <TextInput value={draft.body_query || ''} onChangeText={text => setDraft(current => ({ ...current, body_query: text.slice(0, 80), body_type: '' }))} placeholder={l.customBody} placeholderTextColor={theme.textMuted} style={styles.input} maxLength={80} autoCorrect={false} autoCapitalize="sentences" returnKeyType="search" onSubmitEditing={applyFilters} testID="external-feed-body-custom-search" accessibilityLabel={l.customBody} />
        </View> : null}
        {modal === 'date' ? <View><View style={styles.quickRow}><TouchableOpacity onPress={() => choosePresetDate(0)}><Text style={styles.link}>{l.today}</Text></TouchableOpacity><TouchableOpacity onPress={() => choosePresetDate(1)}><Text style={styles.link}>{l.yesterday}</Text></TouchableOpacity></View><Text style={styles.hint}>{l.dateFrom}</Text><DatePicker value={draft.published_from} onChange={value => setDraft(current => ({ ...current, published_from: value }))} allowPast /><Text style={styles.hint}>{l.dateTo}</Text><DatePicker value={draft.published_to} onChange={value => setDraft(current => ({ ...current, published_to: value }))} allowPast /></View> : null}
        {priceModal ? <View testID="external-feed-price-options">{[['newest', l.newest], ['price_asc', l.asc], ['price_desc', l.desc]].map(([value, label]) => <TouchableOpacity key={value} style={styles.option} onPress={() => setDraft(current => ({ ...current, sort: value }))}><Text style={styles.optionText}>{label}</Text><Text style={styles.optionText}>{draft.sort === value ? '✓' : ''}</Text></TouchableOpacity>)}</View> : null}
        {modal === 'date' ? <Text style={styles.hint}>{l.published}</Text> : null}
        <TouchableOpacity onPress={resetAllFilters} style={styles.textAction} testID="external-feed-reset-all" accessibilityRole="button"><Text style={styles.link}>{(withAdditionalLanguages({ RU: 'Сбросить все фильтры', KK: 'Барлық сүзгілерді тазарту', ZH: '重置所有筛选', EN: 'Reset all filters' }))[lang] || 'Reset all filters'}</Text></TouchableOpacity>
        </ScrollView>
      </Pressable>
      </KeyboardAvoidingView>
    </View> : null}
  </SafeAreaView>;
}

function vehicleCountLabel(value, lang, needed) {
  if (lang === 'RU') {
    const n = Math.abs(Number(value)), last = n % 10, teen = n % 100;
    const noun = last === 1 && teen !== 11 ? 'машина' : last >= 2 && last <= 4 && (teen < 12 || teen > 14) ? 'машины' : 'машин';
    return `${value} ${noun}`;
  }
  return `${value} ${needed ? (withAdditionalLanguages({ KK: 'көлік қажет', ZH: '需要车辆', EN: 'trucks needed' })[lang] || 'trucks needed') : (withAdditionalLanguages({ KK: 'бос көлік', ZH: '有空车', EN: 'trucks available' })[lang] || 'trucks available')}`;
}

async function countWithTimeout(parentSignal, isCurrent, timeoutMs = 8000) {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  if (parentSignal?.aborted) return null;
  parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  let timeout;
  try {
    return await Promise.race([
      externalFreightAPI.count(controller.signal, isCurrent).catch(() => null),
      new Promise(resolve => { timeout = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

async function listWithTimeout(filters, parentSignal, timeoutMs = 20000) {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  if (parentSignal?.aborted) controller.abort();
  else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  let timer;
  try {
    return await Promise.race([
      externalFreightAPI.list(filters, controller.signal),
      new Promise(resolve => { timer = setTimeout(() => {
        controller.abort();
        resolve({ ok: false, error: 'request_timeout' });
      }, timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

function formatNumber(value) { return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(Number(value)); }
const FEED_LOCALES = withAdditionalLanguages({ RU: 'ru-RU', KK: 'kk-KZ', ZH: 'zh-CN', EN: 'en-GB' });
function parseFeedDate(value) {
  if (!value) return null;
  const dmy = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  const date = dmy ? new Date(Date.UTC(+dmy[3], +dmy[2] - 1, +dmy[1])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function formatDateTime(value, lang) {
  const date = parseFeedDate(value);
  return date ? new Intl.DateTimeFormat(FEED_LOCALES[lang] || 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(date) : '';
}
function formatFilterDate(value, lang) {
  const date = parseFeedDate(value);
  return date ? new Intl.DateTimeFormat(FEED_LOCALES[lang] || 'en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : '';
}

function makeStyles(theme, sp) {
  return StyleSheet.create({
    countBreakdown: { color: theme.textMuted, fontSize: sp(12), lineHeight: sp(18), paddingHorizontal: 16, paddingVertical: 5 },
    textSearch: { marginHorizontal: 12, marginTop: 6, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, borderWidth: 1, borderColor: theme.border, borderRadius: 14, backgroundColor: theme.surface },
    searchInput: { flex: 1, minWidth: 0, minHeight: 44, color: theme.text, fontSize: sp(14) },
    searchAction: { width: 36, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    safe: { flex: 1, backgroundColor: theme.bg },
    header: { flexShrink: 0, minHeight: 52, paddingHorizontal: 12, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border },
    back: { width: 36, minHeight: 44, alignItems: 'flex-start', justifyContent: 'center', flexShrink: 0 },
    title: { flex: 1, minWidth: 0, color: theme.text, fontSize: sp(18), lineHeight: sp(23), fontWeight: '700' },
    savedHeader: { width: 44, minHeight: 44, borderWidth: 1, borderColor: theme.border, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    filters: { flexGrow: 0, flexShrink: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border },
    filterContent: { paddingHorizontal: 12, paddingVertical: 7, alignItems: 'center', gap: 7 },
    filterButton: { minHeight: 40, maxWidth: 240, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 4 },
    filterActive: { borderColor: '#168759', backgroundColor: theme.surface },
    filterText: { color: theme.text, fontSize: sp(13), flexShrink: 1, minWidth: 0, flexWrap: 'wrap' },
    filterTextActive: { color: '#168759', fontWeight: '600' },
    list: { paddingHorizontal: 12, paddingTop: 7, paddingBottom: 22 }, listEmpty: { flexGrow: 1, justifyContent: 'center', padding: 20 },
    // Геометрия существующей MarketplaceCard; высота растёт вместе с содержимым и системным шрифтом.
    card: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7, marginBottom: 7, gap: 3, minWidth: 0 },
    cardHeading: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minWidth: 0 }, routeFlex: { flex: 1, minWidth: 0 }, flaggedRoute: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 3 }, saveSlot: { alignItems: 'center', gap: 4, flexShrink: 0 },
    route: { fontSize: sp(15), lineHeight: sp(19), fontWeight: '700', color: theme.text },
    strong: { color: theme.text, fontSize: sp(13), lineHeight: sp(18), fontWeight: '600', minWidth: 0, flexShrink: 1 },
    meta: { color: theme.textMuted, fontSize: sp(12), lineHeight: sp(17), minWidth: 0, flexShrink: 1 },
    compactMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 },
    price: { color: '#168759', fontSize: sp(16), lineHeight: sp(21), fontWeight: '700', minWidth: 0, maxWidth: '100%', alignSelf: 'flex-start', flexShrink: 1 },
    contactRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    contactCopy: { flex: 1, minWidth: 0 },
    callButton: { minHeight: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
    contact: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 },
    primaryContact: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0, paddingVertical: 5 },
    contactText: { color: theme.text, fontSize: sp(13), lineHeight: sp(18), flex: 1, minWidth: 0, flexShrink: 1 },
    // Ссылка находится в колонке: не наследуем flex контактной строки и защищаем высоту при перерасчёте.
    sourceLink: { minHeight: sp(18), flexShrink: 0 },
    sourceText: { color: theme.text, fontSize: sp(13), lineHeight: sp(18), minWidth: 0, flexShrink: 0 },
    date: { color: theme.textMuted, fontSize: sp(11), lineHeight: sp(16), minWidth: 0, flexShrink: 0, textAlign: 'right' },
    details: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: theme.border, marginTop: 3, paddingTop: 6, minWidth: 0 },
    descriptionBox: { minWidth: 0 },
    original: { color: theme.text, fontSize: sp(13), lineHeight: sp(18), minWidth: 0, flexShrink: 1 },
    actionLabel: { fontSize: sp(12), lineHeight: sp(17), flexShrink: 0 },
    cardActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', justifyContent: 'flex-end', gap: 6, minWidth: 0 },
    textAction: { minHeight: 44, minWidth: 0, paddingVertical: 7, paddingHorizontal: 5, flexDirection: 'row', alignItems: 'center', gap: 5, justifyContent: 'center', borderWidth: 1, borderColor: '#168759', borderRadius: 14 },
    expandAction: { flexGrow: 1, flexShrink: 0, flexBasis: 'auto' },
    shareAction: { flexGrow: 1, flexShrink: 0, flexBasis: 'auto' },
    whatsappAction: { width: 44, minWidth: 44, minHeight: 44, flexShrink: 0, paddingHorizontal: 0, alignItems: 'center' },
    link: { color: '#168759', fontSize: sp(13), lineHeight: sp(18), fontWeight: '600', flexShrink: 1, minWidth: 0 },
    newListings: { position: 'absolute', bottom: 24, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 22, borderWidth: 1, borderColor: '#168759', backgroundColor: theme.surface },
    newListingsText: { color: theme.text, fontSize: sp(13), fontWeight: '600' },
    warning: { paddingHorizontal: 14, paddingVertical: 8, backgroundColor: theme.surface }, warningText: { color: theme.textMuted, fontSize: sp(12) },
    center: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 14 }, message: { color: theme.textMuted, textAlign: 'center', fontSize: sp(14), lineHeight: sp(20) },
    retryButton: { alignSelf: 'stretch' },
    whatsappOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,.48)' },
    whatsappSheet: { backgroundColor: theme.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, gap: 8 },
    whatsappTitle: { color: theme.text, fontSize: sp(17), lineHeight: sp(23), fontWeight: '700', marginBottom: 4 },
    whatsappChoice: { minHeight: 48, justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.border },
    whatsappCancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    modalOverlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 10 }, keyboardAvoiding: { flex: 1, justifyContent: 'flex-end' }, scrim: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(0,0,0,.62)' },
    sheet: { maxHeight: '90%', backgroundColor: theme.surface, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 1, borderColor: theme.textMuted, shadowColor: '#000000', shadowOffset: { width: 0, height: -6 }, shadowOpacity: 0.24, shadowRadius: 16, elevation: 20, padding: 14, paddingBottom: 14, gap: 8, minWidth: 0 },
    sheetHandle: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', backgroundColor: theme.textMuted, marginBottom: 4 },
    handleArea: { minHeight: 20, justifyContent: 'center' }, sheetHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    sheetScroll: { flexShrink: 1 }, sheetContent: { gap: 10, paddingBottom: 4 }, sheetTitle: { color: theme.text, fontSize: sp(18), lineHeight: sp(23), fontWeight: '700' }, bodyOptions: { gap: 8 },
    hint: { color: theme.textMuted, fontSize: sp(13), marginVertical: 5 }, option: { minHeight: 45, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
    optionText: { color: theme.text, fontSize: sp(14), flexShrink: 1, minWidth: 0 },
    input: { minHeight: 46, borderWidth: 2, borderColor: '#168759', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: theme.text, fontSize: sp(14), backgroundColor: theme.bg, minWidth: 0 },
    quickRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginVertical: 5 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: 6, flexShrink: 0 },
    filterAction: { flexGrow: 1, flexShrink: 1, flexBasis: 110, alignSelf: 'stretch', width: 'auto', minWidth: 110, maxWidth: '100%', height: 'auto', minHeight: 48, paddingHorizontal: 0, paddingVertical: 8 },
  });
}

