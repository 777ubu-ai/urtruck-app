// Read-only release checks. Run before signing and again with the exported IPA.
// Usage: node scripts/ops/verify_001_ios_release.mjs [path-to-ipa]
// Set URTRUCK_SOURCE_SHA, EXPO_PUBLIC_API_URL and ASC_CREDENTIALS_FILE.
// Artifact verification additionally requires URTRUCK_APPLE_TEAM_ID.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const branch = '001-nachalo/fix-release';
const base = '89296e3f6232f12d8f20a949bb12dfd834a51b7c';
const bundleID = 'com.urtruck.app';
const productionURL = 'https://urtruck.kz';
const appId = '6764504167';
const apple = 'https://api.appstoreconnect.apple.com';
const sha = process.env.URTRUCK_SOURCE_SHA;
const [ipa, ...extraArguments] = process.argv.slice(2);
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', timeout: 60000 }).trim();
assert.equal(extraArguments.length, 0, 'Expected at most one IPA path');
assert.match(sha || '', /^[a-f0-9]{40}$/, 'Expected the approved source SHA');
assert.equal(run('git', 'branch', '--show-current'), branch, 'Wrong release branch');
assert.equal(run('git', 'rev-parse', 'HEAD'), sha, 'Wrong local HEAD');
run('git', 'merge-base', '--is-ancestor', base, sha);
assert.equal(run('git', 'status', '--porcelain'), '', 'Working copy is dirty');
assert.equal(process.env.EXPO_PUBLIC_API_URL, productionURL, 'Wrong release API');
assert.notEqual(process.env.URTRUCK_BUILD_FLAVOR, 'qa2', 'QA2 build flavour');
assert.notEqual(process.env.URTRUCK_QA2_INTERNAL_STORE, 'true', 'QA2 store build');

const remoteSha = run('gh', 'api', 'repos/777ubu-ai/urtruck-app/git/ref/heads/' + branch, '--jq', '.object.sha');
assert.equal(remoteSha, sha, 'GitHub release branch moved');
const { expo } = JSON.parse(readFileSync('app.json', 'utf8'));
const version = expo.version;
const build = String(expo.ios.buildNumber);
assert.match(version, /^\d+\.\d+\.\d+$/, 'Invalid marketing version');
assert.match(build, /^[1-9][0-9]{0,8}$/, 'Invalid iOS build number');
assert.equal(expo.ios.bundleIdentifier, bundleID, 'Wrong configured bundle ID');

assert.ok(process.env.ASC_CREDENTIALS_FILE, 'Read-only App Store Connect credentials are required');
const credentials = JSON.parse(readFileSync(process.env.ASC_CREDENTIALS_FILE, 'utf8'));
assert.ok(credentials.keyIdentifier && credentials.issuerIdentifier && credentials.keyP8, 'Incomplete ASC credentials');
const now = Math.floor(Date.now() / 1000);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const payload = encode({ alg: 'ES256', kid: credentials.keyIdentifier, typ: 'JWT' }) + '.'
  + encode({ iss: credentials.issuerIdentifier, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' });
const jwt = payload + '.' + sign('sha256', Buffer.from(payload), {
  key: credentials.keyP8, dsaEncoding: 'ieee-p1363',
}).toString('base64url');

async function asc(path) {
  const url = new URL(path, apple);
  assert.equal(url.origin, apple, 'Unexpected ASC endpoint');
  assert.ok(url.pathname.startsWith('/v1/'), 'Unexpected ASC endpoint');
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + jwt }, redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  assert.ok(response.ok, 'App Store Connect HTTP ' + response.status);
  return response.json();
}

async function* records(path) {
  while (path) {
    const page = await asc(path);
    assert.ok(Array.isArray(page.data), 'Unexpected ASC list response');
    yield* page.data;
    path = page.links?.next;
  }
}

const appPath = '/v1/apps/' + appId;
assert.equal((await asc(appPath)).data.attributes.bundleId, bundleID);
const editableStates = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED']);
for await (const item of records(appPath + '/appStoreVersions?filter[platform]=IOS&limit=100')) {
  const attributes = item.attributes;
  if (attributes.versionString === version) {
    assert.ok(editableStates.has(attributes.appStoreState), 'App Store version is closed or under review');
  }
}
for await (const item of records('/v1/builds?filter[app]=' + appId + '&filter[version]=' + build)) {
  const release = (await asc('/v1/builds/' + encodeURIComponent(item.id) + '/preReleaseVersion')).data;
  assert.ok(release?.attributes?.version, 'Missing Apple prerelease version');
  assert.ok(
    release.attributes.platform !== 'IOS' || release.attributes.version !== version,
    'Build number already exists for this iOS version',
  );
}
for await (const item of records(appPath + '/buildUploads?limit=200')) {
  const attributes = item.attributes;
  assert.match(attributes.cfBundleVersion || '', /^[0-9]+(?:\.[0-9]+)*$/, 'Unexpected Apple build upload version');
  assert.ok(attributes.cfBundleShortVersionString, 'Unexpected Apple build upload marketing version');
  assert.ok(
    attributes.platform !== 'IOS' || attributes.cfBundleShortVersionString !== version || attributes.cfBundleVersion !== build,
    'Version and build are already registered as an Apple upload',
  );
}

const evidence = { branch, sha, version, build, bundleID, api: productionURL, checkedAt: new Date().toISOString() };
if (ipa) {
  const team = process.env.URTRUCK_APPLE_TEAM_ID;
  assert.match(team || '', /^[A-Z0-9]{10}$/, 'Expected the Apple signing team ID');
  assert.ok(existsSync(ipa), 'IPA path does not exist');
  const directory = mkdtempSync(join(tmpdir(), 'urtruck-001-ipa-'));
  try {
    run('ditto', '-x', '-k', ipa, directory);
    const payloadDir = join(directory, 'Payload');
    const apps = readdirSync(payloadDir, { withFileTypes: true })
      .filter(item => item.isDirectory() && item.name.endsWith('.app'));
    assert.equal(apps.length, 1, 'Expected one IPA application');
    const appDir = join(payloadDir, apps[0].name);
    run('codesign', '--verify', '--deep', '--strict', appDir);
    const requirement = 'identifier "' + bundleID + '" and anchor apple generic and certificate leaf[subject.OU] = "' + team
      + '" and (certificate leaf[subject.CN] beginswith "Apple Distribution:" or certificate leaf[subject.CN] beginswith "iPhone Distribution:")';
    run('codesign', '--verify', '-R=' + requirement, appDir);
    const field = name => run('plutil', '-extract', name, 'raw', '-o', '-', join(appDir, 'Info.plist'));
    assert.equal(field('CFBundleIdentifier'), bundleID);
    assert.equal(field('CFBundleShortVersionString'), version);
    assert.equal(field('CFBundleVersion'), build);
    const config = JSON.parse(readFileSync(join(appDir, 'EXConstants.bundle', 'app.config'), 'utf8'));
    assert.equal(config.extra.urtruckSourceSha, sha, 'Wrong embedded SHA');
    assert.equal(config.extra.urtruckApiUrl, productionURL, 'Wrong embedded API');
    assert.equal(config.extra.urtruckBuildFlavor, 'production', 'Wrong embedded build flavour');
    assert.ok(readFileSync(join(appDir, 'main.jsbundle')).includes(Buffer.from(productionURL)), 'API missing from JS bundle');
    evidence.ipaSHA256 = run('shasum', '-a', '256', ipa).split(/\s+/)[0];
    evidence.signingTeam = team;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
console.log(JSON.stringify(evidence));
