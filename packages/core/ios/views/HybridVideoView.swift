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
 * Fullscreen uses window reparenting — the containerView is moved into a
 * fullscreen UIWindow, keeping the same AVPlayerLayer attached. No player
 * transfer, no pause.
 *
 * Threading contract:
 * All UIKit / AVPlayerLayer / AVPictureInPictureController mutations happen
 * on the main thread. The Nitro bridge calls methods from the JS thread;
 * methods that touch UIKit dispatch to main. Property getters return cached
 * values from backing fields (safe to read from any thread).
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
    private var _isNativeFullscreen: Bool = false
    private var fullscreenWindow: UIWindow?
    private var inlineSuperview: UIView?
    private var inlineConstraints: [NSLayoutConstraint] = []
    private weak var nativeFullscreenVC: AVPlayerViewController?

    // MARK: - Observation for lazy PiP and video track (KVO)

    private var currentItemObservation: NSKeyValueObservation?
    private var itemStatusObservation: NSKeyValueObservation?
    private var trackCurrentItemObservation: NSKeyValueObservation?
    private var trackItemStatusObservation: NSKeyValueObservation?

    // MARK: - Props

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

    private var _selectedVideoTrack = VideoTrackSelection(type: .auto, value: nil)
    var selectedVideoTrack: VideoTrackSelection {
        get { _selectedVideoTrack }
        set {
            _selectedVideoTrack = newValue
            DispatchQueue.main.async { [weak self] in
                self?.applyVideoTrackSelection()
            }
        }
    }

    private var _selectedSubtitleTrack = SubtitleTrackSelection(type: .auto, value: nil)
    var selectedSubtitleTrack: SubtitleTrackSelection {
        get { _selectedSubtitleTrack }
        set {
            _selectedSubtitleTrack = newValue
            DispatchQueue.main.async { [weak self] in
                self?.applySubtitleTrackSelection()
            }
        }
    }

    private var _selectedAudioTrack = AudioTrackSelection(type: .auto, value: nil)
    var selectedAudioTrack: AudioTrackSelection {
        get { _selectedAudioTrack }
        set {
            _selectedAudioTrack = newValue
            DispatchQueue.main.async { [weak self] in
                self?.applyAudioTrackSelection()
            }
        }
    }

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

            if _pipEnabled {
                observePlayerForPip(avPlayer)
            }

            observePlayerForTrackSelection(avPlayer)
        }
    }

    func detachEngine() throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            #if DEBUG
                NSLog("[Aviation] VideoView.detachEngine")
            #endif
            teardownPipObservations()
            trackCurrentItemObservation?.invalidate()
            trackCurrentItemObservation = nil
            trackItemStatusObservation?.invalidate()
            trackItemStatusObservation = nil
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

    // MARK: - Imperative Track Selection (bypasses Fabric props)

    func applyVideoTrack(selection: VideoTrackSelection) throws -> Void {
        _selectedVideoTrack = selection
        DispatchQueue.main.async { [weak self] in
            self?.applyVideoTrackSelection()
        }
    }

    func applySubtitleTrack(selection: SubtitleTrackSelection) throws -> Void {
        _selectedSubtitleTrack = selection
        DispatchQueue.main.async { [weak self] in
            self?.applySubtitleTrackSelection()
        }
    }

    func applyAudioTrack(selection: AudioTrackSelection) throws -> Void {
        _selectedAudioTrack = selection
        DispatchQueue.main.async { [weak self] in
            self?.applyAudioTrackSelection()
        }
    }

    func enterFullscreen(config: FullscreenConfig?) throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !_isFullscreen else { return }

            // Exit PiP if active (mutually exclusive)
            if let pip = pipController, pip.isPictureInPictureActive {
                pip.stopPictureInPicture()
            }

            guard let windowScene = containerView.window?.windowScene else {
                NSLog("[Aviation] VideoView.enterFullscreen — no windowScene")
                return
            }

            // Remember where we came from
            inlineSuperview = containerView.superview

            // Capture inline frame in screen coordinates
            let inlineFrame = containerView.convert(containerView.bounds, to: nil)

            // Create fullscreen window
            let fsWindow = UIWindow(windowScene: windowScene)
            fsWindow.windowLevel = .normal + 1
            fsWindow.backgroundColor = .black

            let fsVC = FullscreenViewController()
            fsVC.view.backgroundColor = .black
            fsWindow.rootViewController = fsVC
            fsWindow.makeKeyAndVisible()

            // Reparent containerView into fullscreen window, starting at inline position
            containerView.translatesAutoresizingMaskIntoConstraints = true
            containerView.frame = inlineFrame
            fsVC.view.addSubview(containerView)

            fullscreenWindow = fsWindow
            _isFullscreen = true

            UIView.animate(withDuration: 0.3, delay: 0, options: .curveEaseInOut) {
                self.containerView.frame = fsVC.view.bounds
            } completion: { _ in
                self.containerView.translatesAutoresizingMaskIntoConstraints = false
                NSLayoutConstraint.activate([
                    self.containerView.topAnchor.constraint(equalTo: fsVC.view.topAnchor),
                    self.containerView.bottomAnchor.constraint(equalTo: fsVC.view.bottomAnchor),
                    self.containerView.leadingAnchor.constraint(equalTo: fsVC.view.leadingAnchor),
                    self.containerView.trailingAnchor.constraint(equalTo: fsVC.view.trailingAnchor),
                ])
                self.onFullscreenEnter()
            }
        }
    }

    func exitFullscreen() throws {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard _isFullscreen else { return }

            if _isNativeFullscreen {
                exitNativeFullscreen()
                return
            }

            _isFullscreen = false

            // Compute where the inline view currently is in screen coords
            let targetFrame: CGRect
            if let inlineSuperview {
                targetFrame = inlineSuperview.convert(inlineSuperview.bounds, to: nil)
            } else {
                targetFrame = view.convert(view.bounds, to: nil)
            }

            // Switch to manual frames for animation
            containerView.translatesAutoresizingMaskIntoConstraints = true
            containerView.frame = fullscreenWindow?.rootViewController?.view.bounds ?? containerView.bounds

            UIView.animate(withDuration: 0.3, delay: 0, options: .curveEaseInOut) {
                self.containerView.frame = targetFrame
            } completion: { _ in
                // Reparent back into the original parent (self.view)
                self.containerView.translatesAutoresizingMaskIntoConstraints = false
                self.view.addSubview(self.containerView)
                NSLayoutConstraint.activate([
                    self.containerView.topAnchor.constraint(equalTo: self.view.topAnchor),
                    self.containerView.bottomAnchor.constraint(equalTo: self.view.bottomAnchor),
                    self.containerView.leadingAnchor.constraint(equalTo: self.view.leadingAnchor),
                    self.containerView.trailingAnchor.constraint(equalTo: self.view.trailingAnchor),
                ])

                self.fullscreenWindow?.isHidden = true
                self.fullscreenWindow = nil
                self.inlineSuperview = nil
                self.onFullscreenExit()
            }
        }
    }

    // MARK: - Native Fullscreen (AVPlayerViewController)

    /// Presents a native AVPlayerViewController modally with full system controls.
    /// On dismiss, auto-resumes playback if it was playing (AVPlayerViewController
    /// pauses on dismiss — this is unavoidable but the resume is instant).
    func enterNativeFullscreen() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !_isFullscreen else { return }

            guard let player = videoView.playerLayer.player else {
                NSLog("[Aviation] VideoView.enterNativeFullscreen — no player attached")
                return
            }

            // Exit PiP if active
            if let pip = pipController, pip.isPictureInPictureActive {
                pip.stopPictureInPicture()
            }

            // Find presenting VC
            guard let presentingVC = findViewController(from: containerView) else {
                NSLog("[Aviation] VideoView.enterNativeFullscreen — no UIViewController")
                return
            }

            let playerVC = AVPlayerViewController()
            playerVC.player = player
            playerVC.modalPresentationStyle = .fullScreen
            playerVC.updatesNowPlayingInfoCenter = false

            if #available(iOS 16.0, *) {
                playerVC.allowsVideoFrameAnalysis = false
            }

            nativeFullscreenVC = playerVC
            _isFullscreen = true
            _isNativeFullscreen = true

            presentingVC.present(playerVC, animated: true) { [weak self] in
                self?.onFullscreenEnter()
            }
        }
    }

    private func exitNativeFullscreen() {
        guard let playerVC = nativeFullscreenVC else {
            _isFullscreen = false
            _isNativeFullscreen = false
            return
        }

        let player = playerVC.player
        let wasPlaying = player?.rate != 0

        // Detach player before dismiss to minimize the pause window
        playerVC.player = nil

        playerVC.dismiss(animated: true) { [weak self] in
            guard let self else { return }
            _isFullscreen = false
            _isNativeFullscreen = false

            // Re-attach to our layer and auto-resume
            if let player {
                videoView.playerLayer.player = player
                if wasPlaying {
                    player.play()
                }
            }

            nativeFullscreenVC = nil
            onFullscreenExit()
        }
    }

    private func findViewController(from view: UIView) -> UIViewController? {
        var responder: UIResponder? = view
        while let r = responder {
            if let vc = r as? UIViewController { return vc }
            responder = r.next
        }
        return nil
    }

    // MARK: - Private

    private func observePlayerForTrackSelection(_ player: AVPlayer) {
        trackCurrentItemObservation?.invalidate()
        trackItemStatusObservation?.invalidate()
        trackCurrentItemObservation = player.observe(
            \.currentItem, options: [.new, .initial]
        ) { [weak self] player, _ in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                applyVideoTrackSelection()
                applySubtitleTrackSelection()
                applyAudioTrackSelection()

                // Observe the new item's status so subtitle/audio selection
                // is retried when the item transitions to readyToPlay.
                // Those methods guard on readyToPlay because AVMediaSelectionGroup
                // is only available after the asset is loaded.
                trackItemStatusObservation?.invalidate()
                trackItemStatusObservation = nil
                guard let item = player.currentItem,
                      item.status != .readyToPlay else { return }
                trackItemStatusObservation = item.observe(
                    \.status, options: [.new]
                ) { [weak self] item, _ in
                    guard item.status == .readyToPlay else { return }
                    DispatchQueue.main.async { [weak self] in
                        self?.trackItemStatusObservation?.invalidate()
                        self?.trackItemStatusObservation = nil
                        self?.applySubtitleTrackSelection()
                        self?.applyAudioTrackSelection()
                    }
                }
            }
        }
    }

    private func applyVideoTrackSelection() {
        guard let item = videoView.playerLayer.player?.currentItem else { return }

        switch _selectedVideoTrack.type {
        case .auto:
            item.preferredMaximumResolution = .zero
        case .disabled:
            item.preferredMaximumResolution = CGSize(width: 1, height: 1)
        case .resolution:
            let height = _selectedVideoTrack.value.flatMap { Int($0) } ?? 0
            item.preferredMaximumResolution = CGSize(width: Int.max, height: height)
        case .index:
            NSLog("[Aviation] VideoView — selectedVideoTrack 'index' is not supported on iOS (HLS). Use 'resolution' instead.")
        }
    }

    private func applySubtitleTrackSelection() {
        guard let item = videoView.playerLayer.player?.currentItem else { return }
        guard item.status == .readyToPlay else {
            // Item not ready yet — the item status KVO in
            // observePlayerForTrackSelection will retry once readyToPlay.
            return
        }

        guard let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .legible) else {
            #if DEBUG
            NSLog("[Aviation] VideoView — no legible media selection group (no subtitles available)")
            #endif
            return
        }

        switch _selectedSubtitleTrack.type {
        case .auto:
            item.selectMediaOptionAutomatically(in: group)
        case .disabled:
            // Deselect all subtitle options — hides subtitles
            item.select(nil, in: group)
        case .language:
            guard let lang = _selectedSubtitleTrack.value else {
                NSLog("[Aviation] VideoView — selectedSubtitleTrack 'language' requires a value (BCP-47 code)")
                return
            }
            let options = AVMediaSelectionGroup.mediaSelectionOptions(
                from: group.options,
                with: Locale(identifier: lang)
            )
            if let match = options.first {
                item.select(match, in: group)
            } else {
                NSLog("[Aviation] VideoView — no subtitle track found for language '\(lang)'")
            }
        case .index:
            guard let indexStr = _selectedSubtitleTrack.value,
                  let index = Int(indexStr) else {
                NSLog("[Aviation] VideoView — selectedSubtitleTrack 'index' requires a numeric value")
                return
            }
            if index >= 0 && index < group.options.count {
                item.select(group.options[index], in: group)
            } else {
                NSLog("[Aviation] VideoView — subtitle track index \(index) out of range (0..\(group.options.count - 1))")
            }
        }
    }

    private func applyAudioTrackSelection() {
        guard let item = videoView.playerLayer.player?.currentItem else { return }
        guard item.status == .readyToPlay else {
            return
        }

        guard let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible) else {
            #if DEBUG
            NSLog("[Aviation] VideoView — no audible media selection group (no audio tracks available)")
            #endif
            return
        }

        switch _selectedAudioTrack.type {
        case .auto:
            item.selectMediaOptionAutomatically(in: group)
        case .language:
            guard let lang = _selectedAudioTrack.value else {
                NSLog("[Aviation] VideoView — selectedAudioTrack 'language' requires a value (BCP-47 code)")
                return
            }
            let options = AVMediaSelectionGroup.mediaSelectionOptions(
                from: group.options,
                with: Locale(identifier: lang)
            )
            if let match = options.first {
                item.select(match, in: group)
            } else {
                NSLog("[Aviation] VideoView — no audio track found for language '\(lang)'")
            }
        case .index:
            guard let indexStr = _selectedAudioTrack.value,
                  let index = Int(indexStr) else {
                NSLog("[Aviation] VideoView — selectedAudioTrack 'index' requires a numeric value")
                return
            }
            if index >= 0 && index < group.options.count {
                item.select(group.options[index], in: group)
            } else {
                NSLog("[Aviation] VideoView — audio track index \(index) out of range (0..\(group.options.count - 1))")
            }
        }
    }

    private func applyResizeMode() {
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
        if _pipEnabled, let player = videoView.playerLayer.player {
            observePlayerForPip(player)
        } else {
            teardownPipObservations()
            teardownPipController()
        }
    }

    // MARK: - Lazy PiP observation

    private func observePlayerForPip(_ player: AVPlayer) {
        teardownPipObservations()

        currentItemObservation = player.observe(
            \.currentItem, options: [.new, .initial]
        ) { [weak self] player, _ in
            DispatchQueue.main.async { [weak self] in
                self?.onCurrentItemChanged(player: player)
            }
        }
    }

    private func onCurrentItemChanged(player: AVPlayer) {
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
        let pip = pipController
        DispatchQueue.main.async {
            pip?.delegate = nil
        }
    }
}

// MARK: - Fullscreen ViewController

/// Minimal view controller for the fullscreen window.
/// Hides status bar and supports all orientations.
private class FullscreenViewController: UIViewController {
    override var prefersStatusBarHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .allButUpsideDown }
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
