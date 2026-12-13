#!/usr/bin/env bash
# Build locally and verify the signed export. No store upload.
set -euo pipefail

if [[ $# != 2 ]]; then
  echo "Usage: bash scripts/ops/build_001_ios_candidate.sh EXPORT_OPTIONS_PLIST NEW_OUTPUT_DIRECTORY" >&2
  exit 2
fi
export_options="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
output="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
cd "$(git rev-parse --show-toplevel)"

if [[ -e "$output" || "$output" == "$PWD" || "$output" == "$PWD/"* ]]; then
  echo "Use a new output directory outside the release working copy." >&2
  exit 2
fi
test -f "$export_options"
test -f ios/Pods/Manifest.lock
cmp -s ios/Podfile.lock ios/Pods/Manifest.lock
test -n "$URTRUCK_APPLE_TEAM_ID"
test "$(plutil -extract teamID raw -o - "$export_options")" = "$URTRUCK_APPLE_TEAM_ID"
test "$(plutil -extract method raw -o - "$export_options")" = 'app-store-connect'
test "$(plutil -extract destination raw -o - "$export_options")" = export
test "$(plutil -extract manageAppVersionAndBuildNumber raw -o - "$export_options")" = false

node scripts/ops/verify_001_ios_release.mjs
check="$(gh run list --repo 777ubu-ai/urtruck-app --workflow pr-quality-gate.yml \
  --branch 001-nachalo/fix-release --commit "$URTRUCK_SOURCE_SHA" --limit 1 \
  --json conclusion --jq '.[0].conclusion // ""')"
if [[ "$check" != success ]]; then
  echo "The latest required quality run has not passed for this exact SHA." >&2
  exit 1
fi

mkdir "$output"
set -o pipefail
xcodebuild -workspace ios/UrTruck.xcworkspace -scheme UrTruck -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$output/UrTruck.xcarchive" \
  archive | tee "$output/archive.log"
xcodebuild -exportArchive -archivePath "$output/UrTruck.xcarchive" \
  -exportOptionsPlist "$export_options" -exportPath "$output/export" \
  | tee "$output/export.log"

shopt -s nullglob
ipas=("$output"/export/*.ipa)
test "${#ipas[@]}" = 1
node scripts/ops/verify_001_ios_release.mjs "${ipas[0]}" | tee "$output/verified-ipa.json"
