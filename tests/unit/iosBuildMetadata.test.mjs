import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('iOS использует версию и номер сборки из настроек Xcode', () => {
  const plist = readFileSync('ios/UrTruck/Info.plist', 'utf8');
  const project = readFileSync('ios/UrTruck.xcodeproj/project.pbxproj', 'utf8');
  assert.match(plist, /<key>CFBundleShortVersionString<\/key>\s*<string>\$\(MARKETING_VERSION\)<\/string>/);
  assert.match(plist, /<key>CFBundleVersion<\/key>\s*<string>\$\(CURRENT_PROJECT_VERSION\)<\/string>/);
  assert.match(project, /MARKETING_VERSION = [\d.]+;/);
  assert.match(project, /CURRENT_PROJECT_VERSION = \d+;/);
});
