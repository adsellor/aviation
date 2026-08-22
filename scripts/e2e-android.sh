#!/usr/bin/env bash
# Android E2E driver: boots a headless emulator, installs the example app,
# runs the Maestro flows, tears everything down.
#
# Usage (from anywhere):  scripts/e2e-android.sh [flow-dir-or-file ...]
# Defaults to common + android flow dirs.
#
# NOTE: run this INSIDE `nix develop` interactively (tools come from PATH).
# Do NOT wrap it in `nix develop -c`: each invocation snapshots the whole
# repo into the Nix store (tens of GB with node_modules/Pods/build outputs)
# and fills the disk.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
APP_ID="com.aviation.example"
AVD_NAME="${E2E_AVD:-aviation-e2e}"
IMAGE="${E2E_IMAGE:-system-images;android-36;google_apis_playstore;arm64-v8a}"

FREE_GB=$(df -k / | tail -1 | awk '{print int($4/1048576)}')
if [ "$FREE_GB" -lt 20 ]; then
  echo "❌ Only ${FREE_GB}GB free — emulator + build need ~20GB. Clean up first." >&2
  exit 1
fi

FLOW_DIRS=("$@")
[ ${#FLOW_DIRS[@]} -eq 0 ] && FLOW_DIRS=(.maestro/flows/common .maestro/flows/android)

cleanup() {
  [ -n "${EMULATOR_PID:-}" ] && kill "$EMULATOR_PID" 2>/dev/null || true
  [ -n "${METRO_PID:-}" ] && kill "$METRO_PID" 2>/dev/null || true
}
trap cleanup EXIT

# Park iOS simulators so Maestro can't pick the wrong device.
for d in $(xcrun simctl list devices booted 2>/dev/null | grep -oE '[0-9A-F-]{36}' | head -5); do
  xcrun simctl shutdown "$d" 2>/dev/null || true
done

echo "▶ Booting headless emulator ($AVD_NAME)"

# Hand-roll the AVD: the flake's cmdline-tools (8.0) ship an avdmanager that
# predates JDK9 JAXB removal and crashes under the shell's JDK 17. The
# emulator itself only needs the two ini files below.
API="${IMAGE#system-images;android-}"; API="${API%%;*}"
ABI="${IMAGE##*;}"
AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$AVD_HOME/$AVD_NAME.avd"
if [ ! -f "$AVD_HOME/$AVD_NAME.ini" ]; then
  cat > "$AVD_HOME/$AVD_NAME.ini" <<INI
avd.ini.encoding=UTF-8
path=$AVD_HOME/$AVD_NAME.avd
path.rel=avd/$AVD_NAME.avd
target=android-$API
INI
  cat > "$AVD_HOME/$AVD_NAME.avd/config.ini" <<INI
avd.ini.encoding=UTF-8
AvdId=$AVD_NAME
PlayStoreEnabled=yes
abi.type=$ABI
hw.cpu.arch=$ABI
hw.cpu.ncore=4
image.sysdir.1=system-images/android-$API/google_apis_playstore/$ABI/
tag.display=Google Play
tag.id=google_apis_playstore
hw.lcd.width=1080
hw.lcd.height=2340
hw.lcd.density=440
hw.keyboard=yes
hw.ramSize=3072
disk.dataPartition.size=8G
INI
fi
# The legacy $ANDROID_HOME/tools/emulator shim computes its qt/qemu paths
# relative to CWD and explodes; the real binary lives under emulator/.
EMU_BIN="$ANDROID_HOME/emulator/emulator"
[ -x "$EMU_BIN" ] || EMU_BIN="$(command -v emulator)"
"$EMU_BIN" -avd "$AVD_NAME" -no-window -no-audio -no-boot-anim \
  -gpu swiftshader_indirect -no-snapshot -wipe-data &
EMULATOR_PID=$!

adb wait-for-device
adb shell 'while [ "$(getprop sys.boot_completed)" != "1" ]; do sleep 2; done'
echo "✔ Emulator booted"

echo "▶ Installing example app"
(cd "$REPO/example" && bun start --port 8081 >/tmp/metro.log 2>&1) &
METRO_PID=$!
for i in $(seq 1 60); do
  curl -s http://localhost:8081/status >/dev/null 2>&1 && break
  sleep 1
done

(cd "$REPO/example/android" && ./gradlew :app:installDebug -q)

echo "▶ Running Maestro flows: ${FLOW_DIRS[*]}"
cd "$REPO"

# Interruption flows need an external focus steal timed AFTER playback
# starts: poll for PLAYING in the background, then fire the stealer.
STEALER_APK="$REPO/scripts/e2e-focus-stealer/stealer.apk"
steal_when_playing() {
  for _ in $(seq 1 60); do
    adb logcat -d 2>/dev/null | grep -q "State: READY -> PLAYING" && break
    sleep 1
  done
  [ -f "$STEALER_APK" ] && adb install -r "$STEALER_APK" >/dev/null 2>&1
  adb shell am start -n com.e2e.focusstealer/.Stealer >/dev/null 2>&1
}

if printf '%s\n' "${FLOW_DIRS[@]}" | grep -q "flows/android"; then
  steal_when_playing & STEAL_PID=$!
fi
maestro test -e "APP_ID=$APP_ID" "${FLOW_DIRS[@]}"
[ -n "${STEAL_PID:-}" ] && kill "$STEAL_PID" 2>/dev/null || true
