import AVFoundation
import GoogleInteractiveMediaAds

/**
 * IMAAdAdapter — Core iOS Google IMA integration.
 *
 * This adapter manages the full IMA lifecycle:
 *   1. IMAAdsLoader — requests ad metadata from VAST/VMAP tag URLs
 *   2. IMAAdsManager — manages ad playback sequence (pre/mid/post-roll)
 *   3. IMAAVPlayerContentPlayhead — tracks content position for cue points
 *   4. IMAAdDisplayContainer — UIView container for ad UI overlays
 *
 * Architecture (sidecar pattern):
 *   The adapter sits alongside the PlaybackCoordinator. When IMA signals
 *   CONTENT_PAUSE_REQUESTED, the adapter calls coordinator.contentPauseRequested()
 *   to pause content playback. IMA manages ad playback independently using
 *   its own internal player or the content player. When IMA signals
 *   CONTENT_RESUME_REQUESTED, the adapter calls coordinator.contentResumeRequested()
 *   to resume content.
 *
 * Threading:
 *   IMA SDK callbacks arrive on the main thread. All UIKit and AVPlayer
 *   access also happens on the main thread. The adapter dispatches event
 *   callbacks on the main thread.
 */
class IMAAdAdapter: NSObject {
    // MARK: - Dependencies

    /// The content AVPlayer, provided by HybridPlaybackEngine.underlyingPlayer
    private weak var contentPlayer: AVPlayer?

    /// Callbacks to pause/resume content via the PlaybackCoordinator.
    /// Using closures avoids importing the ObjC++ PlaybackCoordinatorBridge
    /// type cross-module, which isn't possible due to C++ header imports.
    private var onContentPauseRequested: (() -> Void)?
    private var onContentResumeRequested: (() -> Void)?

    /// The ad container view (provided by HybridIMAdsVideoView)
    private weak var adContainer: UIView?

    /// The view controller for ad click-through presentation
    private weak var viewController: UIViewController?

    // MARK: - IMA SDK objects

    private var adsLoader: IMAAdsLoader?
    private var adsManager: IMAAdsManager?
    private var contentPlayhead: IMAAVPlayerContentPlayhead?
    private var adDisplayContainer: IMAAdDisplayContainer?

    // MARK: - Configuration

    private var adTagUrl: String?
    private var language: String?
    private var maxRedirects: Int?
    private var enablePreroll: Bool = true
    private var enablePostroll: Bool = true

    // MARK: - Cue points

    private struct CuePointEntry {
        let timeMs: Double
        let adTagUrl: String
    }

    private var cuePoints: [CuePointEntry] = []
    private var firedCuePointTimes: Set<Double> = []
    private var cuePointObserverToken: Any?

    // MARK: - State

    private(set) var isPlayingAd: Bool = false
    private(set) var currentAdBreakInfo: AdBreakInfoSnapshot?
    private(set) var currentAdInfo: AdInfoSnapshot?

    struct AdBreakInfoSnapshot {
        var breakIndex: Int = 0
        var breakTimeMs: Double = 0.0
        var totalAdsInBreak: Int = 0
    }

    struct AdInfoSnapshot {
        var adId: String = ""
        var title: String = ""
        var durationMs: Double = 0.0
        var currentMs: Double = 0.0
        var adIndexInBreak: Int = 0
        var totalAdsInBreak: Int = 0
        var isSkippable: Bool = false
        var skipOffsetMs: Double = 0.0
    }

    private var adBreakCount: Int = 0

    /// Whether an ad session is currently active — either a request is in-flight
    /// (adsLoader.requestAds() called) or an adsManager is alive managing a
    /// VMAP schedule. Set true in requestAds(), cleared in resetAdSession().
    /// The event-driven ad request path (onCurrentItemChanged) checks this
    /// to avoid creating a competing VMAP session when an explicit requestAd()
    /// has already been made for the current content item.
    private var hasActiveAdSession: Bool = false

    // MARK: - Domain Event Subscription

    /// Subscription ID for domain event bus (set via registry blocks)
    private var domainSubscriptionId: UInt32 = 0

    // MARK: - Progress timer

    private var progressTimer: Timer?

    // MARK: - Callbacks

    var onAdBreakStarted: ((AdBreakInfoSnapshot) -> Void)?
    var onAdBreakEnded: ((AdBreakInfoSnapshot) -> Void)?
    var onAdStarted: ((AdInfoSnapshot) -> Void)?
    var onAdCompleted: ((AdInfoSnapshot) -> Void)?
    var onAdProgress: ((AdInfoSnapshot) -> Void)?
    var onAdSkipped: ((AdInfoSnapshot) -> Void)?
    var onAdTapped: ((AdInfoSnapshot) -> Void)?
    var onAdError: ((String) -> Void)?
    var onAllAdsCompleted: (() -> Void)?

    // MARK: - Initialization

    override init() {
        super.init()
    }

    deinit {
        // IMAAdsLoader internally owns a WKWebView. When deallocated off the
        // main thread (e.g., Hermes GC), WKWebView's dealloc calls
        // removeFromSuperview which crashes. Move IMA objects to main for release.
        let loader = adsLoader
        let manager = adsManager
        let displayContainer = adDisplayContainer
        let playhead = contentPlayhead
        let timer = progressTimer
        if !Thread.isMainThread {
            DispatchQueue.main.async {
                timer?.invalidate()
                manager?.destroy()
                // Hold references until main thread processes this block,
                // ensuring dealloc happens on main.
                _ = loader
                _ = displayContainer
                _ = playhead
            }
        } else {
            timer?.invalidate()
            manager?.destroy()
        }
    }

    // MARK: - Configuration

    /// Configure the adapter with the content player and coordinator callbacks.
    /// Must be called before requesting ads.
    func configure(
        contentPlayer: AVPlayer,
        contentPauseRequested: @escaping () -> Void,
        contentResumeRequested: @escaping () -> Void,
        adContainer: UIView,
        viewController: UIViewController?
    ) {
        self.contentPlayer = contentPlayer
        onContentPauseRequested = contentPauseRequested
        onContentResumeRequested = contentResumeRequested
        self.adContainer = adContainer
        self.viewController = viewController

        // Create content playhead for IMA
        contentPlayhead = IMAAVPlayerContentPlayhead(avPlayer: contentPlayer)

        // Create IMA settings
        let settings = IMASettings()
        if let lang = language {
            settings.language = lang
        }
        if let maxRedir = maxRedirects {
            settings.maxRedirects = UInt(maxRedir)
        }

        // Create ads loader
        adsLoader = IMAAdsLoader(settings: settings)
        adsLoader?.delegate = self

        // Create ad display container
        adDisplayContainer = IMAAdDisplayContainer(
            adContainer: adContainer,
            viewController: viewController
        )

        // Subscribe to domain events for event-driven ad requests (IMA-02)
        subscribeToDomainEvents()
    }

    /// Set the VAST/VMAP ad tag URL.
    func setAdTagUrl(_ url: String) {
        adTagUrl = url
    }

    /// Set ads configuration options.
    func setConfig(
        adTagUrl: String?,
        enablePreroll: Bool,
        enablePostroll: Bool,
        language: String?,
        maxRedirects: Int?
    ) {
        self.adTagUrl = adTagUrl
        self.enablePreroll = enablePreroll
        self.enablePostroll = enablePostroll
        self.language = language
        self.maxRedirects = maxRedirects
    }

    // MARK: - Cue Points

    func addCuePoint(timeMs: Double, adTagUrl: String) {
        cuePoints.append(CuePointEntry(timeMs: timeMs, adTagUrl: adTagUrl))
        setupCuePointObserver()
    }

    func removeCuePoint(timeMs: Double) {
        cuePoints.removeAll { $0.timeMs == timeMs }
        firedCuePointTimes.remove(timeMs)
        if cuePoints.isEmpty {
            removeCuePointObserver()
        }
    }

    func clearCuePoints() {
        cuePoints.removeAll()
        firedCuePointTimes.removeAll()
        removeCuePointObserver()
    }

    // MARK: - Ad Request

    /// Request ads using the configured ad tag URL.
    /// Call this after loadAndPlay() — IMA needs the content player to be ready.
    func requestAds() {
        guard let adTagUrl, !adTagUrl.isEmpty else {
            NSLog("[Aviation.IMA] No ad tag URL configured")
            return
        }
        requestAds(withTagUrl: adTagUrl)
    }

    /// Request ads using a specific ad tag URL.
    /// Destroys any existing ad session first, then sends a fresh request.
    /// All IMA SDK calls are dispatched to the main thread.
    func requestAds(withTagUrl tagUrl: String) {
        let performRequest = { [weak self] in
            guard let self else { return }
            guard let adsLoader,
                  let adDisplayContainer
            else {
                NSLog("[Aviation.IMA] Adapter not configured — call configure() first")
                return
            }

            // Tear down previous ad session so IMA starts clean
            resetAdSession()

            #if DEBUG
                NSLog("[Aviation.IMA] Requesting ads: %@", tagUrl)
            #endif
            hasActiveAdSession = true

            let request = IMAAdsRequest(
                adTagUrl: tagUrl,
                adDisplayContainer: adDisplayContainer,
                contentPlayhead: contentPlayhead,
                userContext: nil
            )

            adsLoader.requestAds(with: request)
        }

        if Thread.isMainThread {
            performRequest()
        } else {
            DispatchQueue.main.async(execute: performRequest)
        }
    }

    /// Tear down the current ad session without releasing the loader/display container.
    /// Called before each new ad request so IMA can start a fresh ad cycle.
    /// Must be called on the main thread.
    private func resetAdSession() {
        stopProgressTimer()

        adsManager?.destroy()
        adsManager = nil

        isPlayingAd = false
        currentAdBreakInfo = nil
        currentAdInfo = nil
        adBreakCount = 0
        firedCuePointTimes.removeAll()
        hasActiveAdSession = false
    }

    // MARK: - Manual Control

    /// Skip the currently playing ad if skippable.
    func skipAd() {
        let perform = { [weak self] in
            guard let self, let adsManager else { return }
            adsManager.skip()
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    /// Pause the currently playing ad.
    func pauseAd() {
        let perform = { [weak self] in
            guard let self, let adsManager else { return }
            adsManager.pause()
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    /// Resume a paused ad.
    func resumeAd() {
        let perform = { [weak self] in
            guard let self, let adsManager else { return }
            adsManager.resume()
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    // MARK: - Lifecycle

    /// Release all IMA resources. Dispatched to main thread since IMA SDK
    /// manages UIKit views and AVPlayer interstitial coordinators.
    func release() {
        let perform = { [weak self] in
            guard let self else { return }
            stopProgressTimer()
            removeCuePointObserver()
            unsubscribeFromDomainEvents()

            adsManager?.destroy()
            adsManager = nil

            adsLoader?.delegate = nil
            adsLoader = nil

            contentPlayhead = nil
            adDisplayContainer = nil

            isPlayingAd = false
            currentAdBreakInfo = nil
            currentAdInfo = nil
            adBreakCount = 0
            cuePoints.removeAll()
            firedCuePointTimes.removeAll()
            hasActiveAdSession = false
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    // MARK: - Private: Cue Point Observer

    private func setupCuePointObserver() {
        guard cuePointObserverToken == nil, let player = contentPlayer else { return }

        // Observe content position every 500ms
        let interval = CMTime(value: 500, timescale: 1000)
        cuePointObserverToken = player.addPeriodicTimeObserver(
            forInterval: interval,
            queue: .main
        ) { [weak self] time in
            self?.checkCuePoints(at: time)
        }
    }

    private func removeCuePointObserver() {
        if let token = cuePointObserverToken, let player = contentPlayer {
            player.removeTimeObserver(token)
        }
        cuePointObserverToken = nil
    }

    private func checkCuePoints(at time: CMTime) {
        guard !isPlayingAd else { return }
        let currentMs = CMTimeGetSeconds(time) * 1000.0

        for cuePoint in cuePoints {
            // Skip pre-roll (0) and post-roll (-1) — those are handled separately
            guard cuePoint.timeMs > 0 else { continue }
            guard !firedCuePointTimes.contains(cuePoint.timeMs) else { continue }

            // Fire if content position has reached or passed the cue point.
            // This handles both normal playback and seeks past the cue point.
            if currentMs >= cuePoint.timeMs {
                firedCuePointTimes.insert(cuePoint.timeMs)
                #if DEBUG
                    NSLog("[Aviation.IMA] Cue point triggered at %.0fms (position: %.0fms)", cuePoint.timeMs, currentMs)
                #endif
                requestAds(withTagUrl: cuePoint.adTagUrl)
                break // Only fire one cue point at a time
            }
        }
    }

    // MARK: - Private: Progress Timer

    private func startProgressTimer() {
        stopProgressTimer()
        progressTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            self?.updateAdProgress()
        }
    }

    private func stopProgressTimer() {
        progressTimer?.invalidate()
        progressTimer = nil
    }

    private func updateAdProgress() {
        guard let adsManager, isPlayingAd else { return }
        guard var info = currentAdInfo else { return }

        let remaining = adsManager.adPlaybackInfo.currentMediaTime
        info.currentMs = (info.durationMs - remaining * 1000.0)
        currentAdInfo = info

        onAdProgress?(info)

        // Dual-emit: AD_PROGRESS through C domain event bus
        emitAdDomainEvent(type: 16, breakInfo: currentAdBreakInfo, adInfo: info)
    }

    // MARK: - Domain Event Subscription

    /// Subscribe to EVT_CURRENT_ITEM_CHANGED for event-driven ad requests.
    /// Uses AviationEngineRegistry blocks since this package cannot call C functions directly.
    ///
    /// Called early from the factory (before VideoView attaches) so the adapter
    /// can receive EVT_CURRENT_ITEM_CHANGED even on the first loadAndPlay().
    /// Safe to call multiple times — subsequent calls are no-ops.
    func subscribeToDomainEvents() {
        // Already subscribed — skip
        guard domainSubscriptionId == 0 else { return }

        guard let subscribeBlock = AviationEngineRegistry.domainEventSubscribeBlock else {
            NSLog("[Aviation.IMA] No domain event subscribe block available")
            return
        }

        domainSubscriptionId = subscribeBlock { [weak self] type, _ in
            guard let self else { return }
            switch type {
            case 4: // EVT_CURRENT_ITEM_CHANGED
                onCurrentItemChanged()
            case 5: // EVT_PLAYBACK_ENDED
                onContentEnded()
            default:
                break
            }
        }
        #if DEBUG
            NSLog("[Aviation.IMA] Subscribed to domain events (id=%d)", domainSubscriptionId)
        #endif
    }

    /// Unsubscribe from domain events.
    func unsubscribeFromDomainEvents() {
        guard domainSubscriptionId > 0 else { return }
        AviationEngineRegistry.domainEventUnsubscribeBlock?(domainSubscriptionId)
        domainSubscriptionId = 0
    }

    /// Handle current item change: request ads if ad tag URL is configured.
    private func onCurrentItemChanged() {
        dispatchPrecondition(condition: .onQueue(.main))

        // Reset fired cue points for the new item
        firedCuePointTimes.removeAll()

        guard let tagUrl = adTagUrl, !tagUrl.isEmpty else {
            #if DEBUG
                NSLog("[Aviation.IMA] No ad tag URL configured — skipping ad request on item change")
            #endif
            return
        }

        // If an explicit requestAd() or a previous event-driven request
        // already created an ad session for this content item, skip.
        // This prevents the event-driven path from destroying a VMAP
        // session that's already in-flight or actively tracking ad breaks.
        //
        // hasActiveAdSession is set in requestAds() and cleared in
        // resetAdSession(). Since this callback is dispatched via
        // DispatchQueue.main.async, an explicit requestAd() that ran
        // on an earlier main-thread iteration will have already set
        // the flag.
        if hasActiveAdSession {
            #if DEBUG
                NSLog("[Aviation.IMA] Skipping event-driven ad request — session already active")
            #endif
            return
        }

        #if DEBUG
            NSLog("[Aviation.IMA] Item changed with ad tag configured — requesting ads")
        #endif
        requestAds()
    }

    /// Handle content playback ended: signal IMA for post-roll ads.
    private func onContentEnded() {
        guard let adsLoader else { return }
        #if DEBUG
            NSLog("[Aviation.IMA] Content ended — signaling contentComplete for post-roll")
        #endif
        adsLoader.contentComplete()

        // Also fire any custom post-roll cue points (timeMs == -1)
        for cuePoint in cuePoints {
            guard cuePoint.timeMs == -1 else { continue }
            guard !firedCuePointTimes.contains(cuePoint.timeMs) else { continue }
            firedCuePointTimes.insert(cuePoint.timeMs)
            #if DEBUG
                NSLog("[Aviation.IMA] Post-roll cue point triggered")
            #endif
            requestAds(withTagUrl: cuePoint.adTagUrl)
            break
        }
    }

    // MARK: - Domain Event Emission

    // C domain event type values from aviation_types.h:
    // AVIATION_EVT_AD_BREAK_STARTED = 12, AVIATION_EVT_AD_BREAK_ENDED = 13,
    // AVIATION_EVT_AD_STARTED = 14, AVIATION_EVT_AD_COMPLETED = 15,
    // AVIATION_EVT_AD_PROGRESS = 16, AVIATION_EVT_AD_SKIPPED = 17,
    // AVIATION_EVT_AD_TAPPED = 18, AVIATION_EVT_AD_ERROR = 19,
    // AVIATION_EVT_AD_BUFFERING = 20, AVIATION_EVT_ALL_ADS_COMPLETED = 21

    /// Emit an ad lifecycle event through the C domain event bus.
    /// Uses AviationEngineRegistry.emitAdDomainEventBlock since this package
    /// cannot call aviation_event_bus_emit_domain() directly (cross-module).
    private func emitAdDomainEvent(
        type: Int32,
        breakInfo: AdBreakInfoSnapshot? = nil,
        adInfo: AdInfoSnapshot? = nil,
        errorMessage: String? = nil
    ) {
        AviationEngineRegistry.emitAdDomainEventBlock?(
            type,
            Int32(breakInfo?.breakIndex ?? 0),
            breakInfo?.breakTimeMs ?? 0.0,
            Int32(breakInfo?.totalAdsInBreak ?? 0),
            adInfo?.adId,
            adInfo?.title,
            adInfo?.durationMs ?? 0.0,
            adInfo?.currentMs ?? 0.0,
            Int32(adInfo?.adIndexInBreak ?? 0),
            Int32(adInfo?.totalAdsInBreak ?? 0),
            adInfo?.isSkippable ?? false,
            adInfo?.skipOffsetMs ?? 0.0,
            errorMessage
        )
    }
}

// MARK: - IMAAdsLoaderDelegate

extension IMAAdAdapter: IMAAdsLoaderDelegate {
    func adsLoader(_: IMAAdsLoader, adsLoadedWith adsLoadedData: IMAAdsLoadedData) {
        #if DEBUG
            NSLog("[Aviation.IMA] Ads loaded successfully")
        #endif

        guard let adsManager = adsLoadedData.adsManager else {
            NSLog("[Aviation.IMA] adsLoadedData.adsManager is nil")
            return
        }
        self.adsManager = adsManager
        adsManager.delegate = self

        // Initialize the ads manager — this starts the ad sequence
        adsManager.initialize(with: nil)
    }

    func adsLoader(_: IMAAdsLoader, failedWith adErrorData: IMAAdLoadingErrorData) {
        let message = adErrorData.adError.message ?? "Unknown IMA error"
        NSLog("[Aviation.IMA] Ads load failed: %@", message)
        hasActiveAdSession = false

        onAdError?(message)
        // Dual-emit: AD_ERROR (19) through C domain event bus
        emitAdDomainEvent(type: 19, errorMessage: message)

        // Resume content playback on ad load failure
        onContentResumeRequested?()
    }
}

// MARK: - IMAAdsManagerDelegate

extension IMAAdAdapter: IMAAdsManagerDelegate {
    func adsManager(_ adsManager: IMAAdsManager, didReceive event: IMAAdEvent) {
        #if DEBUG
            NSLog("[Aviation.IMA] Ad event: %d", event.type.rawValue)
        #endif

        switch event.type {
        case .LOADED:
            // Ads are loaded and ready — start playback
            adsManager.start()

        case .STARTED:
            isPlayingAd = true

            if let ad = event.ad {
                let breakInfo = AdBreakInfoSnapshot(
                    breakIndex: adBreakCount,
                    breakTimeMs: ad.adPodInfo.timeOffset * 1000.0,
                    totalAdsInBreak: Int(ad.adPodInfo.totalAds)
                )
                currentAdBreakInfo = breakInfo

                // Only fire ad break started for the first ad in the pod
                if ad.adPodInfo.adPosition == 1 {
                    onAdBreakStarted?(breakInfo)
                    // Dual-emit: AD_BREAK_STARTED (12) through C domain event bus
                    emitAdDomainEvent(type: 12, breakInfo: breakInfo)
                }

                let adInfo = AdInfoSnapshot(
                    adId: ad.adId,
                    title: ad.adTitle,
                    durationMs: ad.duration * 1000.0,
                    currentMs: 0,
                    adIndexInBreak: Int(ad.adPodInfo.adPosition) - 1,
                    totalAdsInBreak: Int(ad.adPodInfo.totalAds),
                    isSkippable: ad.isSkippable,
                    skipOffsetMs: ad.skipTimeOffset * 1000.0
                )
                currentAdInfo = adInfo
                onAdStarted?(adInfo)
                // Dual-emit: AD_STARTED (14) through C domain event bus
                emitAdDomainEvent(type: 14, breakInfo: breakInfo, adInfo: adInfo)

                // Update now playing info to show ad metadata
                AviationEngineRegistry.setNowPlayingAdModeWithTitle(
                    ad.adTitle,
                    durationSeconds: ad.duration
                )
            }

            startProgressTimer()

        case .COMPLETE:
            stopProgressTimer()

            if let info = currentAdInfo {
                var completedInfo = info
                completedInfo.currentMs = info.durationMs
                onAdCompleted?(completedInfo)
                // Dual-emit: AD_COMPLETED (15) through C domain event bus
                emitAdDomainEvent(type: 15, breakInfo: currentAdBreakInfo, adInfo: completedInfo)
            }

            currentAdInfo = nil

        case .AD_BREAK_ENDED:
            stopProgressTimer()

            // Guard: adsManagerDidRequestContentResume may have already
            // cleared state for this break. Only fire callback once.
            if isPlayingAd {
                isPlayingAd = false

                if let breakInfo = currentAdBreakInfo {
                    onAdBreakEnded?(breakInfo)
                    // Dual-emit: AD_BREAK_ENDED (13) through C domain event bus
                    emitAdDomainEvent(type: 13, breakInfo: breakInfo)
                    adBreakCount += 1
                }

                currentAdBreakInfo = nil
                currentAdInfo = nil

                // Restore content metadata in now playing
                AviationEngineRegistry.clearNowPlayingAdMode()
            }

        case .SKIPPED:
            stopProgressTimer()
            if let info = currentAdInfo {
                onAdSkipped?(info)
                // Dual-emit: AD_SKIPPED (17) through C domain event bus
                emitAdDomainEvent(type: 17, breakInfo: currentAdBreakInfo, adInfo: info)
            }

        case .TAPPED, .CLICKED:
            if let info = currentAdInfo {
                onAdTapped?(info)
                // Dual-emit: AD_TAPPED (18) through C domain event bus
                emitAdDomainEvent(type: 18, breakInfo: currentAdBreakInfo, adInfo: info)
            }

        case .ALL_ADS_COMPLETED:
            isPlayingAd = false
            hasActiveAdSession = false
            stopProgressTimer()
            onAllAdsCompleted?()
            // Dual-emit: ALL_ADS_COMPLETED (21) through C domain event bus
            emitAdDomainEvent(type: 21)

            // Restore content metadata in now playing
            AviationEngineRegistry.clearNowPlayingAdMode()

        case .AD_BREAK_STARTED:
            // IMA SDK fires this before the first ad in a break.
            // We've already handled break-level tracking in STARTED.
            break

        default:
            break
        }
    }

    func adsManager(_: IMAAdsManager, didReceive error: IMAAdError) {
        let message = error.message ?? "Unknown ad error"
        NSLog("[Aviation.IMA] Ad error: %@", message)

        isPlayingAd = false
        hasActiveAdSession = false
        stopProgressTimer()

        onAdError?(message)
        // Dual-emit: AD_ERROR (19) through C domain event bus
        emitAdDomainEvent(type: 19, errorMessage: message)

        // Restore content metadata in now playing
        AviationEngineRegistry.clearNowPlayingAdMode()

        // Resume content on error
        onContentResumeRequested?()
    }

    func adsManagerDidRequestContentPause(_: IMAAdsManager) {
        #if DEBUG
            NSLog("[Aviation.IMA] Content pause requested")
        #endif
        onContentPauseRequested?()
    }

    func adsManagerDidRequestContentResume(_: IMAAdsManager) {
        #if DEBUG
            NSLog("[Aviation.IMA] Content resume requested")
        #endif

        // IMA's content-resume delegate is the authoritative signal that an
        // ad break is over. The SDK doesn't always fire AD_BREAK_ENDED
        // reliably (e.g., when the last ad is skipped or post-roll completes).
        // If we still think an ad is playing, fire onAdBreakEnded so the
        // JS-side _isPlayingAd flag gets cleared and the UI overlay hides.
        if isPlayingAd {
            isPlayingAd = false
            stopProgressTimer()

            if let breakInfo = currentAdBreakInfo {
                onAdBreakEnded?(breakInfo)
                // Dual-emit: AD_BREAK_ENDED (13) through C domain event bus
                emitAdDomainEvent(type: 13, breakInfo: breakInfo)
                adBreakCount += 1
            }

            currentAdBreakInfo = nil
            currentAdInfo = nil

            AviationEngineRegistry.clearNowPlayingAdMode()
        }

        onContentResumeRequested?()
    }
}
