import AVFoundation
import AVKit
import NitroModules
import UIKit

/**
 * A UIView subclass that hosts an AVPlayerLayer for video rendering.
 */
private class VideoPlayerView: UIView {
    override class var layerClass: AnyClass {
        AVPlayerLayer.self
    }

    var playerLayer: AVPlayerLayer {
        layer as! AVPlayerLayer
    }
}

/**
 * HybridVideoView — A Nitro HybridView that renders video from an AVPlayer.
 *
 * This view purely provides a rendering surface (AVPlayerLayer). It does NOT
 * own or control playback — the Player handles all that. Unmounting VideoView
 * does NOT stop playback; audio continues.
 *
 * Threading contract:
 * All UIKit / AVPlayerLayer / AVPictureInPictureController mutations happen
 * on the main thread. The Nitro bridge calls methods from the JS thread;
 * methods that touch UIKit dispatch to main. Property getters return cached
 * values from backing fields (safe to read from any thread).
 *
 * PiP lifecycle:
 * PiP setup is LAZY. The AVPictureInPictureController is created only when
 * the player's current item reaches .readyToPlay. This avoids the crash that
 * occurs when creating the controller with a nil/unready item. On iOS 26+,
 * the Swift Observation framework drives the retry; on older iOS, KVO is
 * used as fallback.
 */
class HybridVideoView: HybridVideoViewSpec {
    // MARK: - HybridView

    let view: UIView
    private let containerView: UIView
    private let videoView: VideoPlayerView

    // MARK: - PiP

    private var pipController: AVPictureInPictureController?
    private let pipDelegate = PipDelegate()

    // MARK: - Fullscreen

    private var _isFullscreen: Bool = false
    private weak var fullscreenPlayerVC: AVPlayerViewController?
    private var fullscreenDelegate: FullscreenDelegate?

    // MARK: - Observation for lazy PiP

    //
    // iOS 26+: Swift Observation framework via withObservationTracking (Tasks).
    // iOS < 26: KVO via NSKeyValueObservation.

    private var currentItemObservation: NSKeyValueObservation?
    private var itemStatusObservation: NSKeyValueObservation?
    private var pipObservationTask: Task<Void, Never>?

    // MARK: - Props

    //
    // resizeMode and pipEnabled use backing fields so the getter returns
    // the right value immediately from the JS thread, while the UIKit
    // mutation dispatches to main.

    private var _resizeMode: ResizeMode = .contain
    var resizeMode: ResizeMode {
        get { _resizeMode }
        set {
            _resizeMode = newValue
            DispatchQueue.main.async { [weak self] in
                self?.applyResizeMode()
            }
        }
    }

    private var _pipEnabled: Bool = false
    var pipEnabled: Bool {
        get { _pipEnabled }
        set {
            _pipEnabled = newValue
            DispatchQueue.main.async { [weak self] in
                self?.updatePipController()
            }
        }
    }

    var onPipStart: () -> Void = {}
    var onPipStop: () -> Void = {}

    var onFullscreenEnter: () -> Void = {}
    var onFullscreenExit: () -> Void = {}

    // surfaceType is Android-only (SurfaceView vs TextureView).
    // On iOS, AVPlayerLayer always uses GPU composition — no equivalent distinction.
    var surfaceType: SurfaceType = .surfaceview

    // MARK: - Init

    override init() {
        let container = UIView()
        container.backgroundColor = .black
        container.clipsToBounds = true

        let v = VideoPlayerView()
        v.playerLayer.videoGravity = .resizeAspect
        v.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(v)

        NSLayoutConstraint.activate([
            v.topAnchor.constraint(equalTo: container.topAnchor),
            v.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            v.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            v.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        ])

        containerView = container
        videoView = v
        view = container
        super.init()

        pipDelegate.sourceView = container
        pipDelegate.onStart = { [weak self] in self?.onPipStart() }
        pipDelegate.onStop = { [weak self] in self?.onPipStop() }
    }

    // MARK: - Methods

    func attachEngine(engine: any HybridPlaybackEngineSpec) throws {
        guard let hybridEngine = engine as? HybridPlaybackEngine else {
            NSLog("[Aviation] VideoView.attachEngine — not a HybridPlaybackEngine")
            return
        }

        let avPlayer = hybridEngine.underlyingPlayer

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }

            guard let avPlayer else {
                NSLog("[Aviation] VideoView.attachEngine — no underlying AVPlayer")
                videoView.playerLayer.player = nil
                teardownPipObservations()
                teardownPipController()
                return
            }

            #if DEBUG
                NSLog("[Aviation] VideoView.attachEngine — attaching AVPlayer")
            #endif
            videoView.playerLayer.player = avPlayer

            // Notify plugins (ads, analytics, etc.)
            var viewController: UIViewController? = nil
            var responder: UIResponder? = containerView
            while let r = responder {
                if let vc = r as? UIViewController { viewController = vc; break }
                responder = r.next
            }
            AviationEngineRegistry.notifyVideoViewAttached(
                with: avPlayer,
                container: containerView,
                viewController: viewController
            )

            // Read _pipEnabled on the main thread (not captured from the calling
            // thread) so we always see the value after props have been applied.
            if _pipEnabled {
                observePlayerForPip(avPlayer)
            }
        }
    }

    func detachEngine() throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            #if DEBUG
                NSLog("[Aviation] VideoView.detachEngine")
            #endif
            teardownPipObservations()
            if let pip = pipController {
                pip.delegate = nil
                pipController = nil
            }
            videoView.playerLayer.player = nil

            // Notify plugins
            AviationEngineRegistry.notifyVideoViewDetached()
        }
    }

    func startPictureInPicture() throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }

            // Lazy fallback: if the controller wasn't created yet (e.g., the
            // observation chain completed before the player/item was fully
            // ready, or the init returned nil the first time), attempt to
            // create it now. By the time the user taps PiP the item is
            // almost certainly .readyToPlay.
            if pipController == nil {
                tryCreatePipController()
            }

            guard let pip = pipController else {
                NSLog("[Aviation] VideoView.startPictureInPicture — no controller")
                return
            }
            guard pip.isPictureInPicturePossible else {
                NSLog("[Aviation] VideoView.startPictureInPicture — not possible")
                return
            }
            pip.startPictureInPicture()
        }
    }

    func stopPictureInPicture() throws {
        DispatchQueue.main.async { [weak self] in
            self?.pipController?.stopPictureInPicture()
        }
    }

    // MARK: - Fullscreen Methods

    func isFullscreen() throws -> Bool {
        return _isFullscreen
    }

    func enterFullscreen(config: FullscreenConfig?) throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !_isFullscreen else { return }

            guard let player = videoView.playerLayer.player else {
                NSLog("[Aviation] VideoView.enterFullscreen — no player attached")
                return
            }

            // Exit PiP if active (mutually exclusive)
            if let pip = pipController, pip.isPictureInPictureActive {
                pip.stopPictureInPicture()
            }

            // Find nearest UIViewController via responder chain
            var viewController: UIViewController? = nil
            var responder: UIResponder? = containerView
            while let r = responder {
                if let vc = r as? UIViewController { viewController = vc; break }
                responder = r.next
            }

            guard let presentingVC = viewController else {
                NSLog("[Aviation] VideoView.enterFullscreen — no UIViewController in responder chain")
                return
            }

            // Create AVPlayerViewController for fullscreen
            let playerVC = AVPlayerViewController()
            playerVC.player = player
            playerVC.modalPresentationStyle = .fullScreen

            // Set up delegate to handle interactive dismissal (swipe-down)
            let delegate = FullscreenDelegate()
            delegate.onDismiss = { [weak self] in
                guard let self, _isFullscreen else { return }
                _isFullscreen = false
                // Re-attach player to our layer
                videoView.playerLayer.player = player
                fullscreenPlayerVC = nil
                fullscreenDelegate = nil
                onFullscreenExit()
            }
            playerVC.presentationController?.delegate = delegate
            fullscreenDelegate = delegate

            fullscreenPlayerVC = playerVC

            presentingVC.present(playerVC, animated: true) { [weak self] in
                guard let self else { return }
                _isFullscreen = true
                onFullscreenEnter()
            }
        }
    }

    func exitFullscreen() throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard _isFullscreen else { return }

            guard let playerVC = fullscreenPlayerVC else {
                _isFullscreen = false
                return
            }

            let player = playerVC.player

            playerVC.dismiss(animated: true) { [weak self] in
                guard let self else { return }
                _isFullscreen = false
                // Re-attach the player to our inline layer
                if let player {
                    videoView.playerLayer.player = player
                }
                fullscreenPlayerVC = nil
                fullscreenDelegate = nil
                onFullscreenExit()
            }
        }
    }

    // MARK: - Private

    private func applyResizeMode() {
        // Called from main (dispatched by resizeMode setter).
        switch _resizeMode {
        case .contain:
            videoView.playerLayer.videoGravity = .resizeAspect
        case .cover:
            videoView.playerLayer.videoGravity = .resizeAspectFill
        case .stretch:
            videoView.playerLayer.videoGravity = .resize
        }
    }

    private func updatePipController() {
        // Called from main (dispatched by pipEnabled setter).
        if _pipEnabled, let player = videoView.playerLayer.player {
            observePlayerForPip(player)
        } else {
            teardownPipObservations()
            teardownPipController()
        }
    }

    // MARK: - Lazy PiP observation

    /// Observe the player's currentItem and the item's status. When an item
    /// reaches .readyToPlay, create the PiP controller. This handles:
    /// - Player attached before any item is loaded (currentItem nil)
    /// - Player attached during loading (item status .unknown)
    /// - Track changes (currentItem fires, new item observed)
    private func observePlayerForPip(_ player: AVPlayer) {
        teardownPipObservations()

        if #available(iOS 26, *) {
            observePlayerForPipWithObservation(player)
        } else {
            observePlayerForPipWithKVO(player)
        }
    }

    // MARK: iOS 26+ Observation path

    @available(iOS 26, *)
    private func observePlayerForPipWithObservation(_ player: AVPlayer) {
        pipObservationTask = Task { @MainActor [weak self] in
            // Track currentItem changes in a loop.
            var lastItem: AVPlayerItem? = player.currentItem
            // Handle the initial value
            self?.onCurrentItemReady(player: player)

            while !Task.isCancelled {
                await withCheckedContinuation { continuation in
                    withObservationTracking {
                        _ = player.currentItem
                    } onChange: {
                        continuation.resume()
                    }
                }
                guard !Task.isCancelled, let self else { break }
                let newItem = player.currentItem
                if newItem !== lastItem {
                    lastItem = newItem
                    onCurrentItemReady(player: player)
                }
            }
        }
    }

    /// Handle a currentItem change: if the item is ready, create PiP controller.
    /// If not yet ready, observe its status until it is (iOS 26+ path).
    @available(iOS 26, *)
    private func onCurrentItemReady(player: AVPlayer) {
        guard let item = player.currentItem else {
            teardownPipController()
            return
        }

        if item.status == .readyToPlay {
            tryCreatePipController()
            return
        }

        // Wait for the item to become ready in a child task.
        // The parent pipObservationTask cancellation will propagate here.
        Task { @MainActor [weak self] in
            while !Task.isCancelled {
                await withCheckedContinuation { continuation in
                    withObservationTracking {
                        _ = item.status
                    } onChange: {
                        continuation.resume()
                    }
                }
                guard !Task.isCancelled, let self else { break }
                if item.status == .readyToPlay {
                    tryCreatePipController()
                    break
                }
            }
        }
    }

    // MARK: KVO fallback path

    private func observePlayerForPipWithKVO(_ player: AVPlayer) {
        currentItemObservation = player.observe(
            \.currentItem, options: [.new, .initial]
        ) { [weak self] player, _ in
            DispatchQueue.main.async { [weak self] in
                self?.onCurrentItemChangedKVO(player: player)
            }
        }
    }

    private func onCurrentItemChangedKVO(player: AVPlayer) {
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil

        guard let item = player.currentItem else {
            teardownPipController()
            return
        }

        if item.status == .readyToPlay {
            tryCreatePipController()
            return
        }

        itemStatusObservation = item.observe(
            \.status, options: [.new]
        ) { [weak self] item, _ in
            let status = item.status
            DispatchQueue.main.async { [weak self] in
                if status == .readyToPlay {
                    self?.itemStatusObservation?.invalidate()
                    self?.itemStatusObservation = nil
                    self?.tryCreatePipController()
                }
            }
        }
    }

    private func tryCreatePipController() {
        guard _pipEnabled else { return }
        guard pipController == nil else { return }

        guard AVPictureInPictureController.isPictureInPictureSupported() else {
            NSLog("[Aviation] VideoView — PiP not supported")
            return
        }

        guard let player = videoView.playerLayer.player,
              let item = player.currentItem,
              item.status == .readyToPlay
        else {
            NSLog("[Aviation] VideoView — player/item not ready for PiP")
            return
        }

        guard let controller = AVPictureInPictureController(playerLayer: videoView.playerLayer) else {
            NSLog("[Aviation] VideoView — Failed to create PiP controller")
            return
        }

        controller.delegate = pipDelegate
        if #available(iOS 14.2, *) {
            controller.canStartPictureInPictureAutomaticallyFromInline = true
        }

        pipController = controller
        #if DEBUG
            NSLog("[Aviation] VideoView — PiP controller created")
        #endif
    }

    private func teardownPipObservations() {
        // Cancel iOS 26+ Observation task
        pipObservationTask?.cancel()
        pipObservationTask = nil

        // Invalidate KVO tokens (no-op if nil)
        currentItemObservation?.invalidate()
        currentItemObservation = nil
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
    }

    private func teardownPipController() {
        guard let pip = pipController else { return }
        if pip.isPictureInPictureActive, videoView.window != nil {
            pip.stopPictureInPicture()
        }
        pip.delegate = nil
        pipController = nil
    }

    // MARK: - Lifecycle

    deinit {
        // Cancel Observation task (Task.cancel() is thread-safe).
        pipObservationTask?.cancel()
        // KVO tokens auto-invalidate on dealloc. Defensive cleanup for PiP.
        let pip = pipController
        DispatchQueue.main.async {
            pip?.delegate = nil
        }
    }
}

// MARK: - PiP Delegate

private class PipDelegate: NSObject, AVPictureInPictureControllerDelegate {
    var onStart: (() -> Void)?
    var onStop: (() -> Void)?
    weak var sourceView: UIView?

    func pictureInPictureControllerWillStartPictureInPicture(
        _: AVPictureInPictureController
    ) {
        #if DEBUG
            NSLog("[Aviation] PiP — will start")
        #endif
    }

    func pictureInPictureControllerDidStartPictureInPicture(
        _: AVPictureInPictureController
    ) {
        #if DEBUG
            NSLog("[Aviation] PiP — did start")
        #endif
        onStart?()
    }

    func pictureInPictureControllerWillStopPictureInPicture(
        _: AVPictureInPictureController
    ) {
        #if DEBUG
            NSLog("[Aviation] PiP — will stop")
        #endif
    }

    func pictureInPictureControllerDidStopPictureInPicture(
        _: AVPictureInPictureController
    ) {
        #if DEBUG
            NSLog("[Aviation] PiP — did stop")
        #endif
        onStop?()
    }

    func pictureInPictureController(
        _: AVPictureInPictureController,
        restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
    ) {
        if let view = sourceView, view.window != nil {
            completionHandler(true)
        } else {
            completionHandler(false)
        }
    }
}

// MARK: - Fullscreen Delegate

/// Detects interactive dismissal (swipe-down) of the fullscreen AVPlayerViewController.
private class FullscreenDelegate: NSObject, UIAdaptivePresentationControllerDelegate {
    var onDismiss: (() -> Void)?

    func presentationControllerDidDismiss(
        _: UIPresentationController
    ) {
        #if DEBUG
            NSLog("[Aviation] Fullscreen — interactive dismiss")
        #endif
        onDismiss?()
    }
}
