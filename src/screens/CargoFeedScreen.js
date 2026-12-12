import { withAdditionalLanguageTree, localizeUiText } from '../utils/additionalLocales.js';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as Network from 'expo-network';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { useI18n } from '../utils/useI18n';
import { listingDisplayAge, listingPublicationStamp, listingEventLabel, listingEventDate } from '../utils/listingAge';
import { useListingClock } from '../utils/useListingClock';
import { formatTruckType } from '../utils/i18n';
import { useAuth, LEVELS } from '../utils/AuthContext';
import { marketAPI } from '../utils/marketAPI';
import { marketFeedCacheKey, readMarketFeedCache, writeMarketFeedCache } from '../utils/marketFeedCache';
import { sanitizeForDisplay } from '../utils/normalizers';
import { localizeCargoName, localizePlace } from '../utils/places';
import { flagCode } from '../utils/countryFlags';
import { useToast } from '../components/Toast';
import { useVerificationGate } from '../components/VerificationGate';
import { SkeletonCard } from '../components/Skeleton';
import BottomSheet from '../components/ui/v1/BottomSheet';
import DatePicker from '../components/DatePicker';
import LocationPickerModal from '../components/LocationPickerModal';
import { TRUCK_KEYS } from '../utils/truckConstants';
import { useSafeRefresh } from '../hooks/useSafeRefresh';
import HeaderMenuButton from '../components/ui/v1/HeaderMenuButton';
import RootHeader from '../components/ui/v1/RootHeader';
import ExternalFreightEntry from '../components/externalFreight/ExternalFreightEntry';
import MarketplaceCard from '../components/ui/v1/MarketplaceCard';
import CompactFilterChip from '../components/ui/v1/CompactFilterChip';
import DriverRouteBackdrop from '../components/ui/v1/DriverRouteBackdrop';
import { useDriverCeramicColors } from '../theme/designV1';

// StyleSheet defaults are immediately overridden with the resolved Ceramic
// palette at render time. Keeping literal fallbacks here avoids undefined
// values during module evaluation without making the live UI light-only.
const ACCENT = '#738396';
const ACCENT_SOFT = '#DDE4EA';
const PAGE_BG = '#EEF2F5';
const SURFACE = '#FFFFFF';
const TEXT = '#17221D';
const TEXT_SECONDARY = '#606B66';
const TEXT_MUTED = '#718078';
const BORDER = '#E5EAE7';
// Bound the mounted card window on low-memory devices. `items` and the server
// cursor remain complete; this only controls the nearby rows kept in the view.
const CARGO_FEED_WINDOW_SIZE = 7;

const cargoPalette = (ceramic) => ({
  pageBg: ceramic.bg,
  surface: ceramic.surface,
  surfaceAlt: ceramic.surface,
  text: ceramic.text,
  textSecondary: ceramic.textMuted,
  textMuted: ceramic.textMuted,
  border: ceramic.border,
  shadow: ceramic.shadow,
  accent: ceramic.active,
  accentSoft: ceramic.activeSoft,
  filterActive: ceramic.activeSoft,
  favoriteBg: ceramic.surface,
  priceText: ceramic.text,
});

const COPY = {
  RU: {
    loading: 'Погрузка', negotiated: 'По договорённости', loadError: 'Не удалось загрузить грузы',
    listingCount: 'Предложений',
    empty: 'Подходящих грузов пока нет', retry: 'Повторить', favorites: 'Избранное', networkError: 'Нет интернета. Проверьте подключение.', serverError: 'Сервис грузов временно недоступен.', minPrice: 'Цена от', maxPrice: 'Цена до', priceScope: 'Сортировка и диапазон только в выбранной валюте', scrollToTop: 'Наверх', priceRangeError: 'Проверьте цены и даты: начало диапазона должно быть не позже конца',
  },
  EN: {
    loading: 'Loading', negotiated: 'By agreement', loadError: 'Could not load cargoes',
    listingCount: 'Offers',
    empty: 'No matching cargoes yet', retry: 'Retry', favorites: 'Favorites', networkError: 'No internet connection. Check your network.', serverError: 'The cargo service is temporarily unavailable.', minPrice: 'Price from', maxPrice: 'Price to', priceScope: 'Sort and range use the selected currency only', scrollToTop: 'Back to top', priceRangeError: 'Check prices and dates: the range start must not be after its end',
  },
  ZH: {
    loading: '装货', negotiated: '面议', loadError: '无法加载货物',
    listingCount: '货源',
    empty: '暂时没有合适的货物', retry: '重试', favorites: '收藏', networkError: '没有网络连接，请检查网络。', serverError: '货源服务暂时不可用。', minPrice: '最低价', maxPrice: '最高价', priceScope: '排序和价格范围仅使用所选货币', scrollToTop: '回到顶部', priceRangeError: '请检查价格和日期：范围起始值不能晚于结束值',
  },
  KK: {
    loading: 'Тиеу', negotiated: 'Келісім бойынша', loadError: 'Жүктерді жүктеу мүмкін болмады',
    listingCount: 'Ұсыныс',
    empty: 'Сәйкес жүк әзірге жоқ', retry: 'Қайталау', favorites: 'Таңдаулы', networkError: 'Интернет жоқ. Желіні тексеріңіз.', serverError: 'Жүк қызметі уақытша қолжетімсіз.', minPrice: 'Бағасы төмен', maxPrice: 'Бағасы жоғары', priceScope: 'Сұрыптау мен аралық таңдалған валютада ғана', scrollToTop: 'Жоғарыға', priceRangeError: 'Баға мен күндерді тексеріңіз: аралықтың басы соңынан кеш болмауы керек',
  },
};
Object.assign(COPY, withAdditionalLanguageTree(COPY));

const FLAG_PAIR_RE = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;

const normalizeCountryCode = (value) => {
  const code = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : '';
};

const extractEmbeddedFlag = (value) => {
  const m = String(value || '').match(FLAG_PAIR_RE);
  return m?.[0] || '';
};

const cleanRoutePlace = (value, countryCode) => {
  let text = sanitizeForDisplay(value || '')
    .replace(FLAG_PAIR_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*$/, '')
    .trim();
  if (countryCode) {
    text = text
      .replace(new RegExp(`[,\\s]+${countryCode}$`, 'i'), '')
      .replace(/\s*,\s*$/, '')
      .trim();
  }
  return text;
};

const toIso = (value) => {
  const s = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

const formatMoney = (amount, currency, copy) => {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return copy.negotiated;
  const rounded = Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  const [whole, fraction] = rounded.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${fraction ? `${grouped}.${fraction}` : grouped} ${String(currency || 'USD').toUpperCase()}`;
};

const normalizeCargo = (c, myUserId) => {
  const rawFrom = sanitizeForDisplay(c.from_city || c.from_point_name || '');
  const rawTo = sanitizeForDisplay(c.to_city || c.to_point_name || '');
  const fromCountry = normalizeCountryCode(c.from_country);
  const toCountry = normalizeCountryCode(c.to_country);
  return {
    id: c.id,
    ownerId: c.owner_id,
    from: cleanRoutePlace(rawFrom, fromCountry),
    to: cleanRoutePlace(rawTo, toCountry),
    fromCountry,
    toCountry,
    fromEmbeddedFlag: extractEmbeddedFlag(rawFrom),
    toEmbeddedFlag: extractEmbeddedFlag(rawTo),
    cargo: sanitizeForDisplay(c.cargo_desc || ''),
    type: c.cargo_type || 'tent',
    tons: Number(c.weight_tons) || 0,
    m3: Number(c.volume_m3) || 0,
    price: Number(c.price) || 0,
    currency: c.currency || 'USD',
    pickup: c.pickup_date || '',
    photos: Array.isArray(c.photos) ? c.photos : [],
    createdAt: c.created_at || '',
    originalPublishedAt: c.original_published_at || null,
    isMine: !!myUserId && c.owner_id === myUserId,
    _server: true,
  };
};

// CargoCard — canonical MarketplaceCard (Design v1 Commit 3). Emoji flags
// are replaced by the shared Flag component; the screen maps data to
// display strings only.
function CargoCard({ item, lang, t, copy, saved, onToggleSaved, onPress, now }) {
  const age = listingDisplayAge(item.originalPublishedAt, item.createdAt, lang, now);
  const publication = listingPublicationStamp(item.originalPublishedAt, item.createdAt, lang);
  const from = localizePlace(item.from, lang) || '—';
  const to = localizePlace(item.to, lang) || '—';
  const cargo = localizeCargoName(item.cargo, lang) || '—';
  const fromFlag = item.fromCountry || flagCode(item.fromEmbeddedFlag) || null;
  const toFlag = item.toCountry || flagCode(item.toEmbeddedFlag) || null;
  const units = {
    volume: lang === 'ZH' ? localizeUiText('立方米', lang) : localizeUiText('м³', lang),
    tons: lang === 'ZH' ? localizeUiText('吨', lang) : lang === 'EN' ? localizeUiText('t', lang) : localizeUiText('т', lang),
  };
  const specs = [
    formatTruckType(item.type),
    item.m3 > 0 ? `${item.m3} ${units.volume}` : null,
    item.tons > 0 ? `${item.tons} ${units.tons}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <MarketplaceCard
      testID={`cargo-card-${item.id}`}
      onPress={onPress}
      style={styles.cardSpacing}
      route={{
        from,
        to,
        fromFlag,
        toFlag,
        testID: `cargo-card-route-${item.id}`,
        numberOfLines: 1,
      }}
      price={formatMoney(item.price, item.currency, copy)}
      priceTestID={`cargo-card-price-${item.id}`}
      meta={[specs || formatTruckType(item.type)]}
      description={cargo}
      variant="driver"
      bookmark={{
        saved,
        onToggle: onToggleSaved,
        testID: `cargo-card-bookmark-${item.id}`,
        accessibilityLabel: saved ? t('in_favorites') : t('add_to_favorites'),
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        {item.pickup ? <Text style={{ fontSize: 11, color: TEXT_MUTED }}>{listingEventLabel('cargo', lang)}: {listingEventDate(item.pickup, lang)}</Text> : null}
        <Text style={{ fontSize: 11, color: age.fresh ? '#168759' : TEXT_MUTED }} testID={`cargo-card-age-${item.id}`}>{publication || age.text}</Text>
      </View>
    </MarketplaceCard>
  );
}

export default function CargoFeedScreen({ navigation, route }) {
  const { t, lang } = useI18n();
  const now = useListingClock();
  const ceramic = useDriverCeramicColors();
  const palette = useMemo(() => cargoPalette(ceramic), [ceramic]);
  const { session } = useAuth();
  const { toast } = useToast();
  const { requireLevel, Gate } = useVerificationGate();
  const myUserId = session?.user?.id;
  const role = 'driver';
  const showBack = route?.params?.guestCargoEntry === true;
  const copy = COPY[lang] || COPY.RU;

  const [items, setItems] = useState([]);
  const [totalCount, setTotalCount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [feedErrorType, setFeedErrorType] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRef = React.useRef({ busy: false, nextOffset: null, failed: false });
  const loadSeqRef = React.useRef(0);
  const requestControllerRef = React.useRef(null);
  const activeRequestKeyRef = React.useRef(null);
  useEffect(() => () => { loadSeqRef.current++; requestControllerRef.current?.abort?.(); }, []);
  const [errorAppend, setErrorAppend] = useState(false);
  const [dirFrom, setDirFrom] = useState('');
  const [dirTo, setDirTo] = useState('');
  const [dirFromCountry, setDirFromCountry] = useState('');
  const [dirToCountry, setDirToCountry] = useState('');
  const [showDirFromPicker, setShowDirFromPicker] = useState(false);
  const [showDirToPicker, setShowDirToPicker] = useState(false);
  const [activeFilter, setActiveFilter] = useState(null);
  const [filterType, setFilterType] = useState(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [priceCurrency, setPriceCurrency] = useState('USD');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [filterDraft, setFilterDraft] = useState(null);
  const [savedIds, setSavedIds] = useState(() => new Set());
  const [savedOnly, setSavedOnly] = useState(false);
  const savedBusyRef = React.useRef(new Set());
  const listRef = React.useRef(null);
  const scrollOffsetRef = React.useRef(0);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const feedCacheKey = useMemo(() => marketFeedCacheKey('driver', myUserId, {
    fromCity: dirFrom.trim(), toCity: dirTo.trim(), fromCountry: dirFromCountry, toCountry: dirToCountry,
    cargoType: filterType || '', dateFrom: toIso(dateFrom), dateTo: toIso(dateTo),
    minPrice: minPrice.trim(), maxPrice: maxPrice.trim(), priceCurrency, sortBy, savedOnly,
  }), [myUserId, dirFrom, dirTo, dirFromCountry, dirToCountry, filterType, dateFrom, dateTo, minPrice, maxPrice, priceCurrency, sortBy, savedOnly]);

  const loadSaved = useCallback(async () => {
    if (!myUserId) {
      setSavedIds(new Set());
      return;
    }
    const result = await marketAPI.favList('cargo').catch(() => null);
    if (Array.isArray(result?.favorites)) {
      setSavedIds(new Set(result.favorites.map((favorite) => String(favorite.item_id))));
    }
  }, [myUserId]);

  const load = useCallback(async ({ append = false, retry = false, preservePosition = false } = {}) => {
    const previous = pageRef.current;
    const requestKey = `${feedCacheKey}:${append ? previous.nextOffset : 'first'}`;
    if (preservePosition && (previous.preserving || (previous.busy && previous.nextOffset == null))) return;
    if (!append && previous.busy && activeRequestKeyRef.current === requestKey) return;
    if (append && (previous.busy || (previous.failed && !retry) || previous.nextOffset == null)) return;
    const requestId = ++loadSeqRef.current;
    activeRequestKeyRef.current = requestKey;
    if (!append) {
      requestControllerRef.current?.abort?.();
      requestControllerRef.current = new AbortController();
    }
    const signal = requestControllerRef.current?.signal;
    let offset = append ? (previous.loadedOffset ?? 0) + 30 : 0;
    let cursor = append ? (typeof previous.nextOffset === 'string' ? previous.nextOffset : null) : 'start';
    if (append && typeof previous.nextOffset === 'number') offset = previous.nextOffset;
    pageRef.current = { ...previous, busy: true, nextOffset: append || preservePosition ? previous.nextOffset : null, failed: false, preserving: preservePosition };
    if (append) setLoadingMore(true);
    else if (!preservePosition) {
      setTotalCount(null);
      scrollOffsetRef.current = 0;
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
    setError(false);
    setErrorAppend(false);
    try {
      if (!append && !preservePosition) {
        const cached = await readMarketFeedCache(feedCacheKey, { sort: sortBy });
        if (requestId !== loadSeqRef.current || signal?.aborted) return;
        if (cached) {
          setItems(cached.items);
          pageRef.current = { ...pageRef.current, nextOffset: cached.nextOffset, loadedOffset: cached.loadedOffset || 0 };
          setLoading(false);
        }
      }
      let refreshed = [];
      let next = null;
      // При возврате обновляем весь загруженный префикс атомарно.
      while (true) {
        const result = await marketAPI.listCargos({
          fromCity: dirFrom.trim() || '',
          toCity: dirTo.trim() || '',
          fromCountry: dirFromCountry,
          toCountry: dirToCountry,
          cargoType: filterType || '',
          dateFrom: toIso(dateFrom),
          dateTo: toIso(dateTo),
          minPrice: minPrice.trim() ? Number(minPrice) : null,
          maxPrice: maxPrice.trim() ? Number(maxPrice) : null,
          currency: (sortBy !== 'newest' || minPrice.trim() || maxPrice.trim()) ? priceCurrency : '',
          sortBy,
          savedOnly,
          limit: 30,
          offset,
          cursor,
          signal,
        });
        // Финальный аудит (§34 ERROR UX, 2026-09-14): marketAPI.listCargos НЕ
        // бросает при сетевой ошибке / 5xx — он возвращает
        // `{ cargos: [], serverError: true }` (src/utils/marketAPI.js), чтобы
        // экран мог отличить «грузов нет» от «сервер недоступен». Этот флаг тут
        // не проверялся: catch не срабатывал, `error` оставался false, и при
        // HTTP 500 / 502 / offline / timeout водитель на своей ГЛАВНОЙ вкладке
        // видел «Подходящих грузов пока нет» — ложное «грузов нет» вместо
        // ошибки и без кнопки «Повторить». Ветка error в ListEmptyComponent
        // (alert-circle + copy.loadError + retry, testID cargo-retry) была
        // полностью мёртвой. Подтверждено рантаймом (Playwright: route abort и
        // fulfill 500). FeedScreen.js делает ровно эту проверку — приводим
        // ленту грузов к той же симметрии.
        if (requestId !== loadSeqRef.current) return;
        if (offset === 0 && cursor == null) {
          const count = result?.matching_total ??
            (result?.data_source_id === 'production-public-market-v1' || result?.has_more === false ? result?.total : null);
          setTotalCount(Number.isSafeInteger(count) && count >= 0 ? count : null);
        }
        if (result?.unsupportedSearchContract) throw new Error('search_contract_unavailable');
        if (result?.serverError) {
          const failure = new Error('cargo_feed_failed');
          failure.feedErrorType = result.errorType || 'server';
          throw failure;
        }
        const mapped = (result?.cargos || [])
          .filter((cargo) => !myUserId || cargo.owner_id !== myUserId)
          .map((cargo) => normalizeCargo(cargo, myUserId))
          .filter((cargo) => cargo.from && cargo.to);
        if (typeof result?.has_more !== 'boolean') throw new Error('invalid_page');
        next = result.has_more ? (result.cursor_contract === 1 && cursor !== null ? result.next_cursor : result.next_offset) : null;
        if (result.has_more && !(typeof next === 'string' && next && next !== cursor)
          && !(Number.isInteger(next) && next > offset)) throw new Error('invalid_page');
        refreshed = [...new Map([...refreshed, ...mapped].map(item => [item.id, item])).values()];
        if (!preservePosition || next == null || offset >= (previous.loadedOffset ?? 0)) break;
        if (typeof next === 'string') { cursor = next; offset += 30; }
        else { cursor = null; offset = next; }
      }
      setItems(current => append
        ? [...new Map([...current, ...refreshed].map(item => [item.id, item])).values()]
        : refreshed);
      setFeedErrorType(null);
      if (!append && !preservePosition) await writeMarketFeedCache(feedCacheKey, {
        items: refreshed, nextOffset: next, loadedOffset: offset, savedAt: Date.now(),
      });
      pageRef.current = { busy: false, nextOffset: next, failed: false, loadedOffset: offset };
    } catch (e) {
      if (requestId !== loadSeqRef.current) return;
      console.warn('[CargoFeed] load failed:', e);
      pageRef.current = { ...(preservePosition ? previous : pageRef.current), busy: false, preserving: false, failed: true };
      setErrorAppend(append);
      setFeedErrorType(e?.feedErrorType || 'server');
      setError(true);
    } finally {
      if (requestId === loadSeqRef.current) {
        activeRequestKeyRef.current = null;
        pageRef.current.busy = false;
        setLoadingMore(false);
        setLoading(false);
      }
    }
  }, [dirFrom, dirTo, dirFromCountry, dirToCountry, filterType, myUserId, dateFrom, dateTo, minPrice, maxPrice, priceCurrency, sortBy, savedOnly, feedCacheKey]);

  const loadNextPage = useCallback(() => {
    const page = pageRef.current;
    if (!page.busy && !page.failed && page.nextOffset != null) load({ append: true });
  }, [load]);
  useEffect(() => {
    if (!error) return undefined;
    const subscription = Network.addNetworkStateListener((state) => {
      if (state.isConnected && state.isInternetReachable !== false) {
        if (errorAppend) load({ append: true, retry: true });
        else load();
      }
    });
    return () => subscription?.remove?.();
  }, [error, errorAppend, load]);

  useEffect(() => { setFeedErrorType(null); load(); }, [load]);
  // Повторный выбор вкладки начинает новый поиск с первой страницы.
  useEffect(() => navigation.addListener('tabPress', () => { load(); }), [navigation, load]);
  useEffect(() => {
    const removeFocus = navigation.addListener('focus', () => { load({ preservePosition: true }); });
    const invalidate = () => {
      loadSeqRef.current += 1;
      requestControllerRef.current?.abort?.();
      activeRequestKeyRef.current = null;
      pageRef.current = { ...pageRef.current, busy: false, preserving: false };
    };
    const removeBlur = navigation.addListener('blur', invalidate);
    let state = AppState.currentState;
    const app = AppState.addEventListener('change', nextState => {
      const resumed = state !== 'active' && nextState === 'active';
      state = nextState;
      if (nextState !== 'active') invalidate();
      if (resumed && navigation.isFocused()) load({ preservePosition: true });
    });
    return () => { removeFocus(); removeBlur(); app.remove(); invalidate(); };
  }, [navigation, load]);
  useEffect(() => { loadSaved(); }, [loadSaved]);
  useFocusEffect(useCallback(() => {
    // Возврат сохраняет страницы и позицию; focus отдельно обновляет их данные.
    loadSaved();
    const frame = requestAnimationFrame(() => {
      if (scrollOffsetRef.current > 0) listRef.current?.scrollToOffset({ offset: scrollOffsetRef.current, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [loadSaved]));

  // Search and ordering are server-side so later pages participate too.
  const visibleItems = items;

  const openCargo = async (item) => {
    const ok = await requireLevel(LEVELS.PHONE, 'open_detail', 'driver');
    if (!ok) return;
    const safePhotos = item.photos.filter((photo) => typeof photo === 'string' && photo.length < 500);
    navigation.navigate('CargoDetail', {
      cargo: { ...item, photos: safePhotos, photo: null },
      cargoId: item.id,
      role,
    });
  };

  const toggleSaved = async (item) => {
    const ok = await requireLevel(LEVELS.PHONE, 'favorite_cargo', 'driver');
    if (!ok) return;
    const id = String(item.id);
    if (savedBusyRef.current.has(id)) return;
    savedBusyRef.current.add(id);
    const had = savedIds.has(id);
    setSavedIds((prev) => {
      const next = new Set(prev);
      if (had) next.delete(id); else next.add(id);
      return next;
    });
    try {
      const result = had
        ? await marketAPI.favRemove('cargo', id)
        : await marketAPI.favAdd('cargo', id, {
            from: item.from,
            to: item.to,
            from_country: item.fromCountry || '',
            to_country: item.toCountry || '',
            cargo: item.cargo,
            type: item.type,
            tons: item.tons,
            m3: item.m3,
            pickup: item.pickup,
            price: item.price,
            currency: item.currency,
          });
      if (!result || result.ok !== true) throw new Error('favorite_failed');
    } catch {
      setSavedIds((prev) => {
        const next = new Set(prev);
        if (had) next.add(id); else next.delete(id);
        return next;
      });
      toast(t('send_error'), 'error');
    } finally {
      savedBusyRef.current.delete(id);
    }
  };

  const toggleSavedOnly = async () => {
    if (!myUserId) {
      const ok = await requireLevel(LEVELS.PHONE, 'favorite_cargo', 'driver');
      if (!ok) return;
    }
    setSavedOnly((value) => !value);
  };

  const openFilter = (key) => {
    setFilterDraft({ dateFrom, dateTo, sortBy, priceCurrency, minPrice, maxPrice });
    setActiveFilter(key);
  };

  const applyFilterDraft = () => {
    if (!filterDraft) { setActiveFilter(null); return; }
    const parsePrice = (raw) => raw.trim() ? Number(raw.trim().replace(',', '.')) : null;
    const min = parsePrice(filterDraft.minPrice);
    const max = parsePrice(filterDraft.maxPrice);
    const startDate = toIso(filterDraft.dateFrom);
    const endDate = toIso(filterDraft.dateTo);
    if ((min != null && (!Number.isFinite(min) || min < 0))
      || (max != null && (!Number.isFinite(max) || max < 0))
      || (min != null && max != null && min > max)
      || (startDate && endDate && startDate > endDate)) {
      toast(copy.priceRangeError, 'error');
      return;
    }
    if (min != null) setMinPrice(String(min));
    if (max != null) setMaxPrice(String(max));
    setDateFrom(filterDraft.dateFrom);
    setDateTo(filterDraft.dateTo);
    setSortBy(filterDraft.sortBy);
    setPriceCurrency(filterDraft.priceCurrency);
    setMinPrice(filterDraft.minPrice);
    setMaxPrice(filterDraft.maxPrice);
    setFilterDraft(null);
    setActiveFilter(null);
  };

  const { refreshing, onRefresh } = useSafeRefresh(
    useCallback(() => Promise.allSettled([load(), loadSaved()]), [load, loadSaved]),
  );

  const filterPill = (key, label, icon, active) => (
    <CompactFilterChip key={key} variant="driver" icon={icon} label={label} active={active} onPress={() => openFilter(key)} testID={`cargo-filter-${key}`} />
  );
  const clearAllFilters = () => {
    setDirFrom(''); setDirTo(''); setDirFromCountry(''); setDirToCountry('');
    setFilterType(null); setDateFrom(''); setDateTo(''); setSortBy('newest');
    setMinPrice(''); setMaxPrice(''); setSavedOnly(false);
  };
  const hasAnyFilter = !!(dirFrom || dirTo || dirFromCountry || dirToCountry || filterType || dateFrom || dateTo || sortBy !== 'newest' || minPrice || maxPrice || savedOnly);

  const feedControls = (
    <View style={styles.feedControls} testID="cargo-feed-scroll-controls">
      {totalCount !== null && !savedOnly ? <Text accessibilityRole="text" testID="cargo-feed-count" style={{ color: palette.textSecondary, fontSize: 13, fontWeight: '600', paddingHorizontal: 18, paddingBottom: 6 }}>{copy.listingCount}: {totalCount}</Text> : null}
      <View
        style={[
          styles.routeSelector,
          {
            borderColor: (dirFrom || dirTo || dirFromCountry || dirToCountry) ? palette.accent : palette.border,
            backgroundColor: palette.surface,
            shadowColor: palette.shadow,
          },
        ]}
        testID="feed-route-selector"
      >
        <TouchableOpacity style={styles.routeHalf} onPress={() => setShowDirFromPicker(true)} testID="feed-route-from">
          <View style={styles.routeLabelRow}>
            <Feather name="map-pin" size={14} color={palette.textMuted} />
            <Text style={[styles.routeLabel, { color: palette.textSecondary }]}>{t('from')}</Text>
          </View>
          {/* Track: Claude harness fix, feed placeholder truncation. Was
              t('create_field_from_placeholder') ('Например, Алматы') — sized
              for CreateTripScreen.js's full-width input, not this ~50%-width
              routeHalf column; clipped to "Например, Алм…". t('city') is
              short and reads naturally under the "Откуда" label above. */}
          <Text style={[styles.routeValue, { color: palette.text }, !dirFrom && { color: palette.textMuted }]} numberOfLines={1}>
            {dirFrom ? localizePlace(dirFrom, lang) : dirFromCountry ? t(`country_${dirFromCountry}`) : t('city')}
          </Text>
        </TouchableOpacity>
        <Feather name="arrow-right" size={24} color={palette.accent} />
        <TouchableOpacity style={styles.routeHalf} onPress={() => setShowDirToPicker(true)} testID="feed-route-to">
          <View style={styles.routeLabelRow}>
            <Feather name="flag" size={14} color={palette.textMuted} />
            <Text style={[styles.routeLabel, { color: palette.textSecondary }]}>{t('to')}</Text>
          </View>
          <Text style={[styles.routeValue, { color: palette.text }, !dirTo && { color: palette.textMuted }]} numberOfLines={1}>
            {dirTo ? localizePlace(dirTo, lang) : dirToCountry ? t(`country_${dirToCountry}`) : t('city')}
          </Text>
        </TouchableOpacity>
        {(dirFrom || dirTo || dirFromCountry || dirToCountry) ? (
          <TouchableOpacity onPress={() => { setDirFrom(''); setDirTo(''); setDirFromCountry(''); setDirToCountry(''); }} hitSlop={10} testID="feed-route-clear">
            <Feather name="x" size={17} color={palette.textMuted} />
          </TouchableOpacity>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filtersScroll}
        contentContainerStyle={styles.filters}
      >
        {filterPill('date', t('filter_date'), 'calendar', !!(dateFrom || dateTo))}
        {filterPill('body', t('filter_body'), 'truck', !!filterType)}
        {filterPill('price', t('filter_price'), 'dollar-sign', sortBy !== 'newest' || !!minPrice || !!maxPrice)}
        <CompactFilterChip variant="driver" icon="bookmark" active={savedOnly} onPress={toggleSavedOnly} testID="cargo-filter-favorites" accessibilityLabel={copy.favorites} />
        {hasAnyFilter ? <CompactFilterChip variant="driver" icon="x-circle" label={t('filter_reset')} onPress={clearAllFilters} testID="cargo-filter-reset" /> : null}
      </ScrollView>
    </View>
  );

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: palette.pageBg }]} edges={['top']} testID="cargo-screen">
      <DriverRouteBackdrop />
      <ExternalFreightEntry ceramic navigation={navigation} role={role} showBack={showBack}>
        <RootHeader ceramic navigation={navigation} role={role} backgroundColor={palette.pageBg} testID="cargo-feed-minimal-header" menuTestID="feed-menu-btn" showBack={showBack} backLabel={t('back')} />
      </ExternalFreightEntry>

      <FlatList
        ref={listRef}
        style={styles.list}
        windowSize={CARGO_FEED_WINDOW_SIZE}
        data={loading ? [] : visibleItems}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item }) => (
          <CargoCard
            item={item}
            now={now}
            lang={lang}
            t={t}
            copy={copy}
            saved={savedOnly || savedIds.has(String(item.id))}
            onToggleSaved={() => toggleSaved(item)}
            onPress={() => openCargo(item)}
          />
        )}
        ListHeaderComponent={feedControls}
        ListHeaderComponentStyle={{ backgroundColor: palette.pageBg }}
        stickyHeaderIndices={[0]}
        onScroll={(event) => {
          const offset = event.nativeEvent.contentOffset.y;
          scrollOffsetRef.current = offset;
          const visible = offset > 800;
          setShowScrollTop((current) => current === visible ? current : visible);
          const { height: contentHeight } = event.nativeEvent.contentSize || {};
          const { height: viewportHeight } = event.nativeEvent.layoutMeasurement || {};
          if (Number.isFinite(contentHeight) && Number.isFinite(viewportHeight)
            && contentHeight - viewportHeight - offset <= viewportHeight * 0.5) loadNextPage();
        }}
        onEndReached={loadNextPage}
        onEndReachedThreshold={0.5}
        scrollEventThrottle={100}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.accent} />}
        ListFooterComponent={loadingMore ? (
          <View style={styles.pageFooter} testID="cargo-feed-loading-more">
            <ActivityIndicator size="small" color={palette.accent} />
          </View>
        ) : error && items.length > 0 ? (
          <View style={styles.pageFooter}>
              <Text style={styles.emptyTitle}>{feedErrorType === 'network' ? copy.networkError : copy.serverError}</Text>
            <TouchableOpacity
              testID="cargo-feed-retry-more"
              style={[styles.retryBtn, { backgroundColor: palette.accentSoft }]}
              onPress={() => errorAppend ? load({ append: true, retry: true }) : load({ retry: true })}
            >
              <Text style={[styles.retryText, { color: palette.accent }]}>{copy.retry}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        ListEmptyComponent={
          loading ? (
            <View style={styles.loadingWrap}>
              {[0, 1, 2, 3, 4].map((i) => <SkeletonCard key={i} />)}
            </View>
          ) : (
            <View style={styles.emptyWrap}>
              <Feather name={error ? 'alert-circle' : savedOnly ? 'bookmark' : 'package'} size={32} color={palette.textMuted} />
              <Text style={[styles.emptyTitle, { color: palette.textMuted }]}>{error ? (feedErrorType === 'network' ? copy.networkError : copy.serverError) : copy.empty}</Text>
              {error ? (
                <TouchableOpacity style={[styles.retryBtn, { backgroundColor: palette.accentSoft }]} onPress={() => load({ retry: true })} testID="cargo-retry">
                  <Text style={[styles.retryText, { color: palette.accent }]}>{copy.retry}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          )
        }
      />
      {showScrollTop ? (
        <TouchableOpacity testID="cargo-feed-scroll-top" accessibilityLabel={copy.scrollToTop} style={[styles.scrollTopButton, { backgroundColor: palette.accent }]} onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}>
          <Feather name="arrow-up" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      ) : null}

      <LocationPickerModal
        visible={showDirFromPicker}
        onClose={() => setShowDirFromPicker(false)}
        title={t('loc_from_title')}
        showGeo
        allowCountryOnly
        onSelect={(value, point) => {
          setDirFrom(point?.countryOnly ? '' : ((point && point.name) || value || ''));
          setDirFromCountry(point?.country && point.country !== 'XX' ? point.country : '');
        }}
      />
      <LocationPickerModal
        visible={showDirToPicker}
        onClose={() => setShowDirToPicker(false)}
        title={t('loc_to_title')}
        allowCountryOnly
        onSelect={(value, point) => {
          setDirTo(point?.countryOnly ? '' : ((point && point.name) || value || ''));
          setDirToCountry(point?.country && point.country !== 'XX' ? point.country : '');
        }}
      />

      {/* P1 (27.08.2026, владелец): sheetSecondary/bodyChip/sortRow — все три
          были static StyleSheet.create с захардкоженным SURFACE/BORDER
          (#FFFFFF/#E5EAE7), без inline theme-override — единственные три
          элемента в bottom-sheet'ах, которые "make cargo feed follow theme"
          (c0796ae) пропустил (BottomSheet сам по себе theme-aware — см.
          components/ui/v1/BottomSheet.js — но эти внутренние кнопки/чипы
          рисовались поверх него белыми в любой теме). Инлайн-оверрайд по
          тому же паттерну, что уже используется в файле (styles.price,
          styles.routeValue) — palette.surface/palette.border/
          palette.textSecondary/palette.text уже посчитаны через
          cargoPalette(theme, isDark) выше. */}
      <BottomSheet visible={activeFilter === 'date'} onClose={() => setActiveFilter(null)} title={t('filter_date')}>
        <Text style={[styles.sheetLabel, { color: palette.textMuted }]}>{t('filter_date_from')}</Text>
        <DatePicker value={filterDraft?.dateFrom ?? dateFrom} onChange={(value) => setFilterDraft((current) => ({ ...current, dateFrom: value }))} placeholder={t('date_placeholder')} />
        <Text style={[styles.sheetLabel, { color: palette.textMuted, marginTop: 14 }]}>{t('filter_date_to')}</Text>
        <DatePicker value={filterDraft?.dateTo ?? dateTo} onChange={(value) => setFilterDraft((current) => ({ ...current, dateTo: value }))} placeholder={t('date_placeholder')} />
        <View style={styles.sheetActions}>
          <TouchableOpacity style={[styles.sheetSecondary, { backgroundColor: palette.surface, borderColor: palette.border }]} onPress={() => setFilterDraft((current) => ({ ...current, dateFrom: '', dateTo: '' }))}>
            <Text style={[styles.sheetSecondaryText, { color: palette.textSecondary }]}>{t('filter_reset')}</Text>
          </TouchableOpacity>
          <TouchableOpacity testID="filter-sheet-apply" style={styles.sheetPrimary} onPress={applyFilterDraft}>
            <Text style={styles.sheetPrimaryText}>{t('filter_apply')}</Text>
          </TouchableOpacity>
        </View>
      </BottomSheet>

      <BottomSheet visible={activeFilter === 'body'} onClose={() => setActiveFilter(null)} title={t('filter_body')} testID="filter-body-sheet">
        <View style={styles.bodyGrid}>
          <TouchableOpacity
            style={[styles.bodyChip, { backgroundColor: palette.surface, borderColor: palette.border }, !filterType && { backgroundColor: palette.accentSoft, borderColor: palette.accent }]}
            onPress={() => setFilterType(null)}
          >
            <Text style={[styles.bodyChipText, { color: !filterType ? palette.accent : palette.textSecondary }]}>{t('filter_all')}</Text>
          </TouchableOpacity>
          {TRUCK_KEYS.map((key) => (
            <TouchableOpacity
              key={key}
              style={[styles.bodyChip, { backgroundColor: palette.surface, borderColor: palette.border }, filterType === key && { backgroundColor: palette.accentSoft, borderColor: palette.accent }]}
              onPress={() => setFilterType(filterType === key ? null : key)}
            >
              <Text style={[styles.bodyChipText, { color: filterType === key ? palette.accent : palette.textSecondary }]}>{formatTruckType(key)}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.sheetActions}>
          <TouchableOpacity style={[styles.sheetSecondary, { backgroundColor: palette.surface, borderColor: palette.border }]} onPress={() => setFilterType(null)}>
            <Text style={[styles.sheetSecondaryText, { color: palette.textSecondary }]}>{t('filter_reset')}</Text>
          </TouchableOpacity>
          <TouchableOpacity testID="filter-sheet-apply" style={styles.sheetPrimary} onPress={() => setActiveFilter(null)}>
            <Text style={styles.sheetPrimaryText}>{t('filter_apply')}</Text>
          </TouchableOpacity>
        </View>
      </BottomSheet>

      <BottomSheet visible={activeFilter === 'price'} onClose={() => setActiveFilter(null)} title={t('filter_price')} testID="filter-price-sheet">
        {[
          ['newest', t('filter_newest')],
          ['price-asc', t('filter_price_asc')],
          ['price-desc', t('filter_price_desc')],
        ].map(([key, label]) => (
          <TouchableOpacity
            key={key}
            style={[styles.sortRow, { backgroundColor: palette.surface, borderColor: palette.border }, (filterDraft?.sortBy ?? sortBy) === key && { backgroundColor: palette.accentSoft, borderColor: palette.accent }]}
            onPress={() => setFilterDraft((current) => ({ ...current, sortBy: key }))}
          >
            <Text style={[styles.sortText, { color: (filterDraft?.sortBy ?? sortBy) === key ? palette.accent : palette.textSecondary }]}>{label}</Text>
            {(filterDraft?.sortBy ?? sortBy) === key ? <Feather name="check" size={18} color={palette.accent} /> : null}
          </TouchableOpacity>
        ))}
        <Text style={[styles.sheetLabel, { color: palette.textMuted }]}>{t('currency_label')}</Text>
        <View style={styles.currencyOptions}>
          {['USD', 'KZT', 'RUB', 'CNY'].map((code) => (
            <TouchableOpacity key={code} testID={`cargo-price-currency-${code}`} style={[styles.currencyChip, (filterDraft?.priceCurrency ?? priceCurrency) === code && { borderColor: palette.accent, backgroundColor: palette.accentSoft }]} onPress={() => setFilterDraft((current) => ({ ...current, priceCurrency: code }))}>
              <Text style={{ color: palette.text, fontWeight: '700' }}>{code}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.priceInputs}>
          <TextInput testID="cargo-price-min" value={filterDraft?.minPrice ?? minPrice} onChangeText={(value) => setFilterDraft((current) => ({ ...current, minPrice: value }))} keyboardType="decimal-pad" placeholder={copy.minPrice} style={[styles.priceInput, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} />
          <TextInput testID="cargo-price-max" value={filterDraft?.maxPrice ?? maxPrice} onChangeText={(value) => setFilterDraft((current) => ({ ...current, maxPrice: value }))} keyboardType="decimal-pad" placeholder={copy.maxPrice} style={[styles.priceInput, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} />
        </View>
        <Text style={[styles.priceScope, { color: palette.textMuted }]}>{copy.priceScope}</Text>
        <View style={styles.sheetActions}>
          <TouchableOpacity style={[styles.sheetSecondary, { backgroundColor: palette.surface, borderColor: palette.border }]} onPress={() => setFilterDraft((current) => ({ ...current, sortBy: 'newest', minPrice: '', maxPrice: '' }))}>
            <Text style={[styles.sheetSecondaryText, { color: palette.textSecondary }]}>{t('filter_reset')}</Text>
          </TouchableOpacity>
          <TouchableOpacity testID="filter-sheet-apply" style={styles.sheetPrimary} onPress={applyFilterDraft}>
            <Text style={styles.sheetPrimaryText}>{t('filter_apply')}</Text>
          </TouchableOpacity>
        </View>
      </BottomSheet>

      {Gate}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: PAGE_BG },
  topBar: {
    minHeight: 48,
    paddingHorizontal: 18,
    paddingTop: 2,
    paddingBottom: 2,
    alignItems: 'flex-end',
    justifyContent: 'center',
    backgroundColor: PAGE_BG,
  },
  menuBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  feedControls: { paddingTop: 2, paddingBottom: 2 },
  routeSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 68,
    marginHorizontal: 18,
    marginBottom: 6,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE,
    shadowColor: '#14211C',
    shadowOpacity: 0.03,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
    gap: 10,
  },
  routeSelectorActive: { borderColor: ACCENT },
  routeHalf: { flex: 1, minWidth: 0 },
  routeLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 3 },
  routeLabel: { fontSize: 11.5, lineHeight: 15, fontWeight: '600', color: TEXT_SECONDARY },
  routeValue: { fontSize: 15, lineHeight: 19, fontWeight: '700', color: TEXT },
  placeholder: { color: '#727D77' },
  filtersScroll: { flexGrow: 0, minHeight: 50, maxHeight: 50 },
  filters: { paddingHorizontal: 18, paddingVertical: 4, gap: 7, alignItems: 'center' },
  filterPill: {
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    shadowColor: '#14211C',
    shadowOpacity: 0.025,
    shadowRadius: 7,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  filterPillText: { fontSize: 13, fontWeight: '600', color: TEXT_SECONDARY },
  filterPillTextActive: { color: ACCENT },
  favoritesPill: { borderColor: '#CAE2D7', backgroundColor: '#F5FBF8' },
  favoritesPillActive: { borderColor: '#A6D2BE', backgroundColor: ACCENT_SOFT },
  favoritesText: { color: ACCENT },
  favoritesCount: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: '#6B8C7C' },
  list: { flex: 1 },
  listContent: { paddingTop: 0, paddingBottom: 28 },
  loadingWrap: { paddingHorizontal: 24, paddingTop: 5 },
  // Design v1 Commit 3: the card itself is the canonical MarketplaceCard
  // (radius 16, border, no shadow, no green rail) — the screen only keeps
  // its list spacing.
  cardSpacing: { marginHorizontal: 18, marginBottom: 7 },
  emptyWrap: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 65, gap: 11 },
  pageFooter: { alignItems: 'center', justifyContent: 'center', paddingVertical: 14, gap: 8 },
  emptyTitle: { fontSize: 14, lineHeight: 20, color: TEXT_MUTED, textAlign: 'center' },
  retryBtn: { marginTop: 5, minHeight: 44, borderRadius: 22, paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: ACCENT_SOFT },
  retryText: { fontSize: 14, fontWeight: '700', color: ACCENT },
  sheetLabel: { fontSize: 12, fontWeight: '700', color: TEXT_MUTED, marginBottom: 7 },
  sheetActions: { flexDirection: 'row', gap: 10, marginTop: 22, paddingBottom: 8 },
  sheetSecondary: { flex: 1, minHeight: 46, borderRadius: 14, borderWidth: 1, borderColor: BORDER, backgroundColor: SURFACE, alignItems: 'center', justifyContent: 'center' },
  sheetSecondaryText: { color: TEXT_SECONDARY, fontSize: 14, fontWeight: '700' },
  sheetPrimary: { flex: 1, minHeight: 46, borderRadius: 14, backgroundColor: ACCENT, alignItems: 'center', justifyContent: 'center' },
  sheetPrimaryText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  bodyGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bodyChip: { minHeight: 40, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: BORDER, backgroundColor: SURFACE, alignItems: 'center', justifyContent: 'center' },
  bodyChipText: { color: TEXT_SECONDARY, fontSize: 13, fontWeight: '600' },
  bodyChipTextActive: { color: ACCENT },
  sortRow: { minHeight: 50, paddingHorizontal: 14, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7, borderWidth: 1, borderColor: BORDER, backgroundColor: SURFACE },
  sortText: { fontSize: 14, fontWeight: '600', color: TEXT_SECONDARY },
  sortTextActive: { color: ACCENT },
  currencyOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  currencyChip: { minHeight: 40, minWidth: 62, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: BORDER, alignItems: 'center', justifyContent: 'center' },
  priceInputs: { flexDirection: 'row', gap: 10 },
  priceInput: { flex: 1, minHeight: 46, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, fontSize: 14 },
  priceScope: { marginTop: 8, fontSize: 12, lineHeight: 17 },
  scrollTopButton: { position: 'absolute', right: 18, bottom: 92, width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', elevation: 4 },
});
