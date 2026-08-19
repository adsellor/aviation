# Android engine: unit-testing & god-file decomposition (follow-up)

Status of the `HybridPlaybackEngine` decomposition + test-coverage work.

## Where things stand

- **iOS** `HybridPlaybackEngine.swift` has been decomposed from 2158 → 694 lines
  across 9 `extension` files (`+EventHandlers`, `+Commands`, `+Queue`, `+Access`,
  `+Events`, `+TrackSelection`, `+Configuration`, `+Properties`,
  `+RemoteCommands`). Swift supports splitting a type across files, so this was a
  mechanical, build-verified move.
- **Android** `HybridPlaybackEngine.kt` (~1766 lines) is **still a single-file
  god class**. Kotlin has no partial classes/extensions-with-state, so it can't
  be split the same way — decomposing it means extracting real collaborator
  classes that own slices of the state.

## Why the engine can't be unit-tested on the JVM

The generated Nitro base runs **native initialization in its constructor**:

```kotlin
abstract class HybridPlaybackEngineSpec : HybridObject() {
    private var mHybridData: HybridData = initHybrid()  // JNI
    private external fun initHybrid(): HybridData         // native .so, not on host JVM
}
```

So `HybridPlaybackEngine(...)` in a plain JVM test throws `UnsatisfiedLinkError`
before any of our code runs. **Dependency-injecting the coordinator / context /
adapters does not help** — the object can't be constructed on the host JVM at
all. Robolectric doesn't reliably load/execute the Nitro JNI init either.

**This constraint is narrower than it first appears.** It applies to types that
extend a generated Nitro `*Spec` base, which is `HybridPlaybackEngine` and its
siblings — not to the adapters behind them. `ExoPlayerDecoderAdapter` implements
the plain `DecoderPort` interface and takes only a `Context`, so it carries no
JNI at all and runs on the host JVM under Robolectric today. See
"Robolectric for the adapters" below. Most of the engine's interesting
behaviour that people want covered actually lives in the adapters.

(The coordinator itself *is* cleanly injectable — `PlaybackCoordinatorJNI` is an
instance class with ~37 methods the engine calls via `coordinator.foo()`; an
interface + fake would be straightforward. The blocker is the Nitro base, not the
coordinator.)

## Two feasible paths

### A. Extract pure collaborators, unit-test on the JVM (recommended first step)
Pull the engine's pure-Kotlin logic — no `Context`/JNI/ExoPlayer — into plain
(non-`HybridObject`) classes and test those. Prime candidates:
- **`CallbackRegistry`**: the `registerCallback` generation-guard + `synchronized`
  snapshot/fire machinery (already deduped in the engine). Pure Kotlin.
- **Queue-ref management**: `_queueItemRefs` insert/remove/move index math.
- **The `EVT_CURRENT_ITEM_CHANGED` race fallback** (currentItem never left null
  with `source = QUEUE`) — extract the resolution as a pure function over
  `(eventIndex, liveIndex, refs)`.

This doubles as god-file decomposition (collaborators leave the god class) and
needs no emulator.

### B. Instrumented tests on an emulator
`androidTest` sources run on a device/emulator where the native `.so` loads, so
the **real** engine works end-to-end. Highest fidelity, but needs a configured
emulator and is slow. No emulator was available in the environment where this was
scoped.

### C. Robolectric for the adapters (in use)

The adapters are plain classes, so Robolectric plus media3's own test utilities
cover them without an emulator and without touching Nitro:

```groovy
android {
  testOptions { unitTests { includeAndroidResources = true; returnDefaultValues = true } }
}

testImplementation "junit:junit:4.13.2"
testImplementation "org.robolectric:robolectric:4.14.1"
testImplementation "androidx.test:core:1.6.1"
testImplementation "androidx.media3:media3-test-utils:$media3Version"
testImplementation "androidx.media3:media3-test-utils-robolectric:$media3Version"
```

Two things to know:

- **Pin the SDK.** The module targets 36; Robolectric 4.14.1 ships sandboxes up
  to 35, and an unpinned test fails with `targetSdkVersion=36 > maxSdkVersion=35`.
  `@Config(sdk = [35])` on the class is enough.
- **`FakeMediaSource` means no real media.** `handleLoadMediaSource` takes a
  `MediaSource` directly, so a `FakeMediaSource(FakeTimeline(1))` gets the player
  to `STATE_READY` with nothing to decode. Drive the clock with
  `shadowOf(Looper.getMainLooper()).idle()` and `RobolectricUtil.runMainLooperUntil`.

This is real coverage, not a smoke test: ExoPlayer's `verifyApplicationThread`
assertion is live under Robolectric, so the harness catches wrong-thread player
access — which is exactly how the first version of `emitPositionNow` was caught
reading `player.duration` from the callback thread.

`ExoPlayerDecoderAdapterSeekTest` is the worked example.

## Verified JVM test-infra recipe

The junit sourceset was stood up and confirmed working (a trivial test compiled
and ran green via `./gradlew :react-native-aviation:testDebugUnitTest`). To
re-enable for path A:

```groovy
// packages/core/android/build.gradle — dependencies { }
testImplementation "junit:junit:4.13.2"
```

Put tests under `packages/core/android/src/test/java/com/margelo/nitro/aviation/`.
Run with `./gradlew :react-native-aviation:testDebugUnitTest`.
