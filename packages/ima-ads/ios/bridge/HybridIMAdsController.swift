import AVFoundation
import NitroModules
import UIKit
import WebKit

/**
 * HybridIMAdsController — Nitro HybridObject implementing the IMAdsController spec
 * for Google IMA on iOS.
 *
 * This bridge connects the TypeScript AdsController interface to the native
 * IMAAdAdapter. It holds a strong reference to the adapter and translates
 * Nitro calls into adapter operations.
 *
 * The controller is created by HybridIMAdsControllerFactory and registered
 * on the Aviation singleton via setAdsController().
 */
class HybridIMAdsController: HybridIMAdsControllerSpec {
    // MARK: - Singleton registry (set by factory, read by video view)

    /// The most recently created IMA ads controller.
    /// Used by HybridIMAdsVideoView.attachEngine() to find the controller
    /// without cross-package HybridObject passing.
    weak static var current: HybridIMAdsController?

    // MARK: - HybridObject

    var memorySize: Int { MemoryLayout<HybridIMAdsController>.size + 256 }

    // MARK: - Adapter

    let adapter = IMAAdAdapter()

    /// Retained reference to the VideoView plugin so it stays alive.
    var videoViewPlugin: IMAVideoViewPlugin?

    /// Retained reference to command interceptor so it stays alive.
    private var commandInterceptor: IMACommandInterceptor?

    // MARK: - Attached engine reference

    private weak var attachedEngine: AnyObject?
    
    // MARK: - Promise tracking for async ad requests
    
    private var adRequestPromise: Promise<Void>?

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

        // Add initial cue points
        if let cuePoints = config.cuePoints {
            for cp in cuePoints {
                adapter.addCuePoint(timeMs: cp.timeMs, adTagUrl: cp.adTagUrl)
            }
        }

        // Warm up WebKit processes early. The IMA SDK uses WKWebView internally
        // to render VAST ad creatives. The first WKWebView creation in an app
        // cold-starts WebKit's GPU, WebContent, and Networking sub-processes
        // (3-7s on simulator). Creating a throwaway instance here moves that
        // cost to setup time rather than first ad request time.
        Self.warmUpWebKit()
    }

    /// One-shot WebKit process warm-up.
    private static var webKitWarmedUp = false
    private static func warmUpWebKit() {
        guard !webKitWarmedUp else { return }
        webKitWarmedUp = true

        DispatchQueue.main.async {
            let warmup = WKWebView(frame: .zero)
            // Loading about:blank forces WebKit to start its sub-processes
            warmup.loadHTMLString("", baseURL: nil)
            // The view is not retained — ARC releases it after the processes launch.
            // WebKit processes persist for the app's lifetime once started.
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
        // If there's an existing promise, reject it
        adRequestPromise?.reject(withError: NSError(
            domain: "IMAdsController",
            code: -1,
            userInfo: [NSLocalizedDescriptionKey: "New ad request superseded previous one"]
        ))
        
        // Create a new promise for this ad request
        let promise = Promise<Void>()
        adRequestPromise = promise
        
        // Request the ad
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
            // Resolve promise if needed
            self?.adRequestPromise?.resolve(withResult: ())
            self?.adRequestPromise = nil
            
            // Call the external callback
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
            // Resolve promise when ad is skipped (consider it complete)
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
            // Reject promise if needed
            self?.adRequestPromise?.reject(withError: NSError(
                domain: "IMAdsController",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: message]
            ))
            self?.adRequestPromise = nil
            
            // Call the external callback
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
        adapter.release()
        attachedEngine = nil
        // Clear command guard on release
        AviationEngineRegistry.commandGuardBlock = nil
        commandInterceptor = nil
        if let plugin = videoViewPlugin {
            AviationEngineRegistry.unregisterVideoViewPlugin(plugin)
            videoViewPlugin = nil
        }
    }

    // MARK: - Internal: Engine attachment (called by AdsVideoView)

    /// Attach to a HybridPlaybackEngine and its ad container view.
    /// This configures the underlying IMAAdAdapter.
    func attachToEngine(
        _ engine: AnyObject,
        contentPlayer: AVPlayer,
        contentPauseRequested: @escaping () -> Void,
        contentResumeRequested: @escaping () -> Void,
        adContainer: UIView,
        viewController: UIViewController?
    ) {
        attachedEngine = engine
        adapter.configure(
            contentPlayer: contentPlayer,
            contentPauseRequested: contentPauseRequested,
            contentResumeRequested: contentResumeRequested,
            adContainer: adContainer,
            viewController: viewController
        )

        // Register IMA command guard for play/seek suppression during ad breaks (IMA-01)
        let interceptor = IMACommandInterceptor(adAdapter: adapter)
        commandInterceptor = interceptor
        AviationEngineRegistry.commandGuardBlock = { [weak interceptor] commandType in
            return interceptor?.shouldSuppressCommand(commandType) ?? false
        }
    }

    /// Request ads using the configured ad tag URL.
    func requestInitialAds() {
        adapter.requestAds()
    }
}
