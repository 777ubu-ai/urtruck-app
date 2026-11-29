import { storage } from './storage';

const memory = new Map();

function hash(value) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(36);
}

export function marketFeedCacheKey(role, userId, filters) {
  return `ur_market_feed_v1_${role}_${hash(String(userId || 'anonymous'))}_${hash(JSON.stringify(filters || {}))}`;
}

export async function readMarketFeedCache(key, { sort = 'newest' } = {}) {
  if (memory.has(key)) return memory.get(key);
  const raw = await storage.get(key);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value?.items) || !Number.isInteger(value?.nextOffset) && typeof value?.nextOffset !== 'string' && value?.nextOffset !== null) return null;
    // Старый кэш мог быть отсортирован по дате продления. При автономном
    // показе известные исходные даты идут первыми, неизвестные — по ID.
    // Курсор прежнего порядка нельзя использовать с новой сортировкой.
    if (value.orderingVersion !== 2) {
      const published = item => {
        const raw = item.originalPublishedAt;
        if (!raw) return null;
        const text = String(raw);
        const utc = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text) ? `${text.replace(' ', 'T')}Z` : text;
        const parsed = Date.parse(utc);
        return Number.isFinite(parsed) ? parsed : null;
      };
      if (sort === 'newest') value.items = [...value.items].sort((a, b) => {
        const left = published(a), right = published(b);
        if (left !== right) return left === null ? 1 : right === null ? -1 : right - left;
        const aid = String(a.id), bid = String(b.id);
        return aid === bid ? 0 : aid < bid ? 1 : -1;
      });
      value.nextOffset = null;
      value.loadedOffset = 0;
    }
    memory.set(key, value);
    return value;
  } catch {
    return null;
  }
}

export async function writeMarketFeedCache(key, value) {
  if (!key || !Array.isArray(value?.items)) return;
  const snapshot = { ...value, orderingVersion: 2 };
  memory.set(key, snapshot);
  await storage.set(key, JSON.stringify(snapshot));
}
