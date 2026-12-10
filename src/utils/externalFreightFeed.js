import { API_BASE } from '../config/env';
import Constants from 'expo-constants';
import { storage } from './storage';
import { authedFetch } from './authEvents';

const extra = Constants?.expoConfig?.extra;
// Нативный манифест TEST и манифест релизного кандидата используют разные ключи.
const configuredFeedFlag = extra?.urtruckExternalFreightEnabled ?? extra?.urtruckExternalFreightFeedEnabled;
const envFeedFlag = process.env.EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED;
export const EXTERNAL_FREIGHT_ENABLED = [configuredFeedFlag, envFeedFlag]
  .some(value => String(value || '').toLowerCase() === 'true');

function queryString(values = {}) {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  });
  return params.toString();
}

async function request(path, { signal, method = 'GET', body, isCurrent } = {}) {
  const token = await storage.get('ur_reg_token');
  if (isCurrent && !isCurrent()) return { ok: false, error: 'session_changed' };
  if (!token) return { ok: false, status: 401, error: 'auth_required' };
  try {
    const response = await authedFetch(`${API_BASE}/external-freight${path}`, {
      method,
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, ...data } : { ok: false, status: response.status, error: data?.detail?.error || data?.detail || 'server_error' };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return { ok: false, error: 'network_error' };
  }
}

export const externalFreightAPI = {
  count(signal, isCurrent) {
    return request('/count?include_carriers=true', { signal, isCurrent });
  },
  async list(filters = {}, signal) {
    const query = queryString({ ...filters, include_carriers: true });
    const result = await request(query ? `?${query}` : '', { signal });
    const { loading_from: from, loading_to: to } = filters;
    if (result.ok && (from || to) && (
      result.loading_range?.from !== (from || null) || result.loading_range?.to !== (to || null)
    )) return { ok: false, error: 'loading_filter_unavailable' };
    return result;
  },
  bookmark(id, saved, signal, isCurrent) {
    return request(`/${encodeURIComponent(id)}/bookmark`, { method: saved ? 'PUT' : 'DELETE', signal, isCurrent });
  },
  event(name) {
    return request('/events', { method: 'POST', body: { name } }).catch(() => ({ ok: false }));
  },
};
