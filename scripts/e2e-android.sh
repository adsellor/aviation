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
case "$ABI" in
  arm64-v8a) CPU_ARCH=arm64 ;;
  armeabi-v7a) CPU_ARCH=arm ;;
  *) CPU_ARCH="$ABI" ;;
esac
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
hw.cpu.arch=$CPU_ARCH
hw.cpu.ncore=4
image.sysdir.1=system-images/android-$API/google_apis_playstore/$ABI/
tag.display=Google Play
tag.id=google_apis_playstore
hw.lcd.width=1080
hw.lcd.height=2340
hw.lcd.density=440
hw.keyboard=yes
hw.ramSize=6144
disk.dataPartition.size=8G
INI
fi

AVD_CONFIG="$AVD_HOME/$AVD_NAME.avd/config.ini"
if [ -f "$AVD_CONFIG" ]; then
  CURRENT_ARCH="$(sed -n 's/^hw\.cpu\.arch=//p' "$AVD_CONFIG")"
  if [ "$CURRENT_ARCH" != "$CPU_ARCH" ]; then
    echo "▶ Repairing hw.cpu.arch=$CURRENT_ARCH -> $CPU_ARCH in $AVD_CONFIG"
    sed -i.bak "s/^hw\.cpu\.arch=.*/hw.cpu.arch=$CPU_ARCH/" "$AVD_CONFIG"
  fi
  CURRENT_RAM="$(sed -n 's/^hw\.ramSize=//p' "$AVD_CONFIG")"
  if [ -n "$CURRENT_RAM" ] && [ "$CURRENT_RAM" -lt 6144 ]; then
    echo "▶ Raising hw.ramSize=$CURRENT_RAM -> 6144 in $AVD_CONFIG"
    sed -i.bak "s/^hw\.ramSize=.*/hw.ramSize=6144/" "$AVD_CONFIG"
  fi
fi

# The legacy $ANDROID_HOME/tools/emulator shim computes its qt/qemu paths
# relative to CWD and explodes; the real binary lives under emulator/.
EMU_BIN="$ANDROID_HOME/emulator/emulator"
[ -x "$EMU_BIN" ] || EMU_BIN="$(command -v emulator)"
"$EMU_BIN" -avd "$AVD_NAME" -no-window -no-audio -no-boot-anim \
  -gpu swiftshader_indirect -no-snapshot -wipe-data &
EMULATOR_PID=$!

adb wait-for-device
BOOTED=0
for _ in $(seq 1 300); do
  if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
    BOOTED=1
    break
  fi
  sleep 2
done
if [ "$BOOTED" -ne 1 ]; then
  echo "❌ Emulator never reported sys.boot_completed" >&2
  exit 1
fi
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

ensure_stealer() {
  [ -f "$STEALER_APK" ] && return 0
  local jar bt
  jar="$ANDROID_HOME/platforms/android-$API/android.jar"
  [ -f "$jar" ] || { echo "no android.jar for API $API" >&2; return 1; }
  bt="$(ls -d "$ANDROID_HOME"/build-tools/*/ 2>/dev/null | sort -V | tail -1)"
  bt="${bt%/}"
  [ -n "$bt" ] || { echo "no build-tools in $ANDROID_HOME" >&2; return 1; }
  echo "▶ Building focus stealer APK"
  ( cd "$REPO/scripts/e2e-focus-stealer" \
    && javac --release 11 -classpath "$jar" -d . Stealer.java \
    && "$bt/d8" --lib "$jar" --output . com/e2e/focusstealer/*.class \
    && "$bt/aapt2" link -I "$jar" --manifest AndroidManifest.xml \
         --min-sdk-version 24 --target-sdk-version 34 -o base.apk \
    && zip -qj base.apk classes.dex \
    && "$bt/zipalign" -f 4 base.apk stealer.apk \
    && "$bt/apksigner" sign --ks "$HOME/.android/debug.keystore" \
         --ks-pass pass:android stealer.apk )
}
steal_when_ready() {
  for _ in $(seq 1 120); do
    if adb logcat -d 2>/dev/null | grep -qE \
      "State: READY -> PLAYING|requestAudioFocus.*USAGE_VOICE_COMMUNICATION.*callingPack=$APP_ID"; then
      break
    fi
    sleep 1
  done
  sleep 1
  adb shell am start -n com.e2e.focusstealer/.Stealer >/dev/null 2>&1
}

FLOW_FILES=()
for entry in "${FLOW_DIRS[@]}"; do
  if [ -d "$entry" ]; then
    while IFS= read -r file; do FLOW_FILES+=("$file"); done \
      < <(find "$entry" -name '*.yaml' | sort)
  else
    FLOW_FILES+=("$entry")
  fi
done

NEEDS_STEALER=0
if printf '%s\n' "${FLOW_FILES[@]}" | grep -q "flows/android"; then
  NEEDS_STEALER=1
fi
if [ "$NEEDS_STEALER" -eq 1 ]; then
  if ! ensure_stealer; then
    echo "❌ Focus stealer APK missing and could not be built — interruption flows would hang waiting for an interruption that never fires." >&2
    exit 1
  fi
  adb install -r "$STEALER_APK" >/dev/null 2>&1
fi

if printf '%s\n' "${FLOW_FILES[@]}" | grep -q "live-playback" \
  && ! curl -s --max-time 3 http://localhost:9090/live/index.m3u8 >/dev/null 2>&1; then
  echo "⚠️  live-playback needs the HLS fixture — start scripts/e2e-live-fixture.sh in another shell." >&2
fi

EXIT_CODE=0
for flow in "${FLOW_FILES[@]}"; do
  STEAL_PID=""
  case "$flow" in
    *flows/android/*)
      adb logcat -c >/dev/null 2>&1 || true
      steal_when_ready &
      STEAL_PID=$!
      ;;
  esac
  maestro test -e "APP_ID=$APP_ID" "$flow" || EXIT_CODE=1
  if [ -n "$STEAL_PID" ]; then kill "$STEAL_PID" 2>/dev/null || true; fi
done
exit $EXIT_CODE
