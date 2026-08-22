# Interruptions

Aviation treats audio interruptions — phone calls, Siri, other apps taking
focus — as domain events governed by a policy you choose, not accidents each
app re-wires by hand. The sensor → coordinator wiring is native: the default
path works with **zero JS involvement**.

## Policy modes

Set at player creation (`interruptionMode`) or at runtime
(`player.setInterruptionMode`). A switch takes effect for the next
interruption; in-flight interruptions are not re-run.

| Mode | Begin | End |
| --- | --- | --- |
| `'resume'` *(default)* | Pause | Resume iff the OS says `shouldResume` **and** playback was interrupted while playing |
| `'pause'` | Pause | Never auto-resume |
| `'ignore'` | Transport untouched | Transport untouched |

Recommended defaults:

- **Music / podcast apps:** `'resume'` — callers expect their queue back.
- **Audiobook / sleep apps:** `'pause'` — resuming a narrated chapter after
  an unexpected call loses the listener's place.
- **Recording-adjacent or session-only players:** `'ignore'` — an
  interruption must not move your transport at all (the recorder package
  pairs well with this).

Independent of interruption mode: **starting a recording always pauses
playing aviation players** — capture competes with playback for the
microphone, so the recorder's native start path pauses every live engine
before it begins. This is not configurable. When the recording stops, each
paused player resumes only if its own policy allows it: players in
`'resume'` mode come back, `'pause'` and `'ignore'` players stay paused.
The decision snapshots at record-start time, so switching modes mid-recording
does not change the outcome.

Every transition emits an event **regardless of mode** — even `'ignore'` — so
telemetry and UI observe symmetrically.

## Observing interruptions

```ts
// Lossless subscription, began and ended:
const unsubscribe = player.onInterruption((event) => {
  // event.began, event.shouldResume (OS hint on end),
  // event.resumePolicy ('resume' | 'pause' | 'ignore')
});

// Sync read of the last interruption:
player.lastInterruption;
```

In React:

```tsx
function CallBanner() {
  const interruption = useInterruption();
  if (!interruption?.began) return null;
  return <Text>Paused for phone call…</Text>;
}
```

Interruptions also flow through the generic channel
(`player.onDomainEvent('interruption', …)` and
`store.subscribeDomainEvent`) with the same payload — use whichever layer
you are already subscribed to. Plugins can subscribe via
`context.store.subscribeInterruption` without touching player internals.

## Headphones unplugged (becoming noisy)

Separate from phone-call interruptions is the "headphones unplugged"
broadcast. Configure it per player:

```ts
createPlayer({ becomingNoisyBehavior: 'pause' }) // default
createPlayer({ becomingNoisyBehavior: 'ignore' })
```

`'pause'` pauses on unplug on both platforms (Android via ExoPlayer's
built-in handling; iOS via structured route observation in the engine).
An `'ignore'` interruption mode also suppresses the unplug pause — if calls
must not touch your transport, neither should a cable.

Route changes themselves are first-class events:

```ts
player.onInterruption; // above
const unsubscribe = player.store.subscribeRouteChange((event) => {
  // event.reason, event.removedOutput?.portType, event.output?.portType
});
```

Decisions should read `portType` (`'headphones'`, `'bluetooth'`,
`'airplay'`, …), never localized device names. In React,
`useAudioRoute()` exposes the last change.

## Interplay with focus and lifecycle

An interruption only ever **reacts**; it never *requests* focus. Two
consequences worth knowing:

- **Focus arbiter:** Aviation's JS-side arbiter decides when a player may
  activate its session (lazy activation, cross-player arbitration). An
  incoming interruption bypasses that entirely — it is the OS telling you
  something happened. After the interruption ends, resume happens through
  the coordinator's state machine, not by re-requesting focus.
- **`autoDeactivateOnQueueEnd`:** if a player deactivated itself after its
  queue drained, an interruption end does not resurrect it — there was no
  playback to restore (`wasPlayingBeforeInterruption` is false), and no
  session activation is attempted.

On Android, focus loss maps to interruption begin (`AUDIOFOCUS_LOSS*`),
focus gain to end. On iOS, `AVAudioSession.interruptionNotification` maps
directly, with `.shouldResume` carried through as the OS hint.

## Example app

The example app's Diagnostics tab shows a live interruption history feed on
both platforms.
