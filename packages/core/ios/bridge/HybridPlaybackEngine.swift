import AVFoundation
import NitroModules

private final class DomainEventCallbackBox {
    let callback: (Int32, Int32) -> Void

    init(_ callback: @escaping (Int32, Int32) -> Void) {
        self.callback = callback
    }
}

/**
 * HybridPlaybackEngine — Unified playback interface for iOS.
 *
 * Implements the Nitro HybridPlaybackEngineSpec protocol. This is the single
 * HybridObject that JS interacts with for all playback operations.
 *
 * Architecture:
 *   JS -> HybridPlaybackEngine (this class)
 *       -> Pure C domain core (aviation_coordinator_* functions)
 *       -> Command events emitted on C EventBus
 *       -> This bridge subscribes and forwards to AVPlayerDecoderAdapter
 *       -> Decoder reports back via callbacks
 *       -> This bridge translates to aviation_coordinator_on_decoder_event()
 *       -> Domain events emitted on C EventBus
 *       -> This bridge subscribes and fires JS callbacks
 *
 * The C coordinator is the SINGLE SOURCE OF TRUTH for:
 * - Playback state machine (state transitions)
 * - Auto-play logic
 * - Interruption handling
 * - Playback properties (rate, volume, muted, loop)
 * - Queue management (items, shuffle, repeat, navigation, auto-advance)
 *
 * This bridge layer manages:
 * - Promise tracking (Nitro-level concern)
 * - Now playing / remote commands (MPNowPlayingInfoCenter)
 * - Threading (main-thread dispatch for AVPlayer operations)
 * - JS callback registration and dispatch
 * - HybridMediaItem ↔ C AviationMediaItem conversion
 *
 * Threading:
 * All mutable state is read/written on the main thread. Nitro calls
 * methods from the JS thread; methods that mutate state dispatch to main.
 * The C coordinator is thread-safe (internal pthread_mutex).
 */
class HybridPlaybackEngine: HybridPlaybackEngineSpec {
    // MARK: - HybridObject

    let engineId: String = UUID().uuidString

    private weak var commandGuardOwner: NSObject?
    private var commandGuardBlock: ((UInt32) -> Bool)?

    var memorySize: Int {
        MemoryLayout<HybridPlaybackEngine>.size + 512
    }

    // MARK: - C Domain Core (pure C, called directly)

    private var coordinator: OpaquePointer? // AviationCoordinator*

    // MARK: - Decoder adapter (injected via activateDefaultDecoder or registerDecoder)

    private var decoder: DecoderPort?

    // MARK: - Cache adapter

    private let cacheAdapter = CacheAdapter()

    // MARK: - Pipeline

    private let pipeline = AdapterPipeline()

    // MARK: - DRM adapter

    private var drmAdapter: DRMAdapter?

    // MARK: - Preload adapter

    private var preloadAdapter: PreloadAdapter?

    // MARK: - TTFF tracking

    private var ttffTotalStart: CFAbsoluteTime = 0
    private var ttffDecoderStart: CFAbsoluteTime = 0
    private var ttffSource: String = "cold"
    private var ttffUri: String = ""
    private var ttffPending: Bool = false

    // MARK: - EventBus subscription IDs

    private var commandSubscriptionId: UInt32 = 0
    private var domainSubscriptionId: UInt32 = 0

    // MARK: - Domain state (cached from C events for sync reads)

    private var _state: PlaybackState = .idle
    private var _mediaPosition: MediaPosition = .init(
        currentMs: 0, durationMs: 0, seekableStartMs: 0, seekableEndMs: 0,
        isLive: false, progress: 0, liveEdgeOffsetMs: 0, isAtLiveEdge: false
    )
    private var _currentItem: (any HybridMediaItemSpec)?
    private var _currentItemSource: ItemSource = .none
    private var _isLive: Bool = false
    /// Tracks the last known duration so we can detect when it first resolves
    /// (0 → real value) and push the initial time anchor to Now Playing.
    private var _prevDurationMs: Double = 0

    // Player properties (cached for sync reads; source of truth is C coordinator)
    private var _volume: Double = 1.0
    private var _rate: Double = 1.0
    private var _muted: Bool = false
    private var _loop: Bool = false

    // Queue: We keep a Swift-side array of HybridMediaItemSpec references
    // for JS access. The C core owns the queue data (items, index, shuffle,
    // repeat). We mirror items here so we can return HybridMediaItemSpec
    // objects to JS (which the C core cannot hold — it only stores
    // AviationMediaItem structs with fixed-size char arrays).
    private var _queueItemRefs: [any HybridMediaItemSpec] = []

    // MARK: - Promise tracking

    private var loadPromise: Promise<Void>?
    private var playPromise: Promise<Void>?
    private var seekPromise: Promise<Void>?

    /// Last decoder error details, captured from AVIATION_EVT_ERROR_OCCURRED
    /// so that promise rejections include the actual error message/code.
    private var lastErrorMessage: String?
    private var lastErrorCode: String?

    // MARK: - Released flag (CRSH-04 — mirrors Android @Volatile released flag)

    private var _released: Bool = false
    var isReleased: Bool { _released }

    // MARK: - Safe promise wrappers (CRSH-04)

    // Nitro v0.33.9 calls fatalError() on double-settle. These wrappers prevent crashes.
    // Also guards against "Promise was destroyed" when promises are superseded by new commands.

    private func safeResolve(_ promise: Promise<Void>?) {
        guard let promise else { return }
        do { try promise.resolve(withResult: ()) } catch {
            #if DEBUG
                NSLog("[Aviation] Promise already settled, ignoring resolve")
            #endif
        }
    }

    private func safeReject(_ promise: Promise<Void>?, error: Error) {
        guard let promise else { return }
        do { try promise.reject(withError: error) } catch {
            #if DEBUG
                NSLog("[Aviation] Promise already settled, ignoring reject: %@", error.localizedDescription)
            #endif
        }
    }

    // MARK: - Listener generation

    private var listenerGeneration: Int = 0

    // MARK: - JS callbacks

    /// Subscription-ID tracking — mirrors C event bus pattern (aviation_event_bus.c:63-85)
    private struct CallbackEntry<T> {
        let id: UInt32
        let callback: T
    }

    private var nextCallbackId: UInt32 = 1

    /// Guards all callback entry arrays. Registration from JS happens
    /// synchronously under this lock; firing callbacks (which originates
    /// from main-queue domain-event dispatch) acquires the lock briefly
    /// to copy the entry array, then iterates the copy outside the lock
    /// to avoid holding it across user JS code.
    ///
    /// Previously registration used `DispatchQueue.main.async` for thread
    /// safety, which created a race: the C coordinator could emit an
    /// event (and that event's main-queue dispatch could land) before
    /// the registration's main-queue dispatch had run, so the entries
    /// array was empty when the event fired and the JS callback never
    /// got the first state transition.
    private let callbackLock = NSLock()

    private var stateChangeEntries: [CallbackEntry<(PlaybackState) -> Void>] = []
    private var mediaPositionChangeEntries: [CallbackEntry<(MediaPosition) -> Void>] = []
    private var currentItemChangeEntries: [CallbackEntry<((any HybridMediaItemSpec)?, ItemSource) -> Void>] = []
    private var remoteCommandEntries: [CallbackEntry<(RemoteCommandEvent) -> Void>] = []
    private var errorEntries: [CallbackEntry<(String, String) -> Void>] = []
    private var playbackEndedEntries: [CallbackEntry<() -> Void>] = []
    private var queueEndEntries: [CallbackEntry<() -> Void>] = []
    private var queueChangeEntries: [CallbackEntry<() -> Void>] = []
    private var playbackMetricEntries: [CallbackEntry<(PlaybackMetricEvent) -> Void>] = []
    private var tracksAvailableEntries: [CallbackEntry<(AvailableTracks) -> Void>] = []

    // MARK: - Track state (cached for sync property reads)

    /// Cached discovered tracks. Updated when decoder reports track discovery.
    /// Read by availableSubtitleTracks and availableAudioTracks getters.
    private var _availableSubtitleTracks: [SubtitleTrack] = []
    private var _availableAudioTracks: [AudioTrack] = []

    // MARK: - Now Playing

    private var enabledCommands: [RemoteCommand] = []
    private var compactCommands: [RemoteCommand] = []
    private var skipIntervalMs: Double = 15000
    private var overriddenCommands: Set<String> = []
    private lazy var nowPlayingAdapter: NowPlayingPort = {
        let adapter = MPNowPlayingAdapter()
        adapter.onRemoteCommand = { [weak self] command, positionMs, intervalMs in
            guard let self else { return }
            // Execute default action if not overridden
            if !adapter.isCommandOverridden(command) {
                executeDefaultRemoteAction(command, positionMs: positionMs, intervalMs: intervalMs)
            }
            // Always notify JS
            let event = RemoteCommandEvent(command: command, positionMs: positionMs, intervalMs: intervalMs)
            for entry in snapshotRemoteCommandEntries() {
                entry.callback(event)
            }
        }
        return adapter
    }()

    // MARK: - Initialization

    override init() {
        coordinator = aviation_coordinator_create(
            { ptr in // retain_fn — ARC retain
                guard let ptr else { return }
                _ = Unmanaged<AnyObject>.fromOpaque(ptr).retain()
            },
            { ptr in // release_fn — ARC release
                guard let ptr else { return }
                Unmanaged<AnyObject>.fromOpaque(ptr).release()
            }
        )
        super.init()

        // Create DRM adapter with event bus, coordinator, and queue item provider
        if let coord = coordinator {
            let eventBus = aviation_coordinator_get_event_bus(coord)
            let adapter = DRMAdapter(eventBus: eventBus, coordinator: coord, queueItemProvider: { [weak self] index in
                guard let self else { return nil }
                guard index >= 0, index < _queueItemRefs.count else { return nil }
                return _queueItemRefs[index]
            })
            drmAdapter = adapter
            pipeline.addInterceptor(adapter)

            // Give cache adapter access to event bus for cache event emission
            cacheAdapter.setEventBus(eventBus)
            // Register cache interceptor AFTER DRM (DRM is first, cache is second)
            pipeline.addInterceptor(cacheAdapter)

            // Create preload adapter with event bus, coordinator, cache adapter access, and pipeline
            let preload = PreloadAdapter(
                eventBus: eventBus,
                coordinator: coord,
                cacheAdapter: cacheAdapter,
                pipeline: pipeline,
                queueItemProvider: { [weak self] index in
                    guard let self else { return nil }
                    guard index >= 0, index < _queueItemRefs.count else { return nil }
                    return _queueItemRefs[index]
                }
            )
            preloadAdapter = preload
            pipeline.addInterceptor(preload) // Preload is third (after DRM, Cache)
        }

        subscribeToCoordinatorEvents()
    }

    // MARK: - Decoder Registration

    /// Activate the default platform decoder (AVPlayer).
    /// Called by plugins during setup. Core never creates a decoder itself.
    func activateDefaultDecoder() throws {
        guard decoder == nil else { return } // already activated
        let adapter = AVPlayerDecoderAdapter()
        registerDecoder(adapter)
    }

    /// Register a decoder adapter and wire callbacks.
    func registerDecoder(_ newDecoder: DecoderPort) {
        decoder = newDecoder
        wireDecoderCallbacks()
    }

    /// Wire the decoder adapter's callbacks to feed into the C coordinator.
    private func wireDecoderCallbacks() {
        guard let decoder else { return }
        decoder.callbacks.onStateChanged = { [weak self] decoderState in
            guard let self, let coord = coordinator else { return }
            #if DEBUG
                NSLog("[Aviation] DecoderCallback.onStateChanged decoderState=%d", decoderState.rawValue)
            #endif
            var event = AviationDecoderEvent()
            event.type = Int32(AVIATION_DECODER_EVT_STATE_CHANGED.rawValue)
            event.decoderState = Int32(decoderState.rawValue)
            aviation_coordinator_on_decoder_event(coord, &event)
        }

        decoder.callbacks.onTimeUpdate = { [weak self] currentMs, durationMs, seekStart, seekEnd, isLive in
            guard let self, let coord = coordinator else { return }
            var event = AviationDecoderEvent()
            event.type = Int32(AVIATION_DECODER_EVT_TIME_UPDATE.rawValue)
            event.position.currentMs = currentMs.isFinite ? Int64(currentMs) : 0
            event.position.durationMs = isLive ? Int64.max : (durationMs.isFinite ? Int64(durationMs) : 0)
            event.position.seekableStartMs = seekStart.isFinite ? Int64(seekStart) : 0
            event.position.seekableEndMs = seekEnd.isFinite ? Int64(seekEnd) : (isLive ? Int64.max : 0)
            event.position.isLive = isLive
            aviation_coordinator_on_decoder_event(coord, &event)
        }

        decoder.callbacks.onError = { [weak self] message, code in
            guard let self, let coord = coordinator else { return }
            var event = AviationDecoderEvent()
            event.type = Int32(AVIATION_DECODER_EVT_ERROR.rawValue)
            withCString(message, maxLen: Int(AVIATION_MAX_ERROR_LEN)) { ptr in
                _ = withUnsafeMutablePointer(to: &event.errorMessage) { dest in
                    memcpy(dest, ptr, Int(AVIATION_MAX_ERROR_LEN))
                }
            }
            withCString(code, maxLen: Int(AVIATION_MAX_ERROR_CODE_LEN)) { ptr in
                _ = withUnsafeMutablePointer(to: &event.errorCode) { dest in
                    memcpy(dest, ptr, Int(AVIATION_MAX_ERROR_CODE_LEN))
                }
            }
            aviation_coordinator_on_decoder_event(coord, &event)
        }

        decoder.callbacks.onBitrateChange = { [weak self] bitrateBps in
            guard let self, let coord = coordinator else { return }
            var event = AviationDecoderEvent()
            event.type = Int32(AVIATION_DECODER_EVT_BITRATE_CHANGE.rawValue)
            event.bitrateBps = bitrateBps
            // iOS reports combined bitrate only — populate both video and combined
            event.videoBitrateBps = bitrateBps
            event.audioBitrateBps = 0 // iOS cannot separate audio bitrate
            aviation_coordinator_on_decoder_event(coord, &event)
        }

        decoder.callbacks.onTracksDiscovered = { [weak self] subtitleTracks, audioTracks in
            guard let self else { return }
            // Cache for sync property reads
            _availableSubtitleTracks = subtitleTracks
            _availableAudioTracks = audioTracks

            // Re-apply stored track selections to the new item
            reapplyTrackSelections()

            // Fire JS callbacks
            let tracks = AvailableTracks(subtitleTracks: subtitleTracks, audioTracks: audioTracks)
            for entry in snapshotTracksAvailableEntries() {
                entry.callback(tracks)
            }
        }
    }

    /// Subscribe to the C coordinator's EventBus for command and domain events.
    private func subscribeToCoordinatorEvents() {
        guard let coord = coordinator else { return }
        let eventBus = aviation_coordinator_get_event_bus(coord)

        #if DEBUG
            NSLog("[Aviation] Subscribing to coordinator events")
        #endif

        // Capture `self` weakly via Unmanaged pointer passed as user_data
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()

        // Subscribe to COMMAND events
        commandSubscriptionId = aviation_event_bus_subscribe_commands(
            eventBus,
            { event, userData in
                guard let event, let userData else { return }
                let engine = Unmanaged<HybridPlaybackEngine>.fromOpaque(userData).takeUnretainedValue()
                // Copy event data before dispatching to main thread
                let eventCopy = event.pointee
                DispatchQueue.main.async { [weak engine] in
                    engine?.handleCommandEvent(eventCopy)
                }
            },
            selfPtr
        )

        // Subscribe to DOMAIN events
        domainSubscriptionId = aviation_event_bus_subscribe_domain(
            eventBus,
            { event, userData in
                guard let event, let userData else { return }
                let engine = Unmanaged<HybridPlaybackEngine>.fromOpaque(userData).takeUnretainedValue()
                let eventCopy = event.pointee
                DispatchQueue.main.async { [weak engine] in
                    engine?.handleDomainEvent(eventCopy)
                }
            },
            selfPtr
        )
    }

    /// Execute default native action for a remote command (when not overridden by JS).
    private func executeDefaultRemoteAction(_ command: RemoteCommand, positionMs: Double?, intervalMs: Double?) {
        switch command {
        case .play:
            try? _ = play()
        case .pause:
            try? _ = pause()
        case .stop:
            try? _ = stop()
        case .toggleplaypause:
            if isPlaying {
                try? _ = pause()
            } else {
                try? _ = play()
            }
        case .nexttrack:
            try? _ = skipToNext()
        case .previoustrack:
            try? _ = skipToPrevious()
        case .skipforward:
            let intervalSec = (intervalMs ?? skipIntervalMs) / 1000.0
            let newPos = min(mediaPosition.currentMs + intervalSec * 1000.0, mediaPosition.durationMs)
            if newPos.isFinite {
                try? _ = seekTo(positionMs: newPos)
            }
        case .skipbackward:
            let intervalSec = (intervalMs ?? skipIntervalMs) / 1000.0
            let newPos = max(mediaPosition.currentMs - intervalSec * 1000.0, 0)
            try? _ = seekTo(positionMs: newPos)
        case .seekto:
            if let pos = positionMs {
                try? _ = seekTo(positionMs: pos)
            }
        }
    }

    // MARK: - Command Event Handler (from C coordinator via EventBus)

    /// Handle command events from the C state machine.
    /// These tell the decoder adapter what platform operations to perform.
    private func handleCommandEvent(_ event: AviationCommandEvent) {
        dispatchPrecondition(condition: .onQueue(.main))

        let cmdType = AviationCommandType(rawValue: UInt32(event.type))

        switch cmdType {
        case AVIATION_CMD_DECODER_LOAD:
            guard let decoder else {
                NSLog("[Aviation] DECODER_LOAD — no decoder registered. Call activateDefaultDecoder() first.")
                break
            }
            // TTFF: capture total start time at load initiation
            ttffTotalStart = CFAbsoluteTimeGetCurrent()
            ttffPending = true

            let nativeItem = unsafeBitCast(event.nativeHandle, to: AnyObject?.self) as? HybridMediaItem
            let context = LoadContext(event: event, nativeItem: nativeItem)
            #if DEBUG
                NSLog("[Aviation] DECODER_LOAD uri=%@", context.uri)
            #endif

            // Reset track state from previous item before loading new media
            _availableSubtitleTracks = []
            _availableAudioTracks = []

            pipeline.dispatchLoad(event: event, context: context) { [weak self] ctx in
                guard let self, let decoder = self.decoder else { return }

                // TTFF: determine source and capture decoder start.
                // Warm pool is only valid if content is still cached (not cleared).
                let warmPoolValid = ctx.preloadedItem != nil && cacheAdapter.isCached(uri: ctx.uri)
                if warmPoolValid {
                    ttffSource = "warm_pool"
                } else if ctx.cacheHit {
                    ttffSource = "cache_hit"
                } else {
                    ttffSource = "cold"
                }
                ttffUri = ctx.uri
                ttffDecoderStart = CFAbsoluteTimeGetCurrent()

                // Check for warm pool item first (preloaded AVPlayerItem).
                // Only use it if the content is still cached on disk. After clearCache(),
                // in-flight preloads can re-populate the warm pool with items whose
                // cache-aware assets reference deleted files. These stale items cause
                // AVPlayer to fail with -12860 because the resource loader delegate
                // can't serve data from a stale asset.
                let useWarmPool: Bool
                if let warmItem = ctx.preloadedItem,
                   let warmAsset = warmItem.asset as? AVURLAsset,
                   cacheAdapter.isCached(uri: ctx.uri)
                {
                    decoder.handleLoad(
                        asset: warmAsset,
                        startPositionMs: ctx.nativeItem?.startPositionMs,
                        endPositionMs: ctx.nativeItem?.endPositionMs,
                        contentKeySession: ctx.contentKeySession
                    )
                    useWarmPool = true
                } else {
                    useWarmPool = false
                }
                if !useWarmPool {
                    // Asset creation: use prepared asset from cache interceptor, or create plain
                    let asset: AVURLAsset
                    if let prepared = ctx.preparedAsset {
                        asset = prepared
                    } else {
                        // Non-cached content (DRM, live, or cache disabled): create plain AVURLAsset
                        guard let url = URL(string: ctx.uri) else { return }
                        var opts: [String: Any]? = nil
                        if let headers = ctx.nativeItem?.headers, !headers.isEmpty {
                            opts = ["AVURLAssetHTTPHeaderFieldsKey": headers]
                        }
                        asset = opts != nil ? AVURLAsset(url: url, options: opts!) : AVURLAsset(url: url)
                    }

                    decoder.handleLoad(
                        asset: asset,
                        startPositionMs: ctx.nativeItem?.startPositionMs,
                        endPositionMs: ctx.nativeItem?.endPositionMs,
                        contentKeySession: ctx.contentKeySession
                    )
                }

                nowPlayingAdapter.setAVPlayerForAdMode(decoder.avPlayer)
            }

        case AVIATION_CMD_DECODER_PLAY:
            guard let decoder else { break }
            // IMA command guard: suppress play during ad breaks (defense-in-depth)
            if shouldSuppressCommand(UInt32(AVIATION_CMD_DECODER_PLAY.rawValue)) {
                #if DEBUG
                    NSLog("[Aviation] Play suppressed by command guard (ad break active)")
                #endif
                break
            }
            decoder.handlePlay()

        case AVIATION_CMD_DECODER_PAUSE:
            decoder?.handlePause()

        case AVIATION_CMD_DECODER_SEEK:
            guard let decoder else { break }
            // IMA command guard: suppress seek during ad breaks (defense-in-depth)
            if shouldSuppressCommand(UInt32(AVIATION_CMD_DECODER_SEEK.rawValue)) {
                #if DEBUG
                    NSLog("[Aviation] Seek suppressed by command guard (ad break active)")
                #endif
                break
            }
            decoder.handleSeek(positionMs: Double(event.positionMs))
            // Anchor Now Playing at the target position immediately so the
            // lock screen scrubber jumps to the right spot without flicker.
            let durMs = _mediaPosition.durationMs
            nowPlayingAdapter.updateTime(MPNowPlayingAdapter.TimeInfo(
                currentMs: Double(event.positionMs),
                durationMs: durMs,
                isLive: _isLive
            ))

        case AVIATION_CMD_DECODER_STOP:
            decoder?.handleStop()

        case AVIATION_CMD_DECODER_DESTROY:
            decoder?.handleDestroy()

        case AVIATION_CMD_DECODER_SET_RATE:
            decoder?.handleSetRate(event.rate)

        case AVIATION_CMD_DECODER_SET_VOLUME:
            decoder?.handleSetVolume(event.volume)

        case AVIATION_CMD_DECODER_SET_MUTED:
            decoder?.handleSetMuted(event.muted)

        case AVIATION_CMD_AUDIO_SESSION_ACTIVATE:
            do {
                try AVAudioSession.sharedInstance().setActive(true, options: [])
            } catch {
                NSLog("[Aviation] Failed to activate audio session: %@", error.localizedDescription)
            }

        case AVIATION_CMD_AUDIO_SESSION_DEACTIVATE:
            do {
                try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            } catch {
                NSLog("[Aviation] Failed to deactivate audio session: %@", error.localizedDescription)
            }

        case AVIATION_CMD_VIDEO_SURFACE_ATTACH:
            // Video surface attachment handled by HybridVideoView directly — no-op in engine
            break

        case AVIATION_CMD_VIDEO_SURFACE_DETACH:
            // Video surface detachment handled by HybridVideoView directly — no-op in engine
            break

        default:
            NSLog("[Aviation] Unhandled command type: %d", event.type)
        }
    }

    // MARK: - Domain Event Handler (from C coordinator via EventBus)

    /// Handle domain events from the C coordinator.
    /// These update cached state and fire JS callbacks.
    private func handleDomainEvent(_ event: AviationDomainEvent) {
        dispatchPrecondition(condition: .onQueue(.main))

        let evtType = AviationDomainEventType(rawValue: UInt32(event.type))

        switch evtType {
        case AVIATION_EVT_STATE_CHANGED:
            let newState = cStateToSwift(Int(event.newState))
            let oldState = cStateToSwift(Int(event.oldState))
            _state = newState
            #if DEBUG
                NSLog("[Aviation] Engine: %@ -> %@",
                      String(describing: oldState), String(describing: newState))
            #endif
            for entry in snapshotStateEntries() {
                entry.callback(newState)
            }

            // Push current position to Now Playing BEFORE state change so
            // applyTime() has a fresh anchor for the new playback rate.
            // iOS interpolates from this anchor — no periodic updates needed.
            nowPlayingAdapter.updateTime(MPNowPlayingAdapter.TimeInfo(
                currentMs: _mediaPosition.currentMs,
                durationMs: _mediaPosition.durationMs,
                isLive: _isLive
            ))
            nowPlayingAdapter.handleStateChange(newState)

            // TTFF measurement: emit on first playing state after a load
            if newState == .playing, ttffPending {
                let now = CFAbsoluteTimeGetCurrent()
                let ttffTotalMs = (now - ttffTotalStart) * 1000
                let ttffDecoderMs = (now - ttffDecoderStart) * 1000
                ttffPending = false

                // Emit via C event bus
                emitTtffEvent(totalMs: Int64(ttffTotalMs), decoderMs: Int64(ttffDecoderMs))

                // Emit via onPlaybackMetric callbacks
                let ttffSourceEnum = TtffSource(fromString: ttffSource == "warm_pool" ? "warmPool" : (ttffSource == "cache_hit" ? "cacheHit" : "cold"))
                let totalMetric = PlaybackMetricEvent(type: .ttfftotal, uri: ttffUri, bytes: nil, layer: nil, durationMs: ttffTotalMs, source: ttffSourceEnum, error: nil)
                let decoderMetric = PlaybackMetricEvent(type: .ttffdecoder, uri: ttffUri, bytes: nil, layer: nil, durationMs: ttffDecoderMs, source: ttffSourceEnum, error: nil)
                let metricEntries = snapshotPlaybackMetricEntries()
                for entry in metricEntries {
                    entry.callback(totalMetric)
                }
                for entry in metricEntries {
                    entry.callback(decoderMetric)
                }
            }

            // Reset TTFF on error state to avoid stale timestamps
            if newState == .error {
                ttffPending = false
            }

            // Resolve/reject promises based on state transitions
            handlePromisesForStateChange(from: oldState, to: newState)

        case AVIATION_EVT_POSITION_UPDATED:
            let pos = event.position
            _isLive = pos.isLive

            let progress: Double = if pos.isLive || pos.durationMs <= 0 {
                0
            } else {
                min(max(Double(pos.currentMs) / Double(pos.durationMs), 0), 1)
            }

            let liveEdgeOffset: Double
            let atLiveEdge: Bool
            if pos.isLive {
                liveEdgeOffset = max(0, Double(pos.seekableEndMs - pos.currentMs))
                atLiveEdge = liveEdgeOffset < 15000
            } else {
                liveEdgeOffset = 0
                atLiveEdge = false
            }

            let jsDurationMs: Double = pos.isLive ? Double.infinity : Double(pos.durationMs)

            // Detect when duration first becomes known (0 → real value)
            // so we can push to Now Playing for the lock screen time bar.
            let durationJustResolved = jsDurationMs > 0 && jsDurationMs.isFinite
                && _prevDurationMs == 0

            _mediaPosition = MediaPosition(
                currentMs: Double(pos.currentMs),
                durationMs: jsDurationMs,
                seekableStartMs: Double(pos.seekableStartMs),
                seekableEndMs: Double(pos.seekableEndMs),
                isLive: pos.isLive,
                progress: progress,
                liveEdgeOffsetMs: liveEdgeOffset,
                isAtLiveEdge: atLiveEdge
            )
            _prevDurationMs = jsDurationMs

            for entry in mediaPositionChangeEntries {
                entry.callback(_mediaPosition)
            }

            // Push to Now Playing when duration first resolves (so the time
            // bar appears on initial play) or when a live stream is detected.
            // All other updates come from state change / seek anchors.
            if durationJustResolved || (pos.isLive && _prevDurationMs == 0) {
                nowPlayingAdapter.updateTime(MPNowPlayingAdapter.TimeInfo(
                    currentMs: Double(pos.currentMs),
                    durationMs: jsDurationMs,
                    isLive: pos.isLive
                ))
            }

        case AVIATION_EVT_CURRENT_ITEM_CHANGED:
            // Reset duration tracking so the next track triggers a fresh
            // Now Playing time push when its duration becomes known.
            _prevDurationMs = 0

            // Update Swift-side current item from the event's queue index.
            // Skip methods call the C coordinator on the JS thread, which
            // emits this event — the event carries the authoritative queue
            // index. We resolve the item here on the main thread to avoid
            // a cross-thread data race on _currentItem.
            let queueIdx = Int(event.queueIndex)
            if queueIdx >= 0, queueIdx < _queueItemRefs.count {
                _currentItem = _queueItemRefs[queueIdx]
                _currentItemSource = .queue
            }
            // If queueIndex is -1 (direct load), _currentItem was already set
            // on the main thread by loadAndPlay's DispatchQueue.main.async block.

            fireCurrentItemChangeCallbacks()

            // Push metadata to now playing adapter
            if let item = _currentItem {
                nowPlayingAdapter.updateMetadata(MPNowPlayingAdapter.TrackMetadata(
                    uri: item.uri,
                    title: item.title,
                    artist: item.artist,
                    album: item.album,
                    artworkUri: item.artworkUri
                ))
            }

        case AVIATION_EVT_PLAYBACK_ENDED:
            for entry in snapshotPlaybackEndedEntries() {
                entry.callback()
            }
            // Auto-advance is now handled by the C coordinator internally
            // We just need to trigger it
            if let coord = coordinator {
                aviation_coordinator_queue_auto_advance(coord)
            }

        case AVIATION_EVT_ERROR_OCCURRED:
            let message = String(cCharArray: event.errorMessage)
            let code = String(cCharArray: event.errorCode)
            // Capture for promise rejections — the error event fires before
            // the state change to .error, so these are available when
            // handlePromisesForStateChange rejects pending promises.
            lastErrorMessage = message
            lastErrorCode = code
            for entry in snapshotErrorEntries() {
                entry.callback(message, code)
            }

        case AVIATION_EVT_RATE_CHANGED:
            _rate = event.rate
            nowPlayingAdapter.updateRate(event.rate)

        case AVIATION_EVT_VOLUME_CHANGED:
            _volume = event.volume

        case AVIATION_EVT_MUTED_CHANGED:
            _muted = event.muted

        case AVIATION_EVT_BITRATE_CHANGED:
            let videoBps = event.videoBitrateBps
            let audioBps = event.audioBitrateBps
            #if DEBUG
                NSLog("[Aviation] Bitrate changed: video=%lld audio=%lld", videoBps, audioBps)
            #endif
            // Phase 4 will wire this to JS onBitrateChange callbacks

        case AVIATION_EVT_QUEUE_END:
            for entry in snapshotQueueEndEntries() {
                entry.callback()
            }

        case AVIATION_EVT_QUEUE_ITEM_CHANGED:
            for entry in snapshotQueueChangeEntries() {
                entry.callback()
            }

        case AVIATION_EVT_CACHE_HIT:
            let uri = String(cCharArray: event.cacheUri)
            let metric = PlaybackMetricEvent(type: .cachehit, uri: uri, bytes: Double(event.cacheBytes), layer: nil, durationMs: nil, source: nil, error: nil)
            for entry in snapshotPlaybackMetricEntries() {
                entry.callback(metric)
            }

        case AVIATION_EVT_CACHE_MISS:
            let uri = String(cCharArray: event.cacheUri)
            let metric = PlaybackMetricEvent(type: .cachemiss, uri: uri, bytes: nil, layer: nil, durationMs: nil, source: nil, error: nil)
            for entry in snapshotPlaybackMetricEntries() {
                entry.callback(metric)
            }

        case AVIATION_EVT_PRELOAD_STARTED:
            let uri = String(cCharArray: event.preloadUri)
            let layer = Double(event.preloadLayer)
            let metric = PlaybackMetricEvent(type: .preloadstarted, uri: uri, bytes: nil, layer: layer, durationMs: nil, source: nil, error: nil)
            for entry in snapshotPlaybackMetricEntries() {
                entry.callback(metric)
            }

        case AVIATION_EVT_PRELOAD_COMPLETED:
            let uri = String(cCharArray: event.preloadUri)
            let layer = Double(event.preloadLayer)
            let durationMs = Double(event.preloadDurationMs)
            let metric = PlaybackMetricEvent(type: .preloadcompleted, uri: uri, bytes: nil, layer: layer, durationMs: durationMs, source: nil, error: nil)
            for entry in snapshotPlaybackMetricEntries() {
                entry.callback(metric)
            }

        default:
            break
        }
    }

    /// Resolve or reject pending promises based on state transitions from the C coordinator.
    private func handlePromisesForStateChange(from oldState: PlaybackState, to newState: PlaybackState) {
        switch (oldState, newState) {
        case (.loading, .ready):
            // Item loaded successfully
            safeResolve(loadPromise)
            loadPromise = nil

        case (_, .playing):
            // Playback started/resumed
            safeResolve(playPromise)
            playPromise = nil
            // Also resolve load promise if transitioning directly (auto-play)
            safeResolve(loadPromise)
            loadPromise = nil

        case (_, .error):
            // Error — reject pending promises with actual decoder error details
            let desc = lastErrorMessage ?? "Playback error"
            let errCode = lastErrorCode ?? "UNKNOWN"
            let error = NSError(domain: "aviation", code: -8,
                                userInfo: [
                                    NSLocalizedDescriptionKey: "\(desc) [\(errCode)]",
                                ])
            lastErrorMessage = nil
            lastErrorCode = nil
            safeReject(loadPromise, error: error)
            loadPromise = nil
            safeReject(playPromise, error: error)
            playPromise = nil
            // CRSH-04: Also reject seekPromise on error
            safeReject(seekPromise, error: error)
            seekPromise = nil

        case (_, .stopped):
            // Stopped — resolve any pending seek
            safeResolve(seekPromise)
            seekPromise = nil

        default:
            break
        }
    }

    // MARK: - Playback State (sync reads — cached from domain events)

    var state: PlaybackState { _state }

    var mediaPosition: MediaPosition { _mediaPosition }

    var currentItem: (any HybridMediaItemSpec)? { _currentItem }

    var currentItemSource: ItemSource { _currentItemSource }

    var isLive: Bool { _isLive }

    var isPlaying: Bool { _state == .playing }

    var isPaused: Bool { _state == .paused }

    var isLoaded: Bool {
        _state == .ready || _state == .playing || _state == .paused || _state == .buffering
    }

    var availableSubtitleTracks: [SubtitleTrack] { _availableSubtitleTracks }

    var availableAudioTracks: [AudioTrack] { _availableAudioTracks }

    // MARK: - Player Properties (sync get/set — C coordinator is source of truth)

    var volume: Double {
        get { _volume }
        set {
            _volume = newValue
            if let coord = coordinator { aviation_coordinator_set_volume(coord, newValue) }
        }
    }

    var rate: Double {
        get { _rate }
        set {
            _rate = newValue
            if let coord = coordinator { aviation_coordinator_set_rate(coord, newValue) }
        }
    }

    var muted: Bool {
        get { _muted }
        set {
            _muted = newValue
            if let coord = coordinator { aviation_coordinator_set_muted(coord, newValue) }
        }
    }

    var loop: Bool {
        get { _loop }
        set {
            _loop = newValue
            if let coord = coordinator { aviation_coordinator_set_loop(coord, newValue) }
            decoder?.setLoop(newValue)
        }
    }

    // MARK: - Playback Commands (routed through C coordinator)

    func load(item: any HybridMediaItemSpec) throws -> Promise<Void> {
        #if DEBUG
            NSLog("[Aviation] load uri=%@", item.uri)
        #endif
        let promise = Promise<Void>()

        DispatchQueue.main.async { [weak self] in
            guard let self, let coord = coordinator else { return }
            if _released {
                safeReject(promise, error: NSError(domain: "aviation", code: -10,
                                                   userInfo: [NSLocalizedDescriptionKey: "Engine released"]))
                return
            }

            resolvePendingPromises() // superseded by this newer load

            // Update Swift-side item tracking
            _currentItem = item
            _currentItemSource = .direct

            loadPromise = promise

            // Build the C media item
            var coreItem = buildCoreItem(from: item)

            // Route through C coordinator — it will:
            // 1. Stop current playback if needed
            // 2. Set the current item
            // 3. Emit CURRENT_ITEM_CHANGED domain event
            // 4. Transition to Loading (emits DECODER_LOAD command)
            // 5. NOT track auto-play pending (key difference from loadAndPlay)
            aviation_coordinator_load(coord, &coreItem,
                                      AVIATION_SOURCE_DIRECT, -1)
        }

        return promise
    }

    func loadAndPlay(item: any HybridMediaItemSpec) throws -> Promise<Void> {
        #if DEBUG
            NSLog("[Aviation] loadAndPlay uri=%@", item.uri)
        #endif
        let promise = Promise<Void>()

        DispatchQueue.main.async { [weak self] in
            guard let self, let coord = coordinator else { return }
            if _released {
                safeReject(promise, error: NSError(domain: "aviation", code: -10,
                                                   userInfo: [NSLocalizedDescriptionKey: "Engine released"]))
                return
            }

            resolvePendingPromises() // superseded by this newer loadAndPlay

            // Update Swift-side item tracking
            _currentItem = item
            _currentItemSource = .direct

            loadPromise = promise

            // Build the C media item
            var coreItem = buildCoreItem(from: item)

            // Route through C coordinator — it will:
            // 1. Stop current playback if needed
            // 2. Set the current item
            // 3. Emit CURRENT_ITEM_CHANGED domain event
            // 4. Transition to Loading (emits DECODER_LOAD command)
            // 5. Track auto-play pending
            aviation_coordinator_load_and_play(coord, &coreItem,
                                               AVIATION_SOURCE_DIRECT, -1)
        }

        return promise
    }

    func play() throws -> Promise<Void> {
        let promise = Promise<Void>()

        DispatchQueue.main.async { [weak self] in
            guard let self, let coord = coordinator else { return }
            if _released {
                safeReject(promise, error: NSError(domain: "aviation", code: -10,
                                                   userInfo: [NSLocalizedDescriptionKey: "Engine released"]))
                return
            }

            // Already playing — no-op. Idle — need to load first.
            if _state == .playing {
                safeResolve(promise)
                return
            }
            if _state == .idle {
                safeReject(promise, error: NSError(domain: "aviation", code: -3,
                                                   userInfo: [NSLocalizedDescriptionKey: "Cannot play: no media loaded"]))
                return
            }
            // Buffering = auto-resumes when data arrives.
            if _state == .buffering {
                safeResolve(promise)
                return
            }

            safeResolve(playPromise) // superseded by this newer play()
            playPromise = promise

            // Route through C coordinator — it will emit DECODER_PLAY command
            aviation_coordinator_play(coord)

            // Fallback: if decoder is already playing, resolve immediately
            if decoder?.avPlayer?.timeControlStatus == .playing {
                _state = .playing
                playPromise = nil
                safeResolve(promise)
            }
        }

        return promise
    }

    func pause() throws -> Promise<Void> {
        let promise = Promise<Void>()
        DispatchQueue.main.async { [weak self] in
            guard let self, let coord = coordinator else { return }
            if _released {
                safeReject(promise, error: NSError(domain: "aviation", code: -10,
                                                   userInfo: [NSLocalizedDescriptionKey: "Engine released"]))
                return
            }
            aviation_coordinator_pause(coord)
            safeResolve(promise)
        }
        return promise
    }

    func stop() throws -> Promise<Void> {
        let promise = Promise<Void>()
        DispatchQueue.main.async { [weak self] in
            guard let self, let coord = coordinator else { return }
            if _released {
                safeReject(promise, error: NSError(domain: "aviation", code: -10,
                                                   userInfo: [NSLocalizedDescriptionKey: "Engine released"]))
                return
            }
            rejectPendingPromises(reason: "Player stopped")
            aviation_coordinator_stop(coord)
            _currentItem = nil
            _currentItemSource = .none
            fireCurrentItemChangeCallbacks()
            _mediaPosition = MediaPosition(
                currentMs: 0, durationMs: 0, seekableStartMs: 0, seekableEndMs: 0,
                isLive: false, progress: 0, liveEdgeOffsetMs: 0, isAtLiveEdge: false
            )
            safeResolve(promise)
        }
        return promise
    }

    func seekTo(positionMs: Double) throws -> Promise<Void> {
        let promise = Promise<Void>()
        DispatchQueue.main.async { [weak self] in
            guard let self, let coord = coordinator else { return }
            if _released {
                safeReject(promise, error: NSError(domain: "aviation", code: -10,
                                                   userInfo: [NSLocalizedDescriptionKey: "Engine released"]))
                return
            }
            safeResolve(seekPromise)
            seekPromise = promise

            aviation_coordinator_seek_to(coord, Int64(positionMs))

            // Resolve after a short delay (seek completion is detected via time observer).
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self, seekPromise === promise else { return }
                seekPromise = nil
                safeResolve(promise)
            }
        }
        return promise
    }

    func release() throws {
        _released = true // Set synchronously BEFORE async dispatch
        commandGuardOwner = nil
        commandGuardBlock = nil
        rejectPendingPromises(reason: "Engine released")
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if let coord = coordinator {
                aviation_coordinator_destroy(coord)
                coordinator = nil
            }
            drmAdapter?.teardown()
            preloadAdapter?.teardown()
            cacheAdapter.teardown()
            decoder?.handleDestroy()
            nowPlayingAdapter.teardown()
            _currentItem = nil
            _state = .idle
            callbackLock.lock()
            listenerGeneration += 1
            clearAllCallbacks()
            callbackLock.unlock()
        }
    }

    // MARK: - Queue (delegated to C coordinator)

    func setQueue(items: [any HybridMediaItemSpec]) throws {
        guard let coord = coordinator else { return }

        // Keep Swift-side refs for JS access
        _queueItemRefs = items

        // Build C items array
        var cItems = items.map { buildCoreItem(from: $0) }
        aviation_coordinator_queue_set(coord, &cItems, Int32(cItems.count))
    }

    func addToQueue(item: any HybridMediaItemSpec) throws {
        guard let coord = coordinator else { return }
        _queueItemRefs.append(item)
        var cItem = buildCoreItem(from: item)
        aviation_coordinator_queue_add(coord, &cItem)
    }

    func insertInQueue(item: any HybridMediaItemSpec, afterIndex: Double) throws {
        guard let coord = coordinator else { return }
        let idx = Int(afterIndex)
        guard idx >= 0, idx < _queueItemRefs.count else { return }
        _queueItemRefs.insert(item, at: idx + 1)
        var cItem = buildCoreItem(from: item)
        aviation_coordinator_queue_insert_after(coord, &cItem, Int32(idx))
    }

    func removeFromQueue(index: Double) throws {
        guard let coord = coordinator else { return }
        let idx = Int(index)
        guard idx >= 0, idx < _queueItemRefs.count else { return }
        _queueItemRefs.remove(at: idx)
        aviation_coordinator_queue_remove(coord, Int32(idx))
    }

    func moveInQueue(fromIndex: Double, toIndex: Double) throws {
        guard let coord = coordinator else { return }
        let from = Int(fromIndex)
        let to = Int(toIndex)
        guard from >= 0, from < _queueItemRefs.count else { return }
        guard to >= 0, to < _queueItemRefs.count else { return }
        let item = _queueItemRefs.remove(at: from)
        _queueItemRefs.insert(item, at: to)
        aviation_coordinator_queue_move(coord, Int32(from), Int32(to))
    }

    func clearQueue() throws {
        guard let coord = coordinator else { return }
        _queueItemRefs.removeAll()
        aviation_coordinator_queue_clear(coord)
    }

    func skipToNext() throws -> Promise<Void> {
        let promise = Promise<Void>()
        guard coordinator != nil else {
            promise.reject(withError: NSError(domain: "aviation", code: -20,
                                              userInfo: [NSLocalizedDescriptionKey: "Engine not initialized"]))
            return promise
        }

        // _currentItem is updated on the main thread in handleDomainEvent(CURRENT_ITEM_CHANGED)
        // using the event's queueIndex — no direct assignment here to avoid a cross-thread data race.

        // The C coordinator already loaded the item — return a promise for load completion
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !_released, let coord = coordinator else {
                promise.reject(withError: NSError(domain: "aviation", code: -20,
                                                  userInfo: [NSLocalizedDescriptionKey: "Engine not initialized"]))
                return
            }
            resolvePendingPromises() // superseded by this newer navigation
            loadPromise = promise

            let newIndex = aviation_coordinator_skip_next(coord)
            if newIndex < 0 {
                loadPromise = nil
                promise.reject(withError: NSError(domain: "aviation", code: -20,
                                                  userInfo: [NSLocalizedDescriptionKey: "Queue ended"]))
            }
        }
        return promise
    }

    func skipToPrevious() throws -> Promise<Void> {
        let promise = Promise<Void>()
        guard coordinator != nil else {
            promise.reject(withError: NSError(domain: "aviation", code: -21,
                                              userInfo: [NSLocalizedDescriptionKey: "Engine not initialized"]))
            return promise
        }

        // _currentItem is updated on the main thread in handleDomainEvent(CURRENT_ITEM_CHANGED)
        // using the event's queueIndex — no direct assignment here to avoid a cross-thread data race.

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !_released, let coord = coordinator else {
                promise.reject(withError: NSError(domain: "aviation", code: -21,
                                                  userInfo: [NSLocalizedDescriptionKey: "Engine not initialized"]))
                return
            }
            resolvePendingPromises() // superseded by this newer navigation
            loadPromise = promise

            let newIndex = aviation_coordinator_skip_previous(coord)
            if newIndex < 0 {
                loadPromise = nil
                promise.reject(withError: NSError(domain: "aviation", code: -21,
                                                  userInfo: [NSLocalizedDescriptionKey: "No previous item"]))
            }
        }
        return promise
    }

    func skipToIndex(index: Double, autoPlay: Bool) throws -> Promise<Void> {
        let promise = Promise<Void>()
        guard coordinator != nil else {
            promise.reject(withError: NSError(domain: "aviation", code: -22,
                                              userInfo: [NSLocalizedDescriptionKey: "Engine not initialized"]))
            return promise
        }

        let idx = Int(index)
        #if DEBUG
            NSLog("[Aviation] skipToIndex(%d, autoPlay=%d) queueCount=%d", idx, autoPlay ? 1 : 0, _queueItemRefs.count)
        #endif
        guard idx >= 0, idx < _queueItemRefs.count else {
            promise.reject(withError: NSError(domain: "aviation", code: -22,
                                              userInfo: [NSLocalizedDescriptionKey: "Index \(idx) out of range"]))
            return promise
        }

        // _currentItem is updated on the main thread in handleDomainEvent(CURRENT_ITEM_CHANGED)
        // using the event's queueIndex — no direct assignment here to avoid a cross-thread data race.

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !_released, let coord = coordinator else {
                promise.reject(withError: NSError(domain: "aviation", code: -22,
                                                  userInfo: [NSLocalizedDescriptionKey: "Engine not initialized"]))
                return
            }
            resolvePendingPromises() // superseded by this newer navigation
            loadPromise = promise

            let result = aviation_coordinator_skip_to_index_ex(coord, Int32(idx), autoPlay)
            if result < 0 {
                loadPromise = nil
                promise.reject(withError: NSError(domain: "aviation", code: -22,
                                                  userInfo: [NSLocalizedDescriptionKey: "Index \(idx) out of range"]))
            }
        }
        return promise
    }

    var queueItems: [any HybridMediaItemSpec] { _queueItemRefs }

    var queueIndex: Double {
        guard let coord = coordinator else { return -1 }
        return Double(aviation_coordinator_queue_get_index(coord))
    }

    var queueCount: Double {
        guard let coord = coordinator else { return 0 }
        return Double(aviation_coordinator_queue_get_count(coord))
    }

    var repeatMode: RepeatMode {
        get {
            guard let coord = coordinator else { return .off }
            let mode = aviation_coordinator_queue_get_repeat(coord)
            switch mode {
            case AVIATION_REPEAT_OFF: return .off
            case AVIATION_REPEAT_ONE: return .one
            case AVIATION_REPEAT_ALL: return .all
            default: return .off
            }
        }
        set {
            guard let coord = coordinator else { return }
            let cMode: AviationRepeatMode = switch newValue {
            case .off: AVIATION_REPEAT_OFF
            case .one: AVIATION_REPEAT_ONE
            case .all: AVIATION_REPEAT_ALL
            }
            aviation_coordinator_queue_set_repeat(coord, cMode)
        }
    }

    var shuffleEnabled: Bool {
        get {
            guard let coord = coordinator else { return false }
            return aviation_coordinator_queue_get_shuffle(coord)
        }
        set {
            guard let coord = coordinator else { return }
            aviation_coordinator_queue_set_shuffle(coord, newValue)
        }
    }

    // MARK: - Now Playing / Remote Commands

    func setEnabledCommands(commands: [RemoteCommand]) throws {
        enabledCommands = commands
        nowPlayingAdapter.setEnabledCommands(commands)
    }

    func setCompactCommands(commands: [RemoteCommand]) throws {
        compactCommands = commands
        // iOS: no-op (system decides compact layout)
    }

    func setSkipIntervalMs(intervalMs: Double) throws {
        skipIntervalMs = intervalMs
        nowPlayingAdapter.setSkipInterval(intervalMs / 1000.0)
    }

    func updateNowPlaying(info: NowPlayingInfo) throws {
        nowPlayingAdapter.updateNowPlayingInfo(info)
    }

    func overrideRemoteCommand(command: RemoteCommand) throws {
        overriddenCommands.insert(command.rawStringValue)
        nowPlayingAdapter.overrideCommand(command)
    }

    func clearRemoteCommandOverride(command: RemoteCommand) throws {
        overriddenCommands.remove(command.rawStringValue)
        nowPlayingAdapter.clearCommandOverride(command)
    }

    // MARK: - Imperative Preload

    func preload(items: [any HybridMediaItemSpec]) throws {
        preloadAdapter?.preloadItems(items)
    }

    // MARK: - Preload Configuration

    func setPreloadConfig(config: PreloadConfig) throws {
        if let count = config.itemCount {
            let clamped = max(1, min(5, Int(count)))
            preloadAdapter?.itemCount = clamped
        }
        if let ttl = config.ttlSeconds {
            preloadAdapter?.ttlSeconds = TimeInterval(max(30, ttl))
        }
    }

    // MARK: - Buffer Configuration

    func setBufferConfig(config: BufferConfig) throws {
        // maxBufferMs applies to iOS (preferredForwardBufferDuration)
        if let maxMs = config.maxBufferMs {
            decoder?.maxBufferDuration = maxMs / 1000.0
        }
        // minBufferMs and playBufferMs are Android-only, no-op on iOS
    }

    // MARK: - Cache Max Size

    func setCacheMaxSize(sizeBytes: Double) throws {
        cacheAdapter.setMaxSizeBytes(Int64(sizeBytes))
    }

    // MARK: - Preload Enable/Disable

    func setPreloadEnabled(enabled: Bool) throws {
        preloadAdapter?.enabled = enabled
    }

    // MARK: - Cache Management

    func clearCache() throws -> Promise<Void> {
        let promise = Promise<Void>()
        DispatchQueue.global(qos: .utility).async { [weak self] in
            self?.cacheAdapter.clearCache()
            // Evict preloaded items — they may hold cache-aware assets
            // referencing files that were just deleted.
            self?.preloadAdapter?.clearWarmPool()
            DispatchQueue.main.async { [weak self] in
                self?.safeResolve(promise)
            }
        }
        return promise
    }

    func getCacheSize() throws -> Double {
        Double(cacheAdapter.getCacheSizeBytes())
    }

    func isCached(uri: String) throws -> Bool {
        cacheAdapter.isCached(uri: uri)
    }

    func setCacheEnabled(enabled: Bool) throws {
        cacheAdapter.setCacheEnabled(enabled)
    }

    // MARK: - Audio Session

    func setAudioSession(session _: any HybridAudioSessionSpec) throws {
        // iOS: AVAudioSession is a global singleton. Nothing to bind per-engine.
    }

    // MARK: - Events (callback registration)

    func clearCallbacks() throws {
        // Synchronous under lock — must happen before any subsequent
        // engine command can emit events, otherwise handlers fire on
        // stale entries.
        callbackLock.lock()
        defer { callbackLock.unlock() }
        listenerGeneration += 1 // Invalidates any in-flight wrapped closures
        clearAllCallbacks()
    }

    /// Register a state-change listener guarded by the current listener
    /// generation, returning an unsubscribe closure. Shared by `onStateChange`
    /// and `subscribeToStateChanges`, which differ only in the per-state action
    /// and whether they expose the unsubscribe.
    private func addStateChangeListener(
        _ action: @escaping (PlaybackState) -> Void
    ) -> () -> Void {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: (PlaybackState) -> Void = { [weak self] state in
            guard let self, listenerGeneration == gen else { return }
            action(state)
        }
        stateChangeEntries.append(CallbackEntry(id: id, callback: wrapped))
        return { [weak self] in
            guard let self else { return }
            callbackLock.lock()
            stateChangeEntries.removeAll { $0.id == id }
            callbackLock.unlock()
        }
    }

    func onStateChange(callback: @escaping (PlaybackState) -> Void) throws {
        _ = addStateChangeListener(callback)
    }

    func onMediaPositionChange(callback: @escaping (MediaPosition) -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: (MediaPosition) -> Void = { [weak self] pos in
            guard let self, listenerGeneration == gen else { return }
            callback(pos)
        }
        mediaPositionChangeEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onCurrentItemChange(callback: @escaping ((any HybridMediaItemSpec)?, ItemSource) -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: ((any HybridMediaItemSpec)?, ItemSource) -> Void = { [weak self] item, source in
            guard let self, listenerGeneration == gen else { return }
            callback(item, source)
        }
        currentItemChangeEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onRemoteCommand(callback: @escaping (RemoteCommandEvent) -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: (RemoteCommandEvent) -> Void = { [weak self] event in
            guard let self, listenerGeneration == gen else { return }
            callback(event)
        }
        remoteCommandEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onError(callback: @escaping (String, String) -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: (String, String) -> Void = { [weak self] msg, code in
            guard let self, listenerGeneration == gen else { return }
            callback(msg, code)
        }
        errorEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onPlaybackEnded(callback: @escaping () -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: () -> Void = { [weak self] in
            guard let self, listenerGeneration == gen else { return }
            callback()
        }
        playbackEndedEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onQueueEnd(callback: @escaping () -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: () -> Void = { [weak self] in
            guard let self, listenerGeneration == gen else { return }
            callback()
        }
        queueEndEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onQueueChange(callback: @escaping () -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: () -> Void = { [weak self] in
            guard let self, listenerGeneration == gen else { return }
            callback()
        }
        queueChangeEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onPlaybackMetric(callback: @escaping (PlaybackMetricEvent) -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: (PlaybackMetricEvent) -> Void = { [weak self] event in
            guard let self, listenerGeneration == gen else { return }
            callback(event)
        }
        playbackMetricEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    func onTracksAvailable(callback: @escaping (AvailableTracks) -> Void) throws {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        let gen = listenerGeneration
        let id = nextCallbackId
        nextCallbackId &+= 1
        let wrapped: (AvailableTracks) -> Void = { [weak self] tracks in
            guard let self, listenerGeneration == gen else { return }
            callback(tracks)
        }
        tracksAvailableEntries.append(CallbackEntry(id: id, callback: wrapped))
    }

    // MARK: - Track Selection

    //
    // Selections are stored so they persist across item changes.
    // The decoder's onTracksDiscovered callback (fired after readyToPlay)
    // triggers reapplyTrackSelections() to apply stored values to the new item.

    private var _videoTrackSelection = VideoTrackSelection(type: .auto, value: nil)
    private var _subtitleTrackSelection = SubtitleTrackSelection(type: .auto, value: nil)
    private var _audioTrackSelection = AudioTrackSelection(type: .auto, value: nil)

    func selectVideoTrack(selection: VideoTrackSelection) throws {
        _videoTrackSelection = selection
        applyVideoTrackToCurrentItem()
    }

    func selectSubtitleTrack(selection: SubtitleTrackSelection) throws {
        _subtitleTrackSelection = selection
        applySubtitleTrackToCurrentItem()
    }

    func selectAudioTrack(selection: AudioTrackSelection) throws {
        _audioTrackSelection = selection
        applyAudioTrackToCurrentItem()
    }

    /// Called after each new item reaches readyToPlay (from onTracksDiscovered path).
    private func reapplyTrackSelections() {
        applyVideoTrackToCurrentItem()
        applySubtitleTrackToCurrentItem()
        applyAudioTrackToCurrentItem()
    }

    private func applyVideoTrackToCurrentItem() {
        guard let item = decoder?.avPlayer?.currentItem else { return }
        switch _videoTrackSelection.type {
        case .auto:
            item.preferredMaximumResolution = .zero
        case .disabled:
            item.preferredMaximumResolution = CGSize(width: 1, height: 1)
        case .resolution:
            let height = _videoTrackSelection.value.flatMap { Int($0) } ?? 0
            item.preferredMaximumResolution = CGSize(width: Int.max, height: height)
        case .index:
            break // Not supported on iOS HLS
        }
    }

    private func applySubtitleTrackToCurrentItem() {
        guard let item = decoder?.avPlayer?.currentItem,
              item.status == .readyToPlay,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .legible) else { return }
        switch _subtitleTrackSelection.type {
        case .auto:
            item.selectMediaOptionAutomatically(in: group)
        case .disabled:
            item.select(nil, in: group)
        case .language:
            guard let lang = _subtitleTrackSelection.value else { return }
            let options = AVMediaSelectionGroup.mediaSelectionOptions(from: group.options, with: Locale(identifier: lang))
            if let match = options.first { item.select(match, in: group) }
        case .index:
            guard let indexStr = _subtitleTrackSelection.value, let index = Int(indexStr),
                  index >= 0, index < group.options.count else { return }
            item.select(group.options[index], in: group)
        }
    }

    private func applyAudioTrackToCurrentItem() {
        guard let item = decoder?.avPlayer?.currentItem,
              item.status == .readyToPlay,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible) else { return }
        switch _audioTrackSelection.type {
        case .auto:
            item.selectMediaOptionAutomatically(in: group)
        case .language:
            guard let lang = _audioTrackSelection.value else { return }
            let options = AVMediaSelectionGroup.mediaSelectionOptions(from: group.options, with: Locale(identifier: lang))
            if let match = options.first { item.select(match, in: group) }
        case .index:
            guard let indexStr = _audioTrackSelection.value, let index = Int(indexStr),
                  index >= 0, index < group.options.count else { return }
            item.select(group.options[index], in: group)
        }
    }

    // MARK: - Public: Player and coordinator access (for VideoView and ads adapters)

    func installCommandGuard(
        owner: NSObject,
        block: @escaping (UInt32) -> Bool
    ) {
        commandGuardOwner = owner
        commandGuardBlock = block
    }

    func clearCommandGuard(owner: NSObject) {
        guard commandGuardOwner === owner else { return }
        commandGuardOwner = nil
        commandGuardBlock = nil
    }

    private func shouldSuppressCommand(_ commandType: UInt32) -> Bool {
        commandGuardBlock?(commandType) ?? false
    }

    func subscribeToDomainEvents(
        callback: @escaping (Int32, Int32) -> Void
    ) -> UInt32 {
        guard let bus = eventBus else { return 0 }

        let box = DomainEventCallbackBox(callback)
        let boxPtr = Unmanaged.passRetained(box).toOpaque()

        let subscriptionId = aviation_event_bus_subscribe_domain(bus, { event, userData in
            guard let event, let userData else { return }
            let type = event.pointee.type
            let queueIndex = event.pointee.queueIndex
            let box = Unmanaged<DomainEventCallbackBox>
                .fromOpaque(userData)
                .takeUnretainedValue()
            DispatchQueue.main.async {
                box.callback(type, queueIndex)
            }
        }, boxPtr)

        if subscriptionId == 0 {
            Unmanaged<DomainEventCallbackBox>.fromOpaque(boxPtr).release()
            NSLog("[Aviation] subscribeToDomainEvents failed: event bus listener table is full")
        }
        return subscriptionId
    }

    func unsubscribeFromDomainEvents(_ subscriptionId: UInt32) {
        guard let bus = eventBus else { return }
        let userData = aviation_event_bus_unsubscribe_domain(
            bus,
            subscriptionId
        )
        if let userData {
            Unmanaged<DomainEventCallbackBox>.fromOpaque(userData).release()
        }
    }

    func subscribeToStateChanges(
        callback: @escaping (Int32) -> Void
    ) -> (() -> Void)? {
        addStateChangeListener { callback($0.rawValue) }
    }

    /// Expose the event bus pointer for cross-module access (e.g., IMA pipeline integration).
    var eventBus: OpaquePointer? {
        guard let coord = coordinator else { return nil }
        return aviation_coordinator_get_event_bus(coord)
    }

    /// Expose the underlying AVPlayer so VideoView can attach its AVPlayerLayer
    /// and ads adapters (e.g., IMA) can create content playhead trackers.
    var underlyingPlayer: AVPlayer? { decoder?.avPlayer }

    /// Expose the coordinator pointer for ads adapters that need direct C API access.
    var coordinatorPtr: OpaquePointer? { coordinator }

    /// Notify the coordinator that an ad break requires content to pause.
    /// Use this from plugin packages that can't import the C headers directly.
    func contentPauseRequested() {
        guard let coord = coordinator else { return }
        aviation_coordinator_content_pause_requested(coord)
    }

    /// Notify the coordinator that an ad break ended and content should resume.
    func contentResumeRequested() {
        guard let coord = coordinator else { return }
        aviation_coordinator_content_resume_requested(coord)
        // Force refresh now playing metadata — the IMA SDK may have
        // overwritten it with ad metadata (e.g., "Advertisement").
        nowPlayingAdapter.forceRefreshMetadata()
    }

    /// Set the now playing info to show ad metadata (title + duration).
    /// Called by the IMA adapter when an ad starts playing.
    func setNowPlayingAdMode(title: String, durationSeconds: Double) {
        nowPlayingAdapter.setAdMode(title: title, durationSeconds: durationSeconds)
    }

    /// Clear ad mode and restore content metadata in now playing.
    /// Called by the IMA adapter when an ad break ends.
    func clearNowPlayingAdMode() {
        nowPlayingAdapter.clearAdMode()
    }

    /// Emit an ad lifecycle event through the C domain event bus.
    /// Called from the IMA attachment bridge.
    func emitAdDomainEvent(
        type: Int32, breakIndex: Int32, breakTimeMs: Double, totalAdsInBreak: Int32,
        adId: String?, title: String?, durationMs: Double, currentMs: Double,
        adIndexInBreak: Int32, adTotalAdsInBreak: Int32,
        isSkippable: Bool, skipOffsetMs: Double, errorMessage: String?
    ) {
        guard let coord = coordinator else { return }
        let bus = aviation_coordinator_get_event_bus(coord)

        var event = AviationDomainEvent()
        memset(&event, 0, MemoryLayout<AviationDomainEvent>.size)
        event.type = type
        event.adBreakInfo.breakIndex = breakIndex
        event.adBreakInfo.breakTimeMs = breakTimeMs
        event.adBreakInfo.totalAdsInBreak = totalAdsInBreak

        if let adId {
            adId.withCString { ptr in
                withUnsafeMutablePointer(to: &event.adInfo.adId) { dest in
                    _ = strncpy(
                        UnsafeMutableRawPointer(dest).assumingMemoryBound(to: CChar.self),
                        ptr, Int(AVIATION_MAX_AD_ID_LEN) - 1
                    )
                }
            }
        }
        if let title {
            title.withCString { ptr in
                withUnsafeMutablePointer(to: &event.adInfo.title) { dest in
                    _ = strncpy(
                        UnsafeMutableRawPointer(dest).assumingMemoryBound(to: CChar.self),
                        ptr, Int(AVIATION_MAX_TITLE_LEN) - 1
                    )
                }
            }
        }
        event.adInfo.durationMs = durationMs
        event.adInfo.currentMs = currentMs
        event.adInfo.adIndexInBreak = adIndexInBreak
        event.adInfo.totalAdsInBreak = adTotalAdsInBreak
        event.adInfo.isSkippable = isSkippable
        event.adInfo.skipOffsetMs = skipOffsetMs

        if let errorMessage {
            errorMessage.withCString { ptr in
                withUnsafeMutablePointer(to: &event.adErrorMessage) { dest in
                    _ = strncpy(
                        UnsafeMutableRawPointer(dest).assumingMemoryBound(to: CChar.self),
                        ptr, Int(AVIATION_MAX_ERROR_LEN) - 1
                    )
                }
            }
        }

        aviation_event_bus_emit_domain(bus, &event)
    }

    // MARK: - Core item conversion

    /// Build a C AviationMediaItem from a HybridMediaItemSpec.
    private func buildCoreItem(from item: any HybridMediaItemSpec) -> AviationMediaItem {
        var core = AviationMediaItem()

        // Copy strings into fixed-size char arrays
        copyString(item.uri, to: &core.id, maxLen: Int(AVIATION_MAX_ID_LEN))
        copyString(item.uri, to: &core.uri, maxLen: Int(AVIATION_MAX_URI_LEN))
        copyString(item.title ?? "", to: &core.title, maxLen: Int(AVIATION_MAX_TITLE_LEN))
        copyString(item.artist ?? "", to: &core.artist, maxLen: Int(AVIATION_MAX_ARTIST_LEN))
        copyString(item.album ?? "", to: &core.album, maxLen: Int(AVIATION_MAX_ALBUM_LEN))
        copyString(item.artworkUri ?? "", to: &core.artworkUri, maxLen: Int(AVIATION_MAX_ARTWORK_LEN))
        core.durationHintMs = 0

        // Map media type
        if let hybrid = item as? HybridMediaItem {
            if let mt = hybrid.mediaType {
                switch mt {
                case .audioondemand: core.mediaType = Int32(AVIATION_MEDIA_AUDIO_ON_DEMAND.rawValue)
                case .audiolive: core.mediaType = Int32(AVIATION_MEDIA_AUDIO_LIVE.rawValue)
                case .videoondemand: core.mediaType = Int32(AVIATION_MEDIA_VIDEO_ON_DEMAND.rawValue)
                case .videolive: core.mediaType = Int32(AVIATION_MEDIA_VIDEO_LIVE.rawValue)
                }
            } else {
                core.mediaType = Int32(AVIATION_MEDIA_AUDIO_ON_DEMAND.rawValue)
            }
            // Store native handle — the coordinator passes this through in DECODER_LOAD
            // commands so the adapter can access platform-specific properties (headers, DRM, etc.)
            core.nativeHandle = Unmanaged.passRetained(hybrid).toOpaque()
        } else {
            core.mediaType = Int32(AVIATION_MEDIA_AUDIO_ON_DEMAND.rawValue)
        }

        return core
    }

    // MARK: - PlaybackState conversion

    private func cStateToSwift(_ state: Int) -> PlaybackState {
        switch state {
        case Int(AVIATION_STATE_IDLE.rawValue): .idle
        case Int(AVIATION_STATE_LOADING.rawValue): .loading
        case Int(AVIATION_STATE_READY.rawValue): .ready
        case Int(AVIATION_STATE_PLAYING.rawValue): .playing
        case Int(AVIATION_STATE_PAUSED.rawValue): .paused
        case Int(AVIATION_STATE_BUFFERING.rawValue): .buffering
        case Int(AVIATION_STATE_STOPPED.rawValue): .stopped
        case Int(AVIATION_STATE_ERROR.rawValue): .error
        default: .idle
        }
    }

    // MARK: - Helpers

    /// Snapshot a callback-entry array under the lock so iteration can
    /// proceed without holding the lock across user JS callbacks (which
    /// could call back into native code that touches the same arrays).
    private func snapshotCurrentItemEntries() -> [CallbackEntry<((any HybridMediaItemSpec)?, ItemSource) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return currentItemChangeEntries
    }

    private func snapshotStateEntries() -> [CallbackEntry<(PlaybackState) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return stateChangeEntries
    }

    private func snapshotMediaPositionEntries() -> [CallbackEntry<(MediaPosition) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return mediaPositionChangeEntries
    }

    private func snapshotRemoteCommandEntries() -> [CallbackEntry<(RemoteCommandEvent) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return remoteCommandEntries
    }

    private func snapshotErrorEntries() -> [CallbackEntry<(String, String) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return errorEntries
    }

    private func snapshotPlaybackEndedEntries() -> [CallbackEntry<() -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return playbackEndedEntries
    }

    private func snapshotQueueEndEntries() -> [CallbackEntry<() -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return queueEndEntries
    }

    private func snapshotQueueChangeEntries() -> [CallbackEntry<() -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return queueChangeEntries
    }

    private func snapshotPlaybackMetricEntries() -> [CallbackEntry<(PlaybackMetricEvent) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return playbackMetricEntries
    }

    private func snapshotTracksAvailableEntries() -> [CallbackEntry<(AvailableTracks) -> Void>] {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        return tracksAvailableEntries
    }

    private func fireCurrentItemChangeCallbacks() {
        let item = _currentItem
        let source = _currentItemSource
        for entry in snapshotCurrentItemEntries() {
            entry.callback(item, source)
        }
    }

    private func rejectPendingPromises(reason: String) {
        let error = NSError(domain: "aviation", code: -10,
                            userInfo: [NSLocalizedDescriptionKey: reason])
        safeReject(loadPromise, error: error)
        loadPromise = nil
        safeReject(playPromise, error: error)
        playPromise = nil
        safeResolve(seekPromise)
        seekPromise = nil
    }

    /// Settle pending promises when a newer transport command replaces them.
    ///
    /// Supersession is the caller's own newer intent, not a failure — rejecting
    /// here turns every quick next/next into a surfaced error. Mirrors
    /// AVFoundation, where a superseded seek completes with finished=false
    /// instead of erroring.
    private func resolvePendingPromises() {
        safeResolve(loadPromise)
        loadPromise = nil
        safeResolve(playPromise)
        playPromise = nil
        safeResolve(seekPromise)
        seekPromise = nil
    }

    private func clearAllCallbacks() {
        stateChangeEntries.removeAll()
        mediaPositionChangeEntries.removeAll()
        currentItemChangeEntries.removeAll()
        remoteCommandEntries.removeAll()
        errorEntries.removeAll()
        playbackEndedEntries.removeAll()
        queueEndEntries.removeAll()
        queueChangeEntries.removeAll()
        playbackMetricEntries.removeAll()
        tracksAvailableEntries.removeAll()
        _availableSubtitleTracks = []
        _availableAudioTracks = []
    }

    // MARK: - TTFF event emission

    /// Emit TTFF metrics through the C event bus.
    private func emitTtffEvent(totalMs: Int64, decoderMs _: Int64) {
        guard let coord = coordinator else { return }
        let bus = aviation_coordinator_get_event_bus(coord)

        var event = AviationDomainEvent()
        event.type = Int32(AVIATION_EVT_TTFF.rawValue)
        event.ttffMs = totalMs

        ttffSource.withCString { srcPtr in
            withUnsafeMutablePointer(to: &event.ttffSource) { dest in
                _ = strncpy(
                    UnsafeMutableRawPointer(dest).assumingMemoryBound(to: CChar.self),
                    srcPtr,
                    31
                )
            }
        }

        ttffUri.withCString { uriPtr in
            withUnsafeMutablePointer(to: &event.ttffUri) { dest in
                _ = strncpy(
                    UnsafeMutableRawPointer(dest).assumingMemoryBound(to: CChar.self),
                    uriPtr,
                    Int(AVIATION_MAX_URI_LEN) - 1
                )
            }
        }

        aviation_event_bus_emit_domain(bus, &event)
    }

    // MARK: - C string helpers

    /// Copy a Swift String into a fixed-size C char array (tuple).
    /// Uses withUnsafeMutableBytes to write into the tuple's memory.
    private func copyString(_ str: String, to dest: inout some Any, maxLen: Int) {
        withUnsafeMutableBytes(of: &dest) { buffer in
            let cStr = str.utf8CString
            let copyLen = min(cStr.count, maxLen)
            for i in 0 ..< copyLen {
                buffer[i] = UInt8(bitPattern: cStr[i])
            }
            // Ensure null-termination
            if copyLen < maxLen {
                buffer[copyLen] = 0
            } else {
                buffer[maxLen - 1] = 0
            }
        }
    }

    /// Execute a closure with a C string pointer, truncated to maxLen.
    private func withCString(_ str: String, maxLen _: Int, body: (UnsafePointer<CChar>) -> Void) {
        str.withCString { ptr in
            body(ptr)
        }
    }

    // MARK: - Lifecycle

    deinit {
        if let coord = coordinator {
            // CRSH-03: Remove all listeners synchronously before async destroy
            // This eliminates the race window where decoder callbacks could fire
            // referencing a partially-deallocated engine.
            aviation_event_bus_remove_all_listeners(
                aviation_coordinator_get_event_bus(coord)
            )
            let decoderRef = self.decoder
            let nowPlayingRef = self.nowPlayingAdapter
            let drmRef = self.drmAdapter
            DispatchQueue.main.async {
                drmRef?.teardown()
                aviation_coordinator_destroy(coord)
                decoderRef?.handleDestroy()
                nowPlayingRef.teardown()
            }
            coordinator = nil
        }
    }
}

// MARK: - String from C char array tuple

extension String {
    /// Initialize a String from a C fixed-size char array (imported as a tuple).
    /// Reads bytes until null terminator or end of tuple.
    init<T>(cCharArray: T) {
        self = withUnsafePointer(to: cCharArray) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: MemoryLayout<T>.size) { cPtr in
                String(cString: cPtr)
            }
        }
    }
}

// MARK: - RemoteCommand string conversion

private extension RemoteCommand {
    /// Get a raw string value for Set storage (Nitro enums aren't natively Hashable in Swift).
    var rawStringValue: String {
        switch self {
        case .play: "play"
        case .pause: "pause"
        case .stop: "stop"
        case .nexttrack: "nextTrack"
        case .previoustrack: "previousTrack"
        case .skipforward: "skipForward"
        case .skipbackward: "skipBackward"
        case .seekto: "seekTo"
        case .toggleplaypause: "togglePlayPause"
        }
    }
}
