# FocusStealer — external audio-focus fixture for Android interruption E2E

A 40-line app that requests `AUDIOFOCUS_GAIN_TRANSIENT` on launch, holds it
6 seconds, then abandons it. The aviation example receives a REAL
`AUDIOFOCUS_LOSS_TRANSIENT` followed by the regain — the same signals a
phone call produces — without depending on telephony (API 36 emulators ring
without taking focus) or an in-app second player (the session singleton
means it can never steal from itself).

Build (SDK + JDK on PATH):

    cd scripts/e2e-focus-stealer
    javac --release 11 -classpath $SDK/platforms/android-36/android.jar -d . Stealer.java
    $SDK/build-tools/36.0.0/d8 --lib $JAR --output . com/e2e/focusstealer/*.class
    $SDK/build-tools/36.0.0/aapt2 link -I $JAR --manifest AndroidManifest.xml \
      --min-sdk-version 24 --target-sdk-version 34 -o base.apk
    zip -qj base.apk classes.dex
    $SDK/build-tools/36.0.0/zipalign -f 4 base.apk stealer.apk
    $SDK/build-tools/36.0.0/apksigner sign --ks ~/.android/debug.keystore \
      --ks-pass pass:android stealer.apk
    adb install -r stealer.apk

`scripts/e2e-android.sh` launches it automatically once the app reports
PLAYING (polling logcat for `State: READY -> PLAYING`).
