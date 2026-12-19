import { storage } from './storage';
import { API_BASE } from '../config/env';
import { authedFetch } from './authEvents';

const base = API_BASE + '/expense-workspace';
const query = (values = {}) => {
  const parts = Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== '');
  return parts.length ? '?' + parts.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') : '';
};
async function request(path, method = 'GET', body) {
  try {
    const token = await storage.get('ur_reg_token');
    if (!token) return { ok: false, status: 401 };
    const response = await authedFetch(base + path, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (await storage.get('ur_reg_token') !== token) return { ok: false, stale: true };
    return { ...data, ok: response.ok, status: response.status };
  } catch { return { ok: false, status: 0 }; }
}
export const workspaceAPI = {
  summary: (filters = {}) => request('/summary' + query(filters)),
  contexts: (q = '', offset = 0, mode) => request('/contexts' + query({ q, offset, mode })),
  vehicles: mode => request('/vehicles' + query({ mode })),
  saveVehicle: body => request('/vehicles', 'POST', body),
  privateTrip: body => request('/private-trips', 'POST', body),
  resolveDeal: id => request('/resolve-deal/' + encodeURIComponent(id)),
  entries: (kind, id, offset = 0, filters = {}) => request('/entries' + query({ kind, context_id: id, offset, ...filters })),
  save: (body, id) => request('/entries' + (id ? '/' + encodeURIComponent(id) : ''), id ? 'PUT' : 'POST', body),
  remove: (id, version) => request('/entries/' + encodeURIComponent(id) + query({ version }), 'DELETE'),
  receipt: id => request('/entries/' + encodeURIComponent(id) + '/receipt'),
  movementReceipt: (id, mode) => request('/movements/' + encodeURIComponent(id) + '/receipt' + query({ mode })),
  revenue: body => request('/revenue', 'PUT', body),
  obligation: body => request('/obligations', 'PUT', body),
  movements: (offset = 0, limit = 50, filters = {}) => request('/movements' + query({ offset, limit, ...filters })),
  journal: (offset = 0, limit = 50, filters = {}) => request('/journal' + query({ offset, limit, ...filters })),
  saveMovement: (body, id) => request('/movements' + (id ? '/' + encodeURIComponent(id) : ''), id ? 'PUT' : 'POST', body),
  updateMovement: (id, body) => request('/movements/' + encodeURIComponent(id), 'PUT', body),
  removeMovement: (id, version, mode) => request('/movements/' + encodeURIComponent(id) + query({ version, mode }), 'DELETE'),
};
