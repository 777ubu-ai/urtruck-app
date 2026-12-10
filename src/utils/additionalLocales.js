import tr from './locales/tr.js';
import uz from './locales/uz.js';
import ky from './locales/ky.js';
import tg from './locales/tg.js';
import be from './locales/be.js';
import { ADDITIONAL_LANGUAGE_CODES, localeForLanguage } from './languages.js';

const catalogs = { TR: tr, UZ: uz, KY: ky, TG: tg, BE: be };
export const ADDITIONAL_TRANSLATIONS = Object.fromEntries(
  ADDITIONAL_LANGUAGE_CODES.map(code => [code, catalogs[code].common]),
);

// Только статические строки интерфейса. Пользовательские сообщения и данные
// через этот адаптер не переводятся и не отправляются во внешние сервисы.
export function localizeUiText(value, language) {
  const code = String(language).toUpperCase();
  const catalog = catalogs[code];
  if (!catalog || typeof value !== 'string' || !value.trim()) return value;
  if (/^(?:ru|en|kk|zh)-(?:RU|US|GB|KZ|CN)$/.test(value)) return localeForLanguage(code);
  return Object.prototype.hasOwnProperty.call(catalog.phrases, value) ? catalog.phrases[value] : value;
}

// Для новых строк, которых ещё нет в словаре, используем английский текст.
export function localizedCopy(copy, lang) {
  if (!copy) return undefined;
  const catalog = catalogs[lang];
  if (copy[lang] !== undefined) return copy[lang];
  return catalog?.phrases[copy.RU] ?? copy.EN ?? copy.RU;
}

export function localizeUiTemplate(parts, values, language) {
  const key = parts.map((part, index) => part + (index < values.length ? `{_v${index}}` : '')).join('');
  return localizeUiText(key, language).replace(/\{_v(\d+)\}/g, (_, index) => String(values[Number(index)]));
}

const expanded = new WeakMap();
// Существующие RU/KK/EN/ZH объекты сохраняются без изменения. Новые языки
// используют тот же набор полей, включая вложенные формы и календарные массивы.
export function withAdditionalLanguages(copy) {
  if (expanded.has(copy)) return expanded.get(copy);
  const base = copy.RU ?? copy.EN;
  if (base == null) return copy;
  const visit = (value, fallback, code) => {
    if (Array.isArray(value)) return value.map((item, index) => visit(item, fallback?.[index], code));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item, fallback?.[key], code)]));
    }
    if (typeof value === 'function') {
      return (...args) => visit(value(...args), typeof fallback === 'function' ? fallback(...args) : undefined, code);
    }
    const translated = localizeUiText(value, code);
    return translated !== value ? translated : fallback ?? value;
  };
  const result = { ...copy };
  for (const code of ADDITIONAL_LANGUAGE_CODES) result[code] = visit(base, copy.EN, code);
  expanded.set(copy, result);
  return result;
}

// Подключение к уже существующим именованным словарям без переписывания их
// исходных четырёх локалей и без потери вложенных карт статусов/типов кузова.
export function withAdditionalLanguageTree(value) {
  if (!value || typeof value !== 'object') return value;
  if (('RU' in value && 'EN' in value) || ('EN' in value && 'KK' in value && 'ZH' in value)) return withAdditionalLanguages(value);
  if (Array.isArray(value)) return value.map(withAdditionalLanguageTree);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withAdditionalLanguageTree(item)]));
}
