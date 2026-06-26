import AVFoundation
import NitroModules
import UIKit
import WebKit

class HybridIMAdsController: HybridIMAdsControllerSpec {
    // MARK: - HybridObject

    var memorySize: Int { MemoryLayout<HybridIMAdsController>.size + 256 }
    private(set) var boundEngineId: String?

    // MARK: - Adapter

    let adapter = IMAAdAdapter()

    var videoViewPlugin: IMAVideoViewPlugin?
    private var commandInterceptor: IMACommandInterceptor?
    private let commandGuardOwner = NSObject()

    // MARK: - Attached engine reference

    private var attachedEngine: AviationVideoViewAttachment?
    private var adStateUnsub: (() -> Void)?

    // MARK: - Promise tracking for async ad requests

    private var adRequestPromise: Promise<Void>?

    func bindToEngine(engineId: String) throws {
        boundEngineId = engineId
    }

    // MARK: - State

    var isPlayingAd: Bool { adapter.isPlayingAd }

    var currentAdBreakInfo: AdBreakInfo? {
        guard let snap = adapter.currentAdBreakInfo else { return nil }
        return AdBreakInfo(
            breakIndex: Double(snap.breakIndex),
            breakTimeMs: snap.breakTimeMs,
            totalAdsInBreak: Double(snap.totalAdsInBreak)
        )
    }

    var currentAdInfo: AdInfo? {
        guard let snap = adapter.currentAdInfo else { return nil }
        return AdInfo(
            adId: snap.adId,
            title: snap.title,
            durationMs: snap.durationMs,
            currentMs: snap.currentMs,
            adIndexInBreak: Double(snap.adIndexInBreak),
            totalAdsInBreak: Double(snap.totalAdsInBreak),
            isSkippable: snap.isSkippable,
            skipOffsetMs: snap.skipOffsetMs
        )
    }

    // MARK: - Configuration

    func configure(config: AdsConfig) throws {
        adapter.setConfig(
            adTagUrl: config.adTagUrl,
            enablePreroll: config.enablePreroll ?? true,
            enablePostroll: config.enablePostroll ?? true,
            language: config.language,
            maxRedirects: config.maxRedirects.map { Int($0) }
        )

        if let cuePoints = config.cuePoints {
            for cp in cuePoints {
                adapter.addCuePoint(timeMs: cp.timeMs, adTagUrl: cp.adTagUrl)
            }
        }

        // IMA renders VAST creatives in WKWebView; first WKWebView in an app
        // cold-starts GPU/WebContent/Networking sub-processes (3-7s on sim).
        // Pay that cost at setup, not at first ad request.
        Self.warmUpWebKit()
    }

    private static var webKitWarmedUp = false
    private static func warmUpWebKit() {
        guard !webKitWarmedUp else { return }
        webKitWarmedUp = true

        DispatchQueue.main.async {
            let warmup = WKWebView(frame: .zero)
            warmup.loadHTMLString("", baseURL: nil)
            // ARC releases after sub-processes launch; processes persist app-lifetime.
            #if DEBUG
                NSLog("[Aviation.IMA] WebKit warm-up initiated")
            #endif
        }
    }

    func setAdTagUrl(url: String) throws {
        adapter.setAdTagUrl(url)
    }

    // MARK: - Cue Points

    func addCuePoint(timeMs: Double, adTagUrl: String) throws {
        adapter.addCuePoint(timeMs: timeMs, adTagUrl: adTagUrl)
    }

    func removeCuePoint(timeMs: Double) throws {
        adapter.removeCuePoint(timeMs: timeMs)
    }

    func clearCuePoints() throws {
        adapter.clearCuePoints()
    }

    // MARK: - Manual Control

    func requestAd(adTagUrl: String) throws -> Promise<Void> {
        adRequestPromise?.reject(withError: NSError(
            domain: "IMAdsController",
            code: -1,
            userInfo: [NSLocalizedDescriptionKey: "New ad request superseded previous one"]
        ))

        let promise = Promise<Void>()
        adRequestPromise = promise
        adapter.requestAds(withTagUrl: adTagUrl)
        return promise
    }

    func skipAd() throws {
        adapter.skipAd()
    }

    func pauseAd() throws {
        adapter.pauseAd()
    }

    func resumeAd() throws {
        adapter.resumeAd()
    }

    // MARK: - Events

    func onAdBreakStarted(callback: @escaping (AdBreakInfo) -> Void) throws {
        adapter.onAdBreakStarted = { snap in
            callback(AdBreakInfo(
                breakIndex: Double(snap.breakIndex),
                breakTimeMs: snap.breakTimeMs,
                totalAdsInBreak: Double(snap.totalAdsInBreak)
            ))
        }
    }

    func onAdBreakEnded(callback: @escaping (AdBreakInfo) -> Void) throws {
        adapter.onAdBreakEnded = { [weak self] snap in
            self?.adRequestPromise?.resolve(withResult: ())
            self?.adRequestPromise = nil

            callback(AdBreakInfo(
                breakIndex: Double(snap.breakIndex),
                breakTimeMs: snap.breakTimeMs,
                totalAdsInBreak: Double(snap.totalAdsInBreak)
            ))
        }
    }

    func onAdStarted(callback: @escaping (AdInfo) -> Void) throws {
        adapter.onAdStarted = { snap in
            callback(AdInfo(
                adId: snap.adId,
                title: snap.title,
                durationMs: snap.durationMs,
                currentMs: snap.currentMs,
                adIndexInBreak: Double(snap.adIndexInBreak),
                totalAdsInBreak: Double(snap.totalAdsInBreak),
                isSkippable: snap.isSkippable,
                skipOffsetMs: snap.skipOffsetMs
            ))
        }
    }

    func onAdCompleted(callback: @escaping (AdInfo) -> Void) throws {
        adapter.onAdCompleted = { snap in
            callback(AdInfo(
                adId: snap.adId,
                title: snap.title,
                durationMs: snap.durationMs,
                currentMs: snap.currentMs,
                adIndexInBreak: Double(snap.adIndexInBreak),
                totalAdsInBreak: Double(snap.totalAdsInBreak),
                isSkippable: snap.isSkippable,
                skipOffsetMs: snap.skipOffsetMs
            ))
        }
    }

    func onAdProgress(callback: @escaping (AdInfo) -> Void) throws {
        adapter.onAdProgress = { snap in
            callback(AdInfo(
                adId: snap.adId,
                title: snap.title,
                durationMs: snap.durationMs,
                currentMs: snap.currentMs,
                adIndexInBreak: Double(snap.adIndexInBreak),
                totalAdsInBreak: Double(snap.totalAdsInBreak),
                isSkippable: snap.isSkippable,
                skipOffsetMs: snap.skipOffsetMs
            ))
        }
    }

    func onAdSkipped(callback: @escaping (AdInfo) -> Void) throws {
        adapter.onAdSkipped = { [weak self] snap in
            // Treat skip as completion for the in-flight requestAd promise.
            self?.adRequestPromise?.resolve(withResult: ())
            self?.adRequestPromise = nil

            callback(AdInfo(
                adId: snap.adId,
                title: snap.title,
                durationMs: snap.durationMs,
                currentMs: snap.currentMs,
                adIndexInBreak: Double(snap.adIndexInBreak),
                totalAdsInBreak: Double(snap.totalAdsInBreak),
                isSkippable: snap.isSkippable,
                skipOffsetMs: snap.skipOffsetMs
            ))
        }
    }

    func onAdTapped(callback: @escaping (AdInfo) -> Void) throws {
        adapter.onAdTapped = { snap in
            callback(AdInfo(
                adId: snap.adId,
                title: snap.title,
                durationMs: snap.durationMs,
                currentMs: snap.currentMs,
                adIndexInBreak: Double(snap.adIndexInBreak),
                totalAdsInBreak: Double(snap.totalAdsInBreak),
                isSkippable: snap.isSkippable,
                skipOffsetMs: snap.skipOffsetMs
            ))
        }
    }

    func onAdError(callback: @escaping (String) -> Void) throws {
        adapter.onAdError = { [weak self] message in
            self?.adRequestPromise?.reject(withError: NSError(
                domain: "IMAdsController",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: message]
            ))
            self?.adRequestPromise = nil
            callback(message)
        }
    }

    func onAllAdsCompleted(callback: @escaping () -> Void) throws {
        adapter.onAllAdsCompleted = {
            callback()
        }
    }

    // MARK: - Lifecycle

    func release() throws {
        adStateUnsub?()
        adStateUnsub = nil
        clearInstalledCommandGuard()
        adapter.release()
        attachedEngine = nil
        commandInterceptor = nil
        if let plugin = videoViewPlugin {
            AviationEngineRegistry.unregisterVideoViewPlugin(plugin)
            videoViewPlugin = nil
        }
    }

    // MARK: - Internal: Engine attachment (called by AdsVideoView)

    func attachToEngine(
        _ attachment: AviationVideoViewAttachment,
        adContainer: UIView,
        viewController: UIViewController?
    ) {
        detachFromEngine()
        guard let contentPlayer = attachment.player else { return }

        attachedEngine = attachment
        adapter.configure(
            attachment: attachment,
            contentPlayer: contentPlayer,
            contentPauseRequested: { [weak attachment] in
                attachment?.contentPauseRequested()
            },
            contentResumeRequested: { [weak attachment] in
                attachment?.contentResumeRequested()
            },
            adContainer: adContainer,
            viewController: viewController
        )

        // Suppress play/seek during ad breaks (IMA-01).
        let interceptor = IMACommandInterceptor(adAdapter: adapter)
        commandInterceptor = interceptor
        attachment.installCommandGuard(withOwner: commandGuardOwner) { [weak interceptor] commandType in
            return interceptor?.shouldSuppressCommand(commandType) ?? false
        }

        // Pre-roll sequence: when engine reaches 'ready' (state==2) and a tag is set,
        // run the ad request. IMA's CONTENT_RESUME_REQUESTED fires engine.play() after.
        adStateUnsub = attachment.subscribe(toStateChanges: { [weak self, weak attachment] state in
            guard state == 2, let self, let attachment else { return }
            let tag = attachment.adTagUrl
            guard !tag.isEmpty else { return }

            #if DEBUG
                NSLog("[Aviation.IMA] Pre-roll sequence triggered for tag: %@", tag)
            #endif

            adapter.setAdTagUrl(tag)
            adapter.requestAds(withTagUrl: tag)
        })
    }

    func detachFromEngine() {
        adStateUnsub?()
        adStateUnsub = nil
        clearInstalledCommandGuard()
        adapter.detachFromEngine()
        attachedEngine = nil
        commandInterceptor = nil
    }

    func triggerAdRequest(tag: String) {
        adapter.setAdTagUrl(tag)
        adapter.requestAds(withTagUrl: tag)
    }

    private func clearInstalledCommandGuard() {
        attachedEngine?.clearCommandGuard(withOwner: commandGuardOwner)
    }
}
