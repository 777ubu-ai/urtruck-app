// Push клиент — Web Push (PWA/браузер) + native FCM/APNs через expo-notifications.
import { Linking, Platform } from 'react-native';
import { storage } from './storage';
import { API_BASE } from '../config/env';
import { getActiveRoom } from './activeRoom';  // QA-аудит P2-2
import { t as tGlobal, getLanguage } from './i18n';
import { claimPushEvent, clearPushEventDedup } from './pushEventDedup';
import { decideForegroundPresentation } from './pushRuntime';

const BASE = `${API_BASE}/push`;

const TOKEN_KEY = 'ur_reg_token';
const PUSH_ASKED = 'ur_push_asked';
const NATIVE_TOKEN_KEY = 'ur_push_native_token';
// Язык берётся из общего i18n, который сохраняет выбор в ur_lang.
// Синхронное значение не отстаёт от ещё выполняющегося сохранения в storage.
export const NATIVE_PUSH_CHANNEL_ID = 'urtruck_messages_v2';
// P0-1 (аудит push-безопасности): технический идентификатор устройства —
// НЕ секрет, НЕ user_id, НЕ сам push-токен. Генерируется один раз и живёт
// в storage постоянно (переживает logout/login — это "глобальная" настройка
// устройства, а не пользователя, см. Блок 2 п.5 плана исправлений). Backend
// использует его, чтобы отличить «тот же физический телефон сменил
// пользователя» (легитимно) от «кто-то узнал чужой токен» (блокируется).
const DEVICE_ID_KEY = 'ur_device_id';

// Expo вызывает этот listener при ротации нативного FCM/APNs token. Binding
// хранится один раз на процесс: повторный app-active/login не должен
// множить callbacks и регистрацию одного токена.
let nativeTokenListenerBound = false;
// Android may deliver several token-change callbacks in the same event-loop
// turn (notably while the notification bridge is restoring after process
// recreation).  Registration is an idempotent *network write*, but without
// coalescing each callback opened another OkHttp request and could starve the
// authenticated marketplace traffic on the same device.
let nativeRegistrationInFlight = null;
// A provider token can rotate while the current registration request is still
// on the wire. Only a different token needs one trailing registration; Expo
// can also emit the current token while getDevicePushTokenAsync() is settling.
let nativeRegistrationQueued = false;
let nativeRegistrationQueuedToken = null;
let nativeRegistrationTokenInFlight = null;
let nativeRegistrationTokenOverrideInFlight = null;
let nativeRegistrationLocaleInFlight = null;
let nativeRegistrationReplacedTokensInFlight = [];
let nativeLatestTokenEvent = null;
let nativeRegistrationLastAttempt = null;
let nativeRegistrationRetryTimer = null;
let nativeRegistrationSuspended = false;
let nativeRegistrationGeneration = 0;
let nativeRegistrationDeferredAfterLogoutGeneration = null;
let nativeRegistrationLogoutSessionFingerprint = null;
let nativeRegistrationFlightGeneration = null;
let nativeRegistrationReplayGeneration = null;
let nativeRegistrationRequestInFlight = null;
let nativeRegistrationAbortController = null;
const NATIVE_REGISTRATION_RETRY_DELAYS_MS = [1000, 4000, 16000];
const NATIVE_REGISTRATION_FAILURE_COOLDOWN_MS = 60_000;

function authContextFingerprint(token) {
  // Cache identity only; never retain the bearer in module-level state.
  // Two independent 32-bit hashes make accidental session collisions very unlikely.
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < token.length; index += 1) {
    const code = token.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16)}:${second.toString(16)}`;
}

function clearNativeRegistrationRetry() {
  if (nativeRegistrationRetryTimer) clearTimeout(nativeRegistrationRetryTimer);
  nativeRegistrationRetryTimer = null;
}

function isTransientNativeRegistrationFailure(result) {
  const status = Number(result?.status || 0);
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

function _uuidv4() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try { return crypto.randomUUID(); } catch {}
  }
  // device_id не секрет — Math.random-фоллбэк достаточен там, где
  // crypto.randomUUID недоступен (старые WebView/RN JS-движки).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export async function getOrCreateDeviceId() {
  let id = await storage.get(DEVICE_ID_KEY);
  if (!id) {
    id = _uuidv4();
    await storage.set(DEVICE_ID_KEY, id);
  }
  return id;
}

function _maskToken(tok) {
  if (!tok) return '';
  return tok.length <= 8 ? `${tok.slice(0, 2)}...` : `${tok.slice(0, 4)}...${tok.slice(-4)}`;
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

export const push = {
  async notificationPreferences(update = null) {
    const token = await storage.get(TOKEN_KEY);
    if (!token) return { ok: false };
    try {
      const response = await fetch(`${BASE}/preferences`, {
        method: update ? 'PATCH' : 'GET',
        headers: { Authorization: `Bearer ${token}`, ...(update ? { 'Content-Type': 'application/json' } : {}) },
        ...(update ? { body: JSON.stringify(update) } : {}),
      });
      const result = await response.json();
      return { ok: response.ok && !!result.preferences, preferences: result.preferences };
    } catch { return { ok: false }; }
  },
  isSupported() {
    return Platform.OS === 'web'
      && typeof window !== 'undefined'
      && 'serviceWorker' in navigator
      && 'PushManager' in window
      && 'Notification' in window;
  },

  async wasAsked() {
    return (await storage.get(PUSH_ASKED)) === '1';
  },

  async permission() {
    if (!this.isSupported()) return 'unsupported';
    return Notification.permission; // 'default' | 'granted' | 'denied'
  },

  async nativePermission() {
    if (!this.isNative()) return 'unsupported';
    try {
      const Notifications = require('expo-notifications');
      return (await Notifications.getPermissionsAsync()).status || 'undetermined';
    } catch {
      return 'unsupported';
    }
  },

  async openNativeNotificationSettings() {
    if (!this.isNative() || typeof Linking?.openSettings !== 'function') return false;
    try {
      await Linking.openSettings();
      return true;
    } catch {
      return false;
    }
  },

  async subscribe(options = {}) {
    if (!this.isSupported()) return { ok: false, reason: 'unsupported' };

    // 1. Permission. Browser permission requests are user-gesture sensitive.
    // App bootstrap must never call requestPermission() automatically: Huawei/
    // Chromium-class browsers can ignore/block that prompt and the driver then
    // never gets a bound web subscription. The explicit UI CTA passes
    // requestPermission:true; background repair only re-binds granted access.
    const requestPermission = options?.requestPermission === true;
    let perm = Notification.permission;
    if (perm === 'default' && !requestPermission) {
      return { ok: false, reason: 'permission_required' };
    }
    if (perm === 'default') perm = await Notification.requestPermission();
    await storage.set(PUSH_ASKED, '1');
    if (perm !== 'granted') return { ok: false, reason: 'denied' };

    // 2. Получаем public key
    const { public_key, mock } = await fetch(`${BASE}/public-key`).then(r => r.json());
    if (!public_key) {
      // MOCK режим — подписка невозможна без VAPID, но это ок для dev
      return { ok: false, reason: 'no_vapid', mock: true };
    }

    // 3. SW ready
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
      });
    }

    // 4. Отправляем на бэк
    const token = await storage.get(TOKEN_KEY);
    const deviceId = await getOrCreateDeviceId();
    const resp = await fetch(`${BASE}/subscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': token ? `Bearer ${token}` : '',
      },
      body: JSON.stringify({
        endpoint: sub.endpoint,
        keys: sub.toJSON().keys,
        user_agent: navigator.userAgent,
        device_id: deviceId,
        platform: 'web',
      }),
    }).then((r) => (r.status === 409 ? { conflict: true } : r.json())).catch(() => ({}));
    // P0-1: чужой endpoint (409 TOKEN_OWNERSHIP_CONFLICT) — не наш случай в
    // норме (endpoint уникален по подписке браузера), но на всякий случай
    // не считаем успехом и не повторяем бесконечно молча.
    if (resp && resp.conflict) {
      return { ok: false, reason: 'token_conflict', mock };
    }
    // P1-2 fix: если пользователь залогинен (есть token), но подписка не
    // привязалась к user_id (токен протух на момент подписки) — адресный
    // web-push не дойдёт. Не считаем успехом → повторим при след. запуске
    // (симметрично native-пути с 'not_linked').
    if (token && resp && !resp.user_id) {
      return { ok: false, reason: 'not_linked', mock };
    }
    return { ok: true, mock };
  },

  async unsubscribe() {
    // P0-1 fix: раньше эти два запроса шли БЕЗ Authorization — backend не
    // мог проверить владельца (owner-check в /unsubscribe и
    // /unregister-native завязан на текущего вызывающего). Без заголовка
    // owner-check тихо пропускался. Теперь шлём тот же Bearer, что и при
    // подписке — обычный logout продолжает деактивировать СВОИ записи как
    // раньше, а не чужие.
    const authToken = await storage.get(TOKEN_KEY);
    const authHeaders = {
      'Content-Type': 'application/json',
      'Authorization': authToken ? `Bearer ${authToken}` : '',
    };
    if (this.isSupported()) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch(`${BASE}/unsubscribe`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ endpoint: sub.endpoint, reason: 'user_unsubscribed' }),
        });
        await sub.unsubscribe();
      }
    }
    // Native: удаляем старую привязку устройства с backend
    try {
      const existing = await storage.get(NATIVE_TOKEN_KEY);
      if (existing) {
        await fetch(`${BASE}/unregister-native`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ token: existing, reason: 'user_unregistered' }),
        });
        await storage.remove(NATIVE_TOKEN_KEY);
      }
    } catch {}
  },

  /** P1-3/P1-4 (Блок 2): деактивировать push ТЕКУЩЕГО пользователя на
   * этом устройстве при logout — сервер помечает push_subscriptions/
   * push_tokens_native неактивными по user_id+device_id, чтобы push,
   * адресованный уже вышедшему пользователю, больше не доставлялся на
   * этот телефон, даже если следующий пользователь ещё не залогинился
   * (окно между logout и login на общем устройстве). Best-effort — сетевая
   * ошибка не должна блокировать сам logout.
   */
  async logoutCleanup(token = null) {
    // Stop retries/token callbacks before deactivating the server registration.
    // Otherwise a registration already on the wire can finish after logout
    // cleanup and reactivate the previous account's device token.
    nativeRegistrationSuspended = true;
    nativeRegistrationGeneration += 1;
    nativeRegistrationLogoutSessionFingerprint = token ? authContextFingerprint(token) : null;
    clearNativeRegistrationRetry();
    nativeRegistrationQueued = false;
    nativeRegistrationQueuedToken = null;
    nativeLatestTokenEvent = null;
    try {
      // Abort and settle only the HTTP write. Permission/token SDK work may be
      // waiting on the OS; its captured generation prevents it from writing
      // after this logout, without holding logout open on an OS prompt.
      try { nativeRegistrationAbortController?.abort(); } catch {}
      const pendingRequest = nativeRegistrationRequestInFlight;
      if (pendingRequest) await pendingRequest.catch(() => {});
      const authToken = token || await storage.get(TOKEN_KEY);
      if (!authToken) return { ok: false, reason: 'no_token' };
      const deviceId = await getOrCreateDeviceId();
      const resp = await fetch(`${BASE}/logout-cleanup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`,
        },
        body: JSON.stringify({ device_id: deviceId }),
      });
      const result = resp.ok ? await resp.json() : { ok: false, status: resp.status };
      if (result.ok) await clearPushEventDedup();
      return result;
    } catch (e) {
      return { ok: false, reason: 'network_error', error: String(e) };
    } finally {
      const shouldReplayRegistration =
        nativeRegistrationDeferredAfterLogoutGeneration === nativeRegistrationGeneration;
      nativeRegistrationDeferredAfterLogoutGeneration = null;
      nativeRegistrationLogoutSessionFingerprint = null;
      clearNativeRegistrationRetry();
      nativeRegistrationLastAttempt = null;
      nativeRegistrationQueued = false;
      nativeRegistrationQueuedToken = null;
      nativeLatestTokenEvent = null;
      nativeRegistrationTokenOverrideInFlight = null;
      nativeRegistrationTokenInFlight = null;
      nativeRegistrationSuspended = false;
      // AuthContext may time out its wait for logout cleanup while a new
      // account signs in. A registration requested during that window must
      // resume only after server-side deactivation has settled.
      if (shouldReplayRegistration) this.registerNative().catch(() => {});
    }
  },

  getOrCreateDeviceId,

  // Provider success is not device receipt. This best-effort acknowledgement
  // creates diagnostic evidence only; failures never affect chat delivery,
  // notification presentation, or retry ownership on the server.
  async acknowledgeReceipt(eventId, { opened = false } = {}) {
    if (!this.isNative() || typeof eventId !== 'string' || !eventId.trim()) {
      return { ok: false, reason: 'invalid_receipt' };
    }
    try {
      const token = await storage.get(TOKEN_KEY);
      if (!token) return { ok: false, reason: 'no_token' };
      const deviceId = await getOrCreateDeviceId();
      const response = await fetch(`${BASE}/receipt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ event_id: eventId.trim(), device_id: deviceId, opened: !!opened, platform: Platform.OS }),
      });
      return { ok: response.ok, status: response.status };
    } catch {
      return { ok: false, reason: 'network_error' };
    }
  },

  // ── Native token bridge (expo-notifications permissions/listeners only) ──
  isNative() {
    return Platform.OS === 'ios' || Platform.OS === 'android';
  },

  async registerNative({ forceRetry = false, tokenOverride = null, replacedTokens = [] } = {}) {
    if (nativeRegistrationSuspended) {
      const suspendedGeneration = nativeRegistrationGeneration;
      const logoutSessionFingerprint = nativeRegistrationLogoutSessionFingerprint;
      const currentAuthToken = await storage.get(TOKEN_KEY);
      if (currentAuthToken && authContextFingerprint(currentAuthToken) !== logoutSessionFingerprint) {
        if (nativeRegistrationSuspended && suspendedGeneration === nativeRegistrationGeneration) {
          nativeRegistrationDeferredAfterLogoutGeneration = suspendedGeneration;
        } else if (!nativeRegistrationSuspended && suspendedGeneration === nativeRegistrationGeneration) {
          // Cleanup can settle while storage.get is pending. In that ordering,
          // its finally block cannot see a deferred marker, so resume here.
          this.registerNative().catch(() => {});
        }
      }
      return { ok: false, reason: 'logout_in_progress' };
    }
    // Keep one registration flight per JS runtime.  Callers still receive the
    // same result, while a token-listener burst cannot turn into a request
    // storm or monopolise the mobile HTTP dispatcher.
    if (nativeRegistrationInFlight) {
      // If logout invalidated the existing flight and a new session asks to
      // register before an OS token lookup has settled, remember one replay.
      // Returning the stale promise alone would silently lose the new login's
      // registration because its auth snapshot belongs to the old generation.
      if (nativeRegistrationFlightGeneration !== nativeRegistrationGeneration
        || nativeRegistrationLocaleInFlight !== getLanguage()) {
        nativeRegistrationReplayGeneration = nativeRegistrationGeneration;
      }
      return nativeRegistrationInFlight;
    }
    nativeRegistrationTokenOverrideInFlight = tokenOverride || null;
    nativeRegistrationReplacedTokensInFlight = [...new Set([...replacedTokens, nativeRegistrationLastAttempt?.token])]
      .filter(token => token && token !== tokenOverride).slice(-4);
    nativeRegistrationLocaleInFlight = getLanguage();
    nativeRegistrationTokenInFlight = tokenOverride || null;
    const flightGeneration = nativeRegistrationGeneration;
    nativeRegistrationFlightGeneration = flightGeneration;
    const flight = this._registerNativeOnce({
      forceRetry,
      tokenOverride,
      generation: flightGeneration,
      locale: nativeRegistrationLocaleInFlight,
    });
    nativeRegistrationInFlight = flight;
    try {
      return await flight;
    } finally {
      if (nativeRegistrationInFlight === flight) {
        const completedToken = nativeRegistrationTokenInFlight;
        const completedReplacedTokens = nativeRegistrationReplacedTokensInFlight;
        nativeRegistrationInFlight = null;
        nativeRegistrationFlightGeneration = null;
        nativeRegistrationTokenInFlight = null;
        nativeRegistrationTokenOverrideInFlight = null;
        nativeRegistrationLocaleInFlight = null;
        nativeRegistrationReplacedTokensInFlight = [];
        const replayGeneration = nativeRegistrationReplayGeneration;
        nativeRegistrationReplayGeneration = null;
        if (nativeRegistrationQueued) {
          const nextToken = nativeRegistrationQueuedToken;
          nativeRegistrationQueued = false;
          nativeRegistrationQueuedToken = null;
          nativeLatestTokenEvent = null;
          this.registerNative({ tokenOverride: nextToken, replacedTokens: [...completedReplacedTokens, completedToken] }).catch(() => {});
        } else if (replayGeneration === nativeRegistrationGeneration && !nativeRegistrationSuspended) {
          // Смена языка сохраняет токен из listener: getter ОС может ещё отставать.
          this.registerNative({
            tokenOverride: flightGeneration === nativeRegistrationGeneration ? completedToken : null,
            replacedTokens: flightGeneration === nativeRegistrationGeneration ? completedReplacedTokens : [],
          }).catch(() => {});
        }
      }
    }
  },

  async _registerNativeOnce({ forceRetry = false, tokenOverride = null, generation = nativeRegistrationGeneration, locale = getLanguage() } = {}) {
    if (!this.isNative()) return { ok: false, reason: 'web' };
    let Notifications, Device;
    try {
      Notifications = require('expo-notifications');
      Device = require('expo-device');
    } catch {
      return { ok: false, reason: 'expo-notifications-not-installed' };
    }

    // Emulator/simulator — чаще всего не даёт токен
    if (!Device.isDevice) return { ok: false, reason: 'emulator' };

    // Handler: показываем notification в foreground, КРОМЕ chat-push о той
    // комнате, которую пользователь сейчас читает (QA-аудит P2-2: иначе
    // баннер дублирует уже видимое сообщение). Тип/room_id приходят в
    // data из backend (kind='chat', data.type='chat_message', room_id).
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        try {
          const data = notification?.request?.content?.data || {};
          return await decideForegroundPresentation({
            data,
            activeRoom: getActiveRoom(),
            acknowledge: (eventId, options) => this.acknowledgeReceipt(eventId, options),
            claimDisplay: (eventId) => claimPushEvent(eventId, 'display'),
          });
        } catch {}
        return {
          shouldShowAlert: true, shouldShowBanner: true, shouldShowList: true,
          shouldPlaySound: true, shouldSetBadge: true,
        };
      },
    });

    // Permissions
    const cur = await Notifications.getPermissionsAsync();
    let status = cur.status;
    if (status !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      status = req.status;
    }
    await storage.set(PUSH_ASKED, '1');
    if (status !== 'granted') return { ok: false, reason: 'denied' };

    // Android channel
    // §15 i18n P2 fix: this name is user-visible (Android Settings → Apps
    // → UrTruck → Notifications → channel list) and was hardcoded RU
    // regardless of the app's language. `push_channel_name` exists in all
    // 4 locales; tGlobal() reflects whatever language the user has already
    // picked by the time this runs (after permission grant, post-onboarding).
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(NATIVE_PUSH_CHANNEL_ID, {
        name: tGlobal('push_channel_name'),
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#378ADD',
      });
    }

    // Read only app version metadata; project identifiers are unrelated to
    // native FCM/APNs delivery and are intentionally not consulted here.
    let appVersion = null;
    try {
      const Constants = require('expo-constants').default;
      appVersion = Constants?.expoConfig?.version || Constants?.manifest?.version || null;
    } catch {}
    // issue #5: dev-only debug logging для проверки регистрации токена на
    // реальном устройстве/dev-билде (в проде молчим).
    const dbg = (...a) => { if (typeof __DEV__ !== 'undefined' && __DEV__) console.log('[push]', ...a); };
    // The only native registration below is a platform token from the
    // notification SDK; it is sent directly to UrTruck's native registry.
    const authToken = await storage.get(TOKEN_KEY);
    const deviceId = await getOrCreateDeviceId();

    const registerToken = async ({ pushToken, provider }) => {
      if (nativeRegistrationSuspended || generation !== nativeRegistrationGeneration) {
        return { ok: false, reason: 'logout_in_progress', token: pushToken, provider };
      }
      let regStatus = 0;
      let regUserId;
      let controller = null;
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          nativeRegistrationAbortController = controller;
        }
        const request = fetch(`${BASE}/register-native`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': authToken ? `Bearer ${authToken}` : '',
          },
          body: JSON.stringify({
            token: pushToken,
            provider,
            platform: Platform.OS,
            device_name: Device.modelName || Device.deviceName || null,
            device_id: deviceId,
            app_version: appVersion,
            locale: locale || null,
          }),
          ...(controller ? { signal: controller.signal } : {}),
        });
        nativeRegistrationRequestInFlight = request;
        const resp = await request;
        regStatus = resp.status;
        try { const j = await resp.json(); regUserId = j?.user_id; } catch {}
        dbg('register-native', provider, '→', regStatus, 'user_id=', regUserId);
      } catch (e) {
        dbg('register-native network error', provider, String(e));
        return { ok: false, reason: 'register_failed', token: pushToken, provider, status: 0, error: String(e) };
      } finally {
        nativeRegistrationRequestInFlight = null;
        if (nativeRegistrationAbortController === controller) nativeRegistrationAbortController = null;
      }
      if (regStatus === 409) {
        // P0-1: TOKEN_OWNERSHIP_CONFLICT — этот физический токен уже активно
        // привязан к другому пользователю на другом устройстве (не должно
        // случаться в норме на одном юзере/девайсе; для старых клиентов без
        // device_id это единственный сигнал — не считаем успехом).
        return { ok: false, reason: 'token_conflict', token: pushToken, provider, status: regStatus };
      }
      if (regStatus < 200 || regStatus >= 300) {
        return { ok: false, reason: 'register_rejected', token: pushToken, provider, status: regStatus };
      }
      // BUG-004: слали auth-токен, но сервер не привязал (user_id=null → протухший
      // токен) → токен «висит» без владельца, push не дойдёт, а раньше клиент
      // рапортовал ok и кэшировал → автозапуск не перезапускал регистрацию.
      // Не кэшируем как успех, чтобы следующий старт повторил линковку.
      if (authToken && !regUserId) {
        return { ok: false, reason: 'not_linked', token: pushToken, provider, status: regStatus };
      }
      return { ok: true, token: pushToken, provider, user_id: regUserId };
    };

    // Token may rotate without a login (restore, OS/provider maintenance).
    // Re-enter registerNative so each callback obtains fresh auth, locale and
    // installation metadata rather than reusing this invocation's snapshot.
    if (!nativeTokenListenerBound && typeof Notifications.addPushTokenListener === 'function') {
      nativeTokenListenerBound = true;
      Notifications.addPushTokenListener((event) => {
        if (nativeRegistrationSuspended) return;
        const eventToken = typeof event?.data === 'string' ? event.data : null;
        if (!eventToken) return;
        if (nativeRegistrationInFlight) {
          // Do not turn a callback that repeats the token we are currently
          // registering into an immediate retry loop (notably on endpoint
          // errors such as 404). A genuine rotation is coalesced once.
          if (nativeRegistrationTokenInFlight) {
            if (eventToken === nativeRegistrationTokenInFlight) return;
            // During a trailing registration, Expo can replay the previous
            // token while getDevicePushTokenAsync() is still settling. Do not
            // replace the explicit rotated token with the last attempted one.
            if (nativeRegistrationTokenOverrideInFlight
              && (eventToken === nativeRegistrationLastAttempt?.token
                || nativeRegistrationReplacedTokensInFlight.includes(eventToken))) return;
            nativeLatestTokenEvent = eventToken;
            nativeRegistrationQueued = true;
            nativeRegistrationQueuedToken = eventToken;
          } else {
            // The getter has not exposed its token yet. Keep only the latest
            // callback snapshot; it is consumed when the getter settles.
            nativeLatestTokenEvent = eventToken;
          }
          return;
        }
        const previous = nativeRegistrationLastAttempt;
        if (previous?.token === eventToken && previous.locale === getLanguage()) {
          // SDK Android посылает onNewToken даже после resolve своего getter.
          // Сетевой dedup ниже слишком поздний: новый getter снова породит событие.
          const eventGeneration = nativeRegistrationGeneration;
          storage.get(TOKEN_KEY).then(currentAuth => {
            if (nativeRegistrationSuspended || eventGeneration !== nativeRegistrationGeneration) return;
            if (previous === nativeRegistrationLastAttempt && previous.locale === getLanguage()
              && previous.authFingerprint === authContextFingerprint(currentAuth || '')
              && (previous.result.ok || Date.now() - previous.at < NATIVE_REGISTRATION_FAILURE_COOLDOWN_MS)) return;
            // Запущенная за время чтения новая регистрация уже владеет контекстом.
            if (nativeRegistrationInFlight) return;
            nativeLatestTokenEvent = eventToken;
            this.registerNative({ tokenOverride: eventToken }).catch(() => {});
          }).catch(() => {});
          return;
        }
        nativeLatestTokenEvent = eventToken;
        this.registerNative({ tokenOverride: eventToken }).catch(() => {});
      });
    }

    let nativeResult = null;
    try {
      let nativeTokenData = null;
      try {
        nativeTokenData = await Notifications.getDevicePushTokenAsync();
      } catch (e) {
        dbg('getDevicePushTokenAsync failed', String(e));
      }
      // Expo may emit the rotated token while its getter still returns a
      // stale value. Consume that event exactly once and register its token;
      // leaving it cached would queue the same trailing call forever.
      const tokenEvent = nativeLatestTokenEvent;
      nativeLatestTokenEvent = null;
      const nativeToken = tokenEvent || tokenOverride || nativeTokenData?.data;
      if (nativeToken) {
        nativeRegistrationTokenInFlight = nativeToken;
        // Events consumed above belong to this write. Only a later event can
        // schedule one trailing write.
        nativeRegistrationQueued = false;
        nativeRegistrationQueuedToken = null;
        dbg('native token', nativeTokenData?.type, _maskToken(nativeToken)); // P0-1: не логируем токен целиком
        const nativeProvider = Platform.OS === 'android' ? 'fcm' : 'apns';
        const authFingerprint = authContextFingerprint(authToken || '');
        const sameContext = nativeRegistrationLastAttempt?.token === nativeToken
          && nativeRegistrationLastAttempt?.authFingerprint === authFingerprint
          && nativeRegistrationLastAttempt?.locale === locale
          && nativeRegistrationLastAttempt?.provider === nativeProvider;
        if (sameContext && !forceRetry) {
          const lastAttempt = nativeRegistrationLastAttempt;
          if (lastAttempt.result.ok
            || Date.now() - lastAttempt.at < NATIVE_REGISTRATION_FAILURE_COOLDOWN_MS) {
            return lastAttempt.result;
          }
        }

        if (!sameContext) clearNativeRegistrationRetry();
        nativeResult = await registerToken({ pushToken: nativeToken, provider: nativeProvider });
        // A response that settles during logout belongs to the invalidated
        // auth generation. Do not cache it or schedule a transient retry.
        if (nativeRegistrationSuspended || generation !== nativeRegistrationGeneration) {
          return nativeResult;
        }
        const previousRetries = sameContext
          && Date.now() - nativeRegistrationLastAttempt.at < NATIVE_REGISTRATION_FAILURE_COOLDOWN_MS
          ? (nativeRegistrationLastAttempt.retries || 0)
          : 0;
        nativeRegistrationLastAttempt = {
          token: nativeToken,
          authFingerprint,
          locale,
          provider: nativeProvider,
          result: nativeResult,
          retries: previousRetries,
          at: Date.now(),
        };
        if (nativeResult.ok) await storage.set(NATIVE_TOKEN_KEY, nativeToken);
        if (isTransientNativeRegistrationFailure(nativeResult)) {
          const retryIndex = previousRetries;
          const delay = NATIVE_REGISTRATION_RETRY_DELAYS_MS[retryIndex];
          if (delay !== undefined) {
            nativeRegistrationLastAttempt.retries = retryIndex + 1;
            clearNativeRegistrationRetry();
            nativeRegistrationRetryTimer = setTimeout(() => {
              nativeRegistrationRetryTimer = null;
              const last = nativeRegistrationLastAttempt;
              if (last?.token === nativeToken && last?.authFingerprint === authFingerprint && last?.provider === nativeProvider) {
                storage.get(TOKEN_KEY).then((currentAuthToken) => {
                  if (authContextFingerprint(currentAuthToken || '') === authFingerprint) {
                    this.registerNative({ forceRetry: true }).catch(() => {});
                  }
                }).catch(() => {});
              }
            }, delay);
          }
        }
      }
    } catch (e) {
      dbg('native registration block failed', String(e));
    }

    if (nativeResult?.ok) {
      return {
        ok: true,
        token: nativeResult.token,
        user_id: nativeResult.user_id,
        native_token: nativeResult.token,
        native_provider: nativeResult.provider,
      };
    }
    return nativeResult || { ok: false, reason: 'no_native_token' };
  },

  // ── Единый автозапуск: web.subscribe() если PWA, иначе registerNative() ──
  async refreshLocale() {
    // Переключение языка не должно открывать новый системный запрос разрешения.
    if (this.isNative() && await this.nativePermission() !== 'granted') {
      return { ok: false, reason: 'permission_required' };
    }
    return this.autoRegister();
  },

  async autoRegister() {
    if (this.isSupported()) return this.subscribe({ requestPermission: false });
    if (this.isNative()) return this.registerNative();
    return { ok: false, reason: 'unsupported' };
  },
};
