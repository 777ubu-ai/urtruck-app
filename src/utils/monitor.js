// UrTruck Monitor Sensor SDK — the ONLY place the app talks to it.
//
// Off unless a build explicitly configures it: both EXPO_PUBLIC_MONITOR_URL and EXPO_PUBLIC_MONITOR_KEY must be
// set at build time, and the platform must be Android or iOS (web/PWA is never monitored). A production build
// additionally accepts only an https:// Monitor URL, so it can never report to a local or test Monitor over plain
// HTTP. Builds without the two variables (the default in CI) contain the SDK but never start it. Even when on, what is
// collected is decided remotely in the Monitor's Sensor Control Center (declarative config, no code), and the
// SDK's built-in privacy rules (no input text, no touches on inputs, restricted OTP/phone/chat/document screens,
// no URLs or bodies) cannot be relaxed by any configuration. Every call below is a no-op when monitoring is off,
// and the SDK never throws into the app or blocks the UI.
//
// Docs: UrTruck Monitor repository, docs/SENSOR_SDK.md.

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

/** Called once from index.js, after App (and Sentry) are initialised. */
export function startMonitor() {
  if (!MONITOR_ENABLED || started) return;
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

/** Passive touch observer around the app root; a plain pass-through when monitoring is off. */
export function MonitorRoot({ children }) {
  return MONITOR_ENABLED ? <SdkMonitorRoot>{children}</SdkMonitorRoot> : children;
}

export function attachMonitorNavigation(navRef) {
  if (MONITOR_ENABLED) UrMonitor.attachNavigation(navRef);
}

/** The app's user id on sign-in, null on sign-out; only a salted hash leaves the device. */
export function identifyMonitorUser(userId) {
  if (MONITOR_ENABLED) UrMonitor.identify(userId ?? null);
}

/** Render errors caught by ErrorBoundary (the message is never sent). */
export function captureMonitorError(error) {
  if (MONITOR_ENABLED) UrMonitor.captureError(error);
}
