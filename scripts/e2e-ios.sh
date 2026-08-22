#!/usr/bin/env bash
# iOS E2E driver: ensures a simulator is booted (and the Android emulator is
# out of the way so Maestro can't pick the wrong device), installs the
# example app if present, runs the flows.
#
# Usage: scripts/e2e-ios.sh [flow-dir-or-file ...]
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
APP_ID="com.aviation.example"

FLOW_DIRS=("$@")
[ ${#FLOW_DIRS[@]} -eq 0 ] && FLOW_DIRS=(.maestro/flows/common .maestro/flows/ios)

# Maestro picks whichever device it finds first — park Android.
adb emu kill >/dev/null 2>&1 || true

BOOTED=$(xcrun simctl list devices booted 2>/dev/null | grep -c Booted || true)
if [ "$BOOTED" -eq 0 ]; then
  echo "▶ Booting iPhone simulator"
  xcrun simctl boot "iPhone 17" 2>/dev/null || xcrun simctl boot "iPhone 16" 2>/dev/null || {
    echo "❌ No simulator found — open Simulator.app and boot one." >&2
    exit 1
  }
  sleep 8
fi

APP="/tmp/e2e-dd/Build/Products/Debug-iphonesimulator/AviationExample.app"
if [ ! -d "$APP" ]; then
  echo "▶ Building example app (first run)"
  (cd "$REPO/example/ios" && xcodebuild -workspace AviationExample.xcworkspace \
    -scheme AviationExample -configuration Debug \
    -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath /tmp/e2e-dd CODE_SIGNING_ALLOWED=NO build) >/dev/null
fi
UDID=$(xcrun simctl list devices booted | grep Booted | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl terminate "$UDID" com.aviation.example 2>/dev/null || true
xcrun simctl install "$UDID" "$APP"

echo "▶ Running Maestro flows: ${FLOW_DIRS[*]}"
cd "$REPO"
maestro test -e "APP_ID=$APP_ID" "${FLOW_DIRS[@]}"
