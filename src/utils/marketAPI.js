import { GPS_TRACKING_PAUSED } from './locationPolicy';
// Marketplace API — грузы, рейсы, ставки через сервер
import { Platform } from 'react-native';
import { storage } from './storage';
import { API_BASE, IS_ISOLATED_TESTFLIGHT } from '../config/env';
import { authedFetch } from './authEvents';  // QA-аудит P1-6: 401 → auth:expired
import { t as tGlobal } from './i18n';

const BASE = `${API_BASE}/market`;
async function routeCountryMutation(path, payload, scope) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const auth = await headers(scope);
    if (scope.isCurrent && !scope.isCurrent()) return { ok: false, stale: true };
    const r = await authedFetch(BASE + path, {
      method: 'POST', headers: auth, signal: controller.signal,
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    const data = await r.json().catch(() => ({}));
    if (scope.isCurrent && !scope.isCurrent()) return { ok: false, stale: true };
    return r.ok ? data : { ok: false, status: r.status, code: data.detail?.error || null,
      detail: normalizeDetail(data.detail, r.status) };
  } catch (error) {
    return { ok: false, code: error?.code || 'NETWORK_ERROR' };
  } finally {
    clearTimeout(timer);
  }
}


const TOKEN_KEY = 'ur_reg_token';
// Several mounted screens (BottomNav, Deals, Chats, Profile) need the same
// dashboard. Without a shared in-flight promise they all hit /market/my at
// once, multiplying its joins and SQLite reads into the 4–6s slowdown seen
// in production. A very short cache preserves fresh logistics data while
// collapsing those duplicate requests to one.
const DASHBOARD_CACHE_MS = 3000;
let dashboardCache = null;
let dashboardCacheAt = 0;
let dashboardInFlight = null;
let dashboardScope = null;
let dashboardRevision = 0;

async function headers({ expectedToken = null, isCurrent = () => true } = {}) {
  const token = await storage.get(TOKEN_KEY);
  if (!isCurrent() || (expectedToken && token !== expectedToken)) {
    const e = new Error('PUBLICATION_SESSION_CHANGED'); e.code = 'PUBLICATION_SESSION_CHANGED'; throw e;
  }
  return {
    'Content-Type': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
  };
}

// PR-C2 critical fix (React error #31 / "Objects are not valid as a React
// child"): backend кидает HTTPException(403) с detail в форме ОБЪЕКТА
// для verification_required:
//   { error, current_level, required_level, required_name, hint }
// (см. backend/api/verification_gate.py). FastAPI сериализует это как
// JSON {detail: {...}}. Старый код возвращал `detail: d.detail` как
// есть → консьюмер делал `toast(r.detail || '...')` → Toast пытался
// отрендерить object в <Text> → краш всего приложения с белым экраном.
// Этот хелпер всегда возвращает string — для object с `hint` или
// `error` поле, для других — JSON.stringify fallback.
function normalizeDetail(d, status) {
  // §15 i18n P2 fix: this fallback used to be a hardcoded Russian
  // "error N" string, shown verbatim to ZH/KK/EN users whenever the
  // backend detail was empty/non-string. i18n.js's `error_with_status` key
  // exists in all 4 locales — route through it instead.
  const errWithStatus = () => tGlobal('error_with_status').replace('{status}', status);
  if (d == null) return errWithStatus();
  if (typeof d === 'string') return d;
  if (typeof d === 'object') {
    if (d.hint && typeof d.hint === 'string' && d.hint.length) return d.hint;
    if (d.message && typeof d.message === 'string' && d.message.length) return d.message;
    if (d.error && typeof d.error === 'string' && d.error.length) return d.error;
    try { return JSON.stringify(d); } catch { return errWithStatus(); }
  }
  return String(d);
}

export const marketAPI = {
  // ─── Сохранённые маршруты (подписка «грузы по моему маршруту») ───
  // Эндпоинт вне /market: /api/v1/searches.
  async saveRoute({ from_city, to_city, truck_type = null, min_price = null, max_price = null, notify = true }) {
    try {
      const r = await authedFetch(`${API_BASE}/searches`, {
        method: 'POST', headers: await headers(),
        body: JSON.stringify({ from_city, to_city, truck_type, min_price, max_price, notify }),
      });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, ...data };
    } catch (e) {
      return { ok: false, detail: e?.message || 'network_error' };
    }
  },
  async listSavedRoutes() {
    try {
      const r = await authedFetch(`${API_BASE}/searches`, { headers: await headers() });
      if (!r.ok) return { searches: [] };
      return await r.json();
    } catch { return { searches: [] }; }
  },
  async deleteSavedRoute(id) {
    try {
      const r = await authedFetch(`${API_BASE}/searches/${id}`, { method: 'DELETE', headers: await headers() });
      return { ok: r.ok };
    } catch { return { ok: false }; }
  },

  // ─── Избранное (сохранённые водители/грузы) ── эндпоинт /api/v1/favorites
  async favCheck(item_type, item_id) {
    try {
      const r = await authedFetch(`${API_BASE}/favorites/check?item_type=${encodeURIComponent(item_type)}&item_id=${encodeURIComponent(item_id)}`, { headers: await headers() });
      if (!r.ok) return false;
      const d = await r.json();
      return !!d.is_favorite;
    } catch { return false; }
  },
  async favAdd(item_type, item_id, item_data = {}) {
    try {
      const r = await authedFetch(`${API_BASE}/favorites`, {
        method: 'POST', headers: await headers(),
        body: JSON.stringify({ item_type, item_id, item_data }),
      });
      return { ok: r.ok };
    } catch { return { ok: false }; }
  },
  async favRemove(item_type, item_id) {
    try {
      const r = await authedFetch(`${API_BASE}/favorites?item_type=${encodeURIComponent(item_type)}&item_id=${encodeURIComponent(item_id)}`, { method: 'DELETE', headers: await headers() });
      return { ok: r.ok };
    } catch { return { ok: false }; }
  },
  async favList(item_type = '') {
    try {
      const q = item_type ? `?item_type=${encodeURIComponent(item_type)}` : '';
      const r = await authedFetch(`${API_BASE}/favorites${q}`, { headers: await headers() });
      if (!r.ok) return { favorites: [] };
      return await r.json();
    } catch { return { favorites: [] }; }
  },

  // ─── Cargos ───
  async createCargo(data, sessionGuard = {}) {
    const r = await authedFetch(`${BASE}/cargos`, {
      method: 'POST', headers: await headers(sessionGuard),
      body: JSON.stringify(data),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status, code: d.detail?.error, originalResult: d.detail?.original_result };
    return d;
  },

  // Загрузка одного фото груза → storage-ключ (мультипарт, как в чате).
  // Ключ кладётся в cargos.photos; сервер подпишет его на выдаче.
  async uploadCargoPhoto(uri, sessionGuard = {}) {
    const form = new FormData();
    if (Platform.OS === 'web') {
      const blob = await fetch(uri).then((x) => x.blob());
      form.append('file', blob, 'cargo.jpg');
    } else {
      form.append('file', { uri, name: 'cargo.jpg', type: 'image/jpeg' });
    }
    const r = await authedFetch(`${BASE}/cargos/photo`, {
      method: 'POST',
      headers: (({ Authorization }) => Authorization ? { Authorization } : {})(await headers(sessionGuard)),
      body: form,
    });
    if (!r.ok) throw new Error(`cargo photo upload failed ${r.status}`);
    return r.json();
  },

  async listCargos({ status = 'active', fromCity = '', toCity = '', fromCountry = '', toCountry = '', cargoType = '', dateFrom = '', dateTo = '', minPrice = null, maxPrice = null, currency = '', sortBy = 'newest', savedOnly = false, limit = 50, offset = 0, cursor = null, signal } = {}) {
    // Never inject demo data on failure — empty list + serverError flag so
    // FeedScreen renders the proper empty state instead of stale fallback.
    try {
      const params = new URLSearchParams({
        status,
        from_city: fromCity,
        to_city: toCity,
        from_country: fromCountry,
        to_country: toCountry,
        cargo_type: cargoType,
        date_from: dateFrom,
        date_to: dateTo,
        currency,
        sort_by: sortBy.replace('-', '_'),
        saved_only: savedOnly ? 'true' : 'false',
        include_count: 'false',
        limit,
        offset,
      });
      if (cursor != null) params.set('cursor', cursor);
      if (minPrice != null) params.set('min_price', String(minPrice));
      if (maxPrice != null) params.set('max_price', String(maxPrice));
      // The server applies saved_only as an owner-scoped EXISTS predicate.
      // Production public browsing stays anonymous. Isolated TEST requires the
      // existing authenticated account even for ordinary listing requests.
      const init = (savedOnly || IS_ISOLATED_TESTFLIGHT) ? { headers: await headers() } : undefined;
      const r = await authedFetch(`${BASE}/cargos?${params}`, { ...init, signal });
      if (!r.ok) return { cargos: [], total: null, serverError: true, errorType: 'server', status: r.status };
      const data = await r.json();
      if ((dateFrom || dateTo || minPrice != null || maxPrice != null || currency || sortBy !== 'newest' || savedOnly) && data?.search_contract !== 1) {
        return { cargos: [], total: null, serverError: true, unsupportedSearchContract: true };
      }
      return data;
    } catch (e) {
      return { cargos: [], total: null, serverError: true, errorType: e?.name === 'AbortError' ? 'aborted' : 'network' };
    }
  },

  async getCargo(id, bidId = null) {
    const r = bidId
      ? await authedFetch(`${BASE}/cargos/${id}?bid_id=${encodeURIComponent(bidId)}`, { headers: await headers() })
      : await authedFetch(`${BASE}/cargos/${id}`, { headers: await headers() });
    return r.json();
  },

  async deleteCargo(id) {
    const r = await authedFetch(`${BASE}/cargos/${id}`, { method: 'DELETE', headers: await headers() });
    return r.json();
  },

  // Задача B: гео-позиция машины по сделке.
  async sendDealLocation(dealId, coords) {
    if (GPS_TRACKING_PAUSED) return { ok: false, reason: 'gps_paused' };
    try {
      const r = await authedFetch(`${BASE}/deals/${dealId}/location`, {
        method: 'POST', headers: await headers(),
        body: JSON.stringify(coords),
      });
      return r.ok ? r.json() : { ok: false, status: r.status };
    } catch { return { ok: false }; }
  },
  async getDealLocation(dealId) {
    if (GPS_TRACKING_PAUSED) return { ok: true, has_location: false, paused: true };
    try {
      const r = await authedFetch(`${BASE}/deals/${dealId}/location`, { headers: await headers() });
      if (!r.ok) return { ok: false, has_location: false, status: r.status };
      return r.json();
    } catch { return { ok: false, has_location: false }; }
  },
  // Legacy GPS request endpoints remain for compatibility with older native
  // builds. Current UI activates tracking only through «Начать рейс».
  async getDealTracking(dealId) {
    try {
      const r = await authedFetch(`${BASE}/deals/${dealId}/tracking`, { headers: await headers() });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, tracking: { status: 'not_requested' }, status: r.status };
    } catch { return { ok: false, tracking: { status: 'not_requested' } }; }
  },
  async requestDealTracking(dealId) {
    if (GPS_TRACKING_PAUSED) return { ok: false, reason: 'gps_paused' };
    try {
      const r = await authedFetch(`${BASE}/deals/${dealId}/tracking/request`, {
        method: 'POST', headers: await headers(),
      });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    } catch { return { ok: false, detail: 'network_error' }; }
  },
  async respondDealTracking(dealId, decision) {
    try {
      const r = await authedFetch(`${BASE}/deals/${dealId}/tracking/respond`, {
        method: 'POST', headers: await headers(), body: JSON.stringify({ decision }),
      });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    } catch { return { ok: false, detail: 'network_error' }; }
  },
  async stopDealTracking(dealId) {
    try {
      const r = await authedFetch(`${BASE}/deals/${dealId}/tracking/stop`, {
        method: 'POST', headers: await headers(),
      });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    } catch { return { ok: false, detail: 'network_error' }; }
  },
  async activeTrackingDeals() {
    try {
      const r = await authedFetch(`${BASE}/tracking/active`, { headers: await headers() });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, deal_ids: [] };
    } catch { return { ok: false, deal_ids: [] }; }
  },
  async activateSnapshotTracking(dealId) {
    try {
      const r = await authedFetch(`${BASE}/deals/${encodeURIComponent(dealId)}/tracking/snapshot-mode`, {
        method: 'POST', headers: await headers(),
      });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, status: r.status, detail: normalizeDetail(d.detail, r.status) };
    } catch { return { ok: false, detail: 'network_error' }; }
  },

  // Задача A: правка своего активного груза (цена/описание/вес/объём).
  async updateCargo(id, payload) {
    const r = await authedFetch(`${BASE}/cargos/${id}`, {
      method: 'PATCH', headers: await headers(),
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // Накладная (CMR): подписанная ссылка для открытия в браузере/печати.
  async waybillLink(dealId) {
    const r = await authedFetch(`${BASE}/deals/${dealId}/waybill-link`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status) };
    return { ok: true, url: `${BASE}/deals/${dealId}/waybill?exp=${d.exp}&sig=${d.sig}` };
  },

  // Срок публикации: сервер проверяет владельца и period_id.
  async ownedPublicationAction(kind, id, action, periodId) {
    if (!['cargo', 'trip'].includes(kind) || !['renew', 'archive', 'hide'].includes(action)) return { ok: false };
    const controller = new AbortController();
    let timer;
    try {
      const request = (async () => {
        const auth = await headers();
        if (controller.signal.aborted) return { ok: false };
        const response = await authedFetch(`${BASE}/${kind === 'cargo' ? 'cargos' : 'trips'}/${encodeURIComponent(id)}/publication/${action}`, {
          method: 'POST', headers: auth, signal: controller.signal,
          ...(action === 'renew' ? { body: JSON.stringify({ period_id: periodId }) } : {}),
        });
        const data = await response.json().catch(() => ({}));
        return response.ok ? data : { ok: false, detail: normalizeDetail(data.detail, response.status), status: response.status };
      })();
      const timeout = new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve({ ok: false }); }, 15000); });
      return await Promise.race([request, timeout]);
    } catch { return { ok: false }; }
    finally { clearTimeout(timer); }
  },

  // Продлить груз одним тапом («Ещё актуально» — Модель А): дата = сегодня.
  async extendCargo(id) {
    const r = await authedFetch(`${BASE}/cargos/${id}/extend`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // ─── Trips ───
  async createTrip(data, sessionGuard = {}) {
    const r = await authedFetch(`${BASE}/trips`, {
      method: 'POST', headers: await headers(sessionGuard),
      body: JSON.stringify(data),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status, code: d.detail?.error, originalResult: d.detail?.original_result };
    return d;
  },

  async listTrips({ status = 'active', fromCity = '', toCity = '', fromCountry = '', toCountry = '', truckType = '', dateFrom = '', dateTo = '', minPrice = null, maxPrice = null, currency = '', sortBy = 'newest', savedOnly = false, limit = 50, offset = 0, cursor = null, signal } = {}) {
    try {
      const params = new URLSearchParams({
        status,
        from_city: fromCity,
        to_city: toCity,
        from_country: fromCountry,
        to_country: toCountry,
        truck_type: truckType,
        date_from: dateFrom,
        date_to: dateTo,
        currency,
        sort_by: sortBy.replace('-', '_'),
        saved_only: savedOnly ? 'true' : 'false',
        include_count: 'false',
        limit,
        offset,
      });
      if (cursor != null) params.set('cursor', cursor);
      if (minPrice != null) params.set('min_price', String(minPrice));
      if (maxPrice != null) params.set('max_price', String(maxPrice));
      const init = (savedOnly || IS_ISOLATED_TESTFLIGHT) ? { headers: await headers() } : undefined;
      const r = await authedFetch(`${BASE}/trips?${params}`, { ...init, signal });
      if (!r.ok) return { trips: [], total: null, serverError: true, errorType: 'server', status: r.status };
      const data = await r.json();
      if ((dateFrom || dateTo || minPrice != null || maxPrice != null || currency || sortBy !== 'newest' || savedOnly) && data?.search_contract !== 1) {
        return { trips: [], total: null, serverError: true, unsupportedSearchContract: true };
      }
      return data;
    } catch (e) {
      return { trips: [], total: null, serverError: true, errorType: e?.name === 'AbortError' ? 'aborted' : 'network' };
    }
  },

  async getTrip(id, bidId = null) {
    const r = bidId
      ? await authedFetch(`${BASE}/trips/${id}?bid_id=${encodeURIComponent(bidId)}`, { headers: await headers() })
      : await authedFetch(`${BASE}/trips/${id}`, { headers: await headers() });
    return r.json();
  },

  async updateTrip(id, payload) {
    const r = await authedFetch(`${BASE}/trips/${id}`, {
      method: 'PATCH', headers: await headers(),
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // Продлить рейс одним тапом («Ещё актуально» — Модель А): дата = сегодня.
  async extendTrip(id) {
    const r = await authedFetch(`${BASE}/trips/${id}/extend`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async unpublishTrip(id) {
    const r = await authedFetch(`${BASE}/trips/${id}/unpublish`, {
      method: 'PATCH', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async unpublishCargo(id) {
    const r = await authedFetch(`${BASE}/cargos/${id}/unpublish`, {
      method: 'PATCH', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async republishTrip(id) {
    const r = await authedFetch(`${BASE}/trips/${id}/republish`, {
      method: 'PATCH', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async republishCargo(id) {
    const r = await authedFetch(`${BASE}/cargos/${id}/republish`, {
      method: 'PATCH', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // ─── Bids ───
  async createBid(data) {
    const r = await authedFetch(`${BASE}/bids`, {
      method: 'POST', headers: await headers(),
      body: JSON.stringify(data),
    });
    const d = await r.json();
    if (!r.ok) {
      // Особый случай: у автора уже есть активная ставка. Бэк возвращает
      // объект с existing_bid_id/existing_amount/existing_message — прокидываем
      // как detailObj, чтобы модалка сама переключилась в режим edit.
      const raw = d && d.detail;
      if (r.status === 409 && raw && typeof raw === 'object' && raw.error === 'duplicate_bid') {
        return { ok: false, status: 409, detail: raw.message, detailObj: raw };
      }
      return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    }
    return d;
  },

  async listBids({ cargoId, tripId } = {}) {
    const params = new URLSearchParams();
    if (cargoId) params.set('cargo_id', cargoId);
    if (tripId) params.set('trip_id', tripId);
    const r = await authedFetch(`${BASE}/bids?${params}`, { headers: await headers() });
    return r.json();
  },

  async acceptBid(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/accept`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async updateBid(bidId, payload) {
    const r = await authedFetch(`${BASE}/bids/${bidId}`, {
      method: 'PATCH', headers: await headers(),
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async cancelBid(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/cancel`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async rejectBid(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/reject`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async counterBid(bidId, payload) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/counter`, {
      method: 'POST', headers: await headers(),
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // Часть 3: история цены по ставке (движение $6000→$5500→$5200 в пузыре/шапке).
  async bidEvents(bidId) {
    try {
      const r = await authedFetch(`${BASE}/bids/${bidId}/events`, { headers: await headers() });
      if (!r.ok) return { events: [] };
      return await r.json();
    } catch { return { events: [] }; }
  },

  async acceptCounterBid(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/counter/accept`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async declineCounterBid(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/counter/decline`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // Owner отменяет свою же встречную (дизайн-2026: под капотом Принять для
  // countered = cancel_counter → accept_bid одной кнопкой).
  async cancelOwnCounter(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/counter/cancel`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async openBidChat(bidId) {
    const r = await authedFetch(`${BASE}/bids/${bidId}/chat`, {
      method: 'POST', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  // Собственные объявления без общего dashboard-кэша и unread side effects.
  async myListings({ kind = 'cargo', section = 'active', limit = 50, offset = 0, listingId = null } = {}) {
    const h = await headers();
    const scope = h.Authorization || null;
    if (!scope) return { authRequired: true, items: [] };
    try {
      const params = new URLSearchParams({ kind, section, limit, offset });
      if (listingId) params.set('listing_id', listingId);
      const r = await authedFetch(`${BASE}/my/listings?${params}`, { headers: h });
      let d = await r.json().catch(() => null);
      if ((await headers()).Authorization !== scope) return { authRequired: true, stale: true, items: [] };
      if (r.status === 401 || r.status === 403) return { authRequired: true, items: [] };
      // Только 404 старого backend допускает прежний dashboard fallback.
      // 5xx/сеть не превращаются в успешный пустой список.
      if (r.status === 404) {
        d = await marketAPI.myDashboard({ force: true });
        if (d.authRequired || d.serverError) return { ...d, items: [] };
        if ((await headers()).Authorization !== scope) return { authRequired: true, stale: true, items: [] };
        const all = (kind === 'trip' ? d.my_trips : d.my_cargos) || [];
        const archive = all.filter(item => ['unpublished', 'cancelled', 'rejected'].includes(item.status));
        const active = all.filter(item => !item.status || item.status === 'active' || (kind === 'trip' && item.status === 'draft'));
        const history = all.filter(item => item.status && item.status !== 'active' && !(kind === 'trip' && item.status === 'draft'));
        const selected = section === 'history' ? history : section === 'archive' ? archive : active;
        return { items: listingId ? selected.filter(item => String(item.id) === String(listingId)) : selected, archive_total: archive.length,
          history_total: null,
          next_offset: null, scope, paginationUnavailable: true };
      }
      if (!r.ok || !Array.isArray(d?.items) || !Number.isInteger(d?.total)
          || !Number.isInteger(d?.archive_total)
          || !(d.next_offset === null || (Number.isInteger(d.next_offset) && d.next_offset > offset))) {
        return { serverError: true, items: [] };
      }
      return { ...d, scope };
    } catch {
      return { serverError: true, items: [] };
    }
  },

  // ─── My Dashboard ───
  async myDashboard({ force = false } = {}) {
    const empty = { my_trips: [], my_cargos: [], my_bids: [], incoming_bids: [], my_deals: [] };
    const h = await headers();
    const scope = h.Authorization || null;
    if (dashboardScope !== scope) {
      dashboardScope = scope;
      dashboardCache = null;
      dashboardCacheAt = 0;
      dashboardInFlight = null;
      dashboardRevision++;
    }
    if (!scope) return { ...empty, authRequired: true, skipped: true };
    if (!force && dashboardCache && (Date.now() - dashboardCacheAt) < DASHBOARD_CACHE_MS) {
      return dashboardCache;
    }
    if (!force && dashboardInFlight) {
      const result = await dashboardInFlight;
      const currentHeaders = await headers();
      if (currentHeaders.Authorization !== scope || dashboardScope !== scope) {
        return { ...empty, authRequired: true, stale: true };
      }
      return result;
    }
    const revision = ++dashboardRevision;
    const load = async () => {
      try {
        const r = await authedFetch(`${BASE}/my`, { headers: h });
        const d = await r.json().catch(() => ({}));
        if (r.status === 401 || r.status === 403) {
          return { ...empty, authRequired: true };
        }
        if (!r.ok) {
          console.warn('[myDashboard] server error:', r.status);
          return { ...empty, serverError: true };
        }
        if (!Array.isArray(d?.my_deals)) return { ...empty, serverError: true };
        return { ...empty, ...d };
      } catch (e) {
        console.warn('[myDashboard] fetch error:', e.message);
        return { ...empty, serverError: true };
      }
    };
    const request = load();
    dashboardInFlight = request;
    try {
      const result = await request;
      const currentHeaders = await headers();
      if (currentHeaders.Authorization !== scope || dashboardScope !== scope) {
        return { ...empty, authRequired: true, stale: true };
      }
      if (revision === dashboardRevision && !result.serverError && !result.authRequired) {
        dashboardCache = result;
        dashboardCacheAt = Date.now();
      }
      return result;
    } finally {
      if (dashboardInFlight === request) dashboardInFlight = null;
    }
  },

  // ─── Drivers (approved, для клиентов) ───
  async listDrivers({ truckType = '' } = {}) {
    try {
      const params = new URLSearchParams({ truck_type: truckType });
      const init = IS_ISOLATED_TESTFLIGHT ? { headers: await headers() } : undefined;
      const r = await authedFetch(`${BASE}/drivers?${params}`, init);
      if (!r.ok) return { drivers: [], total: 0, serverError: true, status: r.status };
      return r.json();
    } catch (e) {
      return { drivers: [], total: 0, serverError: true };
    }
  },

  // ─── Deals ───
  async getDeal(dealId) {
    const r = await authedFetch(`${BASE}/deals/${dealId}`, { headers: await headers() });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },

  async clarifyRouteCountry(kind, entityId, payload, scope = {}) {
    if (!['cargo', 'trip', 'deal'].includes(kind)) return { ok: false, code: 'INVALID_ROUTE_ENTITY' };
    return routeCountryMutation(`/${kind}s/${encodeURIComponent(entityId)}/route-country`, payload, scope);
  },

  async confirmDealRouteCountry(dealId, clarificationId, scope = {}) {
    return routeCountryMutation(`/deals/${encodeURIComponent(dealId)}/route-country/${encodeURIComponent(clarificationId)}/confirm`, null, scope);
  },

  async updateDealStatus(dealId, newStatus, captureMode = null) {
    const snapshotParam = captureMode === 'snapshot' ? '&capture_mode=snapshot' : '';
    const r = await authedFetch(`${BASE}/deals/${dealId}/status?new_status=${newStatus}${snapshotParam}`, {
      method: 'PATCH', headers: await headers(),
    });
    const d = await r.json();
    if (!r.ok) return { ok: false, detail: normalizeDetail(d.detail, r.status), status: r.status };
    return d;
  },
};
