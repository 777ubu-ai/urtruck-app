const { existsSync } = require('node:fs');
const { QA2_ANDROID_VERSION_CODE } = require('./config/qa2-android-build-metadata');

const isQa2 = process.env.URTRUCK_BUILD_FLAVOR === 'qa2';
const isTestFlight = process.env.URTRUCK_BUILD_FLAVOR === 'testflight-isolated';
const TESTFLIGHT_API_URL = 'https://pro-test.urtruck.kz:18447';
// Allow QA2 only for an explicitly opted-in Google Play Internal build,
// which retains the production package ID for in-place installation.
const isQa2InternalStore = process.env.URTRUCK_QA2_INTERNAL_STORE === 'true';
const qa2VersionCode = Number(process.env.URTRUCK_VERSION_CODE || QA2_ANDROID_VERSION_CODE);
const apiOverride = process.env.EXPO_PUBLIC_API_URL || '';
const PRODUCTION_API_URL = 'https://urtruck.kz';
const isProductionBuild = !isQa2 && !isQa2InternalStore && !isTestFlight;

const normalizedApiOverride = apiOverride.replace(/\/+$/, '');

if (isTestFlight && (isQa2InternalStore || normalizedApiOverride !== TESTFLIGHT_API_URL)) {
  throw new Error('Isolated TestFlight must use its exact TEST HTTPS API');
}

if (isQa2InternalStore) {
  let qa2InternalUrl;
  try {
    qa2InternalUrl = new URL(normalizedApiOverride);
  } catch {
    throw new Error('QA2 Internal store build requires https://qa2.urtruck.kz');
  }
  if (
    qa2InternalUrl.protocol !== 'https:'
    || qa2InternalUrl.hostname !== 'qa2.urtruck.kz'
    || qa2InternalUrl.port
    || qa2InternalUrl.pathname !== '/'
    || qa2InternalUrl.search
    || qa2InternalUrl.hash
  ) {
    throw new Error('QA2 Internal store build requires https://qa2.urtruck.kz');
  }
}

if (
  isProductionBuild
  && normalizedApiOverride
  && normalizedApiOverride !== PRODUCTION_API_URL
) {
  throw new Error(
    'Production Android build must use https://urtruck.kz; refusing a non-production API override',
  );
}

const sourceSha = process.env.URTRUCK_SOURCE_SHA || process.env.GITHUB_SHA || '';
if (sourceSha && !/^[0-9a-f]{40}$/.test(sourceSha)) throw new Error('Неверный SHA исходника сборки');

const resolvedApiUrl = isProductionBuild ? PRODUCTION_API_URL : apiOverride;
const externalFreightFeedEnabled = String(process.env.EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED || '').toLowerCase() === 'true';
const isolatedQa2Ios = isQa2 && process.env.URTRUCK_QA2_ISOLATED_IOS === 'true';

// QA2 must never silently reuse the production API. A missing or production
// endpoint makes the build fail before any test account can reach real data.
if (isQa2 && (!normalizedApiOverride || normalizedApiOverride === PRODUCTION_API_URL)) {
  throw new Error(
    'QA2 build requires EXPO_PUBLIC_API_URL pointing to an isolated non-production QA API',
  );
}

if (isQa2 && qa2VersionCode !== QA2_ANDROID_VERSION_CODE) {
  throw new Error(
    `QA2 Android versionCode must come from qa2-android-build-metadata (${QA2_ANDROID_VERSION_CODE})`,
  );
}

module.exports = ({ config }) => {
  const androidConfig = { ...config.android };
  if (androidConfig.googleServicesFile && !existsSync(androidConfig.googleServicesFile)) {
    delete androidConfig.googleServicesFile;
  }

  return ({
  ...config,
  version: isQa2 ? (process.env.URTRUCK_VERSION_NAME || '1.0.8') : config.version,
  extra: {
    ...(config.extra || {}),
    ...(process.env.EAS_BUILD_PROFILE
      ? { eas: { ...(config.extra?.eas || {}), profile: process.env.EAS_BUILD_PROFILE } }
      : {}),
    ...(resolvedApiUrl ? { urtruckApiUrl: resolvedApiUrl } : {}),
    ...(sourceSha ? { urtruckSourceSha: sourceSha } : {}),
    urtruckBuildFlavor: isTestFlight ? 'testflight-isolated' : (isQa2 ? 'qa2' : 'production'),
    urtruckExternalFreightFeedEnabled: externalFreightFeedEnabled,
  },
  android: {
    ...androidConfig,
    ...(isQa2
      ? {
          package: 'com.urtruck.app.qa2',
          versionCode: qa2VersionCode,
        }
      : {}),
  },
  ios: {
    ...config.ios,
    ...(isolatedQa2Ios ? { bundleIdentifier: 'com.urtruck.app.qa2' } : {}),
  },
  plugins: [
    ...(config.plugins || []),
    './plugins/withAndroidFullscreenSplash',
    './plugins/withAndroidPendingIntent',
    './plugins/withAndroidSnapshotLocation',
    ...(isQa2 ? ['./plugins/withQaLocalCleartext'] : []),
  ],
  });
};
