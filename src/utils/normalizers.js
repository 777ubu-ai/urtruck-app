import { localizeUiText } from './additionalLocales.js';
// Canonical shape mappers for marketplace objects. Keep this module PURE:
// frontend Node regression tests import it without React Native. Locale is an
// explicit optional argument; runtime language/storage must not leak here.

import { localizeCargoName, localizePlace } from './places';

const pick = (...vals) => {
  for (const v of vals) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    return v;
  }
  return null;
};

const PUBLIC_TRASH = /\s*\[ar-[a-z0-9]+\]\s*|\bcurrency-regression\b\s*|\bagent-[a-z0-9-]+\b\s*|\bDirect probe\b\s*/gi;
export const sanitizeForDisplay = (s) => {
  if (s === null || s === undefined) return s;
  const str = String(s);
  if (!str) return str;
  return str.replace(PUBLIC_TRASH, ' ').replace(/\s{2,}/g, ' ').trim();
};

export const CURRENCY_SYMBOLS = { USD: '$', KZT: '₸', RUB: '₽', CNY: '¥', UZS: 'сўм', KGS: 'сом' };

const CURRENCY_ALIASES = {
  '$': 'USD', US$: 'USD', USD: 'USD', DOLLAR: 'USD', DOLLARS: 'USD',
  '₸': 'KZT', KZT: 'KZT', ТГ: 'KZT', ТЕНГЕ: 'KZT', TENGE: 'KZT',
  '₽': 'RUB', RUB: 'RUB', РУБ: 'RUB', РУБЛЬ: 'RUB', RUBLE: 'RUB',
  '¥': 'CNY', '￥': 'CNY', CNY: 'CNY', RMB: 'CNY', ЮАНЬ: 'CNY', YUAN: 'CNY',
  UZS: 'UZS', СУМ: 'UZS', SUM: 'UZS',
  KGS: 'KGS', СОМ: 'KGS', SOM: 'KGS',
};

export const normalizeCurrency = (currency, fallback = 'USD') => {
  const raw = String(currency || '').trim().toUpperCase();
  return CURRENCY_ALIASES[raw] || (CURRENCY_SYMBOLS[raw] ? raw : fallback);
};

export const formatPrice = (amount, currency, t) => {
  const cur = normalizeCurrency(currency);
  const sym = CURRENCY_SYMBOLS[cur];
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return t ? t('payment_negotiable') : 'По договорённости';
  }
  const n = String(Math.round(numeric)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return cur === 'UZS' || cur === 'KGS' ? `${n} ${sym}` : `${sym}${n}`;
};

const displayUnits = (lang = 'RU') => {
  const locale = String(lang || 'RU').toUpperCase();
  if (locale === 'ZH') return { ton: '吨', volume: '立方米' };
  if (locale === 'EN') return { ton: 't', volume: 'm³' };
  return { ton: localizeUiText('т', locale), volume: localizeUiText('м³', locale) };
};

// Cargo weights are stored and transported in tonnes. Group only numeric
// values for readability; non-numeric legacy strings are preserved verbatim.
export const formatWeightTons = (value, lang = 'RU') => {
  if (value === null || value === undefined || String(value).trim() === '') return '';
  const raw = String(value).trim();
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return raw;
  const locale = String(lang || 'RU').toUpperCase();
  const [integer, fraction] = String(numeric).split('.');
  const groupSeparator = locale === 'EN' || locale === 'ZH' ? ',' : ' ';
  const decimalSeparator = locale === 'RU' || locale === 'KK' ? ',' : '.';
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator);
  return fraction ? `${grouped}${decimalSeparator}${fraction}` : grouped;
};

// The cargo form is explicitly labeled in tonnes. Accept either decimal
// separator but reject partial parses such as parseFloat("20,5") === 20.
export const parseWeightTonsInput = (value) => {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const normalized = raw.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

// Exported for FavoritesScreen (saved-item snapshots store raw departure
// strings; the hub must localize them the same way tripDisplay does).
export const displayDate = (value, lang = 'RU') => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!m) {
    const dmy = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(raw);
    if (!dmy) return raw;
    m = [dmy[0], dmy[3], dmy[2].padStart(2, '0'), dmy[1].padStart(2, '0')];
  }
  if (String(lang).toUpperCase() === 'ZH') {
    return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`;
  }
  return `${m[3]}.${m[2]}.${m[1]}`;
};

const LEGACY_TRUCK_TYPE_KEYS = {
  'Тент': 'tent',
  'Фура': 'tent',
  'Рефрижератор': 'ref',
  'Изотерм': 'izoterm',
  'Бортовой': 'open_truck',
  'Площадка': 'platform',
  'Автовоз': 'auto',
  'Цистерна': 'tanker',
  "Контейнер 20'": 'cont20',
  "Контейнер 40'": 'cont40',
  'Контейнер 20′': 'cont20',
  'Контейнер 40′': 'cont40',
};

const localizedTypeLabel = (value, t, lang = 'RU') => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const key = LEGACY_TRUCK_TYPE_KEYS[raw] || raw;
  const translated = t ? t(key) : key;
  if (translated && translated !== key) return translated;
  const cargoLabel = localizeCargoName(raw, lang);
  return cargoLabel || raw;
};

export const normalizeTrip = (raw) => {
  if (!raw) return null;
  return {
    id: raw.id || raw.trip_id || null,
    from: pick(raw.from_city, raw.from, raw.fromCity, raw.from_point_name),
    to: pick(raw.to_city, raw.to, raw.toCity, raw.to_point_name),
    // Preserve ISO endpoints for the shared CountryFlag renderer. This is
    // display metadata only; requests and marketplace state stay untouched.
    fromCountry: pick(raw.from_country, raw.fromCountry),
    toCountry: pick(raw.to_country, raw.toCountry),
    transit: pick(raw.transit, raw.transitCity, raw.transit_city),
    departure: pick(raw.departure, raw.departure_date, raw.departureDate),
    arrival: pick(raw.arrival, raw.arrival_date, raw.arrivalDate),
    truckType: pick(raw.truck_type, raw.truckType, raw.type),
    capacityTons: raw.capacity_tons ?? raw.capacityTons ?? raw.tons ?? null,
    availableM3: raw.available_m3 ?? raw.availableM3 ?? raw.m3 ?? raw.available_volume_m3 ?? null,
    price: raw.price ?? null,
    currency: normalizeCurrency(raw.currency),
    driverId: pick(raw.driver_id, raw.driverId),
    driverName: pick(raw.driver_name, raw.driverName, raw.name),
    driverPhone: pick(raw.driver_phone, raw.driverPhone, raw.phone),
    country: pick(raw.country, raw.driver_country),
    status: pick(raw.status, 'active'),
    createdAt: pick(raw.created_at, raw.createdAt),
    originalPublishedAt: pick(raw.original_published_at, raw.originalPublishedAt),
    tripState: pick(raw.trip_state, raw.tripState, 'planned'),
    stateHistory: raw.state_history || raw.stateHistory || null,
    isTrip: true,
    _server: !!raw._server || !!raw.driver_id,
    isMine: !!raw.isMine,
  };
};

export const normalizeCargo = (raw, lang = 'RU') => {
  if (!raw) return null;
  const photosRaw = raw.photos || raw.photo || [];
  const photos = Array.isArray(photosRaw)
    ? photosRaw.filter((p) => typeof p === 'string' && p.length > 0)
    : (typeof photosRaw === 'string' && photosRaw.length > 0 ? [photosRaw] : []);
  const rawCargoDesc = pick(raw.cargo_desc, raw.cargoDesc, raw.cargo, raw.description);
  return {
    id: raw.id || raw.cargo_id || null,
    from: pick(raw.from_city, raw.from, raw.fromCity),
    to: pick(raw.to_city, raw.to, raw.toCity),
    cargoDesc: localizeCargoName(rawCargoDesc, lang),
    cargoType: pick(raw.cargo_type, raw.cargoType, raw.type),
    weightTons: raw.weight_tons ?? raw.weightTons ?? raw.tons ?? null,
    volumeM3: raw.volume_m3 ?? raw.volumeM3 ?? raw.m3 ?? null,
    price: raw.price ?? null,
    pickupDate: pick(raw.pickup_date, raw.pickupDate, raw.pickup),
    currency: normalizeCurrency(raw.currency),
    ownerId: pick(raw.owner_id, raw.ownerId),
    ownerName: pick(raw.owner_name, raw.ownerName, raw.name),
    ownerPhone: pick(raw.owner_phone, raw.ownerPhone, raw.phone),
    bidsCount: raw.bids_count ?? raw.bidsCount ?? raw.bids ?? 0,
    status: pick(raw.status, 'active'),
    createdAt: pick(raw.created_at, raw.createdAt),
    photos,
    isMine: !!raw.isMine,
    _server: !!raw._server || !!raw.owner_id,
  };
};

export const cargoDisplay = (cargo, t, lang = 'RU') => {
  const dash = (t && t('not_specified')) || 'Not specified';
  const units = displayUnits(lang);
  const weightNumber = Number(cargo?.weightTons);
  const legacyWeight = cargo?.weightTons != null && String(cargo.weightTons).trim() !== '';
  const hasWeight = Number.isFinite(weightNumber) ? weightNumber > 0 : legacyWeight;
  const weight = hasWeight ? `${formatWeightTons(cargo.weightTons, lang)} ${units.ton}` : dash;
  const volume = cargo?.volumeM3 > 0 ? `${cargo.volumeM3} ${units.volume}` : dash;
  return {
    from: localizePlace(sanitizeForDisplay(cargo?.from), lang) || dash,
    to: localizePlace(sanitizeForDisplay(cargo?.to), lang) || dash,
    cargoDesc: sanitizeForDisplay(localizeCargoName(cargo?.cargoDesc, lang)) || dash,
    cargoType: cargo?.cargoType ? localizedTypeLabel(cargo.cargoType, t, lang) : dash,
    weight,
    volume,
    price: formatPrice(cargo?.price, cargo?.currency, t),
    pickupDate: cargo?.pickupDate ? displayDate(cargo.pickupDate, lang) : dash,
    ownerName: sanitizeForDisplay(cargo?.ownerName) || dash,
  };
};

export const tripDisplay = (trip, t, lang = 'RU') => {
  const dash = (t && t('not_specified')) || 'Not specified';
  const units = displayUnits(lang);
  // Registration/vehicle body code uses bt_board in all nine locales.
  // Keep legacy raw data and cargo labels unchanged; map presentation only.
  const boardLabel = String(trip?.truckType || '').trim() === 'board' && t
    ? t('bt_board') : null;
  return {
    from: localizePlace(sanitizeForDisplay(trip?.from), lang) || dash,
    to: localizePlace(sanitizeForDisplay(trip?.to), lang) || dash,
    transit: localizePlace(sanitizeForDisplay(trip?.transit), lang) || '',
    departure: trip?.departure ? displayDate(trip.departure, lang) : dash,
    arrival: trip?.arrival ? displayDate(trip.arrival, lang) : dash,
    truckType: trip?.truckType
      ? (boardLabel && boardLabel !== 'bt_board' ? boardLabel : localizedTypeLabel(trip.truckType, t, lang)) : dash,
    capacityTons: trip?.capacityTons != null ? `${trip.capacityTons} ${units.ton}` : dash,
    availableM3: trip?.availableM3 != null ? `${trip.availableM3} ${units.volume}` : dash,
    price: formatPrice(trip?.price, trip?.currency, t),
    driverName: sanitizeForDisplay(trip?.driverName) || dash,
  };
};
