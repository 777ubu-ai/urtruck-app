import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const workflow = readFileSync('.github/workflows/build-android-apk.yml', 'utf8');
const webWorkflow = readFileSync('.github/workflows/qa2-web-deploy.yml', 'utf8');
const testflightWorkflow = readFileSync('.github/workflows/testflight-rc.yml', 'utf8');
const playWorkflow = readFileSync('.github/workflows/deploy-play.yml', 'utf8');
const iosPodfile = readFileSync('ios/Podfile', 'utf8');
const iosPodProperties = readFileSync('ios/Podfile.properties.json', 'utf8');
const iosProject = readFileSync('ios/UrTruck.xcodeproj/project.pbxproj', 'utf8');
const androidAppBuild = readFileSync('android/app/build.gradle', 'utf8');

test('distributed QA2 requires a healthy non-production API target', () => {
  assert.ok(workflow.includes('QA_API_URL: https://qa2.urtruck.kz'));
  assert.ok(workflow.includes('QA2 Android build must not target production'));
  assert.ok(workflow.includes('urtruck.kz|www.urtruck.kz|185.22.65.11'));
  assert.ok(workflow.includes('for path in /health /api/version'));
  assert.ok(workflow.includes("printf 'EXPO_PUBLIC_API_URL=%s\\n' \"$QA_API_URL\""));
  assert.ok(!workflow.includes('EXPO_PUBLIC_API_URL=https://urtruck.kz'));
  assert.ok(!workflow.includes('EXPO_PUBLIC_API_URL=http://127.0.0.1:18001'));
});

test('the distributed QA APK enables and records the external feed', () => {
  const buildContract = workflow.split('- name: Set QA2 build contract')[1]?.split('>> "$GITHUB_ENV"')[0] || '';
  assert.ok(buildContract.includes('EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED=true'));
  assert.ok(workflow.includes('echo "externalFreightEnabled=true"'));
  assert.ok(workflow.includes('scripts/verify_android_embedded_config.py --apk'));
});

test('the deployed QA2 Web build enables the external public feed', () => {
  const buildStep = webWorkflow.split('- name: Build QA web with Yandex Maps')[1]?.split('- name: Upload immutable QA web release')[0] || '';
  assert.ok(buildStep.includes("EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED: 'true'"));
});

test('the client reads the external feed flag stored in the QA build manifest', () => {
  const config = readFileSync('app.config.js', 'utf8');
  const runtime = readFileSync('src/utils/externalFreightFeed.js', 'utf8');
  const key = config.match(/(urtruckExternalFreight\w*): process.env.EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED/)?.[1];
  assert.ok(key, 'QA Expo config does not record the external feed flag');
  assert.ok(runtime.includes(`extra?.${key}`), `runtime does not read QA manifest flag ${key}`);
});

test('QA081 checks out and records an explicitly supplied exact source SHA', () => {
  const sourceInput = workflow.match(/source_ref:\n([\s\S]*?)\n\s*version_name:/)?.[1] || '';
  assert.ok(sourceInput.includes('required: true'));
  assert.ok(!sourceInput.includes('default:'), 'QA2 build must not silently reuse a stale source SHA');
  assert.ok(workflow.includes('ref: ${{ inputs.source_ref || github.sha }}'));
  assert.ok(workflow.includes('test "$RESOLVED_SOURCE_SHA" = "$EXPECTED_SOURCE_SHA"'));
  assert.ok(workflow.includes('URTRUCK_VERSION_CODE=$VERSION_CODE'));
  assert.ok(workflow.includes('sourceSHA=${URTRUCK_SOURCE_SHA}'));
});

test('live QA2 keeps MapKit and Firebase secret injection and the isolated package', () => {
  assert.ok(workflow.includes('secrets.YANDEX_MAPKIT_API_KEY'));
  assert.ok(workflow.includes('YANDEX_MAPKIT_API_KEY is required'));
  assert.ok(workflow.includes('secrets.QA2_ANDROID_GOOGLE_SERVICES_JSON_BASE64'));
  assert.ok(!workflow.includes('secrets.ANDROID_GOOGLE_SERVICES_JSON_BASE64'));
  assert.ok(workflow.includes("play-services-location:21.3.0"));
  assert.ok(!workflow.includes("play-services-location:21.0.1"));
  assert.ok(workflow.includes('URTRUCK_EXPECTED_ANDROID_PACKAGE=com.urtruck.app.qa2'));
});

test('explicit QA release stays in the isolated QA2 package', () => {
  assert.ok(androidAppBuild.includes("project.hasProperty('URTRUCK_QA2')"));
  assert.ok(androidAppBuild.includes('applicationIdSuffix ".qa2"'));
  assert.ok(androidAppBuild.includes('versionNameSuffix "-qa2"'));
  assert.ok(androidAppBuild.includes("URTRUCK_ALLOW_DEBUG_SIGNED_RELEASE"));
});

test('TestFlight workflow requires admitted main SHA and an explicit API profile', () => {
  assert.ok(testflightWorkflow.includes('source_sha:'));
  assert.ok(testflightWorkflow.includes('BUILD_MAIN_CANDIDATE'));
  assert.ok(testflightWorkflow.includes('environment: production'));
  assert.ok(testflightWorkflow.includes('test "$GITHUB_REF_NAME" = main'));
  assert.ok(testflightWorkflow.includes('test "$(git rev-parse HEAD)" = "$QA_SOURCE_SHA"'));
  assert.ok(testflightWorkflow.includes('uses: ./.github/workflows/main-candidate-admission.yml'));
  assert.ok(testflightWorkflow.includes("test \"$QA_HOST\" = qa2.urtruck.kz"));
  assert.ok(!testflightWorkflow.includes('EXPO_PUBLIC_API_URL: https://urtruck.kz'));
});

test('Expo SDK 57 native iOS project uses the required deployment target and architecture', () => {
  assert.ok(iosPodfile.includes("podfile_properties['ios.deploymentTarget'] || '16.4'"));
  assert.equal(JSON.parse(iosPodProperties)['ios.deploymentTarget'], '16.4');
  assert.equal(JSON.parse(iosPodProperties).newArchEnabled, 'true');
  assert.ok(!iosProject.includes('IPHONEOS_DEPLOYMENT_TARGET = 15.1;'));
  assert.equal((iosProject.match(/IPHONEOS_DEPLOYMENT_TARGET = 16.4;/g) || []).length, 4);
});

test('Play workflow can build a signed AAB without submitting and records release identity', () => {
  assert.ok(playWorkflow.includes('submit_to_play:'));
  assert.ok(playWorkflow.includes('if: ${{ inputs.submit_to_play }}'));
  assert.ok(playWorkflow.includes('uses: actions/upload-artifact@v4'));
  assert.ok(playWorkflow.includes('AAB SHA-256=${aab_sha}'));
  assert.ok(playWorkflow.includes('Upload certificate SHA-256=${cert_sha}'));
});
