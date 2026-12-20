// Универсальный storage: AsyncStorage для mobile, localStorage для web.
//
// I6 (security): чувствительные ключи (Bearer-токен сессии) на mobile хранятся
// в expo-secure-store (Keychain/Keystore, аппаратное шифрование), а не в
// открытом AsyncStorage. Роутинг спрятан ВНУТРИ storage.get/set/remove —
// поэтому все существ(~10) вызовы `storage.get('ur_reg_token')` апгрейдятся
// прозрачно, без риска рассинхронизации read/write между разными хранилищами.
//
// Гарантия безопасности изменения: любой сбой SecureStore (недоступен, ошибка)
// откатывается на AsyncStorage — поведение НИКОГДА не хуже прежнего. На web
// SecureStore недоступен → используется localStorage, как и раньше.
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';

const isWeb = Platform.OS === 'web';
const namespace = Constants?.expoConfig?.extra?.urtruckBuildFlavor === 'testflight-isolated' ? 'testflight_20261220.' : '';
const scoped = key => namespace + key;
const ownKeys = keys => namespace ? keys.filter(k => k.startsWith(namespace)).map(k => k.slice(namespace.length)) : keys.filter(k => !k.startsWith('testflight_20261220.'));
const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

// Ключи с bearer-данными, которые держим в SecureStore на mobile.
// Pending-switch содержит старый bearer и operation_id и остаётся в лимите
// SecureStore (2 КБ), чтобы пережить перезапуск без открытого bearer в storage.
const SECURE_KEYS = new Set(['ur_reg_token', 'ur_pending_logout_token', 'ur_pending_profile_switch']);

// expo-secure-store входит в Expo Go и линкуется EAS из package.json. На web /
// в окружении без модуля require бросит — тогда nativeSecure остаётся null и
// работает обычный AsyncStorage-путь.
let SecureStore = null;
if (isNative) {
  try { SecureStore = require('expo-secure-store'); } catch { SecureStore = null; }
}
const secureReady = () => !!(SecureStore && typeof SecureStore.getItemAsync === 'function');
const useSecure = (key) => isNative && SECURE_KEYS.has(key) && secureReady();

// Базовый (несекьюрный) слой — прежнее поведение.
async function baseGet(key) {
  if (isWeb) return typeof window !== 'undefined' ? window.localStorage.getItem(scoped(key)) : null;
  return await AsyncStorage.getItem(scoped(key));
}
async function baseSet(key, value) {
  if (isWeb) { if (typeof window !== 'undefined') window.localStorage.setItem(scoped(key), value); return; }
  await AsyncStorage.setItem(scoped(key), value);
}
async function baseRemove(key) {
  if (isWeb) { if (typeof window !== 'undefined') window.localStorage.removeItem(scoped(key)); return; }
  await AsyncStorage.removeItem(scoped(key));
}

export const storage = {
  async get(key) {
    try {
      if (useSecure(key)) {
        try {
          const v = await SecureStore.getItemAsync(scoped(key));
          if (v != null) return v;
          // Одноразовая миграция старого токена из AsyncStorage → SecureStore,
          // чтобы уже вошедшие пользователи не разлогинились после обновления.
          const legacy = await AsyncStorage.getItem(scoped(key));
          if (legacy != null) {
            try { await SecureStore.setItemAsync(scoped(key), legacy); } catch {}
            try { await AsyncStorage.removeItem(scoped(key)); } catch {}
            return legacy;
          }
          return null;
        } catch {
          return await baseGet(key);  // SecureStore сбойнул → откат
        }
      }
      return await baseGet(key);
    } catch { return null; }
  },
  async set(key, value) {
    try {
      if (useSecure(key)) {
        try { await SecureStore.setItemAsync(scoped(key), value); return; }
        catch { return await baseSet(key, value); }
      }
      await baseSet(key, value);
    } catch {}
  },
  async remove(key) {
    try {
      if (useSecure(key)) {
        try { await SecureStore.deleteItemAsync(scoped(key)); } catch {}
        // На всякий случай чистим и legacy-копию в AsyncStorage.
        try { await AsyncStorage.removeItem(scoped(key)); } catch {}
        return;
      }
      await baseRemove(key);
    } catch {}
  },

  /** Блок 2 аудита (P1-5): удалить ВСЕ ключи с данным префиксом — нужно
   * для logout-очистки динамических per-room/per-form ключей (черновики
   * `ur_draft_<id>` и т.п.), у которых нет фиксированного набора имён и
   * их нельзя перечислить заранее через storage.remove(key). Секьюрные
   * ключи (SECURE_KEYS) сюда никогда не попадают — префикс `ur_draft_`/
   * прочие пользовательские кэши в SecureStore не хранятся. */
  async removeByPrefix(prefix) {
    try {
      let keys = [];
      if (isWeb) {
        if (typeof window === 'undefined') return;
        keys = Object.keys(window.localStorage);
      } else {
        keys = await AsyncStorage.getAllKeys();
      }
      const toRemove = ownKeys(keys).filter((k) => k.startsWith(prefix));
      await Promise.all(toRemove.map((k) => this.remove(k)));
    } catch {}
  },
};

// Для очередей потеря записи недопустима: ошибки хранилища идут вызывающему
// коду. Обычный UI storage сохраняет прежний best-effort контракт.
export const durableStorage = {
  get: baseGet,
  set: baseSet,
  remove: baseRemove,
  async keys() {
    if (isWeb) return typeof window === 'undefined' ? [] : ownKeys(Object.keys(window.localStorage));
    return ownKeys(await AsyncStorage.getAllKeys());
  },
};
