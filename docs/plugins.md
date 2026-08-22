# Writing Aviation plugins

A plugin attaches optional behavior to a single player. Core ships
`AudioPlugin`, `VideoPlugin`, `CachePlugin`, `PreloadPlugin`, and
`BufferPlugin`; `@react-native-aviation/cast` (`CastPlugin`) and
`@react-native-aviation/ima-ads` (`IMAdsPlugin`) are external examples of the
same contract.

All capability plugins are strict opt-in:

- **Preload** runs only while `PreloadPlugin` is installed.
- **Cache** is off by default on both platforms; `CachePlugin` enables it
  (optionally sizing it), or use `player.setCacheEnabled(true|false)` at
  runtime. Preload layer 1 pre-downloads into the same disk cache and works
  independently, but playback only *reads* from the cache when caching is
  enabled.

## Contract

```ts
import type { MediaPlugin, PluginContext } from '@react-native-aviation/core';

interface MediaPlugin {
  readonly name: string;
  readonly critical?: boolean;
  setup(context: PluginContext): void | Promise<void>;
  teardown(context: PluginContext): void | Promise<void>;
}
```

## Lifecycle

- **Install order = array order** in `createPlayer({ plugins: [...] })`.
  Teardown always runs in reverse.
- A plugin is registered *before* its own `setup()` runs, so it observes
  itself and every earlier sibling through `player.hasPlugin(name)`.
- Duplicate names are ignored (first wins, warning logged).
- **Failure isolation:** if `setup()` throws and `critical` is unset or
  `false` (default), the error is logged, best-effort `teardown()` runs for
  that plugin, and the player starts without it. With `critical: true`, the
  failure aborts `createPlayer()`: installed plugins tear down in reverse,
  native resources release, and the promise rejects.
- On `player.dispose()` every active plugin's `teardown()` runs in reverse.
  Teardown errors are collected and surfaced once as an `AggregateError`
  after disposal completes; they never prevent engine release.

## Status

```ts
player.hasPlugin('cast');            // registered and active
player.getPluginStatus('cast');      // 'active' | 'failed' | 'absent'
```

`'failed'` means a non-critical plugin threw during setup; `'absent'` covers
unknown names and disposed players.

## What a plugin can touch

`PluginContext` exposes:

| Member | Use |
|---|---|
| `engine` | Native hybrid object — configuration, preload/buffer/cache settings, imperative transport |
| `store` | Read snapshots; subscribe with `subscribeState`/`subscribePosition`/… Event channels (`subscribeCacheEvent`, `subscribePlaybackMetric`) deliver every event synchronously as an argument |
| `player.registerOutput(name)` | Take playback over (see below) |
| `player.overrideRemoteCommand(cmd, handler)` | Intercept lock-screen/notification commands |
| `player.setAdsController(controller)` | Publish an ads controller for hooks |

Rules of the road:

- Never discover engines globally; bind only to the player you were given.
- Guard everything against teardown: after `teardown()` your callbacks must
  become inert. Compare against a generation or token you captured at setup,
  the way core does internally.
- Keep `setup()` idempotent per player — plugins are player-scoped, and one
  plugin instance must not be reused across players.

## Taking playback over (outputs)

For outputs that replace local rendering (Cast-style), register a handle and
claim/release it around session lifetime:

```ts
function CastPlugin(): MediaPlugin {
  return {
    name: 'cast',
    setup({ player }) {
      const handle = player.registerOutput('cast');
      // controller.onSessionStarted(() => handle.claim(device))
      // controller.onSessionEnded(() => handle.release())
    },
    teardown({ player }) {
      /* stop discovery, disconnect, handle.dispose() */
    },
  };
}
```

While claimed, command routing happens natively via the engine's playback
output port; JS keeps ownership of queue position through
`handle.publishQueueIndex(index)`.

## Native sidecars

Kotlin/Swift subsystems that must observe or guard an engine (recorder veto,
IMA guards, analytics) attach through the engine registry rather than reaching
into engine internals:

- iOS: `AviationEngineRegistry` (`packages/core/ios/bridge/AviationEngineRegistry.h`)
  hands out an `AviationEngineAttachment` by `engineId`.
- Android: `com.margelo.nitro.aviation.bridge.AviationEngineRegistry.attachment(engineId)`
  hands out `AviationEngineAttachment` with owner-keyed command-guard and
  playback-output install/clear plus state/item-change subscriptions.

Both platforms use owner tokens: whichever owner installed a guard or output
is the only one that can clear it.
