import AVFoundation
import GoogleInteractiveMediaAds

/// Sidecar IMA integration. Pauses/resumes content via coordinator closures
/// while IMA manages its own ad playback. All IMA callbacks are main-thread.
class IMAAdAdapter: NSObject {
    // MARK: - Dependencies

    private weak var contentPlayer: AVPlayer?
    private var attachment: AviationVideoViewAttachment?

    // Closures (not direct refs) because PlaybackCoordinatorBridge is ObjC++/C++
    // and can't be imported cross-module.
    private var onContentPauseRequested: (() -> Void)?
    private var onContentResumeRequested: (() -> Void)?

    private weak var adContainer: UIView?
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
    private weak var cuePointObserverPlayer: AVPlayer?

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

    // True from requestAds() through resetAdSession(). Event-driven requests
    // check this to avoid competing with an in-flight explicit requestAd().
    private var hasActiveAdSession: Bool = false
    private var isReleased: Bool = false

    // MARK: - Domain Event Subscription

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

    deinit {
        // IMAAdsLoader internally owns a WKWebView whose dealloc calls
        // removeFromSuperview — crashes if released off-main (e.g. Hermes GC).
        let loader = adsLoader
        let manager = adsManager
        let displayContainer = adDisplayContainer
        let playhead = contentPlayhead
        let timer = progressTimer
        let observerToken = cuePointObserverToken
        let observerPlayer = cuePointObserverPlayer
        let subscriptionId = domainSubscriptionId
        let attachment = attachment
        if !Thread.isMainThread {
            DispatchQueue.main.async {
                timer?.invalidate()
                if let observerToken, let observerPlayer {
                    observerPlayer.removeTimeObserver(observerToken)
                }
                if subscriptionId > 0 {
                    attachment?.unsubscribeDomainEvent(subscriptionId)
                }
                manager?.destroy()
                _ = loader
                _ = displayContainer
                _ = playhead
            }
        } else {
            timer?.invalidate()
            if let observerToken, let observerPlayer {
                observerPlayer.removeTimeObserver(observerToken)
            }
            if subscriptionId > 0 {
                attachment?.unsubscribeDomainEvent(subscriptionId)
            }
            manager?.destroy()
        }
    }

    // MARK: - Configuration

    func configure(
        attachment: AviationVideoViewAttachment,
        contentPlayer: AVPlayer,
        contentPauseRequested: @escaping () -> Void,
        contentResumeRequested: @escaping () -> Void,
        adContainer: UIView,
        viewController: UIViewController?
    ) {
        detachFromConfiguredPlayer(preserveCuePoints: true)

        isReleased = false
        self.attachment = attachment
        self.contentPlayer = contentPlayer
        onContentPauseRequested = contentPauseRequested
        onContentResumeRequested = contentResumeRequested
        self.adContainer = adContainer
        self.viewController = viewController

        contentPlayhead = IMAAVPlayerContentPlayhead(avPlayer: contentPlayer)

        let settings = IMASettings()
        if let lang = language {
            settings.language = lang
        }
        if let maxRedir = maxRedirects {
            settings.maxRedirects = UInt(maxRedir)
        }

        adsLoader = IMAAdsLoader(settings: settings)
        adsLoader?.delegate = self

        adDisplayContainer = IMAAdDisplayContainer(
            adContainer: adContainer,
            viewController: viewController
        )

        subscribeToDomainEvents()
    }

    private func detachFromConfiguredPlayer(preserveCuePoints: Bool) {
        stopProgressTimer()
        removeCuePointObserver()
        unsubscribeFromDomainEvents()

        adsManager?.destroy()
        adsManager = nil

        adsLoader?.delegate = nil
        adsLoader = nil

        contentPlayhead = nil
        adDisplayContainer = nil
        contentPlayer = nil
        onContentPauseRequested = nil
        onContentResumeRequested = nil
        adContainer = nil
        viewController = nil
        attachment = nil

        isPlayingAd = false
        currentAdBreakInfo = nil
        currentAdInfo = nil
        adBreakCount = 0
        firedCuePointTimes.removeAll()
        hasActiveAdSession = false

        if !preserveCuePoints {
            cuePoints.removeAll()
        }
    }

    func setAdTagUrl(_ url: String) {
        adTagUrl = url
    }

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

    func requestAds() {
        guard !isReleased else { return }
        guard let adTagUrl, !adTagUrl.isEmpty else {
            NSLog("[Aviation.IMA] No ad tag URL configured")
            return
        }
        requestAds(withTagUrl: adTagUrl)
    }

    func requestAds(withTagUrl tagUrl: String) {
        let performRequest = { [weak self] in
            guard let self else { return }
            guard !isReleased else { return }
            guard let adsLoader,
                  let adDisplayContainer
            else {
                NSLog("[Aviation.IMA] Adapter not configured — call configure() first")
                return
            }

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

    // Tear down current session without releasing loader/display container.
    // Main-thread only.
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

    func skipAd() {
        let perform = { [weak self] in
            guard let self, !isReleased, let adsManager else { return }
            adsManager.skip()
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    func pauseAd() {
        let perform = { [weak self] in
            guard let self, !isReleased, let adsManager else { return }
            adsManager.pause()
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    func resumeAd() {
        let perform = { [weak self] in
            guard let self, !isReleased, let adsManager else { return }
            adsManager.resume()
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    // MARK: - Lifecycle

    // Main-thread only — IMA owns UIKit views + AVPlayer interstitial coordinators.
    func release() {
        guard !isReleased else { return }
        isReleased = true

        let perform = { [self] in
            detachFromConfiguredPlayer(preserveCuePoints: false)
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    func detachFromEngine() {
        let perform = { [self] in
            detachFromConfiguredPlayer(preserveCuePoints: true)
        }
        if Thread.isMainThread { perform() }
        else { DispatchQueue.main.async(execute: perform) }
    }

    // MARK: - Private: Cue Point Observer

    private func setupCuePointObserver() {
        guard cuePointObserverToken == nil, let player = contentPlayer else { return }

        let interval = CMTime(value: 500, timescale: 1000)
        cuePointObserverToken = player.addPeriodicTimeObserver(
            forInterval: interval,
            queue: .main
        ) { [weak self] time in
            self?.checkCuePoints(at: time)
        }
        cuePointObserverPlayer = player
    }

    private func removeCuePointObserver() {
        if let token = cuePointObserverToken, let player = cuePointObserverPlayer {
            player.removeTimeObserver(token)
        }
        cuePointObserverToken = nil
        cuePointObserverPlayer = nil
    }

    private func checkCuePoints(at time: CMTime) {
        guard !isReleased else { return }
        guard !isPlayingAd else { return }
        let currentMs = CMTimeGetSeconds(time) * 1000.0

        for cuePoint in cuePoints {
            // Skip pre-roll (0) and post-roll (-1) — handled separately.
            guard cuePoint.timeMs > 0 else { continue }
            guard !firedCuePointTimes.contains(cuePoint.timeMs) else { continue }

            // `>=` so a seek past the cue point still triggers it.
            if currentMs >= cuePoint.timeMs {
                firedCuePointTimes.insert(cuePoint.timeMs)
                #if DEBUG
                    NSLog("[Aviation.IMA] Cue point triggered at %.0fms (position: %.0fms)", cuePoint.timeMs, currentMs)
                #endif
                requestAds(withTagUrl: cuePoint.adTagUrl)
                break
            }
        }
    }

    // MARK: - Private: Progress Timer

    private func startProgressTimer() {
        guard !isReleased else { return }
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
        guard !isReleased else { return }
        guard let adsManager, isPlayingAd else { return }
        guard var info = currentAdInfo else { return }

        let remaining = adsManager.adPlaybackInfo.currentMediaTime
        info.currentMs = (info.durationMs - remaining * 1000.0)
        currentAdInfo = info

        onAdProgress?(info)
        emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_PROGRESS.rawValue), breakInfo: currentAdBreakInfo, adInfo: info)
    }

    // MARK: - Domain Event Subscription

    // Subscribes to the attached player's domain events. Idempotent.
    func subscribeToDomainEvents() {
        guard !isReleased else { return }
        guard domainSubscriptionId == 0 else { return }

        guard let attachment else {
            NSLog("[Aviation.IMA] No domain event subscribe block available")
            return
        }

        domainSubscriptionId = attachment.subscribe(toDomainEvents: { [weak self] type, _ in
            guard let self else { return }
            switch type {
            case 4: // EVT_CURRENT_ITEM_CHANGED
                onCurrentItemChanged()
            case 5: // EVT_PLAYBACK_ENDED
                onContentEnded()
            default:
                break
            }
        })
        #if DEBUG
            NSLog("[Aviation.IMA] Subscribed to domain events (id=%d)", domainSubscriptionId)
        #endif
    }

    func unsubscribeFromDomainEvents() {
        guard domainSubscriptionId > 0 else { return }
        attachment?.unsubscribeDomainEvent(domainSubscriptionId)
        domainSubscriptionId = 0
    }

    private func onCurrentItemChanged() {
        dispatchPrecondition(condition: .onQueue(.main))
        guard !isReleased else { return }

        firedCuePointTimes.removeAll()

        guard let tagUrl = adTagUrl, !tagUrl.isEmpty else {
            #if DEBUG
                NSLog("[Aviation.IMA] No ad tag URL configured — skipping ad request on item change")
            #endif
            return
        }

        // Skip if an explicit requestAd() already started a session for this item —
        // prevents the event-driven path from racing a live VMAP schedule.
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

    private func onContentEnded() {
        guard !isReleased else { return }
        guard let adsLoader else { return }
        #if DEBUG
            NSLog("[Aviation.IMA] Content ended — signaling contentComplete for post-roll")
        #endif
        adsLoader.contentComplete()

        // Fire custom post-roll cue points (timeMs == -1).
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

    // Codes are core's extension vocabulary (aviation_extension_events.h,
    // mirrored by ExtCodes.kt) — the engine bridge decodes them into the
    // JS ad payload shapes.

    private func emitAdDomainEvent(
        code: Int32,
        breakInfo: AdBreakInfoSnapshot? = nil,
        adInfo: AdInfoSnapshot? = nil,
        errorMessage: String? = nil
    ) {
        guard !isReleased else { return }

        attachment?.emitAdDomainEvent(
            withType: code,
            breakIndex: Int32(breakInfo?.breakIndex ?? 0),
            breakTimeMs: breakInfo?.breakTimeMs ?? 0.0,
            totalAdsInBreak: Int32(breakInfo?.totalAdsInBreak ?? 0),
            adId: adInfo?.adId,
            title: adInfo?.title,
            durationMs: adInfo?.durationMs ?? 0.0,
            currentMs: adInfo?.currentMs ?? 0.0,
            adIndexInBreak: Int32(adInfo?.adIndexInBreak ?? 0),
            adTotalAdsInBreak: Int32(adInfo?.totalAdsInBreak ?? 0),
            isSkippable: adInfo?.isSkippable ?? false,
            skipOffsetMs: adInfo?.skipOffsetMs ?? 0.0,
            errorMessage: errorMessage
        )
    }
}

// MARK: - IMAAdsLoaderDelegate

extension IMAAdAdapter: IMAAdsLoaderDelegate {
    func adsLoader(_: IMAAdsLoader, adsLoadedWith adsLoadedData: IMAAdsLoadedData) {
        guard !isReleased else { return }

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
        guard !isReleased else { return }

        let message = adErrorData.adError.message ?? "Unknown IMA error"
        NSLog("[Aviation.IMA] Ads load failed: %@", message)
        hasActiveAdSession = false

        onAdError?(message)
        emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_ERROR.rawValue), errorMessage: message)

        // Resume content playback on ad load failure
        onContentResumeRequested?()
    }
}

// MARK: - IMAAdsManagerDelegate

extension IMAAdAdapter: IMAAdsManagerDelegate {
    func adsManager(_ adsManager: IMAAdsManager, didReceive event: IMAAdEvent) {
        guard !isReleased else { return }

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
                    emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_BREAK_STARTED.rawValue), breakInfo: breakInfo)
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
                emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_STARTED.rawValue), breakInfo: breakInfo, adInfo: adInfo)

                // Update now playing info to show ad metadata
                attachment?.setNowPlayingAdMode(
                    withTitle: ad.adTitle,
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
                emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_COMPLETED.rawValue), breakInfo: currentAdBreakInfo, adInfo: completedInfo)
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
                    emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_BREAK_ENDED.rawValue), breakInfo: breakInfo)
                    adBreakCount += 1
                }

                currentAdBreakInfo = nil
                currentAdInfo = nil

                // Restore content metadata in now playing
                attachment?.clearNowPlayingAdMode()
            }

        case .SKIPPED:
            stopProgressTimer()
            if let info = currentAdInfo {
                onAdSkipped?(info)
                emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_SKIPPED.rawValue), breakInfo: currentAdBreakInfo, adInfo: info)
            }

        case .TAPPED, .CLICKED:
            if let info = currentAdInfo {
                onAdTapped?(info)
                emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_TAPPED.rawValue), breakInfo: currentAdBreakInfo, adInfo: info)
            }

        case .ALL_ADS_COMPLETED:
            isPlayingAd = false
            hasActiveAdSession = false
            stopProgressTimer()
            onAllAdsCompleted?()
            emitAdDomainEvent(code: Int32(AVIATION_EXT_ALL_ADS_COMPLETED.rawValue))

            // Restore content metadata in now playing
            attachment?.clearNowPlayingAdMode()

        case .AD_BREAK_STARTED:
            // IMA SDK fires this before the first ad in a break.
            // We've already handled break-level tracking in STARTED.
            break

        default:
            break
        }
    }

    func adsManager(_: IMAAdsManager, didReceive error: IMAAdError) {
        guard !isReleased else { return }

        let message = error.message ?? "Unknown ad error"
        NSLog("[Aviation.IMA] Ad error: %@", message)

        isPlayingAd = false
        hasActiveAdSession = false
        stopProgressTimer()

        onAdError?(message)
        emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_ERROR.rawValue), errorMessage: message)

        // Restore content metadata in now playing
        attachment?.clearNowPlayingAdMode()

        // Resume content on error
        onContentResumeRequested?()
    }

    func adsManagerDidRequestContentPause(_: IMAAdsManager) {
        guard !isReleased else { return }

        #if DEBUG
            NSLog("[Aviation.IMA] Content pause requested")
        #endif
        onContentPauseRequested?()
    }

    func adsManagerDidRequestContentResume(_: IMAAdsManager) {
        guard !isReleased else { return }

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
                emitAdDomainEvent(code: Int32(AVIATION_EXT_AD_BREAK_ENDED.rawValue), breakInfo: breakInfo)
                adBreakCount += 1
            }

            currentAdBreakInfo = nil
            currentAdInfo = nil

            attachment?.clearNowPlayingAdMode()
        }

        onContentResumeRequested?()
    }
}
