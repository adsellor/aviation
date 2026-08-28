#!/usr/bin/env bash
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
APP_ID="com.aviation.example"
STEALER_APK="$REPO/scripts/e2e-focus-stealer/stealer.apk"
FLOW="$REPO/.maestro/flows/android/recorder-interruption.yaml"

if [ ! -f "$STEALER_APK" ]; then
  echo "❌ $STEALER_APK missing — run scripts/e2e-android.sh once to build it." >&2
  exit 1
fi

adb install -r "$STEALER_APK" >/dev/null 2>&1

adb logcat -c >/dev/null 2>&1 || true

steal_when_capturing() {
  local fired=1
  for _ in $(seq 1 120); do
    if adb logcat -d 2>/dev/null \
      | grep -q "requestAudioFocus.*USAGE_VOICE_COMMUNICATION.*callingPack=$APP_ID"; then
      fired=0
      break
    fi
    sleep 1
  done
  if [ "$fired" -ne 0 ]; then
    echo "❌ recorder session never requested USAGE_VOICE_COMMUNICATION focus — capture did not start" >&2
    return 1
  fi
  sleep 2
  adb shell am start -n com.e2e.focusstealer/.Stealer >/dev/null 2>&1
}

steal_when_capturing & STEAL_PID=$!
trap 'kill "$STEAL_PID" 2>/dev/null || true' EXIT

cd "$REPO"
maestro test -e "APP_ID=$APP_ID" "$FLOW"
