"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  LIMITS: () => LIMITS,
  MonitorRoot: () => MonitorRoot,
  SDK_VERSION: () => SDK_VERSION,
  UrMonitor: () => UrMonitor
});
module.exports = __toCommonJS(index_exports);

// src/rn/UrMonitor.ts
var import_react_native = require("react-native");

// src/core/event-contract-v1.json
var event_contract_v1_default = {
  contract: "urtruck-monitor-events",
  schema_versions: [1],
  identifier_pattern: "[a-z0-9][a-z0-9_.:-]{0,63}",
  version_pattern: "[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}",
  max_metadata_keys: 12,
  top_level_fields: ["app_version", "coordinates", "element_id", "event_id", "event_type", "installation_id", "layout_version", "metadata", "platform", "schema_version", "screen_id", "sequence", "session_id", "timestamp", "user_id", "viewport"],
  event_types: {
    app_background: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        foreground_duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        }
      }
    },
    app_foreground: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        background_duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        }
      }
    },
    app_open: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        cold_start: {
          type: "boolean"
        },
        os_version: {
          type: "version"
        },
        sdk_version: {
          type: "version"
        }
      }
    },
    application_crash: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        error_category: {
          type: "enum",
          values: ["js", "native", "network", "render", "state", "unknown"]
        },
        error_code: {
          type: "identifier"
        }
      }
    },
    application_error: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        error_category: {
          type: "enum",
          values: ["js", "native", "network", "render", "state", "unknown"]
        },
        error_code: {
          type: "identifier"
        },
        fatal: {
          type: "boolean"
        }
      }
    },
    config_received: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        applied: {
          type: "boolean"
        },
        config_version: {
          type: "integer",
          min: 0,
          max: 2147483647
        },
        reason: {
          type: "enum",
          values: ["emergency_stop", "expired", "invalid", "ok", "unsupported"]
        }
      }
    },
    double_tap: {
      screen_id_required: true,
      gesture: true,
      coordinates_required: true,
      metadata: {}
    },
    heartbeat: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        interval_seconds: {
          type: "integer",
          min: 1,
          max: 3600
        }
      }
    },
    long_press: {
      screen_id_required: true,
      gesture: true,
      coordinates_required: true,
      metadata: {
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        }
      }
    },
    navigation: {
      screen_id_required: true,
      gesture: false,
      coordinates_required: false,
      metadata: {
        from_screen_id: {
          type: "identifier"
        },
        method: {
          type: "enum",
          values: ["back", "deeplink", "modal", "pop", "push", "replace", "tab", "unknown"]
        }
      }
    },
    network_error: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        },
        endpoint_id: {
          type: "identifier"
        },
        error_category: {
          type: "enum",
          values: ["cancelled", "connection", "dns", "http_4xx", "http_5xx", "offline", "timeout", "tls", "unknown"]
        },
        method: {
          type: "enum",
          values: ["DELETE", "GET", "PATCH", "POST", "PUT"]
        },
        status_code: {
          type: "integer",
          min: 100,
          max: 599
        }
      }
    },
    network_request: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        },
        endpoint_id: {
          type: "identifier"
        },
        method: {
          type: "enum",
          values: ["DELETE", "GET", "PATCH", "POST", "PUT"]
        },
        size_bucket: {
          type: "enum",
          values: ["l", "m", "s", "xl", "xs"]
        },
        status_code: {
          type: "integer",
          min: 100,
          max: 599
        }
      }
    },
    performance_sample: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        metric: {
          type: "enum",
          values: ["fps", "js_thread_lag_ms", "memory_mb", "startup_ms"]
        },
        value: {
          type: "number",
          min: 0,
          max: 1e6
        }
      }
    },
    screen_exit: {
      screen_id_required: true,
      gesture: false,
      coordinates_required: false,
      metadata: {
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        },
        max_scroll_depth: {
          type: "number",
          min: 0,
          max: 1
        }
      }
    },
    screen_load: {
      screen_id_required: true,
      gesture: false,
      coordinates_required: false,
      metadata: {
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        },
        phase: {
          type: "enum",
          values: ["data_loaded", "first_render", "interactive"]
        }
      }
    },
    screen_view: {
      screen_id_required: true,
      gesture: false,
      coordinates_required: false,
      metadata: {
        previous_screen_id: {
          type: "identifier"
        }
      }
    },
    scroll: {
      screen_id_required: true,
      gesture: false,
      coordinates_required: false,
      metadata: {
        container_id: {
          type: "identifier"
        },
        depth: {
          type: "number",
          min: 0,
          max: 1
        },
        direction: {
          type: "enum",
          values: ["down", "left", "right", "up"]
        }
      }
    },
    sdk_status: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        dropped_events: {
          type: "integer",
          min: 0,
          max: 1e6
        },
        os_version: {
          type: "version"
        },
        queue_size: {
          type: "integer",
          min: 0,
          max: 1e6
        },
        sdk_version: {
          type: "version"
        },
        status: {
          type: "enum",
          values: ["circuit_open", "disabled_by_config", "emergency_stop", "error", "queue_full", "restricted_mode", "started", "stopped"]
        }
      }
    },
    session_end: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        },
        reason: {
          type: "enum",
          values: ["app_terminated", "background_timeout", "explicit", "unknown"]
        }
      }
    },
    session_start: {
      screen_id_required: false,
      gesture: false,
      coordinates_required: false,
      metadata: {
        reason: {
          type: "enum",
          values: ["cold_start", "new_installation", "resume_after_timeout", "unknown"]
        }
      }
    },
    swipe: {
      screen_id_required: true,
      gesture: true,
      coordinates_required: true,
      metadata: {
        direction: {
          type: "enum",
          values: ["down", "left", "right", "up"]
        },
        duration_ms: {
          type: "integer",
          min: 0,
          max: 864e5
        },
        end_x: {
          type: "number",
          min: 0,
          max: 1
        },
        end_y: {
          type: "number",
          min: 0,
          max: 1
        }
      }
    },
    tap: {
      screen_id_required: true,
      gesture: true,
      coordinates_required: true,
      metadata: {
        target_type: {
          type: "enum",
          values: ["button", "card", "icon", "link", "list_item", "tab", "toggle", "unknown"]
        }
      }
    }
  }
};

// src/core/contract.ts
var TYPES = event_contract_v1_default.event_types;
var TOP = new Set(event_contract_v1_default.top_level_fields);
var IDENTIFIER = new RegExp(`^${event_contract_v1_default.identifier_pattern}$`);
var VERSION = new RegExp(`^${event_contract_v1_default.version_pattern}$`);
var MAX_METADATA = event_contract_v1_default.max_metadata_keys;
var USER_ID = /^[A-Za-z0-9_-]{8,64}$/;
var EVENT_TYPES = Object.keys(TYPES);
function validateEvent(e) {
  var _a2, _b2, _c, _d, _e, _f;
  for (const k of Object.keys(e)) {
    if (!TOP.has(k)) return `unknown_field:${k}`;
  }
  const spec = TYPES[e.event_type];
  if (!spec) return "unknown_event_type";
  if (!USER_ID.test(e.user_id) || /^\d+$/.test(e.user_id)) return "invalid_user_id";
  if (!VERSION.test(e.app_version)) return "invalid_app_version";
  if (!Number.isInteger(e.sequence) || e.sequence < 1) return "invalid_sequence";
  if (spec.screen_id_required && !e.screen_id) return "screen_id_required";
  if (e.screen_id !== void 0 && !IDENTIFIER.test(e.screen_id)) return "invalid_screen_id";
  if (e.element_id !== void 0 && (!spec.gesture || !IDENTIFIER.test(e.element_id))) return "invalid_element_id";
  if (e.layout_version !== void 0 && !VERSION.test(e.layout_version)) return "invalid_layout_version";
  if (spec.coordinates_required && !e.coordinates) return "coordinates_required";
  if (e.coordinates) {
    if (!spec.gesture || !e.viewport) return "coordinates_not_allowed";
    const { x: x2, y } = e.coordinates;
    if (!(x2 >= 0 && x2 <= 1 && y >= 0 && y <= 1)) return "invalid_coordinates";
  }
  const md = (_a2 = e.metadata) != null ? _a2 : {};
  const keys = Object.keys(md);
  if (keys.length > MAX_METADATA) return "too_many_metadata_keys";
  for (const k of keys) {
    const rule = spec.metadata[k];
    if (!rule) return `metadata_key_not_allowed:${k}`;
    const v = md[k];
    switch (rule.type) {
      case "integer":
        if (typeof v !== "number" || !Number.isInteger(v) || v < ((_b2 = rule.min) != null ? _b2 : -Infinity) || v > ((_c = rule.max) != null ? _c : Infinity)) return `invalid_metadata:${k}`;
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v) || v < ((_d = rule.min) != null ? _d : -Infinity) || v > ((_e = rule.max) != null ? _e : Infinity)) return `invalid_metadata:${k}`;
        break;
      case "boolean":
        if (typeof v !== "boolean") return `invalid_metadata:${k}`;
        break;
      case "enum":
        if (typeof v !== "string" || !((_f = rule.values) == null ? void 0 : _f.includes(v))) return `invalid_metadata:${k}`;
        break;
      case "identifier":
        if (typeof v !== "string" || !IDENTIFIER.test(v)) return `invalid_metadata:${k}`;
        break;
      case "version":
        if (typeof v !== "string" || !VERSION.test(v)) return `invalid_metadata:${k}`;
        break;
      default:
        return `invalid_metadata:${k}`;
    }
  }
  return null;
}

// src/core/ids.ts
function uuid(random = Math.random) {
  const bytes = new Uint8Array(16);
  const c = globalThis.crypto;
  if ((c == null ? void 0 : c.getRandomValues) && random === Math.random) {
    c.getRandomValues(bytes);
  } else {
    for (let i2 = 0; i2 < 16; i2++) bytes[i2] = Math.floor(random() * 256) & 255;
  }
  bytes[6] = bytes[6] & 15 | 64;
  bytes[8] = bytes[8] & 63 | 128;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function fnv1a(text) {
  let h = 2166136261;
  for (let i2 = 0; i2 < text.length; i2++) {
    h ^= text.charCodeAt(i2);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return h >>> 0;
}
function sha256Hex(message) {
  const K = new Uint32Array([
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ]);
  const bytes = utf8(message);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(bytes.length + 9 + 63 >> 6 << 6);
  padded.set(bytes);
  padded[bytes.length] = 128;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296));
  const H = new Uint32Array([1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225]);
  const W = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i2 = 0; i2 < 16; i2++) W[i2] = view.getUint32(off + i2 * 4);
    for (let i2 = 16; i2 < 64; i2++) {
      const s0 = rotr(W[i2 - 15], 7) ^ rotr(W[i2 - 15], 18) ^ W[i2 - 15] >>> 3;
      const s1 = rotr(W[i2 - 2], 17) ^ rotr(W[i2 - 2], 19) ^ W[i2 - 2] >>> 10;
      W[i2] = W[i2 - 16] + s0 + W[i2 - 7] + s1 >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i2 = 0; i2 < 64; i2++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = e & f ^ ~e & g;
      const t1 = h + S1 + ch + K[i2] + W[i2] >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = a & b ^ a & c ^ b & c;
      const t2 = S0 + maj >>> 0;
      h = g;
      g = f;
      f = e;
      e = d + t1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 >>> 0;
    }
    H[0] += a;
    H[1] += b;
    H[2] += c;
    H[3] += d;
    H[4] += e;
    H[5] += f;
    H[6] += g;
    H[7] += h;
  }
  return Array.from(H, (x2) => x2.toString(16).padStart(8, "0")).join("");
}
function rotr(x2, n) {
  return x2 >>> n | x2 << 32 - n;
}
function utf8(text) {
  const out = [];
  for (let i2 = 0; i2 < text.length; i2++) {
    let c = text.charCodeAt(i2);
    if (c >= 55296 && c <= 56319 && i2 + 1 < text.length) {
      const d = text.charCodeAt(i2 + 1);
      if (d >= 56320 && d <= 57343) {
        c = 65536 + (c - 55296 << 10) + (d - 56320);
        i2++;
      }
    }
    if (c < 128) out.push(c);
    else if (c < 2048) out.push(192 | c >> 6, 128 | c & 63);
    else if (c < 65536) out.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
    else out.push(240 | c >> 18, 128 | c >> 12 & 63, 128 | c >> 6 & 63, 128 | c & 63);
  }
  return new Uint8Array(out);
}

// src/core/limits.ts
var SDK_VERSION = "0.3.0";
var LIMITS = {
  /** Sending interval bounds (remote config: batch_interval_seconds). */
  minBatchIntervalMs: 5e3,
  maxBatchIntervalMs: 3e5,
  defaultBatchIntervalMs: 15e3,
  /** Events per HTTP batch (server accepts up to 200). */
  maxBatchSize: 100,
  defaultBatchSize: 50,
  /** Compressed request body; a larger batch is split. Server limit: 512 KB compressed / 2 MB raw. */
  maxPayloadBytes: 256 * 1024,
  /** Local queue: oldest events are dropped beyond these limits. */
  maxQueueEvents: 2e3,
  maxQueueBytes: 1e6,
  /** Events older than this are discarded instead of sent. */
  maxEventAgeMs: 7 * 24 * 3600 * 1e3,
  /** Sending attempts per event before it is dropped. */
  maxAttempts: 8,
  /** Exponential backoff with full jitter between failed sends. */
  backoffBaseMs: 2e3,
  backoffMaxMs: 5 * 6e4,
  /** Collection rate cap (remote config: max_events_per_minute). */
  maxEventsPerMinute: 600,
  defaultEventsPerMinute: 300,
  /** Heartbeat only while the app is in the foreground. */
  minHeartbeatMs: 15e3,
  maxHeartbeatMs: 6e5,
  /** Remote config: refreshed periodically and on foreground; TTL bounds. */
  configRefreshMs: 15 * 6e4,
  minConfigTtlMs: 5 * 6e4,
  maxConfigTtlMs: 7 * 24 * 3600 * 1e3,
  /** Network timeouts for the SDK's own requests. */
  requestTimeoutMs: 15e3,
  /** A session ends after this long in the background (matches the Monitor default). */
  sessionTimeoutMs: 30 * 6e4,
  /** Persisting the queue is debounced. */
  persistDebounceMs: 2e3
};

// src/core/config.ts
var SENSORS = [
  "touch",
  "element",
  "screen",
  "navigation",
  "scroll",
  "session",
  "lifecycle",
  "network",
  "error",
  "performance",
  "device",
  "heartbeat"
];
var SAFE_CONFIG = {
  configVersion: 0,
  enabled: false,
  emergencyStop: false,
  killSwitch: false,
  samplingRate: 0,
  batchIntervalMs: LIMITS.defaultBatchIntervalMs,
  batchSize: LIMITS.defaultBatchSize,
  heartbeatIntervalMs: 3e4,
  maxEventsPerMinute: LIMITS.defaultEventsPerMinute,
  sensors: Object.fromEntries(SENSORS.map((s) => [s, false])),
  screenPolicies: {},
  excludedScreens: [],
  targeting: null,
  issuedAt: 0,
  expiresAt: 0
};
var KNOWN = /* @__PURE__ */ new Set([
  "config_version",
  "enabled",
  "sampling_rate",
  "batch_interval_seconds",
  "batch_size",
  "ttl_seconds",
  "heartbeat_interval_seconds",
  "max_events_per_minute",
  "sensors",
  "screen_policies",
  "excluded_screens",
  "targeting",
  "issued_at",
  "expires_at",
  "emergency_stop",
  "kill_switch"
]);
var clamp = (v, min, max) => Math.min(max, Math.max(min, v));
var isInt = (v) => typeof v === "number" && Number.isInteger(v);
function parseConfig(raw, now) {
  var _a2, _b2, _c, _d;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, reason: "invalid", version: 0 };
  const r = raw;
  const version = isInt(r.config_version) && r.config_version >= 0 ? r.config_version : 0;
  for (const k of Object.keys(r)) {
    if (!KNOWN.has(k)) return { ok: false, reason: "unsupported", version };
  }
  if (!isInt(r.config_version) || r.config_version < 0) return { ok: false, reason: "invalid", version };
  if (typeof r.enabled !== "boolean") return { ok: false, reason: "invalid", version };
  if (r.emergency_stop !== void 0 && typeof r.emergency_stop !== "boolean") return { ok: false, reason: "invalid", version };
  if (r.kill_switch !== void 0 && typeof r.kill_switch !== "boolean") return { ok: false, reason: "invalid", version };
  if (!isInt(r.issued_at) || !isInt(r.expires_at) || r.expires_at <= r.issued_at) return { ok: false, reason: "invalid", version };
  if (r.expires_at <= now) return { ok: false, reason: "expired", version };
  const sampling = typeof r.sampling_rate === "number" && Number.isFinite(r.sampling_rate) ? clamp(r.sampling_rate, 0, 1) : null;
  const interval = isInt(r.batch_interval_seconds) ? r.batch_interval_seconds : null;
  const size2 = isInt(r.batch_size) ? r.batch_size : null;
  const heartbeat = isInt(r.heartbeat_interval_seconds) ? r.heartbeat_interval_seconds : 30;
  const rate = r.max_events_per_minute === void 0 ? LIMITS.defaultEventsPerMinute : isInt(r.max_events_per_minute) ? r.max_events_per_minute : null;
  if (sampling === null || interval === null || size2 === null || rate === null) return { ok: false, reason: "invalid", version };
  const sensorsRaw = r.sensors;
  if (typeof sensorsRaw !== "object" || sensorsRaw === null || Array.isArray(sensorsRaw)) return { ok: false, reason: "invalid", version };
  const sensors = {};
  for (const k of Object.keys(sensorsRaw)) {
    if (!SENSORS.includes(k)) return { ok: false, reason: "unsupported", version };
  }
  for (const s of SENSORS) {
    const v = sensorsRaw[s];
    if (v !== void 0 && typeof v !== "boolean") return { ok: false, reason: "invalid", version };
    sensors[s] = v === true;
  }
  const screenPolicies = {};
  const policies = (_a2 = r.screen_policies) != null ? _a2 : [];
  if (!Array.isArray(policies) || policies.length > 500) return { ok: false, reason: "invalid", version };
  for (const p of policies) {
    if (typeof p !== "object" || p === null) return { ok: false, reason: "invalid", version };
    const { screen_id: id, policy } = p;
    if (typeof id !== "string" || !IDENTIFIER.test(id) || policy !== "full" && policy !== "restricted" && policy !== "excluded") {
      return { ok: false, reason: "invalid", version };
    }
    screenPolicies[id] = policy;
  }
  const excluded = (_b2 = r.excluded_screens) != null ? _b2 : [];
  if (!Array.isArray(excluded) || excluded.length > 500 || excluded.some((x2) => typeof x2 !== "string" || !IDENTIFIER.test(x2))) {
    return { ok: false, reason: "invalid", version };
  }
  let targeting = null;
  if (r.targeting !== void 0 && r.targeting !== null) {
    const t = r.targeting;
    if (typeof t !== "object" || !Array.isArray(t.platforms) || t.platforms.length === 0 || t.platforms.some((p) => p !== "android" && p !== "ios")) return { ok: false, reason: "invalid", version };
    const min = (_c = t.min_app_version) != null ? _c : null;
    const max = (_d = t.max_app_version) != null ? _d : null;
    if (min !== null && (typeof min !== "string" || !VERSION.test(min)) || max !== null && (typeof max !== "string" || !VERSION.test(max))) {
      return { ok: false, reason: "invalid", version };
    }
    targeting = { platforms: t.platforms, minAppVersion: min, maxAppVersion: max };
  }
  return {
    ok: true,
    config: {
      configVersion: r.config_version,
      enabled: r.enabled,
      emergencyStop: r.emergency_stop === true,
      killSwitch: r.kill_switch === true,
      samplingRate: sampling,
      batchIntervalMs: clamp(interval * 1e3, LIMITS.minBatchIntervalMs, LIMITS.maxBatchIntervalMs),
      batchSize: clamp(size2, 1, LIMITS.maxBatchSize),
      heartbeatIntervalMs: clamp(heartbeat * 1e3, LIMITS.minHeartbeatMs, LIMITS.maxHeartbeatMs),
      maxEventsPerMinute: clamp(rate, 1, LIMITS.maxEventsPerMinute),
      sensors,
      screenPolicies,
      excludedScreens: excluded,
      targeting,
      issuedAt: r.issued_at,
      // never trust a TTL longer than the built-in maximum
      expiresAt: Math.min(r.expires_at, r.issued_at + LIMITS.maxConfigTtlMs, now + LIMITS.maxConfigTtlMs)
    }
  };
}
function compareVersions(a, b) {
  var _a2, _b2;
  const pa = a.split(/[.+_-]/);
  const pb = b.split(/[.+_-]/);
  for (let i2 = 0; i2 < Math.max(pa.length, pb.length); i2++) {
    const x2 = (_a2 = pa[i2]) != null ? _a2 : "0";
    const y = (_b2 = pb[i2]) != null ? _b2 : "0";
    const nx = Number(x2);
    const ny = Number(y);
    const c = Number.isFinite(nx) && Number.isFinite(ny) ? nx - ny : x2.localeCompare(y);
    if (c !== 0) return c < 0 ? -1 : 1;
  }
  return 0;
}
function collectionState(c, ctx) {
  if (c.killSwitch) return "killed";
  if (c.configVersion === 0) return "safe_mode";
  if (!c.enabled) return c.emergencyStop ? "emergency_stop" : "disabled";
  if (c.targeting) {
    if (!c.targeting.platforms.includes(ctx.platform)) return "not_targeted";
    if (c.targeting.minAppVersion && compareVersions(ctx.appVersion, c.targeting.minAppVersion) < 0) return "not_targeted";
    if (c.targeting.maxAppVersion && compareVersions(ctx.appVersion, c.targeting.maxAppVersion) > 0) return "not_targeted";
  }
  if (!inSample(ctx.installationId, c.samplingRate)) return "not_sampled";
  return "collecting";
}
function inSample(installationId, rate) {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return mix32(fnv1a(`sample:${installationId}`)) / 4294967296 < rate;
}

// src/core/privacy.ts
var SENSITIVE_TOKENS = /* @__PURE__ */ new Set([
  "otp",
  "sms",
  "code",
  "pin",
  "login",
  "signin",
  "logon",
  "auth",
  "password",
  "passcode",
  "phone",
  "reg",
  "chat",
  "chats",
  "doc",
  "docs",
  "passport",
  "selfie",
  "kyc",
  "identity",
  "card",
  "bank",
  "wallet",
  "invoice",
  "signature",
  "contract",
  "secret",
  "token",
  "recovery",
  "iin",
  "pay"
]);
var SENSITIVE_STEMS = ["regist", "messag", "document", "verif", "payment", "credential"];
var RANK = { full: 0, restricted: 1, excluded: 2 };
var stricter = (a, b) => RANK[a] >= RANK[b] ? a : b;
function screenPolicy(screenId, config, builtin = isSensitiveScreen) {
  var _a2;
  if (!screenId) return "restricted";
  if (config.excludedScreens.includes(screenId)) return "excluded";
  const configured = (_a2 = config.screenPolicies[screenId]) != null ? _a2 : "restricted";
  return builtin(screenId) ? stricter(configured, "restricted") : configured;
}
function isSensitiveScreen(screenId) {
  return screenId.split(/[_.:-]+/).some((t) => SENSITIVE_TOKENS.has(t) || SENSITIVE_STEMS.some((s) => t.startsWith(s)));
}
function toScreenId(routeName) {
  if (!routeName) return null;
  const id = routeName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_").replace(/^[^a-z0-9]+/, "").slice(0, 64);
  return IDENTIFIER.test(id) ? id : null;
}
function toElementId(raw) {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.toLowerCase().replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "id").replace(/[^\s@/-]+@[^\s@/-]+/g, "id").split(/[-_.:\s/]+/).filter(Boolean).map((p) => /\d{3,}/.test(p) || /^[0-9a-f]{8,}$/.test(p) || /^[0-9a-f]{4,}$/.test(p) && /\d/.test(p) || /@/.test(p) || p.length > 24 ? "id" : p.replace(/[^a-z0-9]/g, ""));
  const id = parts.filter(Boolean).join("-").replace(/(?:-id){2,}/g, "-id").slice(0, 64);
  return IDENTIFIER.test(id) ? id : null;
}
function toEndpointId(url, hostLabels = {}) {
  var _a2, _b2;
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)([^?#]*)/i.exec(url);
  if (!m) return "relative";
  const host = m[1].toLowerCase().replace(/^[^@]*@/, "").replace(/:\d+$/, "");
  const label = (_b2 = hostLabels[host]) != null ? _b2 : (_a2 = host.split(".").find((p) => /^[a-z][a-z-]{0,20}$/.test(p) && p !== "www")) != null ? _a2 : "host";
  const segments = m[2].split("/").filter(Boolean).slice(0, 6).map((s) => {
    var _a3;
    let seg = s;
    try {
      seg = decodeURIComponent(s);
    } catch {
    }
    seg = seg.toLowerCase();
    const digits = ((_a3 = seg.match(/\d/g)) != null ? _a3 : []).length;
    return /^[a-z][a-z0-9_-]{0,23}$/.test(seg) && digits <= 2 ? seg : ":id";
  });
  const id = [label, ...segments].join(".").replace(/(\.:id){2,}/g, ".:id").slice(0, 64);
  return IDENTIFIER.test(id) ? id : "host";
}
function toErrorCode(error) {
  const e = error;
  const name = typeof (e == null ? void 0 : e.name) === "string" ? e.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24) || "error" : "error";
  const stack = typeof (e == null ? void 0 : e.stack) === "string" ? e.stack : "";
  const frames = stack.split("\n").slice(1, 4).map((l) => l.replace(/https?:\/\/[^\s)]*\/([^/\s)]+)/g, "$1").trim()).join("|");
  return `${/^[a-z0-9]/.test(name) ? name : "error"}.${fnv1a(`${name}|${frames}`).toString(16).padStart(8, "0")}`;
}
function pseudonymousUserId(hash, salt, appUserId) {
  return `u_${hash(`${salt}:${appUserId}`).slice(0, 32)}`;
}
function guestUserId(hash, installationId) {
  return `i_${hash(`installation:${installationId}`).slice(0, 32)}`;
}

// src/core/queue.ts
var QUEUE_KEY = "urmonitor.queue.v1";
var EventQueue = class {
  constructor(storage, now, limits = {
    maxEvents: LIMITS.maxQueueEvents,
    maxBytes: LIMITS.maxQueueBytes,
    maxAgeMs: LIMITS.maxEventAgeMs,
    maxAttempts: LIMITS.maxAttempts
  }) {
    this.storage = storage;
    this.now = now;
    this.limits = limits;
    this.entries = [];
    this.ids = /* @__PURE__ */ new Set();
    this.bytes = 0;
    this.inFlight = /* @__PURE__ */ new Set();
    this.dirty = false;
    this.timer = null;
    this.dropped = 0;
  }
  get size() {
    return this.entries.length;
  }
  get byteSize() {
    return this.bytes;
  }
  async load() {
    try {
      const raw = await this.storage.getItem(QUEUE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const en of parsed) {
        if (en && en.e && typeof en.e.event_id === "string" && !this.ids.has(en.e.event_id)) this.push(en);
      }
      this.purge();
    } catch {
      this.entries = [];
      this.ids.clear();
      this.bytes = 0;
      await this.storage.removeItem(QUEUE_KEY).catch(() => void 0);
    }
  }
  /** Adds an event; returns false when it was a duplicate. */
  add(e) {
    if (this.ids.has(e.event_id)) return false;
    this.push({ e, a: 0, s: this.now() });
    this.enforce();
    this.schedulePersist();
    return true;
  }
  push(en) {
    this.entries.push(en);
    this.ids.add(en.e.event_id);
    this.bytes += size(en.e);
  }
  removeAt(i2) {
    const [en] = this.entries.splice(i2, 1);
    this.ids.delete(en.e.event_id);
    this.inFlight.delete(en.e.event_id);
    this.bytes -= size(en.e);
  }
  /** Drops expired events, then the oldest while over the size limits. */
  enforce() {
    this.purge();
    while (this.entries.length > this.limits.maxEvents || this.bytes > this.limits.maxBytes && this.entries.length > 0) {
      const i2 = this.entries.findIndex((en) => !this.inFlight.has(en.e.event_id));
      this.removeAt(i2 === -1 ? 0 : i2);
      this.dropped++;
    }
  }
  purge() {
    const cutoff = this.now() - this.limits.maxAgeMs;
    for (let i2 = this.entries.length - 1; i2 >= 0; i2--) {
      if (this.entries[i2].e.timestamp < cutoff && !this.inFlight.has(this.entries[i2].e.event_id)) {
        this.removeAt(i2);
        this.dropped++;
      }
    }
  }
  /** Oldest events not already being sent. */
  take(max) {
    this.purge();
    const out = [];
    for (const en of this.entries) {
      if (out.length >= max) break;
      if (!this.inFlight.has(en.e.event_id)) {
        this.inFlight.add(en.e.event_id);
        out.push(en.e);
      }
    }
    return out;
  }
  /** Confirmed by the server (accepted, duplicate or permanently rejected): removed for good. */
  ack(ids) {
    const set = new Set(ids);
    for (let i2 = this.entries.length - 1; i2 >= 0; i2--) {
      if (set.has(this.entries[i2].e.event_id)) this.removeAt(i2);
    }
    this.schedulePersist();
  }
  /** Not delivered: back to the queue with one more attempt; dropped after the attempt limit. */
  release(ids, countAttempt) {
    const set = new Set(ids);
    for (let i2 = this.entries.length - 1; i2 >= 0; i2--) {
      const en = this.entries[i2];
      if (!set.has(en.e.event_id)) continue;
      this.inFlight.delete(en.e.event_id);
      if (countAttempt && ++en.a >= this.limits.maxAttempts) {
        this.removeAt(i2);
        this.dropped++;
      }
    }
    this.schedulePersist();
  }
  /** Removes everything (Emergency Stop of an installation that must not keep data). */
  async clear() {
    this.entries = [];
    this.ids.clear();
    this.inFlight.clear();
    this.bytes = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dirty = false;
    await this.storage.removeItem(QUEUE_KEY).catch(() => void 0);
  }
  schedulePersist() {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.persist();
    }, LIMITS.persistDebounceMs);
  }
  async persist() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      const data = this.entries.map((en) => ({ e: en.e, a: en.a, s: en.s }));
      await this.storage.setItem(QUEUE_KEY, JSON.stringify(data));
    } catch {
      this.dirty = true;
    }
  }
};
function size(e) {
  return JSON.stringify(e).length;
}

// node_modules/fflate/esm/browser.js
var u8 = Uint8Array;
var u16 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
  /* unused */
  0,
  0,
  /* impossible */
  0
]);
var fdeb = new u8([
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
  /* unused */
  0,
  0
]);
var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
var freb = function(eb, start) {
  var b = new u16(31);
  for (var i2 = 0; i2 < 31; ++i2) {
    b[i2] = start += 1 << eb[i2 - 1];
  }
  var r = new i32(b[30]);
  for (var i2 = 1; i2 < 30; ++i2) {
    for (var j = b[i2]; j < b[i2 + 1]; ++j) {
      r[j] = j - b[i2] << 5 | i2;
    }
  }
  return { b, r };
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
var fd = _b.b;
var revfd = _b.r;
var rev = new u16(32768);
for (i = 0; i < 32768; ++i) {
  x = (i & 43690) >> 1 | (i & 21845) << 1;
  x = (x & 52428) >> 2 | (x & 13107) << 2;
  x = (x & 61680) >> 4 | (x & 3855) << 4;
  rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var x;
var i;
var hMap = (function(cd, mb, r) {
  var s = cd.length;
  var i2 = 0;
  var l = new u16(mb);
  for (; i2 < s; ++i2) {
    if (cd[i2])
      ++l[cd[i2] - 1];
  }
  var le = new u16(mb);
  for (i2 = 1; i2 < mb; ++i2) {
    le[i2] = le[i2 - 1] + l[i2 - 1] << 1;
  }
  var co;
  if (r) {
    co = new u16(1 << mb);
    var rvb = 15 - mb;
    for (i2 = 0; i2 < s; ++i2) {
      if (cd[i2]) {
        var sv = i2 << 4 | cd[i2];
        var r_1 = mb - cd[i2];
        var v = le[cd[i2] - 1]++ << r_1;
        for (var m = v | (1 << r_1) - 1; v <= m; ++v) {
          co[rev[v] >> rvb] = sv;
        }
      }
    }
  } else {
    co = new u16(s);
    for (i2 = 0; i2 < s; ++i2) {
      if (cd[i2]) {
        co[i2] = rev[le[cd[i2] - 1]++] >> 15 - cd[i2];
      }
    }
  }
  return co;
});
var flt = new u8(288);
for (i = 0; i < 144; ++i)
  flt[i] = 8;
var i;
for (i = 144; i < 256; ++i)
  flt[i] = 9;
var i;
for (i = 256; i < 280; ++i)
  flt[i] = 7;
var i;
for (i = 280; i < 288; ++i)
  flt[i] = 8;
var i;
var fdt = new u8(32);
for (i = 0; i < 32; ++i)
  fdt[i] = 5;
var i;
var flm = /* @__PURE__ */ hMap(flt, 9, 0);
var fdm = /* @__PURE__ */ hMap(fdt, 5, 0);
var shft = function(p) {
  return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  return new u8(v.subarray(s, e));
};
var wbits = function(d, p, v) {
  v <<= p & 7;
  var o = p / 8 | 0;
  d[o] |= v;
  d[o + 1] |= v >> 8;
};
var wbits16 = function(d, p, v) {
  v <<= p & 7;
  var o = p / 8 | 0;
  d[o] |= v;
  d[o + 1] |= v >> 8;
  d[o + 2] |= v >> 16;
};
var hTree = function(d, mb) {
  var t = [];
  for (var i2 = 0; i2 < d.length; ++i2) {
    if (d[i2])
      t.push({ s: i2, f: d[i2] });
  }
  var s = t.length;
  var t2 = t.slice();
  if (!s)
    return { t: et, l: 0 };
  if (s == 1) {
    var v = new u8(t[0].s + 1);
    v[t[0].s] = 1;
    return { t: v, l: 1 };
  }
  t.sort(function(a, b) {
    return a.f - b.f;
  });
  t.push({ s: -1, f: 25001 });
  var l = t[0], r = t[1], i0 = 0, i1 = 1, i22 = 2;
  t[0] = { s: -1, f: l.f + r.f, l, r };
  while (i1 != s - 1) {
    l = t[t[i0].f < t[i22].f ? i0++ : i22++];
    r = t[i0 != i1 && t[i0].f < t[i22].f ? i0++ : i22++];
    t[i1++] = { s: -1, f: l.f + r.f, l, r };
  }
  var maxSym = t2[0].s;
  for (var i2 = 1; i2 < s; ++i2) {
    if (t2[i2].s > maxSym)
      maxSym = t2[i2].s;
  }
  var tr = new u16(maxSym + 1);
  var mbt = ln(t[i1 - 1], tr, 0);
  if (mbt > mb) {
    var i2 = 0, dt = 0;
    var lft = mbt - mb, cst = 1 << lft;
    t2.sort(function(a, b) {
      return tr[b.s] - tr[a.s] || a.f - b.f;
    });
    for (; i2 < s; ++i2) {
      var i2_1 = t2[i2].s;
      if (tr[i2_1] > mb) {
        dt += cst - (1 << mbt - tr[i2_1]);
        tr[i2_1] = mb;
      } else
        break;
    }
    dt >>= lft;
    while (dt > 0) {
      var i2_2 = t2[i2].s;
      if (tr[i2_2] < mb)
        dt -= 1 << mb - tr[i2_2]++ - 1;
      else
        ++i2;
    }
    for (; i2 >= 0 && dt; --i2) {
      var i2_3 = t2[i2].s;
      if (tr[i2_3] == mb) {
        --tr[i2_3];
        ++dt;
      }
    }
    mbt = mb;
  }
  return { t: new u8(tr), l: mbt };
};
var ln = function(n, l, d) {
  return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
};
var lc = function(c) {
  var s = c.length;
  while (s && !c[--s])
    ;
  var cl = new u16(++s);
  var cli = 0, cln = c[0], cls = 1;
  var w = function(v) {
    cl[cli++] = v;
  };
  for (var i2 = 1; i2 <= s; ++i2) {
    if (c[i2] == cln && i2 != s)
      ++cls;
    else {
      if (!cln && cls > 2) {
        for (; cls > 138; cls -= 138)
          w(32754);
        if (cls > 2) {
          w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
          cls = 0;
        }
      } else if (cls > 3) {
        w(cln), --cls;
        for (; cls > 6; cls -= 6)
          w(8304);
        if (cls > 2)
          w(cls - 3 << 5 | 8208), cls = 0;
      }
      while (cls--)
        w(cln);
      cls = 1;
      cln = c[i2];
    }
  }
  return { c: cl.subarray(0, cli), n: s };
};
var clen = function(cf, cl) {
  var l = 0;
  for (var i2 = 0; i2 < cl.length; ++i2)
    l += cf[i2] * cl[i2];
  return l;
};
var wfblk = function(out, pos, dat) {
  var s = dat.length;
  var o = shft(pos + 2);
  out[o] = s & 255;
  out[o + 1] = s >> 8;
  out[o + 2] = out[o] ^ 255;
  out[o + 3] = out[o + 1] ^ 255;
  for (var i2 = 0; i2 < s; ++i2)
    out[o + i2 + 4] = dat[i2];
  return (o + 4 + s) * 8;
};
var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
  wbits(out, p++, final);
  ++lf[256];
  var _a2 = hTree(lf, 15), dlt = _a2.t, mlb = _a2.l;
  var _b2 = hTree(df, 15), ddt = _b2.t, mdb = _b2.l;
  var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
  var _d = lc(ddt), lcdt = _d.c, ndc = _d.n;
  var lcfreq = new u16(19);
  for (var i2 = 0; i2 < lclt.length; ++i2)
    ++lcfreq[lclt[i2] & 31];
  for (var i2 = 0; i2 < lcdt.length; ++i2)
    ++lcfreq[lcdt[i2] & 31];
  var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
  var nlcc = 19;
  for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc)
    ;
  var flen = bl + 5 << 3;
  var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
  var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
  if (bs >= 0 && flen <= ftlen && flen <= dtlen)
    return wfblk(out, p, dat.subarray(bs, bs + bl));
  var lm, ll, dm, dl;
  wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
  if (dtlen < ftlen) {
    lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
    var llm = hMap(lct, mlcb, 0);
    wbits(out, p, nlc - 257);
    wbits(out, p + 5, ndc - 1);
    wbits(out, p + 10, nlcc - 4);
    p += 14;
    for (var i2 = 0; i2 < nlcc; ++i2)
      wbits(out, p + 3 * i2, lct[clim[i2]]);
    p += 3 * nlcc;
    var lcts = [lclt, lcdt];
    for (var it = 0; it < 2; ++it) {
      var clct = lcts[it];
      for (var i2 = 0; i2 < clct.length; ++i2) {
        var len = clct[i2] & 31;
        wbits(out, p, llm[len]), p += lct[len];
        if (len > 15)
          wbits(out, p, clct[i2] >> 5 & 127), p += clct[i2] >> 12;
      }
    }
  } else {
    lm = flm, ll = flt, dm = fdm, dl = fdt;
  }
  for (var i2 = 0; i2 < li; ++i2) {
    var sym = syms[i2];
    if (sym > 255) {
      var len = sym >> 18 & 31;
      wbits16(out, p, lm[len + 257]), p += ll[len + 257];
      if (len > 7)
        wbits(out, p, sym >> 23 & 31), p += fleb[len];
      var dst = sym & 31;
      wbits16(out, p, dm[dst]), p += dl[dst];
      if (dst > 3)
        wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
    } else {
      wbits16(out, p, lm[sym]), p += ll[sym];
    }
  }
  wbits16(out, p, lm[256]);
  return p + ll[256];
};
var deo = /* @__PURE__ */ new i32([65540, 131080, 131088, 131104, 262176, 1048704, 1048832, 2114560, 2117632]);
var et = /* @__PURE__ */ new u8(0);
var dflt = function(dat, lvl, plvl, pre, post, st) {
  var s = st.z || dat.length;
  var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
  var w = o.subarray(pre, o.length - post);
  var lst = st.l;
  var pos = (st.r || 0) & 7;
  if (lvl) {
    if (pos)
      w[0] = st.r >> 3;
    var opt = deo[lvl - 1];
    var n = opt >> 13, c = opt & 8191;
    var msk_1 = (1 << plvl) - 1;
    var prev = st.p || new u16(32768), head = st.h || new u16(msk_1 + 1);
    var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
    var hsh = function(i3) {
      return (dat[i3] ^ dat[i3 + 1] << bs1_1 ^ dat[i3 + 2] << bs2_1) & msk_1;
    };
    var syms = new i32(25e3);
    var lf = new u16(288), df = new u16(32);
    var lc_1 = 0, eb = 0, i2 = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
    for (; i2 + 2 < s; ++i2) {
      var hv = hsh(i2);
      var imod = i2 & 32767, pimod = head[hv];
      prev[imod] = pimod;
      head[hv] = imod;
      if (wi <= i2) {
        var rem = s - i2;
        if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
          pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i2 - bs, pos);
          li = lc_1 = eb = 0, bs = i2;
          for (var j = 0; j < 286; ++j)
            lf[j] = 0;
          for (var j = 0; j < 30; ++j)
            df[j] = 0;
        }
        var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
        if (rem > 2 && hv == hsh(i2 - dif)) {
          var maxn = Math.min(n, rem) - 1;
          var maxd = Math.min(32767, i2);
          var ml = Math.min(258, rem);
          while (dif <= maxd && --ch_1 && imod != pimod) {
            if (dat[i2 + l] == dat[i2 + l - dif]) {
              var nl = 0;
              for (; nl < ml && dat[i2 + nl] == dat[i2 + nl - dif]; ++nl)
                ;
              if (nl > l) {
                l = nl, d = dif;
                if (nl > maxn)
                  break;
                var mmd = Math.min(dif, nl - 2);
                var md = 0;
                for (var j = 0; j < mmd; ++j) {
                  var ti = i2 - dif + j & 32767;
                  var pti = prev[ti];
                  var cd = ti - pti & 32767;
                  if (cd > md)
                    md = cd, pimod = ti;
                }
              }
            }
            imod = pimod, pimod = prev[imod];
            dif += imod - pimod & 32767;
          }
        }
        if (d) {
          syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
          var lin = revfl[l] & 31, din = revfd[d] & 31;
          eb += fleb[lin] + fdeb[din];
          ++lf[257 + lin];
          ++df[din];
          wi = i2 + l;
          ++lc_1;
        } else {
          syms[li++] = dat[i2];
          ++lf[dat[i2]];
        }
      }
    }
    for (i2 = Math.max(i2, wi); i2 < s; ++i2) {
      syms[li++] = dat[i2];
      ++lf[dat[i2]];
    }
    pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i2 - bs, pos);
    if (!lst) {
      st.r = pos & 7 | w[pos / 8 | 0] << 3;
      pos -= 7;
      st.h = head, st.p = prev, st.i = i2, st.w = wi;
    }
  } else {
    for (var i2 = st.w || 0; i2 < s + lst; i2 += 65535) {
      var e = i2 + 65535;
      if (e >= s) {
        w[pos / 8 | 0] = lst;
        e = s;
      }
      pos = wfblk(w, pos + 1, dat.subarray(i2, e));
    }
    st.i = s;
  }
  return slc(o, 0, pre + shft(pos) + post);
};
var crct = /* @__PURE__ */ (function() {
  var t = new Int32Array(256);
  for (var i2 = 0; i2 < 256; ++i2) {
    var c = i2, k = 9;
    while (--k)
      c = (c & 1 && -306674912) ^ c >>> 1;
    t[i2] = c;
  }
  return t;
})();
var crc = function() {
  var c = -1;
  return {
    p: function(d) {
      var cr = c;
      for (var i2 = 0; i2 < d.length; ++i2)
        cr = crct[cr & 255 ^ d[i2]] ^ cr >>> 8;
      c = cr;
    },
    d: function() {
      return ~c;
    }
  };
};
var dopt = function(dat, opt, pre, post, st) {
  if (!st) {
    st = { l: 1 };
    if (opt.dictionary) {
      var dict = opt.dictionary.subarray(-32768);
      var newDat = new u8(dict.length + dat.length);
      newDat.set(dict);
      newDat.set(dat, dict.length);
      dat = newDat;
      st.w = dict.length;
    }
  }
  return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
};
var wbytes = function(d, b, v) {
  for (; v; ++b)
    d[b] = v, v >>>= 8;
};
var gzh = function(c, o) {
  var fn = o.filename;
  c[0] = 31, c[1] = 139, c[2] = 8, c[8] = o.level < 2 ? 4 : o.level == 9 ? 2 : 0, c[9] = 3;
  if (o.mtime != 0)
    wbytes(c, 4, Math.floor(new Date(o.mtime || Date.now()) / 1e3));
  if (fn) {
    c[3] = 8;
    for (var i2 = 0; i2 <= fn.length; ++i2)
      c[i2 + 10] = fn.charCodeAt(i2);
  }
};
var gzhl = function(o) {
  return 10 + (o.filename ? o.filename.length + 1 : 0);
};
function gzipSync(data, opts) {
  if (!opts)
    opts = {};
  var c = crc(), l = data.length;
  c.p(data);
  var d = dopt(data, opts, gzhl(opts), 8), s = d.length;
  return gzh(d, opts), wbytes(d, s - 8, c.d()), wbytes(d, s - 4, l), d;
}
var te = typeof TextEncoder != "undefined" && /* @__PURE__ */ new TextEncoder();
var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder();
var tds = 0;
try {
  td.decode(et, { stream: true });
  tds = 1;
} catch (e) {
}
function strToU8(str2, latin1) {
  if (latin1) {
    var ar_1 = new u8(str2.length);
    for (var i2 = 0; i2 < str2.length; ++i2)
      ar_1[i2] = str2.charCodeAt(i2);
    return ar_1;
  }
  if (te)
    return te.encode(str2);
  var l = str2.length;
  var ar = new u8(str2.length + (str2.length >> 1));
  var ai = 0;
  var w = function(v) {
    ar[ai++] = v;
  };
  for (var i2 = 0; i2 < l; ++i2) {
    if (ai + 5 > ar.length) {
      var n = new u8(ai + 8 + (l - i2 << 1));
      n.set(ar);
      ar = n;
    }
    var c = str2.charCodeAt(i2);
    if (c < 128 || latin1)
      w(c);
    else if (c < 2048)
      w(192 | c >> 6), w(128 | c & 63);
    else if (c > 55295 && c < 57344)
      c = 65536 + (c & 1023 << 10) | str2.charCodeAt(++i2) & 1023, w(240 | c >> 18), w(128 | c >> 12 & 63), w(128 | c >> 6 & 63), w(128 | c & 63);
    else
      w(224 | c >> 12), w(128 | c >> 6 & 63), w(128 | c & 63);
  }
  return slc(ar, 0, ai);
}

// src/core/sender.ts
var Sender = class {
  constructor(fetchFn, url, key, queue, now, random = Math.random, batchSize = LIMITS.defaultBatchSize) {
    this.fetchFn = fetchFn;
    this.url = url;
    this.key = key;
    this.queue = queue;
    this.now = now;
    this.random = random;
    this.failures = 0;
    this.blockedUntil = 0;
    this.batchLimit = batchSize;
  }
  setBatchSize(n) {
    this.batchLimit = Math.max(1, Math.min(LIMITS.maxBatchSize, n));
  }
  get consecutiveFailures() {
    return this.failures;
  }
  isBlocked() {
    return this.now() < this.blockedUntil;
  }
  unblock() {
    this.blockedUntil = 0;
  }
  backoffDelay(retryAfterMs) {
    const exp = Math.min(LIMITS.backoffMaxMs, LIMITS.backoffBaseMs * 2 ** Math.min(this.failures, 16));
    const jittered = Math.floor(exp / 2 + this.random() * (exp / 2));
    return Math.max(jittered, retryAfterMs != null ? retryAfterMs : 0);
  }
  async sendOnce() {
    var _a2, _b2;
    if (this.isBlocked()) return { kind: "blocked", reason: "paused" };
    let batch = this.queue.take(this.batchLimit);
    if (batch.length === 0) return { kind: "empty" };
    let body = encode(batch, this.now());
    while (body.length > LIMITS.maxPayloadBytes && batch.length > 1) {
      const keep = Math.max(1, Math.floor(batch.length / 2));
      this.queue.release(batch.slice(keep).map((e) => e.event_id), false);
      batch = batch.slice(0, keep);
      body = encode(batch, this.now());
    }
    const ids = batch.map((e) => e.event_id);
    let status = 0;
    let retryAfter;
    let text = "";
    try {
      const res = await withTimeout(this.fetchFn(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", "X-Monitor-Key": this.key },
        body
      }), LIMITS.requestTimeoutMs);
      status = res.status;
      retryAfter = parseRetryAfter(res.headers.get("Retry-After"), this.now());
      text = status === 200 ? await res.text() : "";
    } catch {
      status = 0;
    }
    if (status === 200) {
      this.failures = 0;
      this.queue.ack(ids);
      try {
        const r = JSON.parse(text);
        const rejected = Array.isArray(r.rejected) ? r.rejected.length : 0;
        this.queue.dropped += rejected;
        return { kind: "delivered", accepted: (_a2 = r.accepted) != null ? _a2 : 0, duplicates: (_b2 = r.duplicates) != null ? _b2 : 0, rejected };
      } catch {
        return { kind: "delivered", accepted: ids.length, duplicates: 0, rejected: 0 };
      }
    }
    if (status === 400 || status === 422) {
      this.queue.ack(ids);
      this.queue.dropped += ids.length;
      return { kind: "dropped", count: ids.length, reason: `http_${status}` };
    }
    if (status === 413) {
      this.queue.release(ids, false);
      this.batchLimit = Math.max(1, Math.floor(batch.length / 2));
      return { kind: "retry", delayMs: 0, reason: "payload_too_large" };
    }
    if (status === 401 || status === 403) {
      this.queue.release(ids, false);
      this.blockedUntil = this.now() + LIMITS.configRefreshMs;
      return { kind: "blocked", reason: `http_${status}` };
    }
    this.queue.release(ids, status >= 500);
    const delayMs = this.backoffDelay(retryAfter);
    this.failures++;
    return { kind: "retry", delayMs, reason: status === 0 ? "network" : `http_${status}` };
  }
};
function encode(events, sentAt) {
  return gzipSync(strToU8(JSON.stringify({ schema_version: 1, sent_at: sentAt, events })));
}
function parseRetryAfter(value, now) {
  if (!value) return void 0;
  const s = Number(value);
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1e3, LIMITS.backoffMaxMs);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.min(date - now, LIMITS.backoffMaxMs)) : void 0;
}
function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => {
      clearTimeout(t);
      resolve(v);
    }, (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

// src/core/killswitch.ts
var KEY_KILLED = "urmonitor.killed.v1";
var KILL_RECHECK_MS = 24 * 3600 * 1e3;
var KILL_RECHECK_OFFLINE_MS = 6 * 3600 * 1e3;
var SDK_KEYS = ["urmonitor.queue.v1", "urmonitor.config.v1", "urmonitor.acked.v1", "urmonitor.installation.v1", "urmonitor.breaker.v1"];
async function readKilled(storage) {
  try {
    const raw = await storage.getItem(KEY_KILLED);
    if (!raw) return null;
    const m = JSON.parse(raw);
    return typeof (m == null ? void 0 : m.nextCheckAt) === "number" ? m : { version: 0, at: 0, nextCheckAt: 0 };
  } catch {
    return { version: 0, at: 0, nextCheckAt: 0 };
  }
}
async function writeKilled(storage, marker) {
  await storage.setItem(KEY_KILLED, JSON.stringify(marker)).catch(() => void 0);
}
async function wipeSdkData(storage) {
  for (const k of SDK_KEYS) await storage.removeItem(k).catch(() => void 0);
}
async function probeKillSwitch(fetchFn, configUrl, key) {
  try {
    const res = await withTimeout(fetchFn(configUrl, { method: "GET", headers: { "X-Monitor-Key": key } }), LIMITS.requestTimeoutMs);
    if (res.status !== 200) return "unknown";
    const doc = JSON.parse(await res.text());
    return (doc == null ? void 0 : doc.kill_switch) === true ? "killed" : "lifted";
  } catch {
    return "unknown";
  }
}
function configRetryDelay(consecutiveFailures) {
  if (consecutiveFailures < 3) return 0;
  return Math.min(6 * 3600 * 1e3, 15 * 6e4 * 2 ** (consecutiveFailures - 3));
}

// src/core/breaker.ts
var KEY_BREAKER = "urmonitor.breaker.v1";
var BREAKER = {
  threshold: 5,
  windowMs: 6e4,
  baseCooldownMs: 3600 * 1e3,
  maxCooldownMs: 7 * 24 * 3600 * 1e3,
  /** A trip longer than this after the previous one starts the doubling from scratch. */
  forgetAfterMs: 7 * 24 * 3600 * 1e3
};
var ErrorWindow = class {
  constructor() {
    this.times = [];
  }
  /** Records one error; true when the threshold is reached inside the window. */
  record(now) {
    this.times.push(now);
    const from = now - BREAKER.windowMs;
    while (this.times.length > 0 && this.times[0] < from) this.times.shift();
    if (this.times.length > BREAKER.threshold) this.times.splice(0, this.times.length - BREAKER.threshold);
    return this.times.length >= BREAKER.threshold;
  }
};
function cooldownMs(trips) {
  return Math.min(BREAKER.maxCooldownMs, BREAKER.baseCooldownMs * 2 ** Math.max(0, Math.min(trips - 1, 16)));
}
function nextMarker(previous, now) {
  const trips = previous && now - previous.at < BREAKER.forgetAfterMs ? previous.trips + 1 : 1;
  return { trips, at: now, openUntil: now + cooldownMs(trips) };
}
async function readBreaker(storage, now) {
  try {
    const raw = await storage.getItem(KEY_BREAKER);
    if (!raw) return null;
    const m = JSON.parse(raw);
    if (typeof (m == null ? void 0 : m.openUntil) === "number" && typeof m.trips === "number" && typeof m.at === "number") return m;
  } catch {
  }
  const fresh = { trips: 1, at: now, openUntil: now + BREAKER.baseCooldownMs };
  await writeBreaker(storage, fresh);
  return fresh;
}
async function writeBreaker(storage, marker) {
  try {
    await storage.setItem(KEY_BREAKER, JSON.stringify(marker));
  } catch {
  }
}

// src/core/monitor.ts
var KEY_INSTALLATION = "urmonitor.installation.v1";
var KEY_CONFIG = "urmonitor.config.v1";
var KEY_ACKED = "urmonitor.acked.v1";
var CONTROL = /* @__PURE__ */ new Set(["config_received", "sdk_status"]);
var ALWAYS_ON_EXCLUDED = /* @__PURE__ */ new Set(["app_open", "app_foreground", "app_background", "session_start", "session_end"]);
var GESTURES = /* @__PURE__ */ new Set(["tap", "double_tap", "long_press", "swipe"]);
var Monitor = class {
  constructor(o) {
    this.o = o;
    this.installationId = "";
    this.userId = "";
    this.appUserId = null;
    this.sessionId = "";
    this.sequence = 0;
    this.sessionStartedAt = 0;
    /** session_start / app_open of the current session not yet recorded (collection was off when it began). */
    this.pendingAnnounce = null;
    this.backgroundAt = null;
    this.foregroundAt = 0;
    this.foreground = true;
    this.config = SAFE_CONFIG;
    this.state = "safe_mode";
    this.ackedVersion = -1;
    this.configFailures = 0;
    this.nextConfigAttemptAt = 0;
    this.killed = false;
    this.broken = false;
    this.errors = new ErrorWindow();
    this.lastRejected = "";
    this.screen = null;
    this.startedAt = 0;
    this.startupReported = false;
    this.rateWindowStart = 0;
    this.rateCount = 0;
    this.droppedSinceStatus = 0;
    this.lastQueueDropped = 0;
    this.lastErrorStatusAt = 0;
    this.lastQueueFullAt = 0;
    this.sendTimer = null;
    this.heartbeatTimer = null;
    this.configTimer = null;
    this.lagTimer = null;
    this.lagMax = 0;
    this.lagWindowStart = 0;
    this.started = false;
    this.sending = null;
    var _a2, _b2;
    this.now = (_a2 = o.now) != null ? _a2 : (() => Date.now());
    this.random = (_b2 = o.random) != null ? _b2 : Math.random;
    const base = o.endpoint.replace(/\/+$/, "");
    this.configUrl = `${base}/api/v1/config/client?platform=${o.platform}&app_version=${encodeURIComponent(o.appVersion)}`;
    this.ingestUrl = `${base}/api/v1/ingest/events/batch`;
    this.queue = new EventQueue(o.storage, this.now);
    this.sender = new Sender(o.fetch, this.ingestUrl, o.ingestKey, this.queue, this.now, this.random);
  }
  // ------------------------------------------------------------------ lifecycle of the SDK
  async start() {
    if (this.started) return;
    this.started = true;
    this.startedAt = this.now();
    this.foregroundAt = this.startedAt;
    await this.safe(async () => {
      let newInstallation = false;
      const stored = await this.o.storage.getItem(KEY_INSTALLATION);
      if (stored && UUID_RE.test(stored)) {
        this.installationId = stored;
      } else {
        this.installationId = uuid(this.random);
        newInstallation = true;
        await this.o.storage.setItem(KEY_INSTALLATION, this.installationId);
      }
      this.userId = guestUserId(sha256Hex, this.installationId);
      if (this.appUserId) this.userId = pseudonymousUserId(sha256Hex, this.o.userIdSalt, this.appUserId);
      const acked = Number(await this.o.storage.getItem(KEY_ACKED));
      this.ackedVersion = Number.isInteger(acked) ? acked : -1;
      await this.queue.load();
      const cached = await this.o.storage.getItem(KEY_CONFIG);
      if (cached) {
        try {
          const r = parseConfig(JSON.parse(cached), this.now());
          if (r.ok) this.applyConfig(r.config, false);
        } catch {
        }
      }
      this.newSession(newInstallation ? "new_installation" : "cold_start", true);
      if (this.state === "collecting") this.status("started");
    });
    void this.refreshConfig();
    this.configTimer = setInterval(() => {
      if (this.foreground) void this.refreshConfig();
    }, LIMITS.configRefreshMs);
    this.scheduleSend(this.config.batchIntervalMs);
    this.restartForegroundTimers();
  }
  /** Stops timers (tests, hot reload). Queued events stay persisted. */
  async shutdown() {
    this.started = false;
    for (const t of [this.sendTimer, this.lagTimer]) if (t) clearTimeout(t);
    for (const t of [this.heartbeatTimer, this.configTimer]) if (t) clearInterval(t);
    this.sendTimer = this.lagTimer = this.heartbeatTimer = this.configTimer = null;
    await this.queue.persist();
  }
  get collection() {
    return this.state;
  }
  get queueSize() {
    return this.queue.size;
  }
  get currentConfig() {
    return this.config;
  }
  get installation() {
    return this.installationId;
  }
  // ------------------------------------------------------------------ identity
  /** Sets (or clears on sign-out) the app's user id; only its salted hash is used. */
  identify(appUserId) {
    this.sync(() => {
      const next = appUserId === null || appUserId === void 0 || appUserId === "" ? null : String(appUserId);
      if (next === this.appUserId) return;
      this.appUserId = next;
      if (!this.installationId) return;
      this.userId = next ? pseudonymousUserId(sha256Hex, this.o.userIdSalt, next) : guestUserId(sha256Hex, this.installationId);
    });
  }
  // ------------------------------------------------------------------ remote config
  async refreshConfig() {
    if (!this.installationId || this.killed) return;
    if (this.now() < this.nextConfigAttemptAt) return;
    await this.safe(async () => {
      let raw;
      try {
        const res = await withTimeout(
          this.o.fetch(this.configUrl, { method: "GET", headers: { "X-Monitor-Key": this.o.ingestKey } }),
          LIMITS.requestTimeoutMs
        );
        if (res.status === 401 || res.status === 403) {
          this.applyConfig(SAFE_CONFIG, true);
          return;
        }
        if (res.status !== 200) {
          this.configFailed();
          return;
        }
        raw = JSON.parse(await res.text());
      } catch {
        this.configFailed();
        return;
      }
      this.configFailures = 0;
      this.nextConfigAttemptAt = 0;
      this.sender.unblock();
      const r = parseConfig(raw, this.now());
      if (!r.ok) {
        this.applyConfig(SAFE_CONFIG, true);
        this.acknowledge(r.version, false, r.reason);
        return;
      }
      if (r.config.killSwitch) {
        await this.kill(r.config.configVersion);
        return;
      }
      await this.o.storage.setItem(KEY_CONFIG, JSON.stringify(raw)).catch(() => void 0);
      this.applyConfig(r.config, true);
    });
  }
  configFailed() {
    this.configFailures++;
    const delay = configRetryDelay(this.configFailures);
    this.nextConfigAttemptAt = delay > 0 ? this.now() + delay : 0;
    this.checkExpiry();
  }
  /**
   * Kill switch: confirm once, then detach completely — timers stopped, queue and every stored key deleted, only the
   * kill marker kept. Behaviour collected before the switch is never sent.
   */
  async kill(version) {
    var _a2, _b2;
    if (this.killed) return;
    await this.queue.clear();
    this.state = "killed";
    this.config = { ...SAFE_CONFIG, killSwitch: true };
    this.emit("config_received", "control", { metadata: { config_version: version, applied: true, reason: "emergency_stop" } });
    try {
      await this.sender.sendOnce();
    } catch {
    }
    this.killed = true;
    await this.shutdown();
    await this.queue.clear();
    await wipeSdkData(this.o.storage);
    await writeKilled(this.o.storage, { version, at: this.now(), nextCheckAt: this.now() + KILL_RECHECK_MS });
    this.debug("kill switch: SDK detached and its data deleted");
    try {
      (_b2 = (_a2 = this.o).onKill) == null ? void 0 : _b2.call(_a2);
    } catch {
    }
  }
  /**
   * Circuit breaker: repeated internal errors switch the SDK off on this device. One status is sent (best effort),
   * timers stop, the open marker is stored, the RN layer detaches every hook. Queued events stay for later.
   */
  async tripBreaker() {
    var _a2, _b2;
    if (this.broken || this.killed) return;
    this.broken = true;
    const marker = nextMarker(await readBreaker(this.o.storage, this.now()).catch(() => null), this.now());
    await writeBreaker(this.o.storage, marker);
    try {
      this.status("circuit_open");
      await this.sender.sendOnce();
    } catch {
    }
    try {
      await this.shutdown();
    } catch {
    }
    this.debug(`circuit breaker open until ${new Date(marker.openUntil).toISOString()} (trip ${marker.trips})`);
    try {
      (_b2 = (_a2 = this.o).onBreak) == null ? void 0 : _b2.call(_a2);
    } catch {
    }
  }
  get isBroken() {
    return this.broken;
  }
  /** For the RN layer: an error inside one of its hooks (touch observer, navigation listener, ...). */
  fault(err) {
    this.internalError(err);
  }
  get isKilled() {
    return this.killed;
  }
  checkExpiry() {
    if (this.config.configVersion !== 0 && this.config.expiresAt <= this.now()) {
      this.debug("config expired: safe mode");
      this.applyConfig(SAFE_CONFIG, true);
    }
  }
  applyConfig(c, fresh) {
    const before = this.state;
    this.config = c;
    this.state = collectionState(c, { platform: this.o.platform, appVersion: this.o.appVersion, installationId: this.installationId });
    this.sender.setBatchSize(c.batchSize);
    if (this.state === "emergency_stop" && before !== "emergency_stop") {
      void this.queue.clear();
    }
    this.announceSession();
    this.announceScreen();
    if (fresh && c.configVersion > 0) {
      this.acknowledge(c.configVersion, this.state !== "safe_mode", this.state === "emergency_stop" ? "emergency_stop" : "ok");
    }
    if (before !== this.state && this.started) {
      if (this.state === "collecting") this.status("started");
      else if (this.state === "emergency_stop") this.status("emergency_stop");
      else if (before === "collecting") this.status(this.state === "safe_mode" ? "stopped" : "disabled_by_config");
      this.restartForegroundTimers();
      this.scheduleSend(0);
    }
  }
  /** config_received once per version per installation (also when disabled: it confirms an Emergency Stop). */
  acknowledge(version, applied, reason) {
    if (version === this.ackedVersion && applied) return;
    if (!applied) {
      const key = `${version}:${reason}`;
      if (key === this.lastRejected) return;
      this.lastRejected = key;
    }
    this.emit("config_received", "control", { metadata: { config_version: version, applied, reason } });
    if (applied) {
      this.ackedVersion = version;
      void this.o.storage.setItem(KEY_ACKED, String(version)).catch(() => void 0);
    }
  }
  // ------------------------------------------------------------------ sessions & app lifecycle
  newSession(reason, appOpen = false) {
    this.sessionId = uuid(this.random);
    this.sequence = 0;
    this.sessionStartedAt = this.now();
    this.pendingAnnounce = { reason, appOpen };
    this.announceSession();
  }
  /** Records session_start (and app_open on cold start) as soon as collection is on for this session. */
  announceSession() {
    const p = this.pendingAnnounce;
    if (!p || this.state !== "collecting") return;
    this.pendingAnnounce = null;
    this.emit("session_start", "session", { timestamp: this.sessionStartedAt, metadata: { reason: p.reason } });
    if (p.appOpen) {
      this.emit("app_open", "lifecycle", { timestamp: this.sessionStartedAt, metadata: { cold_start: true, sdk_version: SDK_VERSION, ...this.osMeta() } });
    }
    this.announceScreen();
  }
  /** The first screen usually opens before the config arrives: record it once collection is on. */
  announceScreen() {
    const s = this.screen;
    if (s && !s.recorded && this.state === "collecting") {
      s.recorded = this.emit("screen_view", "screen", { screen_id: s.id, timestamp: Math.max(s.enteredAt, this.sessionStartedAt) });
    }
  }
  appState(state) {
    this.sync(() => {
      var _a2;
      const t = this.now();
      if (state === "active" && !this.foreground) {
        this.foreground = true;
        const bg = (_a2 = this.backgroundAt) != null ? _a2 : t;
        this.backgroundAt = null;
        if (t - bg > LIMITS.sessionTimeoutMs) {
          this.emit("session_end", "session", { timestamp: bg, metadata: { reason: "background_timeout", duration_ms: clampMs(bg - this.sessionStartedAt) } });
          this.newSession("resume_after_timeout");
          if (this.screen) this.screen.enteredAt = t;
        }
        this.foregroundAt = t;
        this.emit("app_foreground", "lifecycle", { metadata: { background_duration_ms: clampMs(t - bg) } });
        void this.refreshConfig();
        this.restartForegroundTimers();
      } else if (state === "background" && this.foreground) {
        this.foreground = false;
        this.backgroundAt = t;
        this.emit("app_background", "lifecycle", { metadata: { foreground_duration_ms: clampMs(t - this.foregroundAt) } });
        this.restartForegroundTimers();
        void this.flush();
      }
    });
  }
  // ------------------------------------------------------------------ screens & navigation
  /** Called with the focused route name after every navigation state change. */
  screenChanged(routeName, method = "unknown") {
    this.sync(() => {
      var _a2;
      const id = toScreenId(routeName);
      if (!id || id === ((_a2 = this.screen) == null ? void 0 : _a2.id)) return;
      const t = this.now();
      const prev = this.screen;
      if (prev) {
        this.emit("screen_exit", "screen", { screen_id: prev.id, metadata: { duration_ms: clampMs(t - prev.enteredAt) } }, prev.id);
      }
      this.screen = { id, enteredAt: t, recorded: false };
      if (prev) {
        this.emit("navigation", "navigation", { screen_id: id, metadata: { from_screen_id: prev.id, method } });
      }
      this.screen.recorded = this.emit("screen_view", "screen", { screen_id: id, metadata: prev ? { previous_screen_id: prev.id } : {} });
      if (!this.startupReported) {
        this.startupReported = true;
        this.emit("performance_sample", "performance", { metadata: { metric: "startup_ms", value: clampMs(t - this.startedAt) } });
      }
    });
  }
  /** Time from the navigation change until the screen became interactive (measured by the adapter). */
  screenLoaded(screenRouteName, durationMs, phase) {
    this.sync(() => {
      var _a2;
      const id = toScreenId(screenRouteName);
      if (!id || id !== ((_a2 = this.screen) == null ? void 0 : _a2.id)) return;
      this.emit("screen_load", "performance", { screen_id: id, metadata: { duration_ms: clampMs(durationMs), phase } });
    });
  }
  // ------------------------------------------------------------------ gestures
  /** @param x,y normalized to the safe content area (0..1); end for swipes. */
  gesture(g, target, viewport, at, end) {
    this.sync(() => {
      if (target.sensitive || !this.screen) return;
      const screenId = this.screen.id;
      if (g.type === "scroll") {
        const md = { direction: g.direction };
        const policy = screenPolicy(screenId, this.config);
        if (target.scrollContainerId && policy === "full" && this.config.sensors.element) md.container_id = target.scrollContainerId;
        this.emit("scroll", "scroll", { screen_id: screenId, metadata: md });
        return;
      }
      const x2 = round4(at.x);
      const y = round4(at.y);
      if (!(x2 >= 0 && x2 <= 1 && y >= 0 && y <= 1)) return;
      const element = this.config.sensors.element && target.elementId ? { element_id: target.elementId } : {};
      const base = { screen_id: screenId, viewport: { width: viewport.width, height: viewport.height, orientation: viewport.orientation, insets: viewport.insets }, coordinates: { x: x2, y }, ...element };
      switch (g.type) {
        case "tap":
          this.emit("tap", "touch", { ...base, metadata: { target_type: target.targetType } });
          break;
        case "double_tap":
          this.emit("double_tap", "touch", base);
          break;
        case "long_press":
          this.emit("long_press", "touch", { ...base, metadata: { duration_ms: clampMs(g.durationMs) } });
          break;
        case "swipe": {
          const md = { direction: g.direction, duration_ms: clampMs(g.durationMs) };
          if (end && end.x >= 0 && end.x <= 1 && end.y >= 0 && end.y <= 1) {
            md.end_x = round4(end.x);
            md.end_y = round4(end.y);
          }
          this.emit("swipe", "touch", { ...base, metadata: md });
          break;
        }
      }
    });
  }
  // ------------------------------------------------------------------ network
  /** Observed request of the app (never its body or URL — only a derived endpoint id). */
  network(r) {
    this.sync(() => {
      var _a2;
      if (r.url.startsWith(this.o.endpoint)) return;
      const endpoint = toEndpointId(r.url, this.o.hostLabels);
      const method = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(r.method.toUpperCase()) ? r.method.toUpperCase() : "GET";
      const base = { endpoint_id: endpoint, method, duration_ms: clampMs(r.durationMs) };
      if (r.status !== null && r.status >= 100 && r.status <= 599) base.status_code = r.status;
      if (r.status === null) {
        this.emit("network_error", "network", { metadata: { ...base, error_category: (_a2 = r.failure) != null ? _a2 : "unknown" } });
      } else if (r.status >= 400) {
        this.emit("network_error", "network", { metadata: { ...base, error_category: r.status >= 500 ? "http_5xx" : "http_4xx" } });
      } else {
        this.emit("network_request", "network", { metadata: base });
      }
    });
  }
  // ------------------------------------------------------------------ errors
  /** JS error seen by the global handler (or reported by an error boundary). The message is never sent. */
  error(e, fatal, category = "js") {
    this.sync(() => {
      const code = toErrorCode(e);
      if (fatal) this.emit("application_crash", "error", { metadata: { error_category: category, error_code: code } });
      else this.emit("application_error", "error", { metadata: { error_category: category, error_code: code, fatal: false } });
      if (fatal) void this.queue.persist();
    });
  }
  // ------------------------------------------------------------------ performance
  performance(metric, value) {
    this.sync(() => {
      if (!Number.isFinite(value) || value < 0) return;
      this.emit("performance_sample", "performance", { metadata: { metric, value: Math.min(Math.round(value), 1e6) } });
    });
  }
  // ------------------------------------------------------------------ timers
  restartForegroundTimers() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.lagTimer) clearTimeout(this.lagTimer);
    this.heartbeatTimer = null;
    this.lagTimer = null;
    if (!this.started || !this.foreground || this.state !== "collecting") return;
    if (this.config.sensors.heartbeat) {
      const interval = this.config.heartbeatIntervalMs;
      this.heartbeatTimer = setInterval(() => {
        this.sync(() => this.emit("heartbeat", "heartbeat", { metadata: { interval_seconds: Math.round(interval / 1e3) } }));
      }, interval);
    }
    if (this.config.sensors.performance) {
      this.lagWindowStart = this.now();
      this.lagMax = 0;
      const tick = () => {
        const expected = this.now() + 1e3;
        this.lagTimer = setTimeout(() => {
          this.lagMax = Math.max(this.lagMax, this.now() - expected);
          if (this.now() - this.lagWindowStart >= 6e4) {
            this.performance("js_thread_lag_ms", this.lagMax);
            this.lagMax = 0;
            this.lagWindowStart = this.now();
          }
          if (this.lagTimer) tick();
        }, 1e3);
      };
      tick();
    }
  }
  scheduleSend(delayMs) {
    if (!this.started) return;
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = setTimeout(() => {
      this.sendTimer = null;
      void this.flush().then((next) => this.scheduleSend(next));
    }, Math.max(0, delayMs));
  }
  /** Sends what is queued (several batches while the server accepts). Returns the delay before the next run. */
  async flush() {
    while (this.sending) await this.sending.catch(() => void 0);
    const run = this.flushOnce();
    this.sending = run;
    try {
      return await run;
    } finally {
      if (this.sending === run) this.sending = null;
    }
  }
  async flushOnce() {
    try {
      for (let i2 = 0; i2 < 10; i2++) {
        const out = await this.sender.sendOnce();
        if (out.kind === "retry") return out.delayMs || this.config.batchIntervalMs;
        if (out.kind !== "delivered" || this.queue.size === 0) break;
      }
      await this.queue.persist();
      return this.config.batchIntervalMs;
    } catch {
      return this.config.batchIntervalMs;
    }
  }
  // ------------------------------------------------------------------ event construction
  status(status) {
    const dropped = this.droppedSinceStatus + (this.queue.dropped - this.lastQueueDropped);
    this.lastQueueDropped = this.queue.dropped;
    this.droppedSinceStatus = 0;
    this.emit("sdk_status", "control", {
      metadata: { status, queue_size: this.queue.size, dropped_events: Math.min(dropped, 1e6), sdk_version: SDK_VERSION, ...this.osMeta() }
    });
  }
  osMeta() {
    return this.config.sensors.device && this.o.osVersion && /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/.test(this.o.osVersion) ? { os_version: this.o.osVersion } : {};
  }
  /**
   * The single gate every event passes: collection state, sensor switch, screen policy, rate cap, contract check.
   * @param forScreen screen the event belongs to (defaults to the current one) for the policy check.
   */
  emit(type, sensor, fields, forScreen) {
    var _a2, _b2, _c, _d;
    if (!this.installationId || !this.sessionId || this.killed) return false;
    if (this.broken && sensor !== "control") return false;
    if (sensor !== "control") {
      if (this.state !== "collecting" || !this.config.sensors[sensor]) return false;
      const screenId = (_c = (_b2 = forScreen != null ? forScreen : fields.screen_id) != null ? _b2 : (_a2 = this.screen) == null ? void 0 : _a2.id) != null ? _c : null;
      if (screenId) {
        const policy = screenPolicy(screenId, this.config);
        if (policy === "excluded" && !ALWAYS_ON_EXCLUDED.has(type)) return false;
        if (policy === "restricted" && GESTURES.has(type)) return false;
      }
      const t = this.now();
      if (t - this.rateWindowStart >= 6e4) {
        this.rateWindowStart = t;
        this.rateCount = 0;
      }
      if (++this.rateCount > this.config.maxEventsPerMinute) {
        this.droppedSinceStatus++;
        return false;
      }
    } else if (!CONTROL.has(type)) {
      return false;
    }
    const e = {
      schema_version: 1,
      event_id: uuid(this.random),
      user_id: this.userId,
      installation_id: this.installationId,
      session_id: this.sessionId,
      event_type: type,
      timestamp: Math.round((_d = fields.timestamp) != null ? _d : this.now()),
      sequence: this.sequence + 1,
      app_version: this.o.appVersion,
      platform: this.o.platform
    };
    for (const k of ["screen_id", "element_id", "viewport", "coordinates", "metadata"]) {
      const v = fields[k];
      if (v !== void 0 && !(k === "metadata" && Object.keys(v).length === 0)) e[k] = v;
    }
    const invalid = validateEvent(e);
    if (invalid) {
      this.droppedSinceStatus++;
      this.debug(`event dropped (${type}): ${invalid}`);
      return false;
    }
    this.sequence++;
    const droppedBefore = this.queue.dropped;
    this.queue.add(e);
    if (this.queue.dropped > droppedBefore && type !== "sdk_status" && this.now() - this.lastQueueFullAt > 10 * 6e4) {
      this.lastQueueFullAt = this.now();
      this.status("queue_full");
    }
    return true;
  }
  // ------------------------------------------------------------------ safety
  sync(fn) {
    try {
      fn();
    } catch (err) {
      this.internalError(err);
    }
  }
  async safe(fn) {
    try {
      await fn();
    } catch (err) {
      this.internalError(err);
    }
  }
  internalError(err) {
    var _a2;
    this.debug(`internal error: ${String((_a2 = err == null ? void 0 : err.message) != null ? _a2 : err)}`);
    if (this.broken || this.killed) return;
    try {
      if (this.errors.record(this.now())) {
        void this.tripBreaker().catch(() => void 0);
        return;
      }
    } catch {
    }
    try {
      if (this.now() - this.lastErrorStatusAt > 10 * 6e4) {
        this.lastErrorStatusAt = this.now();
        this.status("error");
      }
    } catch {
    }
  }
  debug(message) {
    var _a2, _b2;
    try {
      (_b2 = (_a2 = this.o).debug) == null ? void 0 : _b2.call(_a2, `[UrMonitor] ${message}`);
    } catch {
    }
  }
};
function clampMs(ms) {
  return Math.max(0, Math.min(864e5, Math.round(ms)));
}
function round4(v) {
  return Math.round(v * 1e4) / 1e4;
}

// src/rn/network.ts
var installed = null;
function instrumentFetch(monitor2) {
  const g = globalThis;
  if (installed) {
    installed.monitor = monitor2;
    return installed.original;
  }
  const original = g.fetch;
  if (typeof original !== "function") throw new Error("fetch is not available");
  const bound = original.bind(globalThis);
  const state = { original: bound, observed: bound, monitor: monitor2 };
  const observed = function(input, init) {
    var _a2, _b2, _c;
    const started = Date.now();
    const promise = original.apply(this != null ? this : globalThis, arguments);
    const m = state.monitor;
    if (!m) return promise;
    try {
      const url = typeof input === "string" ? input : (_a2 = input == null ? void 0 : input.url) != null ? _a2 : "";
      const method = (_c = (_b2 = init == null ? void 0 : init.method) != null ? _b2 : input == null ? void 0 : input.method) != null ? _c : "GET";
      promise.then(
        (res) => {
          var _a3;
          return m.network({ url, method, status: (_a3 = res == null ? void 0 : res.status) != null ? _a3 : null, durationMs: Date.now() - started });
        },
        (err) => m.network({ url, method, status: null, durationMs: Date.now() - started, failure: failureOf(err) })
      );
    } catch {
    }
    return promise;
  };
  state.observed = observed;
  installed = state;
  g.fetch = state.observed;
  return bound;
}
function failureOf(err) {
  var _a2;
  const e = err;
  if ((e == null ? void 0 : e.name) === "AbortError") return "cancelled";
  const m = ((_a2 = e == null ? void 0 : e.message) != null ? _a2 : "").toLowerCase();
  if (m.includes("timeout") || m.includes("timed out")) return "timeout";
  if (m.includes("network request failed") || m.includes("failed to fetch") || m.includes("offline")) return "offline";
  return "unknown";
}
function uninstallFetch() {
  if (!installed) return false;
  const g = globalThis;
  installed.monitor = null;
  const restored = g.fetch === installed.observed;
  if (restored) {
    g.fetch = installed.original;
    installed = null;
  }
  return restored;
}

// src/rn/UrMonitor.ts
var monitor = null;
var rawFetch = null;
var initialized = false;
var pendingNav = [];
var pendingUser = null;
var detachers = [];
var errorHandlerActive = false;
var insetsDp = { top: 0, bottom: 0, left: 0, right: 0 };
function defaultStorage() {
  var _a2;
  try {
    const mod = require("@react-native-async-storage/async-storage");
    return (_a2 = mod == null ? void 0 : mod.default) != null ? _a2 : mod;
  } catch {
    return null;
  }
}
function readInsets() {
  var _a2, _b2, _c, _d, _e, _f;
  try {
    const m = (_b2 = (_a2 = require("react-native-safe-area-context")) == null ? void 0 : _a2.initialWindowMetrics) == null ? void 0 : _b2.insets;
    if (m) insetsDp = { top: (_c = m.top) != null ? _c : 0, bottom: (_d = m.bottom) != null ? _d : 0, left: (_e = m.left) != null ? _e : 0, right: (_f = m.right) != null ? _f : 0 };
  } catch {
  }
}
var UrMonitor = {
  init(options) {
    var _a2, _b2;
    if (initialized) return;
    initialized = true;
    try {
      const os = import_react_native.Platform.OS;
      const platform = os === "android" || os === "ios" ? os : os === "web" ? options.platformOverride : void 0;
      if (!platform) return;
      const storage = (_a2 = options.storage) != null ? _a2 : defaultStorage();
      if (!storage) return;
      void boot(options, platform, storage);
    } catch (err) {
      (_b2 = options.debug) == null ? void 0 : _b2.call(options, `[UrMonitor] init failed: ${String(err)}`);
    }
  },
  /** Accepts a NavigationContainerRef (createNavigationContainerRef) or a React ref to <NavigationContainer>. */
  attachNavigation(ref) {
    if (!ref) return;
    const m = monitor;
    if (!m) {
      if (!pendingNav.includes(ref)) pendingNav.push(ref);
      return;
    }
    let attempts = 0;
    const attach = () => {
      try {
        attachNow();
      } catch (err) {
        fault(err);
      }
    };
    const attachNow = () => {
      const nav = typeof ref.addListener === "function" ? ref : ref.current;
      if (!nav || typeof nav.addListener !== "function") {
        if (attempts++ < 50) setTimeout(attach, 200);
        return;
      }
      let method = "unknown";
      const off = [];
      off.push(nav.addListener("__unsafe_action__", (e) => {
        var _a2, _b2;
        method = methodOf((_b2 = (_a2 = e == null ? void 0 : e.data) == null ? void 0 : _a2.action) == null ? void 0 : _b2.type);
      }));
      const onState = () => {
        var _a2;
        try {
          const name = (_a2 = nav.getCurrentRoute()) == null ? void 0 : _a2.name;
          const t0 = Date.now();
          m.screenChanged(name, method);
          method = "unknown";
          import_react_native.InteractionManager.runAfterInteractions(() => m.screenLoaded(name, Date.now() - t0, "interactive"));
        } catch {
        }
      };
      off.push(nav.addListener("state", onState));
      if (!nav.isReady || nav.isReady()) onState();
      else off.push(nav.addListener("ready", onState));
      detachers.push(() => {
        for (const u of off) {
          try {
            u == null ? void 0 : u();
          } catch {
          }
        }
      });
    };
    attach();
  },
  /** App user id on sign-in, null on sign-out. Only a salted hash is used. */
  identify(appUserId) {
    if (monitor) monitor.identify(appUserId);
    else pendingUser = { value: appUserId };
  },
  /** For an error boundary: reports a render error (message is never sent). */
  captureError(error, options = {}) {
    monitor == null ? void 0 : monitor.error(error, options.fatal === true, "render");
  },
  /** Sends queued events now (e.g. before an expected app exit). */
  flush() {
    try {
      monitor == null ? void 0 : monitor.flush().catch((err) => fault(err));
    } catch (err) {
      fault(err);
    }
  },
  /** @internal an error inside one of the SDK hooks: counted by the circuit breaker, never rethrown */
  _fault(err) {
    fault(err);
  },
  /** @internal used by <MonitorRoot> */
  _gesture(g, target, pageX, pageY, endX, endY) {
    const m = monitor;
    if (!m) return;
    const { width, height } = import_react_native.Dimensions.get("window");
    const scale = import_react_native.PixelRatio.get();
    const w = width - insetsDp.left - insetsDp.right;
    const h = height - insetsDp.top - insetsDp.bottom;
    if (w <= 0 || h <= 0) return;
    const norm = (px, py) => ({ x: (px - insetsDp.left) / w, y: (py - insetsDp.top) / h });
    const viewport = {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      orientation: width > height ? "landscape" : "portrait",
      insets: {
        top: Math.round(insetsDp.top * scale),
        bottom: Math.round(insetsDp.bottom * scale),
        left: Math.round(insetsDp.left * scale),
        right: Math.round(insetsDp.right * scale)
      }
    };
    m.gesture(g, target, viewport, norm(pageX, pageY), endX !== void 0 && endY !== void 0 ? norm(endX, endY) : void 0);
  },
  /** @internal tests */
  _instance() {
    return monitor;
  },
  /** @internal tests / hot reload */
  async _reset() {
    await (monitor == null ? void 0 : monitor.shutdown());
    detach();
    initialized = false;
    pendingNav = [];
    pendingUser = null;
  },
  /** @internal true while the SDK is hooked into the app */
  _active() {
    return monitor !== null;
  }
};
function fault(err) {
  try {
    monitor == null ? void 0 : monitor.fault(err);
  } catch {
  }
}
function methodOf(type) {
  switch (type) {
    case "PUSH":
    case "NAVIGATE":
    case "NAVIGATE_DEPRECATED":
      return "push";
    case "POP":
    case "GO_BACK":
    case "POP_TO":
    case "POP_TO_TOP":
      return "back";
    case "REPLACE":
    case "RESET":
      return "replace";
    case "JUMP_TO":
      return "tab";
    default:
      return "unknown";
  }
}
function installErrorHandler(m) {
  const eu = globalThis.ErrorUtils;
  if (!eu) return;
  const previous = eu.getGlobalHandler();
  errorHandlerActive = true;
  const ours = (error, isFatal) => {
    if (errorHandlerActive) {
      try {
        m.error(error, isFatal === true);
      } catch {
      }
    }
    previous == null ? void 0 : previous(error, isFatal);
  };
  eu.setGlobalHandler(ours);
  detachers.push(() => {
    errorHandlerActive = false;
    try {
      if (eu.getGlobalHandler() === ours) eu.setGlobalHandler(previous);
    } catch {
    }
  });
}
async function boot(options, platform, storage) {
  var _a2, _b2;
  try {
    const base = options.endpoint.replace(/\/+$/, "");
    const configUrl = `${base}/api/v1/config/client?platform=${platform}&app_version=${encodeURIComponent(options.appVersion)}`;
    const killed = await readKilled(storage);
    if (!killed) {
      const broken = await readBreaker(storage, Date.now());
      if (broken && Date.now() < broken.openUntil) {
        (_a2 = options.debug) == null ? void 0 : _a2.call(options, `[UrMonitor] circuit breaker open until ${new Date(broken.openUntil).toISOString()}`);
        return;
      }
    }
    if (killed) {
      if (Date.now() < killed.nextCheckAt) return;
      setTimeout(() => {
        void (async () => {
          try {
            const g = globalThis;
            const r = await probeKillSwitch(g.fetch.bind(globalThis), configUrl, options.ingestKey);
            if (r === "lifted") {
              await storage.removeItem(KEY_KILLED).catch(() => void 0);
              startFull(options, platform, storage);
            } else {
              await writeKilled(storage, { ...killed, nextCheckAt: Date.now() + (r === "killed" ? KILL_RECHECK_MS : KILL_RECHECK_OFFLINE_MS) });
            }
          } catch {
          }
        })();
      }, 3e4);
      return;
    }
    startFull(options, platform, storage);
  } catch (err) {
    (_b2 = options.debug) == null ? void 0 : _b2.call(options, `[UrMonitor] boot failed: ${String(err)}`);
  }
}
function startFull(options, platform, storage) {
  var _a2, _b2;
  try {
    readInsets();
    const g = globalThis;
    rawFetch = g.fetch.bind(globalThis);
    const fetchForSdk = (url, init) => rawFetch(url, init);
    const m = new Monitor({
      endpoint: options.endpoint,
      ingestKey: options.ingestKey,
      appVersion: options.appVersion,
      platform,
      osVersion: String((_a2 = import_react_native.Platform.Version) != null ? _a2 : ""),
      storage,
      fetch: fetchForSdk,
      userIdSalt: options.userIdSalt,
      hostLabels: options.hostLabels,
      debug: options.debug,
      onKill: () => detach(),
      onBreak: () => detach()
    });
    monitor = m;
    if (options.observeNetwork !== false) {
      rawFetch = instrumentFetch(m);
      detachers.push(() => {
        uninstallFetch();
      });
    }
    if (options.observeErrors !== false) installErrorHandler(m);
    const sub = import_react_native.AppState.addEventListener("change", (st) => monitor == null ? void 0 : monitor.appState(st));
    detachers.push(() => {
      var _a3;
      try {
        (_a3 = sub == null ? void 0 : sub.remove) == null ? void 0 : _a3.call(sub);
      } catch {
      }
    });
    if (pendingUser) m.identify(pendingUser.value);
    pendingUser = null;
    const navs = pendingNav;
    pendingNav = [];
    for (const n of navs) UrMonitor.attachNavigation(n);
    void m.start();
  } catch (err) {
    (_b2 = options.debug) == null ? void 0 : _b2.call(options, `[UrMonitor] start failed: ${String(err)}`);
    detach();
  }
}
function detach() {
  monitor = null;
  for (const d of detachers.splice(0)) {
    try {
      d();
    } catch {
    }
  }
}

// src/rn/MonitorRoot.tsx
var import_react = require("react");
var import_react_native2 = require("react-native");

// src/core/gestures.ts
var GESTURE = {
  tapMaxMs: 500,
  moveSlopDp: 10,
  swipeMinDp: 30,
  swipeMaxMs: 1e3,
  doubleTapMs: 300,
  doubleTapDp: 30
};
var GestureTracker = class {
  constructor() {
    this.start = null;
    this.multi = false;
    this.lastTap = null;
  }
  onStart(p, touches) {
    if (touches > 1) {
      this.multi = true;
      return;
    }
    this.start = p;
    this.multi = false;
  }
  onMove(touches) {
    if (touches > 1) this.multi = true;
  }
  onCancel() {
    this.start = null;
    this.multi = false;
  }
  /** @param inScrollContainer the touch started inside a scrollable container: a drag there is a scroll. */
  onEnd(p, inScrollContainer) {
    const s = this.start;
    this.start = null;
    if (!s || this.multi) {
      this.multi = false;
      return null;
    }
    const dx = p.x - s.x;
    const dy = p.y - s.y;
    const dist = Math.hypot(dx, dy);
    const ms = Math.max(0, p.t - s.t);
    if (dist <= GESTURE.moveSlopDp) {
      if (ms >= GESTURE.tapMaxMs) {
        this.lastTap = null;
        return { type: "long_press", start: s, durationMs: ms };
      }
      const prev = this.lastTap;
      if (prev && s.t - prev.t <= GESTURE.doubleTapMs && Math.hypot(s.x - prev.x, s.y - prev.y) <= GESTURE.doubleTapDp) {
        this.lastTap = null;
        return { type: "double_tap", start: s };
      }
      this.lastTap = s;
      return { type: "tap", start: s };
    }
    this.lastTap = null;
    const direction = Math.abs(dx) >= Math.abs(dy) ? dx > 0 ? "right" : "left" : dy > 0 ? "down" : "up";
    if (inScrollContainer) {
      const content = direction === "up" ? "down" : direction === "down" ? "up" : direction === "left" ? "right" : "left";
      return dist >= GESTURE.swipeMinDp ? { type: "scroll", start: s, direction: content } : null;
    }
    if (dist >= GESTURE.swipeMinDp && ms <= GESTURE.swipeMaxMs) {
      return { type: "swipe", start: s, end: p, direction, durationMs: ms };
    }
    return null;
  }
};

// src/rn/elementResolver.ts
var MAX_DEPTH = 30;
var TEXT_INPUT = /* @__PURE__ */ new Set([
  "TextInput",
  "RCTSinglelineTextInputView",
  "RCTMultilineTextInputView",
  "AndroidTextInput",
  "RCTTextInput",
  "input",
  "textarea",
  "select"
]);
var SCROLL = /* @__PURE__ */ new Set([
  "ScrollView",
  "FlatList",
  "SectionList",
  "VirtualizedList",
  "VirtualizedSectionList",
  "RCTScrollView",
  "AndroidHorizontalScrollView",
  "RCTScrollContentView",
  "AnimatedComponent(ScrollView)"
]);
function typeName(t) {
  var _a2, _b2;
  if (typeof t === "string") return t;
  if (!t || typeof t !== "function" && typeof t !== "object") return "";
  const o = t;
  return o.displayName || o.name || ((_a2 = o.render) == null ? void 0 : _a2.displayName) || ((_b2 = o.render) == null ? void 0 : _b2.name) || (o.type ? typeName(o.type) : "");
}
function fiberOfNode(node) {
  if (!node || typeof node !== "object") return null;
  try {
    const key = Object.keys(node).find((k) => k.startsWith("__reactFiber$"));
    return key ? node[key] : null;
  } catch {
    return null;
  }
}
function str(v) {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function resolveTarget(event) {
  var _a2, _b2, _c, _d, _e, _f, _g, _h, _i;
  const result = { elementId: null, targetType: "unknown", sensitive: false, scrollContainerId: null };
  const ev = event;
  let fiber = (_c = (_b2 = ev == null ? void 0 : ev._targetInst) != null ? _b2 : fiberOfNode((_a2 = ev == null ? void 0 : ev.nativeEvent) == null ? void 0 : _a2.target)) != null ? _c : fiberOfNode(ev == null ? void 0 : ev.target);
  let pressable = false;
  let role = null;
  for (let depth = 0; fiber && depth < MAX_DEPTH; depth++, fiber = (_d = fiber.return) != null ? _d : null) {
    const props = (_e = fiber.memoizedProps) != null ? _e : {};
    const name = typeName(fiber.type);
    if (TEXT_INPUT.has(name) || props.secureTextEntry === true || typeof props.onChangeText === "function" || props.urMonitorPrivate === true) {
      result.sensitive = true;
      return result;
    }
    const id = (_g = (_f = str(props.testID)) != null ? _f : str(props.nativeID)) != null ? _g : str(props["data-testid"]);
    if (id && /^(private|secure|sensitive)/i.test(id)) {
      result.sensitive = true;
      return result;
    }
    if (!result.elementId && id) result.elementId = toElementId(id);
    if (!pressable && (typeof props.onPress === "function" || typeof props.onLongPress === "function")) pressable = true;
    if (!role) role = (_h = str(props.accessibilityRole)) != null ? _h : str(props.role);
    if (!result.scrollContainerId && (SCROLL.has(name) || typeof props.onScroll === "function" && props.scrollEventThrottle !== void 0)) {
      result.scrollContainerId = id ? (_i = toElementId(id)) != null ? _i : "scroll" : "scroll";
    }
  }
  result.targetType = targetType(result.elementId, role, pressable);
  return result;
}
function targetType(elementId, role, pressable) {
  var _a2;
  switch (role) {
    case "button":
    case "imagebutton":
      return role === "button" ? "button" : "icon";
    case "link":
      return "link";
    case "tab":
      return "tab";
    case "switch":
    case "checkbox":
    case "radio":
    case "togglebutton":
      return "toggle";
    case "image":
      return "icon";
    default:
      break;
  }
  const tokens = (_a2 = elementId == null ? void 0 : elementId.split("-")) != null ? _a2 : [];
  if (tokens.some((t) => t === "tab" || t === "tabs")) return "tab";
  if (tokens.some((t) => t === "card")) return "card";
  if (tokens.some((t) => t === "item" || t === "row")) return "list_item";
  if (tokens.some((t) => t === "toggle" || t === "switch" || t === "checkbox")) return "toggle";
  if (tokens.some((t) => t === "link")) return "link";
  if (tokens.some((t) => t === "icon")) return "icon";
  return pressable || tokens.some((t) => t === "button" || t === "btn" || t === "submit") ? "button" : "unknown";
}

// src/rn/MonitorRoot.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var FILL = { flex: 1 };
function point(n) {
  var _a2, _b2, _c;
  const t = (_c = (_a2 = n.changedTouches) == null ? void 0 : _a2[0]) != null ? _c : (_b2 = n.touches) == null ? void 0 : _b2[0];
  const x2 = typeof n.pageX === "number" ? n.pageX : t == null ? void 0 : t.pageX;
  const y = typeof n.pageY === "number" ? n.pageY : t == null ? void 0 : t.pageY;
  return typeof x2 === "number" && typeof y === "number" ? { x: x2, y } : null;
}
function MonitorRoot({ children, style, navigationRef, userId }) {
  const tracker = (0, import_react.useRef)(new GestureTracker());
  const target = (0, import_react.useRef)(null);
  (0, import_react.useEffect)(() => {
    try {
      if (navigationRef) UrMonitor.attachNavigation(navigationRef);
    } catch (err) {
      UrMonitor._fault(err);
    }
  }, [navigationRef]);
  (0, import_react.useEffect)(() => {
    try {
      if (userId !== void 0) UrMonitor.identify(userId);
    } catch (err) {
      UrMonitor._fault(err);
    }
  }, [userId]);
  const onStart = (e) => {
    var _a2, _b2;
    if (!UrMonitor._active()) return;
    try {
      const n = e.nativeEvent;
      const p = point(n);
      if (!p) return;
      target.current = resolveTarget(e);
      tracker.current.onStart({ ...p, t: Date.now() }, (_b2 = (_a2 = n.touches) == null ? void 0 : _a2.length) != null ? _b2 : 1);
    } catch (err) {
      UrMonitor._fault(err);
    }
  };
  const onMove = (e) => {
    var _a2, _b2;
    try {
      tracker.current.onMove((_b2 = (_a2 = e.nativeEvent.touches) == null ? void 0 : _a2.length) != null ? _b2 : 1);
    } catch (err) {
      UrMonitor._fault(err);
    }
  };
  const onEnd = (e) => {
    try {
      const p = point(e.nativeEvent);
      const t = target.current;
      target.current = null;
      if (!t || !p) return;
      const g = tracker.current.onEnd({ ...p, t: Date.now() }, t.scrollContainerId !== null);
      if (!g || t.sensitive) return;
      if (g.type === "swipe") UrMonitor._gesture(g, t, g.start.x, g.start.y, g.end.x, g.end.y);
      else UrMonitor._gesture(g, t, g.start.x, g.start.y);
    } catch (err) {
      UrMonitor._fault(err);
    }
  };
  const onCancel = () => {
    target.current = null;
    try {
      tracker.current.onCancel();
    } catch (err) {
      UrMonitor._fault(err);
    }
  };
  const capture = { onTouchStartCapture: onStart, onTouchMoveCapture: onMove, onTouchEndCapture: onEnd, onTouchCancelCapture: onCancel };
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_react_native2.View, { style: style != null ? style : FILL, collapsable: false, ...capture, children });
}
