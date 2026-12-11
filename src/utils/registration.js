// Client for /api/v1/register/*
import { Platform } from 'react-native';
import { storage } from './storage';
import { compressImage } from './imageCompress';
import { getLanguage, t as tGlobal } from './i18n';
import { API_BASE } from '../config/env';

const BASE = `${API_BASE}/register`;
// ТЗ онбординг §0.1 — мастер водителя (draft auto-save + submit).
const DRIVER_REG_BASE = `${API_BASE}/driver/registration`;

const TOKEN_KEY = 'ur_reg_token';
const LEVEL_KEY = 'ur_verification_level';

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
  async ensureGuest() {
    // Если уже есть токен — вернуть его
    const existing = await storage.get(TOKEN_KEY);
    if (existing) return { token: existing };
    // Иначе создаём гостевую сессию
    const r = await fetch(`${BASE}/guest`, { method: 'POST' });
    const data = await r.json();
    if (data.token) {
      await storage.set(TOKEN_KEY, data.token);
      await storage.set(LEVEL_KEY, String(data.verification_level || 0));
    }
    return data;
  },

  async me(tokenOverride = null, { persistLevel = true } = {}) {
    const token = tokenOverride || await this.getToken();
    if (!token) return null;
    const r = await fetch(`${BASE}/me`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (r.status === 401) {
      // Не удаляем token — возможно сеть/сервер временно недоступен.
      // Юзер сам выйдет через signOut если нужно.
      return null;
    }
    const data = await r.json();
    if (persistLevel && typeof data.verification_level === 'number') {
      await storage.set(LEVEL_KEY, String(data.verification_level));
    }
    return data;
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

  async verifyCode(phone, code) {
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
      await storage.set(TOKEN_KEY, data.token);
      await storage.set(LEVEL_KEY, String(data.verification_level || 1));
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
    return data;
  },

  async verifyEmailCode(email, code) {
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
      await storage.set(TOKEN_KEY, data.token);
      await storage.set(LEVEL_KEY, String(data.verification_level || 1));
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
    return await storage.remove(TOKEN_KEY);
  },

  // QA-аудит P1-7: серверный revoke токена при logout. Best-effort —
  // вызывать ДО clearToken (нужен сам токен). Сетевые/любые ошибки
  // глушим: logout на клиенте всё равно должен пройти.
  async logout(token = null) {
    try {
      const authToken = token || await this.getToken();
      if (!authToken) return { ok: true, revoked: false };
      const r = await fetch(`${BASE}/logout`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${authToken}` },
      });
      return await r.json().catch(() => ({ ok: true }));
    } catch {
      return { ok: false };
    }
  },

  // PR-C1: GET /api/v1/users/me — расширенный профиль (name + city + about
  // + vehicle). /register/me возвращает только full_name без city, поэтому
  // AuthContext.refreshLevel читает оба endpoint'a и объединяет данные.
  // Fail-tolerant: при 401/сети/таймауте возвращает null, чтобы провал
  // не ронял auth-flow.
  async profile(tokenOverride = null) {
    const token = tokenOverride || await this.getToken();
    if (!token) return null;
    try {
      const r = await fetch(`${API_BASE}/users/me`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (!r.ok) return null;
      return await r.json();
    } catch {
      return null;
    }
  },

  async workProfiles(tokenOverride = null) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer;
    const load = async () => {
      const token = tokenOverride || await this.getToken();
      if (controller?.signal.aborted) return { ok: false, status: 0, error: 'TIMEOUT' };
      if (!token) return { ok: false, status: 401, error: 'AUTH_REQUIRED' };
      const r = await fetch(`${API_BASE}/users/me/profiles`, {
        headers: { 'Authorization': `Bearer ${token}` },
        ...(controller ? { signal: controller.signal } : {}),
      });
      let data = {};
      try { data = await r.json(); } catch {}
      return { ...data, ok: r.ok, status: r.status };
    };
    try {
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => {
          controller?.abort();
          resolve({ ok: false, status: 0, error: 'TIMEOUT' });
        }, 8000);
      });
      return await Promise.race([load(), timeout]);
    } catch (error) {
      return { ok: false, status: 0, error: error?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  async setupWorkProfile(role) {
    const token = await this.getToken();
    if (!token) return { ok: false, status: 401, error: 'AUTH_REQUIRED' };
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    try {
      if (controller) timer = setTimeout(() => controller.abort(), 8000);
      const r = await fetch(`${API_BASE}/users/me/profiles/${encodeURIComponent(role)}/setup`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        ...(controller ? { signal: controller.signal } : {}),
      });
      let data = {};
      try { data = await r.json(); } catch {}
      return { ok: r.ok, status: r.status, ...data };
    } catch (error) {
      return { ok: false, status: 0, error: error?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  async activateWorkProfile(role, tokenOverride = null, expectedRevision = null) {
    const token = tokenOverride || await this.getToken();
    if (!token) return { ok: false, status: 401, error: 'AUTH_REQUIRED' };
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    try {
      if (controller) timer = setTimeout(() => controller.abort(), 8000);
      const r = await fetch(`${API_BASE}/users/me/profiles/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          role,
          ...(Number.isInteger(expectedRevision) ? { expected_revision: expectedRevision } : {}),
        }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      let data = {};
      try { data = await r.json(); } catch {}
      return { ok: r.ok, status: r.status, ...data };
    } catch (error) {
      return { ok: false, status: 0, error: error?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR' };
    } finally {
      if (timer) clearTimeout(timer);
    }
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
  async updateProfile(payload = {}) {
    const token = await this.getToken();
    if (!token) return authRequiredResult();

    const allowed = [
      'name', 'city', 'about', 'phone', 'role',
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

    const r = await fetch(`${API_BASE}/users/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    let data = {};
    try { data = await r.json(); } catch {}
    return { ok: r.ok, ...data };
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
  async saveDriverDraft(payload = {}) {
    const token = await this.getToken();
    if (!token) return authRequiredResult();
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

  async completeBasic() {
    const token = await this.getToken();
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
