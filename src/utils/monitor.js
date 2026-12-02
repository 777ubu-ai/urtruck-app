// UrTruck Monitor Sensor SDK — the ONLY place the app talks to it (plug & play, docs/qa/URTRUCK_MONITOR_SDK.md).
//
// Integration points in the app: <MonitorRoot> in App.js and one optional line in ErrorBoundary.js. Nothing in the
// app reads anything from the SDK, so no business logic depends on it.
//
// Off unless a build explicitly configures it: both EXPO_PUBLIC_MONITOR_URL and EXPO_PUBLIC_MONITOR_KEY must be set
// at build time, and the platform must be Android or iOS (web/PWA is never monitored). A production build
// additionally accepts only an https:// Monitor URL. Builds without the two variables contain the SDK but never start
// it. Even when on, what is collected is decided remotely in the Monitor's Sensor Control Center (declarative config,
// no code), and the SDK's built-in privacy rules cannot be relaxed by any configuration.
//
// Fail-open: every call below is wrapped; the SDK runs asynchronously, never throws into the app, has a remote kill
// switch and an automatic circuit breaker that detaches it after repeated internal errors.

import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { MonitorRoot as SdkMonitorRoot, UrMonitor } from '@urtruck/monitor-sdk';
import { APP_ENV, SERVER_URL } from '../config/env';

// Static EXPO_PUBLIC_* access so Metro inlines the values (same rule as EXPO_PUBLIC_API_URL in config/env.js).
const MONITOR_URL = (process.env.EXPO_PUBLIC_MONITOR_URL || '').replace(/\/+$/, '');
const MONITOR_KEY = process.env.EXPO_PUBLIC_MONITOR_KEY || '';

export const MONITOR_ENABLED = Boolean(MONITOR_URL && MONITOR_KEY)
  && (Platform.OS === 'android' || Platform.OS === 'ios')
  && (APP_ENV !== 'production' || /^https:\/\//i.test(MONITOR_URL));

function hostOf(url) {
  const m = /^[a-z]+:\/\/([^/:?#]+)/i.exec(String(url || ''));
  return m ? m[1].toLowerCase() : '';
}

let started = false;

// Idempotent; runs on the first render of <MonitorRoot>, i.e. after App's module (and Sentry.init) was evaluated.
function startOnce() {
  if (started) return;
  started = true;
  try {
    const hostLabels = {};
    const apiHost = hostOf(SERVER_URL);
    if (apiHost) hostLabels[apiHost] = 'api';
    UrMonitor.init({
      endpoint: MONITOR_URL,
      ingestKey: MONITOR_KEY,
      appVersion: Constants?.expoConfig?.version || '0',
      userIdSalt: 'urtruck-monitor-v1',
      hostLabels,
    });
  } catch {
    // monitoring must never affect the app
  }
}

/**
 * Passive observer around the app root: touches, screen transitions (navigationRef) and the signed-in user
 * (userId, only a salted hash is used). A plain pass-through when monitoring is off.
 */
export function MonitorRoot({ children, navigationRef, userId }) {
  if (!MONITOR_ENABLED) return children;
  startOnce();
  return (
    <SdkMonitorRoot navigationRef={navigationRef} userId={userId}>
      {children}
    </SdkMonitorRoot>
  );
}

/** Optional: render errors caught by ErrorBoundary (only the error name and a stack hash, never the message). */
export function captureMonitorError(error) {
  if (!MONITOR_ENABLED) return;
  try { UrMonitor.captureError(error); } catch { /* never affect the app */ }
}
