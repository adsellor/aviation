import AVFoundation
import Foundation

// MARK: - DecoderState (mirrors C++ aviation::DecoderState)

/// Domain-agnostic decoder state reported back to the C++ coordinator.
/// Maps 1:1 to the C++ DecoderState enum in PlaybackState.hpp.
enum DecoderState: Int {
    case idle = 0
    case loading = 1
    case ready = 2
    case buffering = 3
    case ended = 4
    case error = 5
}

// MARK: - DecoderEventCallback

/// The adapter reports platform events through this callback.
/// The HybridPlaybackEngine bridge translates these into C++ DecoderEvents
/// and feeds them to the PlaybackCoordinator.
///
/// This keeps the adapter a pure Swift class with no C++ dependencies.
struct DecoderEventCallbacks {
    /// Called when the decoder state changes (item ready, buffering, ended, error).
    var onStateChanged: ((_ state: DecoderState) -> Void)?

    /// Called on periodic time updates (~250ms during playback).
    var onTimeUpdate: ((_ currentMs: Double, _ durationMs: Double,
                        _ seekableStartMs: Double, _ seekableEndMs: Double,
                        _ isLive: Bool) -> Void)?

    /// Called when the decoder encounters an error.
    var onError: ((_ message: String, _ code: String) -> Void)?

    /// Called when the observed bitrate changes (from AVPlayerItem access log).
    var onBitrateChange: ((_ bitrateBps: Int64) -> Void)?
}

// MARK: - AVPlayerDecoderAdapter

/**
 * AVPlayerDecoderAdapter — Wraps AVPlayer as a hexagonal decoder port.
 *
 * This adapter is the ONLY class that touches AVFoundation for playback.
 * It has zero knowledge of the domain state machine, queue, or Nitro bridge.
 *
 * Architecture:
 *   C++ PlaybackCoordinator emits CommandEvents
 *     -> HybridPlaybackEngine bridge receives them on main thread
 *     -> Calls methods on this adapter (handleLoad, handlePlay, etc.)
 *   This adapter observes AVPlayer via KVO
 *     -> Translates platform callbacks into DecoderEvents
 *     -> Reports back via DecoderEventCallbacks
 *     -> Bridge forwards to C++ coordinator.onDecoderEvent()
 *
 * Threading:
 * @MainActor guarantees all mutations and reads happen on the main thread.
 * The compiler enforces this statically — no runtime dispatch needed.
 * KVO callbacks deliver on arbitrary threads and dispatch to main before
 * calling back into the adapter.
 */
/// All methods must be called on the main thread.
/// This is enforced by the caller (HybridPlaybackEngine.handleCommandEvent)
/// via dispatchPrecondition. We can't use @MainActor because the engine
/// itself is non-isolated (Nitro calls it from the JS thread).
class AVPlayerDecoderAdapter: NSObject {
    // MARK: - Callbacks

    /// Set these before issuing any commands. The bridge sets them at init.
    var callbacks = DecoderEventCallbacks()

    // MARK: - AVPlayer

    /// Created eagerly so that external references (e.g., AviationEngineRegistry,
    /// VideoView AVPlayerLayer) can hold a non-nil reference from engine creation.
    /// Items are loaded later via replaceCurrentItem(with:).
    private(set) var avPlayer: AVPlayer? = AVPlayer()
    private var avPlayerItem: AVPlayerItem?

    // MARK: - KVO observation tokens

    private var timeControlStatusObservation: NSKeyValueObservation?
    private var itemStatusObservation: NSKeyValueObservation?
    private var bufferEmptyObservation: NSKeyValueObservation?
    private var bufferKeepUpObservation: NSKeyValueObservation?
    private var bufferFullObservation: NSKeyValueObservation?

    // MARK: - Time observer

    private var timeObserver: Any?

    // MARK: - Notification observers

    private var notificationObservers: [NSObjectProtocol] = []

    // MARK: - Internal state

    /// Whether we've received readyToPlay for the current item.
    /// Used to avoid sending duplicate READY states.
    private var itemIsReady = false

    /// Stored rate for when play is issued.
    private var currentRate: Double = 1.0

    /// Whether loop is enabled (adapter handles loop replay).
    private var loopEnabled = false

    /// Last reported bitrate to avoid duplicate events.
    private var lastReportedBitrate: Int64 = 0

    /// Maximum forward buffer duration in seconds. 0 = system default.
    /// Set by bridge via setBufferConfig(). Applied to each new AVPlayerItem in handleLoad().
    var maxBufferDuration: TimeInterval = 0

    // MARK: - Initialization

    override init() {}

    // MARK: - Command handlers

    //
    // Called by HybridPlaybackEngine on the main thread when it receives
    // CommandEvents from the C++ coordinator. @MainActor guarantees this
    // at compile time — no runtime dispatch wrappers needed.

    /// DECODER_LOAD — Load a pre-built AVURLAsset.
    ///
    /// Receives an AVURLAsset (prepared by the pipeline terminal closure),
    /// sets up KVO observations, and assigns to AVPlayer. Does NOT start
    /// playback — that happens when handlePlay() is called (after auto-play
    /// triggers DECODER_PLAY).
    ///
    /// The decoder has zero knowledge of caching or DRM — it simply plays
    /// whatever asset it receives (PURE-01).
    func handleLoad(asset: AVURLAsset,
                    startPositionMs: Double? = nil, endPositionMs: Double? = nil,
                    contentKeySession: AVContentKeySession? = nil)
    {
        // Pause current playback immediately
        avPlayer?.pause()

        // Reset ready flag
        itemIsReady = false

        // Tear down previous observations
        teardownItemObservations()
        removeTimeObserver()

        // Fully release the previous item before loading the new one.
        // This ensures any pending AVAssetResourceLoaderDelegate callbacks
        // from a cache-aware asset are cancelled cleanly, preventing crashes
        // when switching between different media types (e.g., audio ↔ video).
        if avPlayerItem != nil {
            avPlayer?.replaceCurrentItem(with: nil)
            avPlayerItem = nil
        }

        // Attach DRM session if provided by pipeline interceptor
        // Must happen BEFORE AVPlayerItem creation for FairPlay
        if let keySession = contentKeySession {
            keySession.addContentKeyRecipient(asset)
        }

        // Build player item
        let playerItem = AVPlayerItem(asset: asset)

        // Apply buffer config
        if maxBufferDuration > 0 {
            playerItem.preferredForwardBufferDuration = maxBufferDuration
        }

        // Apply clipping
        if let startMs = startPositionMs {
            let startTime = CMTime(seconds: startMs / 1000.0, preferredTimescale: 600)
            playerItem.seek(to: startTime, completionHandler: nil)
        }
        if let endMs = endPositionMs {
            let endTime = CMTime(seconds: endMs / 1000.0, preferredTimescale: 600)
            playerItem.forwardPlaybackEndTime = endTime
        }

        // Store before giving to player (status can transition synchronously)
        avPlayerItem = playerItem
        observeItemStatus(playerItem)
        observeItemBufferState(playerItem)
        setupNotificationObservers(playerItem)

        avPlayer?.replaceCurrentItem(with: playerItem)

        // Set up time-control-status KVO on first load
        if timeControlStatusObservation == nil {
            avPlayer?.automaticallyWaitsToMinimizeStalling = true
            observePlayerTimeControlStatus()
        }

        setupTimeObserver()
    }

    /// DECODER_PLAY — Start or resume playback.
    func handlePlay() {
        guard let player = avPlayer else { return }
        player.rate = Float(currentRate)
    }

    /// DECODER_PAUSE — Pause playback.
    func handlePause() {
        avPlayer?.pause()
    }

    /// DECODER_SEEK — Seek to a position.
    func handleSeek(positionMs: Double) {
        guard let player = avPlayer else { return }
        let time = CMTime(seconds: positionMs / 1000.0, preferredTimescale: 600)
        player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            guard let self else { return }
            // Report the landed position once — no polling needed
            let landed = CMTimeGetSeconds(player.currentTime()) * 1000.0
            guard landed.isFinite else { return }
            callbacks.onTimeUpdate?(landed, durationMs,
                                    seekableStartMs, seekableEndMs,
                                    isLiveStream)
        }
    }

    /// DECODER_STOP — Stop playback and release the current item.
    func handleStop() {
        avPlayer?.pause()
        avPlayer?.replaceCurrentItem(with: nil)
        teardownItemObservations()
        removeTimeObserver()
        avPlayerItem = nil
        itemIsReady = false
        lastReportedBitrate = 0
    }

    /// DECODER_DESTROY — Tear down all resources.
    func handleDestroy() {
        avPlayer?.pause()
        teardownAllObservations()
        removeTimeObserver()
        avPlayer?.replaceCurrentItem(with: nil)
        avPlayer = nil
        avPlayerItem = nil
        itemIsReady = false
        lastReportedBitrate = 0
    }

    /// DECODER_SET_RATE — Update the playback rate.
    func handleSetRate(_ rate: Double) {
        currentRate = rate
        guard let player = avPlayer else { return }
        if player.timeControlStatus == .playing {
            player.rate = Float(rate)
        }
    }

    /// DECODER_SET_VOLUME — Update volume.
    func handleSetVolume(_ volume: Double) {
        avPlayer?.volume = Float(volume)
    }

    /// DECODER_SET_MUTED — Update muted state.
    func handleSetMuted(_ muted: Bool) {
        avPlayer?.isMuted = muted
    }

    /// Set loop mode (not a CommandEvent — set directly by the bridge).
    func setLoop(_ enabled: Bool) {
        loopEnabled = enabled
    }

    // MARK: - Sync property reads (for bridge getters)

    /// Current playback position in milliseconds.
    var currentTimeMs: Double {
        guard let player = avPlayer else { return 0 }
        let seconds = CMTimeGetSeconds(player.currentTime())
        return seconds.isFinite ? seconds * 1000.0 : 0
    }

    /// Duration of current item in milliseconds. Infinity for live.
    var durationMs: Double {
        guard let item = avPlayerItem else { return 0 }
        let seconds = CMTimeGetSeconds(item.duration)
        if !seconds.isFinite { return Double.infinity }
        return seconds * 1000.0
    }

    /// Seekable range start in milliseconds.
    var seekableStartMs: Double {
        guard let item = avPlayerItem,
              let range = item.seekableTimeRanges.first?.timeRangeValue else { return 0 }
        let seconds = CMTimeGetSeconds(range.start)
        return seconds.isFinite ? seconds * 1000.0 : 0
    }

    /// Seekable range end in milliseconds.
    var seekableEndMs: Double {
        guard let item = avPlayerItem,
              let range = item.seekableTimeRanges.last?.timeRangeValue else { return durationMs }
        let seconds = CMTimeGetSeconds(range.start) + CMTimeGetSeconds(range.duration)
        return seconds.isFinite ? seconds * 1000.0 : durationMs
    }

    /// Whether the current item is a live stream.
    /// Only returns true after the item reports readyToPlay with an indefinite
    /// duration. Before that, duration is unknown (also not finite) but doesn't
    /// mean the stream is live.
    var isLiveStream: Bool {
        guard let item = avPlayerItem, itemIsReady else { return false }
        let dur = CMTimeGetSeconds(item.duration)
        return !dur.isFinite
    }

    /// How far ahead the buffer extends, in milliseconds.
    var bufferedPositionMs: Double {
        guard let item = avPlayerItem else { return 0 }
        let buffered = item.loadedTimeRanges
            .compactMap(\.timeRangeValue)
            .map { CMTimeGetSeconds($0.start) + CMTimeGetSeconds($0.duration) }
            .max() ?? 0
        return buffered.isFinite ? buffered * 1000.0 : 0
    }

    // MARK: - KVO observations

    //
    // KVO callbacks fire on arbitrary threads. Each one captures the value
    // and dispatches to main, where it's safe to call @MainActor methods.

    private func observePlayerTimeControlStatus() {
        guard let player = avPlayer else { return }
        timeControlStatusObservation = player.observe(
            \.timeControlStatus,
            options: [.new, .old]
        ) { [weak self] player, _ in
            let newStatus = player.timeControlStatus
            DispatchQueue.main.async { [weak self] in
                self?.handleTimeControlStatusChange(newStatus)
            }
        }
    }

    /// Translate AVPlayer.timeControlStatus into DecoderState events.
    private func handleTimeControlStatusChange(_ newStatus: AVPlayer.TimeControlStatus) {
        switch newStatus {
        case .playing:
            // The decoder is actively playing — report READY (decoder is providing frames).
            // The C++ state machine handles the PLAYING state transition.
            callbacks.onStateChanged?(.ready)

        case .paused:
            // AVPlayer paused. The C++ state machine already knows about pauses
            // because it issued the DECODER_PAUSE command. We don't report a
            // state change here — the pause is command-driven, not event-driven.
            break

        case .waitingToPlayAtSpecifiedRate:
            // The decoder is buffering — report BUFFERING.
            callbacks.onStateChanged?(.buffering)

        @unknown default:
            break
        }
    }

    private func observeItemStatus(_ item: AVPlayerItem) {
        itemStatusObservation?.invalidate()
        itemStatusObservation = item.observe(
            \.status,
            options: [.new, .initial]
        ) { [weak self] item, _ in
            let status = item.status
            let itemError = item.error
            DispatchQueue.main.async { [weak self] in
                self?.handleItemStatusChange(status, error: itemError)
            }
        }
    }

    /// Translate AVPlayerItem.status into DecoderState events.
    private func handleItemStatusChange(_ status: AVPlayerItem.Status, error: Error?) {
        switch status {
        case .readyToPlay:
            guard !itemIsReady else { return } // Deduplicate
            itemIsReady = true
            callbacks.onStateChanged?(.ready)

        case .failed:
            let errorMsg = error?.localizedDescription ?? "AVPlayerItem failed"
            callbacks.onError?(errorMsg, "ITEM_FAILED")
            callbacks.onStateChanged?(.error)

        case .unknown:
            break

        @unknown default:
            break
        }
    }

    private func observeItemBufferState(_ item: AVPlayerItem) {
        bufferEmptyObservation?.invalidate()
        bufferKeepUpObservation?.invalidate()
        bufferFullObservation?.invalidate()

        bufferEmptyObservation = item.observe(
            \.isPlaybackBufferEmpty, options: [.new]
        ) { _, _ in
            // Buffer empty — timeControlStatus handles the BUFFERING state.
        }

        bufferKeepUpObservation = item.observe(
            \.isPlaybackLikelyToKeepUp, options: [.new]
        ) { _, _ in
            // Buffer sufficient — timeControlStatus handles the transition back.
        }

        bufferFullObservation = item.observe(
            \.isPlaybackBufferFull, options: [.new]
        ) { _, _ in
            // Buffer full — no action needed.
        }
    }

    // MARK: - Time observer

    private func setupTimeObserver() {
        guard let player = avPlayer else { return }
        removeTimeObserver()

        let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: interval, queue: .main
        ) { [weak self] time in
            guard let self else { return }
            let posMs = CMTimeGetSeconds(time) * 1000.0
            guard posMs.isFinite else { return }

            let durMs = durationMs
            let seekStart = seekableStartMs
            let seekEnd = seekableEndMs
            let isLive = isLiveStream

            callbacks.onTimeUpdate?(posMs, durMs, seekStart, seekEnd, isLive)

            // Check for bitrate changes from the access log
            if let accessLog = avPlayerItem?.accessLog(),
               let lastEvent = accessLog.events.last
            {
                let bitrate = Int64(lastEvent.observedBitrate)
                if bitrate > 0, bitrate != lastReportedBitrate {
                    lastReportedBitrate = bitrate
                    callbacks.onBitrateChange?(bitrate)
                }
            }
        }
    }

    private func removeTimeObserver() {
        if let observer = timeObserver {
            avPlayer?.removeTimeObserver(observer)
            timeObserver = nil
        }
    }

    // MARK: - NotificationCenter observers

    private func setupNotificationObservers(_ item: AVPlayerItem) {
        removeNotificationObservers()

        notificationObservers.append(
            NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
            ) { [weak self] _ in
                guard let self else { return }
                if loopEnabled {
                    // Loop: seek back to start and keep playing
                    avPlayer?.seek(to: .zero)
                    avPlayer?.rate = Float(currentRate)
                } else {
                    callbacks.onStateChanged?(.ended)
                }
            }
        )

        notificationObservers.append(
            NotificationCenter.default.addObserver(
                forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main
            ) { [weak self] notification in
                guard let self else { return }
                let error = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
                callbacks.onError?(
                    error?.localizedDescription ?? "Playback failed",
                    "PLAYBACK_FAILED"
                )
                callbacks.onStateChanged?(.error)
            }
        )
    }

    private func removeNotificationObservers() {
        for observer in notificationObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        notificationObservers.removeAll()
    }

    // MARK: - Observation teardown

    private func teardownItemObservations() {
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
        bufferEmptyObservation?.invalidate()
        bufferEmptyObservation = nil
        bufferKeepUpObservation?.invalidate()
        bufferKeepUpObservation = nil
        bufferFullObservation?.invalidate()
        bufferFullObservation = nil
        removeNotificationObservers()
    }

    private func teardownAllObservations() {
        timeControlStatusObservation?.invalidate()
        timeControlStatusObservation = nil
        teardownItemObservations()
    }

    // MARK: - Lifecycle

    deinit {
        // KVO observations are invalidated automatically when the
        // NSKeyValueObservation tokens are deallocated. We only need
        // to clean up the time observer and notification observers
        // which require explicit removal.
        let player = avPlayer
        let timeObs = timeObserver
        let notifObservers = notificationObservers

        DispatchQueue.main.async {
            if let obs = timeObs {
                player?.removeTimeObserver(obs)
            }
            for observer in notifObservers {
                NotificationCenter.default.removeObserver(observer)
            }
            player?.replaceCurrentItem(with: nil)
        }
    }
}
