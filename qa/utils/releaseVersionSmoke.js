import fs from 'node:fs';
import assert from 'node:assert/strict';

const app = JSON.parse(fs.readFileSync('app.json', 'utf8')).expo;
const ios = fs.readFileSync('ios/UrTruck/Info.plist', 'utf8');
const android = fs.readFileSync('android/app/build.gradle', 'utf8');
const playWorkflow = fs.readFileSync('.github/workflows/deploy-play.yml', 'utf8');

const iosVersion = ios.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
const iosBuild = ios.match(/<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
const androidVersion = android.match(/versionName\s+["']([^"']+)["']/)?.[1];
const androidVersionCode = android.match(/versionCode\s+\(project\.hasProperty\('URTRUCK_VERSION_CODE'\)[\s\S]*?:\s*(\d+)\)/)?.[1];

assert.equal(iosVersion, app.version, `iOS version ${iosVersion} must match app.json ${app.version}`);
assert.equal(iosBuild, app.ios.buildNumber, `iOS build ${iosBuild} must match app.json ${app.ios.buildNumber}`);
assert.equal(androidVersion, app.version, `Android version ${androidVersion} must match app.json ${app.version}`);
assert.ok(Number(androidVersionCode) >= app.android.versionCode, `Android fallback versionCode ${androidVersionCode} must not be lower than app.json ${app.android.versionCode}`);

// Код явно выбирается после сверки всех треков, а не по локальному номеру запуска.
assert.match(playWorkflow, /group:\s*google-play-\$\{\{ github\.repository \}\}/, 'Play uploads must be serialized');
assert.match(playWorkflow, /cancel-in-progress:\s*false/);
assert.match(playWorkflow, /last_verified_version_code:/, 'Нужен подтверждённый максимум Google Play');
assert.match(playWorkflow, /test "\$URTRUCK_VERSION_CODE" -gt "\$PREVIOUS_CODE"/);
assert.match(playWorkflow, /2100000000/, 'Play workflow must enforce the Android versionCode upper bound');
assert.match(playWorkflow, /Verify built AAB identity and versionCode/, 'Play workflow must verify the version embedded in the AAB');
assert.doesNotMatch(
  playWorkflow,
  /URTRUCK_VERSION_CODE=\$\(\(100 \+ GITHUB_RUN_NUMBER\)\)/,
  'Play workflow must not execute the collision-prone run-number formula',
);

console.log(`Release versions aligned: iOS ${iosVersion} (${iosBuild}), Android ${androidVersion} (fallback ${androidVersionCode}); Play versionCode contract guarded`);
