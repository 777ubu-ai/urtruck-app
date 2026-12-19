import { authedFetch } from './authEvents';
// Client for /api/v1/register/*
import { Platform } from 'react-native';
import { storage } from './storage';
import { commitVerifiedLogin } from './authMutation';
import { compressImage } from './imageCompress';
import { getLanguage, t as tGlobal } from './i18n';
import { API_BASE } from '../config/env';

const BASE = `${API_BASE}/register`;
// ТЗ онбординг §0.1 — мастер водителя (draft auto-save + submit).
const DRIVER_REG_BASE = `${API_BASE}/driver/registration`;

const TOKEN_KEY = 'ur_reg_token';
const LEVEL_KEY = 'ur_verification_level';
const PENDING_LOGOUT_KEY = 'ur_pending_logout_token';
const PENDING_PROFILE_SWITCH_KEY = 'ur_pending_profile_switch';
let pendingLogoutMutation = Promise.resolve();
let profileSwitchMutation = Promise.resolve();

async function submitProfileSwitch(pending) {
  if (!await profileSwitchPendingMatches(pending)) {
    return { ok: false, recoverable: true, error: 'PROFILE_SWITCH_PENDING_NOT_DURABLE' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let r;
  try {
    r = await fetch(`${API_BASE}/users/me/profiles/activate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pending.oldToken}` },
      body: JSON.stringify({ profile_id: pending.profileId, operation_id: pending.operationId, device_id: pending.deviceId }),
      signal: controller.signal,
    });
  } finally { clearTimeout(timer); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data?.ok || !data?.token) return { ...data, ok: false, status: r.status };
  const rotatedPending = { ...pending, newToken: data.token };
  if (!await saveProfileSwitchPending(rotatedPending)) {
    return { ok: false, recoverable: true, error: 'PROFILE_SWITCH_PENDING_NOT_DURABLE' };
  }
  const committed = await commitVerifiedLogin({
    expectedToken: pending.oldToken, readToken: () => storage.get(TOKEN_KEY),
    write: () => storage.set(TOKEN_KEY, data.token),
  });
  if (!committed) return { ok: false, sessionChanged: true };
  if (await storage.get(TOKEN_KEY) !== data.token) {
    return { ok: false, recoverable: true, error: 'PROFILE_SWITCH_TOKEN_NOT_DURABLE' };
  }
  await storage.remove(PENDING_PROFILE_SWITCH_KEY);
  return { ...data, ok: true };
}

async function profileSwitchPendingMatches(expected) {
  let raw;
  try { raw = await storage.get(PENDING_PROFILE_SWITCH_KEY); } catch { return false; }
  if (!raw) return false;
  try {
    const actual = JSON.parse(raw);
    return actual.oldToken === expected.oldToken
      && actual.profileId === expected.profileId
      && actual.operationId === expected.operationId
      && actual.deviceId === expected.deviceId
      && actual.newToken === expected.newToken;
  } catch { return false; }
}

async function saveProfileSwitchPending(pending) {
  try { await storage.set(PENDING_PROFILE_SWITCH_KEY, JSON.stringify(pending)); } catch { return false; }
  return profileSwitchPendingMatches(pending);
}

async function requestProfileSwitchOperation(token, profileId, deviceId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(`${API_BASE}/users/me/profiles/switch-operation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ profile_id: profileId, device_id: deviceId }),
      signal: controller.signal,
    });
  } finally { clearTimeout(timer); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok !== true || typeof data.operation_id !== 'string' || data.operation_id.length < 16) {
    return { ok: false, status: response.status, error: data?.detail?.error || data?.error || 'PROFILE_SWITCH_KEY_FAILED' };
  }
  return { ok: true, operationId: data.operation_id };
}

async function fetchAccount(token, url = `${BASE}/me`) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal }).then(async response => {
        if (!response.ok) return response;
        const data = await response.json();
        return { status: response.status, ok: response.ok, json: async () => data };
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('ACCOUNT_FETCH_TIMEOUT')); }, 15000);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

function parsePendingLogoutTokens(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return [...new Set(parsed.filter((value) => typeof value === 'string' && value))];
  } catch {}
  // Backward compatibility with the first scalar implementation.
  return typeof raw === 'string' ? [raw] : [];
}

async function pendingLogoutTokens() {
  return parsePendingLogoutTokens(await storage.get(PENDING_LOGOUT_KEY));
}

function mutatePendingLogoutTokens(mutate) {
  const work = pendingLogoutMutation.then(async () => {
    const tokens = await pendingLogoutTokens();
    const next = [...new Set(mutate(tokens).filter(Boolean))];
    if (next.length) await storage.set(PENDING_LOGOUT_KEY, JSON.stringify(next));
    else await storage.remove(PENDING_LOGOUT_KEY);
    return next;
  });
  pendingLogoutMutation = work.catch(() => {});
  return work;
}

// PR-C2: см. marketAPI.normalizeDetail — те же причины. Backend
// иногда возвращает detail как object (verification_required),
// фронт пытается отрендерить его как <Text> → React error #31.
function normalizeDetail(d, fallback) {
  if (d == null) return fallback;
  if (typeof d === 'string') return d;
  if (typeof d === 'object') {
    if (d.hint && typeof d.hint === 'string' && d.hint.length) return d.hint;
    if (d.error && typeof d.error === 'string' && d.error.length) return d.error;
    if (d.message && typeof d.message === 'string') return d.message;
    try { return JSON.stringify(d); } catch { return fallback; }
  }
  return String(d);
}

// Never expose an internal storage condition such as `no_token` in UI.
// A missing or rejected bearer is an expired authentication session; callers
// can use authRequired to return the user to sign-in without creating a guest
// identity and accidentally attaching private data to the wrong account.
function authRequiredResult() {
  return {
    ok: false,
    authRequired: true,
    error: 'AUTH_REQUIRED',
    detail: tGlobal('session_expired'),
  };
}

// P0 fix (TestFlight): на нативном iOS/Android НЕЛЬЗЯ слать Blob,
// полученный через fetch(file://uri).blob() — RN отдаёт пустой/битый
// файл и backend отвечает 4xx («Не удалось загрузить фото»). Правильный
// RN-контракт multipart — объект { uri, name, type }. На web (PWA) Blob
// работает корректно, поэтому ветвимся по Platform. Это и было причиной
// падения загрузки на устройстве при рабочем web-смоке.
async function appendImageFile(form, uri, name) {
  if (Platform.OS === 'web') {
    const blob = await fetch(uri).then((r) => r.blob());
    form.append('file', blob, name);
  } else {
    form.append('file', { uri, name, type: 'image/jpeg' });
  }
}

export const regAPI = {
  // ─── Lazy registration ───
  async ensureGuest({ persist = true } = {}) {
    // Если уже есть токен — вернуть его
    const existing = await storage.get(TOKEN_KEY);
    if (existing) return { token: existing };
    // Иначе создаём гостевую сессию
    const r = await fetch(`${BASE}/guest`, { method: 'POST' });
    const data = await r.json();
    if (data.token) {
      if (persist) {
        await storage.set(TOKEN_KEY, data.token);
        await storage.set(LEVEL_KEY, String(data.verification_level || 0));
      }
    }
    return data;
  },

  // Проверка публикации использует один bearer и не меняет локальную сессию.
  async publicationAccount(token) {
    const r = await authedFetch(`${BASE}/me`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) {
      const e = new Error('PUBLICATION_ACCOUNT_UNAVAILABLE');
      e.code = r.status === 401 ? 'PUBLICATION_SESSION_CHANGED' : 'PUBLICATION_ACCOUNT_UNAVAILABLE';
      throw e;
    }
    return r.json();
  },

  async me() {
    const token = arguments[0]?.token || await this.getToken();
    if (!token) return null;
    const r = await fetchAccount(token);
    if (r.status === 401) {
      // Только явный отказ канонического endpoint подтверждает потерю сессии.
      // Сам API не удаляет локальную работу: этим занимается AuthContext.
      const error = new Error('AUTH_REQUIRED');
      error.code = 'AUTH_REQUIRED';
      error.status = 401;
      throw error;
    }
    if (!r.ok) throw new Error('ACCOUNT_FETCH_FAILED');
    const data = await r.json();
    if (typeof data.verification_level === 'number' && await this.getToken() === token) {
      await storage.set(LEVEL_KEY, String(data.verification_level));
    }
    return data;
  },

  // Raw status keeps transient server/network errors distinct from rejection.
  async validateToken(token, { signal } = {}) {
    const r = await fetch(`${BASE}/me`, {
      headers: { Authorization: `Bearer ${token}` }, signal,
    });
    return r.status;
  },

  async getLevel() {
    const v = await storage.get(LEVEL_KEY);
    return v ? parseInt(v, 10) : 0;
  },

  async sendCode(phone, channel = 'whatsapp', extra = {}) {
    // Stage 24: backend требует consent=true перед отправкой OTP.
    // Передаём явный consent (UI выставляет true только если
    // чекбокс отмечен) + опционально role для audit.
    //
    // Stage 39: backend rate-limit (429) надо отдавать UI как
    // {cooldown_sec, cooldown: true} чтобы PremiumRegister/Login
    // показал «Код уже отправлен — повторно через NN мин» и кнопку
    // «Ввести код», вместо сырого «Подожди 1513 сек».
    const r = await fetch(`${BASE}/whatsapp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone,
        channel,
        consent: extra.consent === true,
        role: extra.role || null,
      }),
    });
    let data = {};
    try { data = await r.json(); } catch {}
    if (r.status === 429) {
      // backend кладёт detail = "Слишком много запросов. Подожди NNN сек."
      // и Retry-After header. Извлекаем число секунд.
      const retryHeader = r.headers.get('Retry-After');
      let cooldown = retryHeader ? parseInt(retryHeader, 10) : 0;
      if (!cooldown) {
        const m = /(\d+)\s*сек/.exec(data.detail || '');
        if (m) cooldown = parseInt(m[1], 10);
      }
      return {
        sent: false,
        ok: false,
        cooldown: true,
        cooldown_sec: cooldown || 60,
        detail: normalizeDetail(data.detail, 'rate_limited'),
      };
    }
    return data;
  },

  async verifyCode(phone, code, { isCurrent = () => true } = {}) {
    // Апгрейд гостевого токена в phone-верифицированный
    const guestToken = await storage.get(TOKEN_KEY);
    const r = await fetch(`${BASE}/whatsapp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, code, guest_token: guestToken }),
    });
    let data = {};
    try { data = await r.json(); } catch {}
    // Stage 40: 429 rate-limit verify тоже отдаём в structured form,
    // чтобы UI не показывал raw 'Подожди NNN сек'.
    if (r.status === 429) {
      const retryHeader = r.headers.get('Retry-After');
      let cooldown = retryHeader ? parseInt(retryHeader, 10) : 0;
      if (!cooldown) {
        const m = /(\d+)\s*сек/.exec(data.detail || '');
        if (m) cooldown = parseInt(m[1], 10);
      }
      return {
        token: null,
        cooldown: true,
        cooldown_sec: cooldown || 60,
        detail: normalizeDetail(data.detail, 'rate_limited'),
      };
    }
    if (data.token) {
      const committed = await commitVerifiedLogin({ expectedToken: guestToken,
        readToken: () => storage.get(TOKEN_KEY), isCurrent,
        write: async () => {
          await storage.set(TOKEN_KEY, data.token);
          await storage.set(LEVEL_KEY, String(data.verification_level || 1));
        },
      });
      if (!committed) return { token: null, sessionChanged: true };
    }
    return data;
  },

  // ── Email OTP (канал для Китая + резерв) ──────────────────────
  // Бэкенд: POST /register/email/send { email, consent, role }
  //         POST /register/email/verify { email, code, guest_token }
  async sendEmailCode(email, extra = {}) {
    const r = await fetch(`${BASE}/email/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        consent: extra.consent === true,
        role: extra.role || null,
      }),
    });
    let data = {};
    try { data = await r.json(); } catch {}
    if (r.status === 429) {
      const retryHeader = r.headers.get('Retry-After');
      let cooldown = retryHeader ? parseInt(retryHeader, 10) : 0;
      if (!cooldown) {
        const m = /(\d+)\s*сек/.exec(data.detail || '');
        if (m) cooldown = parseInt(m[1], 10);
      }
      return { sent: false, ok: false, cooldown: true, cooldown_sec: cooldown || 60,
               detail: normalizeDetail(data.detail, 'rate_limited') };
    }
    // Переход к OTP допустим только после подтверждённого успеха канала.
    // HTTP-ошибка/пустой JSON не означают, что письмо было отправлено.
    const sent = r.ok && data?.sent === true && !data?.error;
    return {
      ...data,
      sent,
      ok: sent,
      status: r.status,
      error: sent ? null : (data?.error || normalizeDetail(data?.detail, 'delivery_failed')),
    };
  },

  async verifyEmailCode(email, code, { isCurrent = () => true } = {}) {
    const guestToken = await storage.get(TOKEN_KEY);
    const r = await fetch(`${BASE}/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code, guest_token: guestToken }),
    });
    let data = {};
    try { data = await r.json(); } catch {}
    if (r.status === 429) {
      const retryHeader = r.headers.get('Retry-After');
      let cooldown = retryHeader ? parseInt(retryHeader, 10) : 0;
      if (!cooldown) {
        const m = /(\d+)\s*сек/.exec(data.detail || '');
        if (m) cooldown = parseInt(m[1], 10);
      }
      return { token: null, cooldown: true, cooldown_sec: cooldown || 60,
               detail: normalizeDetail(data.detail, 'rate_limited') };
    }
    if (data.token) {
      const committed = await commitVerifiedLogin({ expectedToken: guestToken,
        readToken: () => storage.get(TOKEN_KEY), isCurrent,
        write: async () => {
          await storage.set(TOKEN_KEY, data.token);
          await storage.set(LEVEL_KEY, String(data.verification_level || 1));
        },
      });
      if (!committed) return { token: null, sessionChanged: true };
    }
    return data;
  },

  // App Store Guideline 5.1.1(v): удаление аккаунта прямо в приложении.
  // Обезличивает данные на сервере и отзывает сессию. Best-effort по сети,
  // но сам факт удаления клиент подтверждает по res.ok.
  async deleteAccount() {
    try {
      const token = await this.getToken();
      if (!token) return { ok: true, deleted: true };
      const r = await fetch(`${BASE}/account`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, ...data };
    } catch (e) {
      // §15 i18n P2 fix: this used to return the raw `e.message` (a native
      // fetch/runtime error, always in English/untranslated, e.g. "Network
      // request failed") straight to callers, which display `detail`
      // verbatim (EditProfileScreen's delete-account toast, VehicleSetup-
      // CountryScreen's inline error) — bypassing the app's language
      // entirely. `network_error` is localized in all 4 locales; route
      // through it instead of leaking the raw runtime message.
      return { ok: false, detail: tGlobal('network_error') };
    }
  },

  async getToken() {
    return await storage.get(TOKEN_KEY);
  },

  async clearToken() {
    await storage.remove(PENDING_PROFILE_SWITCH_KEY);
    return await storage.remove(TOKEN_KEY);
  },

  // Persist the server-revoke intent before AuthContext removes the only
  // locally held bearer.  Native storage is SecureStore-backed, so this
  // survives an app kill/offline interval and is retried at the next boot.
  async stageLogoutRevoke(token = null) {
    const authToken = token || await this.getToken();
    if (!authToken) return { ok: true, pending: false };
    await mutatePendingLogoutTokens((tokens) => [...tokens, authToken]);
    // `storage.set` intentionally preserves its historic best-effort UI
    // contract and can swallow a SecureStore/AsyncStorage write failure.
    // A logout revoke is different: clearing the only live bearer after an
    // unverified write loses any way to revoke the server session on a later
    // launch. Re-read the durable intent without ever exposing the bearer.
    const persisted = await pendingLogoutTokens();
    if (!persisted.includes(authToken)) {
      const error = new Error('PENDING_LOGOUT_REVOKE_NOT_DURABLE');
      error.code = 'PENDING_LOGOUT_REVOKE_NOT_DURABLE';
      throw error;
    }
    return { ok: true, pending: true };
  },

  // QA-аудит P1-7: серверный revoke токена при logout. Best-effort —
  // вызывать ДО clearToken (нужен сам токен). Сетевые/любые ошибки
  // глушим: logout на клиенте всё равно должен пройти.
  async logout(token = null) {
    const authToken = token || await this.getToken();
    if (!authToken) return { ok: true, revoked: false };
    // Persist before the request: AuthContext intentionally clears the live
    // session immediately, while a timeout/503 must remain retryable after a
    // process restart. This key uses SecureStore on native platforms.
    await this.stageLogoutRevoke(authToken);
    try {
      const r = await fetch(`${BASE}/logout`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${authToken}` },
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, status: r.status, ...data };
      await mutatePendingLogoutTokens((tokens) => tokens.filter((value) => value !== authToken));
      return { ok: true, ...data };
    } catch {
      return { ok: false };
    }
  },

  async flushPendingLogout() {
    const tokens = await pendingLogoutTokens();
    if (!tokens.length) return { ok: true, pending: false };
    const results = [];
    for (const token of tokens) results.push(await this.logout(token));
    return { ok: results.every((result) => result?.ok), pending: true, results };
  },

  // PR-C1: GET /api/v1/users/me — расширенный профиль (name + city + about
  // + vehicle). /register/me возвращает только full_name без city, поэтому
  // AuthContext.refreshLevel читает оба endpoint'a и объединяет данные.
  // Fail-tolerant: при 401/сети/таймауте возвращает null, чтобы провал
  // не ронял auth-flow.
  async profile() {
    const token = await this.getToken();
    if (!token) return null;
    try {
      // Bound headers and JSON decoding just like the canonical account lookup.
      // An optional profile must never hold session recovery/outbox indefinitely.
      const r = await fetchAccount(token, `${API_BASE}/users/me`);
      if (!r.ok) return null;
      return await r.json();
    } catch {
      return null;
    }
  },

  async roleProfiles({ expectedToken = null } = {}) {
    const token = await this.getToken();
    if (!token) return { ok: false, error: 'AUTH_REQUIRED' };
    if (expectedToken && token !== expectedToken) return { ok: false, sessionChanged: true };
    try {
      const r = await fetch(`${API_BASE}/users/me/profiles`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await r.json().catch(() => ({}));
      return { ...data, ok: r.ok && Array.isArray(data?.profiles), status: r.status };
    } catch { return { ok: false, networkError: true, error: 'NETWORK_ERROR' }; }
  },

  async requestRoleProfileChallenge(role, { expectedToken = null } = {}) {
    const token = await this.getToken();
    if (!token) return { ok: false, error: 'AUTH_REQUIRED' };
    if (expectedToken && token !== expectedToken) return { ok: false, sessionChanged: true };
    try {
      const r = await fetch(`${API_BASE}/users/me/profiles/challenge`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ role }),
      });
      const data = await r.json().catch(() => ({}));
      return { ...data, ok: r.ok && data?.ok === true, status: r.status };
    } catch { return { ok: false, networkError: true, error: 'NETWORK_ERROR' }; }
  },

  async createRoleProfile({ challengeId, code, name }, { expectedToken = null } = {}) {
    const token = await this.getToken();
    if (!token) return { ok: false, error: 'AUTH_REQUIRED' };
    if (expectedToken && token !== expectedToken) return { ok: false, sessionChanged: true };
    try {
      const r = await fetch(`${API_BASE}/users/me/profiles`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ challenge_id: challengeId, code, name }),
      });
      const data = await r.json().catch(() => ({}));
      return { ...data, ok: r.ok && data?.ok === true, status: r.status };
    } catch { return { ok: false, networkError: true, error: 'NETWORK_ERROR' }; }
  },

  async activateRoleProfile(profileId, { expectedToken = null, deviceId = null } = {}) {
    const work = profileSwitchMutation.then(async () => {
      const token = await this.getToken();
      if (!token) return { ok: false, error: 'AUTH_REQUIRED' };
      if (expectedToken && token !== expectedToken) return { ok: false, sessionChanged: true };
      const saved = await storage.get(PENDING_PROFILE_SWITCH_KEY);
      let pending;
      if (saved) {
        try { pending = JSON.parse(saved); } catch {}
        if (pending?.oldToken !== token) {
          // A successful rotation or a new login already replaced the pending
          // bearer; never let a stale operation block the next session.
          await storage.remove(PENDING_PROFILE_SWITCH_KEY);
          pending = null;
        }
        if (saved && !pending) {
          // Malformed state is not reusable as an idempotency credential.
          await storage.remove(PENDING_PROFILE_SWITCH_KEY);
        } else if (pending && pending.profileId !== profileId) {
          return { ok: false, reason: 'PROFILE_SWITCH_RECOVERY_REQUIRED' };
        }
      }
      if (!pending) {
        let issued;
        try { issued = await requestProfileSwitchOperation(token, profileId, deviceId); }
        catch { return { ok: false, networkError: true, error: 'NETWORK_ERROR' }; }
        if (!issued?.ok) return issued;
        const operationId = issued.operationId;
        pending = { oldToken: token, profileId, operationId, deviceId };
      }
      if (!await saveProfileSwitchPending(pending)) {
        return { ok: false, reason: 'PROFILE_SWITCH_PENDING_NOT_DURABLE' };
      }
      try { return await submitProfileSwitch(pending); }
      catch { return { ok: false, networkError: true, error: 'NETWORK_ERROR', recoverable: true }; }
    });
    profileSwitchMutation = work.catch(() => {});
    return work;
  },

  async recoverPendingProfileSwitch() {
    const work = profileSwitchMutation.then(async () => {
      const raw = await storage.get(PENDING_PROFILE_SWITCH_KEY);
      if (!raw) return { ok: true, pending: false };
      let pending;
      try { pending = JSON.parse(raw); } catch { return { ok: false, error: 'PROFILE_SWITCH_RECOVERY_INVALID' }; }
      const currentToken = await this.getToken();
      if (!currentToken) return { ok: false, recoverable: true, error: 'PROFILE_SWITCH_TOKEN_UNAVAILABLE' };
      if (pending.newToken && currentToken === pending.newToken) {
        await storage.remove(PENDING_PROFILE_SWITCH_KEY);
        return { ok: true, pending: false, recovered: true };
      }
      if (currentToken !== pending.oldToken) {
        await storage.remove(PENDING_PROFILE_SWITCH_KEY);
        return { ok: true, pending: false, sessionChanged: true };
      }
      try { return await submitProfileSwitch(pending); }
      catch { return { ok: false, networkError: true, recoverable: true }; }
    });
    profileSwitchMutation = work.catch(() => {});
    return work;
  },

  // Stage 50: PATCH /api/v1/users/me — сохраняем name/city из
  // PremiumProfileScreen в БД, чтобы ProfileScreen после регистрации
  // не показывал «Добавить имя».
  //
  // PR-D1: тот же endpoint расширен PRO-полями (legal_form,
  // china_experience_years, favorite_borders[], emergency_contact,
  // passport_intl_url, tir_book_url, cmr_insurance_url). Если backend
  // ещё не задеплоен с этими полями — он молча игнорирует extras
  // (Pydantic по умолчанию ignores), ничего не ломается.
  async updateProfile(payload = {}, { expectedToken = null } = {}) {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
    if (expectedToken && token !== expectedToken) return { ok: false, sessionChanged: true };

    const allowed = [
      'name', 'city', 'about', 'phone', 'role', 'contact_email',
      'legal_form', 'china_experience_years', 'favorite_borders',
      'emergency_contact',
      'passport_intl_url', 'tir_book_url', 'cmr_insurance_url',
      // профиль грузоотправителя
      'company_name', 'bin_inn', 'country', 'messenger_type', 'messenger_id',
    ];
    const body = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) body[k] = payload[k];
    }

    let r;
    try {
      r = await fetch(`${API_BASE}/users/me`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, status: 0, networkError: true, error: 'NETWORK_ERROR' };
    }
    let data = {};
    try { data = await r.json(); } catch {}
    return { ...data, ok: r.ok && data?.ok === true, status: r.status };
  },

  // Безопасная смена телефона: generic PATCH намеренно не принимает phone.
  async requestPhoneChange(phone, channel = 'whatsapp') {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
    try {
      const r = await fetch(`${API_BASE}/users/me/phone-change/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ phone, channel }),
      });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, ...data };
    } catch (e) {
      return { ok: false, detail: tGlobal('network_error') };
    }
  },

  async confirmPhoneChange(phone, code) {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
    try {
      const r = await fetch(`${API_BASE}/users/me/phone-change/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ phone, code }),
      });
      const data = await r.json().catch(() => ({}));
      if (data.token) await storage.set(TOKEN_KEY, data.token);
      return { ok: r.ok, ...data };
    } catch (e) {
      return { ok: false, detail: tGlobal('network_error') };
    }
  },

  async uploadProDoc(kind, uri, onProgress) {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, `${kind}.jpg`);
    const r = await fetch(`${API_BASE}/users/me/pro-documents/${encodeURIComponent(kind)}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    let data = {};
    try { data = await r.json(); } catch {}
    return { ok: r.ok, ...data };
  },

  async uploadSelfie(iin, fullName, uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'selfie' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'selfie.jpg');
    form.append('iin', iin);
    form.append('full_name', fullName);
    const r = await fetch(`${BASE}/selfie`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    return r.json();
  },

  // Личное фото (Personal Info, шаг 1). Реальный server-side upload в storage;
  // backend возвращает { personal_photo_key } — безопасный ключ файла (не raw).
  async uploadPersonalPhoto(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'selfie' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'personal.jpg');
    const r = await fetch(`${BASE}/photo`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `photo upload failed ${r.status}`));
    return data;
  },

  // Удостоверение личности — лицевая/оборотная (новый порядок, шаг 2).
  // backend возвращает { id_front_key } / { id_back_key } и сам пишет url в БД.
  async uploadIdFront(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'id_front.jpg');
    const r = await fetch(`${BASE}/documents/id-front`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}` }, body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `id front upload failed ${r.status}`));
    return data;
  },

  async uploadIdBack(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'id_back.jpg');
    const r = await fetch(`${BASE}/documents/id-back`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}` }, body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `id back upload failed ${r.status}`));
    return data;
  },

  // Оборотные стороны техпаспорта и прав (переделка верификации: 3 документа
  // × 2 стороны). Лицевые — uploadPassport (техпаспорт+OCR) / uploadLicense
  // (права+OCR). Оборотные — store-only, backend пишет url в БД сам.
  async uploadTechBack(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'tech_back.jpg');
    const r = await fetch(`${BASE}/documents/tech-passport-back`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}` }, body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `tech back upload failed ${r.status}`));
    return data;
  },

  async uploadLicenseBack(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'license_back.jpg');
    const r = await fetch(`${BASE}/documents/license-back`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}` }, body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `license back upload failed ${r.status}`));
    return data;
  },

  // Селфи с правами в руках (антифрод). Реальный server-side upload в storage;
  // backend возвращает { license_selfie_key } — безопасный ключ файла (не raw).
  async uploadLicenseSelfie(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'license_selfie.jpg');
    const r = await fetch(`${BASE}/license-selfie`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `license selfie upload failed ${r.status}`));
    return data;
  },

  // Фото авто снаружи (ЭТАП 6). Реальный server-side upload в storage;
  // backend (POST /register/vehicle-photo) возвращает { vehicle_photo_key } —
  // безопасный ключ файла (не raw) и сам пишет vehicle_photo_url в БД.
  async uploadVehiclePhoto(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'truck' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'vehicle_photo.jpg');
    const r = await fetch(`${BASE}/vehicle-photo`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `vehicle photo upload failed ${r.status}`));
    return data;
  },

  // Фото салона/кабины (ЭТАП 6). POST /register/cabin-photo → { cabin_photo_key }.
  async uploadCabinPhoto(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'truck' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'cabin_photo.jpg');
    const r = await fetch(`${BASE}/cabin-photo`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `cabin photo upload failed ${r.status}`));
    return data;
  },

  async uploadLicense(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'license.jpg');
    form.append('lang', getLanguage());
    const r = await fetch(`${BASE}/documents/license`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    // No fake-success: при HTTP-ошибке бросаем, чтобы экран показал error,
    // а не помечал карточку done (как остальные upload-методы).
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `license upload failed ${r.status}`));
    return data;
  },

  async uploadPassport(uri, onProgress) {
    const token = await this.getToken();
    onProgress?.('compressing');
    const compressedUri = await compressImage(uri, { preset: 'document' });
    onProgress?.('uploading');
    const form = new FormData();
    await appendImageFile(form, compressedUri, 'passport.jpg');
    form.append('lang', getLanguage());
    const r = await fetch(`${BASE}/documents/passport`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    // No fake-success: при HTTP-ошибке бросаем, чтобы экран показал error,
    // а не помечал карточку done (как остальные upload-методы).
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(normalizeDetail(data?.detail, `passport upload failed ${r.status}`));
    return data;
  },

  async saveVehicle({ vehicleType, capacityKg, plate, brand, year, photoUri, onProgress }) {
    const token = await this.getToken();
    const form = new FormData();
    form.append('vehicle_type', vehicleType);
    form.append('capacity_kg', String(capacityKg));
    form.append('plate', plate || '');
    form.append('brand', brand || '');
    form.append('year', String(year || 0));
    if (photoUri) {
      onProgress?.('compressing');
      // Фото грузовика — пресет 'truck' (1280px / q0.75 / ≤600KB, ТЗ §1).
      const compressedUri = await compressImage(photoUri, { preset: 'truck' });
      // QA-аудит P0: здесь была несуществующая переменная `blob`
      // (ReferenceError → загрузка фото грузовика падала на всех
      // платформах). Используем appendImageFile как в uploadPersonalPhoto.
      await appendImageFile(form, compressedUri, 'vehicle.jpg');
    }
    onProgress?.('uploading');
    const r = await fetch(`${BASE}/vehicle`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: form,
    });
    return r.json();
  },

  async moderate() {
    const token = await this.getToken();
    const r = await fetch(`${BASE}/moderate`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
    });
    return r.json();
  },

  async status() {
    const token = await this.getToken();
    if (!token) return null;
    const r = await fetch(`${BASE}/status`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    return r.json();
  },

  // ТЗ §0.1 — авто-сохранение шага мастера. payload — любое подмножество
  // полей (бэкенд берёт только whitelisted). Fail-tolerant: возвращает
  // { ok:false } при сетевой ошибке, чтобы UI не вис.
  async saveDriverDraft(payload = {}, { expectedToken = null, isCurrent = () => true } = {}) {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
    if (!isCurrent() || (expectedToken && token !== expectedToken)) return { ok: false, sessionChanged: true };
    try {
      const r = await fetch(`${DRIVER_REG_BASE}/draft`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      if (r.status === 401) return authRequiredResult();
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, ...data };
    } catch (e) {
      // §15 i18n P2 fix: this used to return the raw `e.message` (a native
      // fetch/runtime error, always in English/untranslated, e.g. "Network
      // request failed") straight to callers, which display `detail`
      // verbatim (EditProfileScreen's delete-account toast, VehicleSetup-
      // CountryScreen's inline error) — bypassing the app's language
      // entirely. `network_error` is localized in all 4 locales; route
      // through it instead of leaking the raw runtime message.
      return { ok: false, detail: tGlobal('network_error') };
    }
  },

  async completeBasic({ expectedToken = null, isCurrent = () => true } = {}) {
    const token = await this.getToken();
    if (!isCurrent() || (expectedToken && token !== expectedToken)) return { ok: false, sessionChanged: true };
    if (!token) return authRequiredResult();
    try {
      const r = await fetch(`${DRIVER_REG_BASE}/complete-basic`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (r.status === 401) return authRequiredResult();
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, ...data };
    } catch (e) {
      // §15 i18n P2 fix: this used to return the raw `e.message` (a native
      // fetch/runtime error, always in English/untranslated, e.g. "Network
      // request failed") straight to callers, which display `detail`
      // verbatim (EditProfileScreen's delete-account toast, VehicleSetup-
      // CountryScreen's inline error) — bypassing the app's language
      // entirely. `network_error` is localized in all 4 locales; route
      // through it instead of leaking the raw runtime message.
      return { ok: false, detail: tGlobal('network_error') };
    }
  },

  // ТЗ §9 — отправка заявки на проверку (стартовый скоринг на бэке).
  async submitDriverRegistration() {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
    try {
      const r = await fetch(`${DRIVER_REG_BASE}/submit`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (r.status === 401) return authRequiredResult();
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, ...data };
    } catch (e) {
      // §15 i18n P2 fix: this used to return the raw `e.message` (a native
      // fetch/runtime error, always in English/untranslated, e.g. "Network
      // request failed") straight to callers, which display `detail`
      // verbatim (EditProfileScreen's delete-account toast, VehicleSetup-
      // CountryScreen's inline error) — bypassing the app's language
      // entirely. `network_error` is localized in all 4 locales; route
      // through it instead of leaking the raw runtime message.
      return { ok: false, detail: tGlobal('network_error') };
    }
  },
};
