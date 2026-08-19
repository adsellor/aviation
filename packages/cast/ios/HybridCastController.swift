import GoogleCast
import NitroModules
import UIKit

/**
 * HybridCastController — Nitro HybridObject implementing the CastController spec
 * for Google Cast on iOS.
 *
 * This bridge connects the TypeScript CastController interface to the native
 * Google Cast SDK (GCKCastContext, GCKSessionManager, GCKRemoteMediaClient).
 *
 * Session lifecycle callbacks (onSessionStarted, onSessionEnded, onDisconnected)
 * are wired via GCKSessionManagerListener. All callbacks dispatch on the main
 * thread via DispatchQueue.main.async — required for Nitro JSI crossing in
 * release builds.
 *
 * IMPORTANT: The owning HybridCastControllerFactory must hold a strong reference
 * to this object. Otherwise the GCKSessionManagerListener is silently deallocated
 * by ARC and session callbacks never fire.
 */
class HybridCastController: HybridCastControllerSpec {
    // MARK: - Engine binding

    /// Identity token for the engine's owner-keyed playback output.
    private let outputToken = NSObject()
    private var boundAttachment: AviationEngineAttachment?
    private lazy var outputBridge = CastPlaybackOutput(controller: self)

    func bindToEngine(engineId: String) throws {
        releaseBinding()
        guard let attachment = AviationEngineRegistry.attachment(engineId: engineId) else { return }
        boundAttachment = attachment
        // Records the engine only. The output is installed when a session
        // actually owns playback and removed the moment it does not: an
        // installed output REPLACES the local decoder, so leaving one in place
        // while disconnected swallows every command — the engine would never
        // load, never play, and sit in loading forever.
        if GCKCastContext.isSharedInstanceInitialized(),
           GCKCastContext.sharedInstance().sessionManager.currentCastSession != nil
        {
            installOutput()
        }
    }

    func unbindFromEngine() throws {
        releaseBinding()
    }

    fileprivate func installOutput() {
        boundAttachment?.installPlaybackOutput(withOwner: outputToken, output: outputBridge)
    }

    fileprivate func clearOutput() {
        boundAttachment?.clearPlaybackOutput(withOwner: outputToken)
    }

    private func releaseBinding() {
        clearOutput()
        boundAttachment = nil
    }

    // MARK: - Output command handling
    //
    // Each is a no-op without a session, so an installed-but-idle output cannot
    // swallow local playback.

    func outputLoad(uri: String, metadata: [String: String], startPositionMs: Double) {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let client = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient
        else { return }

        // The receiver already holds the queue from the session-start transfer,
        // so a load for an item it knows is a jump, not a replacement — loading
        // it fresh would discard the rest of the queue.
        // GCKMediaStatus exposes the queue by index rather than as an array.
        if let status = client.mediaStatus {
            for index in 0 ..< status.queueItemCount {
                guard let item = status.queueItem(at: index) else { continue }
                if item.mediaInformation.contentID == uri {
                    client.queueJumpToItem(withID: item.itemID)
                    return
                }
            }
        }

        let gckMetadata = GCKMediaMetadata(metadataType: .generic)
        if let title = metadata["title"] { gckMetadata.setString(title, forKey: kGCKMetadataKeyTitle) }
        if let artist = metadata["artist"] { gckMetadata.setString(artist, forKey: kGCKMetadataKeyArtist) }
        if let artwork = metadata["artworkUri"], let url = URL(string: artwork) {
            gckMetadata.addImage(GCKImage(url: url, width: 0, height: 0))
        }

        let builder = GCKMediaInformationBuilder(contentURL: URL(string: uri)!)
        builder.contentType = metadata["mimeType"] ?? "video/mp4"
        builder.streamType = .buffered
        builder.metadata = gckMetadata

        let options = GCKMediaLoadOptions()
        options.autoplay = true
        options.playPosition = startPositionMs / 1000.0
        client.loadMedia(builder.build(), with: options)
    }

    func outputCommand(_ body: (GCKRemoteMediaClient) -> Void) {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let client = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient
        else { return }
        body(client)
    }

    /// Reports receiver progress to the engine as a decoder time update, so the
    /// coordinator — and everything downstream of it — stays right while the
    /// receiver owns playback.
    func reportProgress(positionMs: Double, durationMs: Double) {
        let isLive = durationMs <= 0
        boundAttachment?.reportOutputTime(
            currentMs: positionMs,
            durationMs: durationMs,
            seekableStartMs: 0,
            seekableEndMs: isLive ? positionMs : durationMs,
            isLive: isLive
        )
    }

    /// Receiver playback state, as a decoder state change.
    ///
    /// `idle` is deliberately unmapped: a receiver reports it both before a load
    /// and after one finishes, so honouring it would drop the engine to idle on
    /// every transfer.
    func reportPlayerState(_ playerState: GCKMediaPlayerState) {
        let state: AviationOutputState?
        switch playerState {
        case .playing: state = .playing
        case .paused: state = .paused
        case .buffering: state = .buffering
        case .loading: state = .loading
        default: state = nil
        }
        if let state {
            boundAttachment?.reportOutputState(state.rawValue)
        }
    }

    // MARK: - HybridObject

    var memorySize: Int { MemoryLayout<HybridCastController>.size + 256 }

    // MARK: - Delegate bridge (NSObject required for GCK protocols)

    private lazy var _delegateBridge: CastControllerDelegateBridge = .init(controller: self)

    private var _listenerRegistered = false
    fileprivate var isReleased = false
    fileprivate var listenerGeneration = 0

    /// Receiver progress tick. Matches Android's addProgressListener period.
    private static let progressInterval: TimeInterval = 1.0

    /// Registers the delegate bridge as a GCKSessionManagerListener.
    /// Guards against double-registration and uninitialized GCKCastContext.
    func registerSessionListener() {
        guard !isReleased, !_listenerRegistered else { return }
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.add(_delegateBridge)
        _listenerRegistered = true
    }

    // MARK: - State

    var isConnected: Bool {
        guard GCKCastContext.isSharedInstanceInitialized() else { return false }
        return GCKCastContext.sharedInstance().sessionManager.hasConnectedCastSession()
    }

    var deviceName: String {
        guard GCKCastContext.isSharedInstanceInitialized() else { return "" }
        return GCKCastContext.sharedInstance().sessionManager.currentCastSession?.device.friendlyName ?? ""
    }

    // MARK: - Callbacks (fileprivate for delegate bridge access)

    fileprivate var _onSessionStarted: (() -> Void)?
    fileprivate var _onSessionEnded: (() -> Void)?
    fileprivate var _onDisconnected: (() -> Void)?

    // MARK: - Session event handler (called by delegate bridge)

    fileprivate func handleSessionStarted() {
        installOutput()
        guard !isReleased else { return }
        // Re-register remoteMediaClient listener for the new session
        if _onVolumeChanged != nil || _onMediaStatusUpdated != nil || _onQueueItemChanged != nil {
            unregisterRemoteMediaClientListener()
            registerRemoteMediaClientListener()
        }
        dispatchIfActive { $0._onSessionStarted?() }
    }

    fileprivate func dispatchIfActive(_ block: @escaping (HybridCastController) -> Void) {
        let generation = listenerGeneration
        DispatchQueue.main.async { [weak self] in
            guard let self, !isReleased, listenerGeneration == generation else { return }
            block(self)
        }
    }

    // MARK: - Discovery

    func startDiscovery() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().discoveryManager.startDiscovery()
    }

    func stopDiscovery() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().discoveryManager.stopDiscovery()
    }

    // MARK: - Media Control

    func loadMedia(uri: String, title: String?, imageUrl: String?, contentType: String?) throws -> Promise<Void> {
        guard GCKCastContext.isSharedInstanceInitialized() else {
            return Promise.resolved()
        }
        guard let contentURL = URL(string: uri) else {
            return Promise.resolved()
        }
        guard let remoteMediaClient = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient else {
            return Promise.resolved()
        }

        let metadata = GCKMediaMetadata(metadataType: .generic)
        if let title {
            metadata.setString(title, forKey: kGCKMetadataKeyTitle)
        }
        if let imageUrl, let url = URL(string: imageUrl) {
            metadata.addImage(GCKImage(url: url, width: 480, height: 270))
        }

        let builder = GCKMediaInformationBuilder(contentURL: contentURL)
        builder.contentType = contentType ?? "video/mp4"
        builder.streamType = .buffered
        builder.metadata = metadata
        let mediaInfo = builder.build()

        remoteMediaClient.loadMedia(mediaInfo)
        return Promise.resolved()
    }

    func pause() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.pause()
    }

    func play() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.play()
    }

    func seekTo(positionMs: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let options = GCKMediaSeekOptions()
        options.interval = positionMs / 1000.0
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.seek(with: options)
    }

    func stop() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.stop()
    }

    func disconnect() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.endSessionAndStopCasting(true)
    }

    func release() throws {
        isReleased = true
        listenerGeneration += 1
        releaseBinding()
        unregisterRemoteMediaClientListener()
        if _listenerRegistered, GCKCastContext.isSharedInstanceInitialized() {
            GCKCastContext.sharedInstance().sessionManager.remove(_delegateBridge)
        }
        _listenerRegistered = false
        _onSessionStarted = nil
        _onSessionEnded = nil
        _onDisconnected = nil
        _onVolumeChanged = nil
        _onMediaStatusUpdated = nil
        _onQueueItemChanged = nil
        _onProgressUpdated = nil
        _lastCastItemId = 0
    }

    // MARK: - Session Callbacks

    func onSessionStarted(callback: @escaping () -> Void) throws {
        _onSessionStarted = callback
        registerSessionListener()
    }

    func onSessionEnded(callback: @escaping () -> Void) throws {
        _onSessionEnded = callback
        registerSessionListener()
    }

    func onDisconnected(callback: @escaping () -> Void) throws {
        _onDisconnected = callback
        registerSessionListener()
    }

    // MARK: - Volume Control

    fileprivate var _onVolumeChanged: ((_ volume: Double, _ muted: Bool) -> Void)?
    private var _remoteMediaClientListenerRegistered = false
    private var registeredRemoteMediaClient: GCKRemoteMediaClient?

    var currentVolume: Double {
        guard GCKCastContext.isSharedInstanceInitialized() else { return 0.0 }
        guard let mediaStatus = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.mediaStatus else { return 0.0 }
        return Double(mediaStatus.volume)
    }

    var isMuted: Bool {
        guard GCKCastContext.isSharedInstanceInitialized() else { return false }
        guard let mediaStatus = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.mediaStatus else { return false }
        return mediaStatus.isMuted
    }

    func setVolume(level: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let clamped = max(0.0, min(1.0, level))
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.setStreamVolume(Float(clamped))
    }

    func setMuted(muted: Bool) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.setStreamMuted(muted)
    }

    func setDeviceVolume(level: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let clamped = max(0.0, min(1.0, level))
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.setDeviceVolume(Float(clamped))
    }

    func onVolumeChanged(callback: @escaping (_ volume: Double, _ muted: Bool) -> Void) throws {
        _onVolumeChanged = callback
        registerRemoteMediaClientListener()
    }

    private func registerRemoteMediaClientListener() {
        guard !isReleased, !_remoteMediaClientListenerRegistered else { return }
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let client = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient else { return }
        client.add(_delegateBridge)
        registeredRemoteMediaClient = client
        _remoteMediaClientListenerRegistered = true
        startProgressTimer()
    }

    private func unregisterRemoteMediaClientListener() {
        registeredRemoteMediaClient?.remove(_delegateBridge)
        registeredRemoteMediaClient = nil
        _remoteMediaClientListenerRegistered = false
        stopProgressTimer()
    }

    // MARK: - Progress

    fileprivate var _onProgressUpdated: ((_ positionMs: Double, _ durationMs: Double) -> Void)?
    private var progressTimer: Timer?

    func onProgressUpdated(callback: @escaping (_ positionMs: Double, _ durationMs: Double) -> Void) throws {
        _onProgressUpdated = callback
        registerRemoteMediaClientListener()
    }

    /// GCKRemoteMediaClient exposes approximateStreamPosition but no progress
    /// callback, so parity with Android's addProgressListener means driving the
    /// tick ourselves. Scheduled in .common mode so it survives scroll tracking.
    private func startProgressTimer() {
        DispatchQueue.main.async { [weak self] in
            guard let self, !isReleased, progressTimer == nil else { return }
            let timer = Timer(timeInterval: Self.progressInterval, repeats: true) { [weak self] _ in
                self?.emitProgress()
            }
            RunLoop.main.add(timer, forMode: .common)
            progressTimer = timer
        }
    }

    private func stopProgressTimer() {
        DispatchQueue.main.async { [weak self] in
            self?.progressTimer?.invalidate()
            self?.progressTimer = nil
        }
    }

    /// release() stops the timer, but a controller dropped without it would
    /// leave a repeating timer on the run loop. Timers must be invalidated on
    /// the thread that scheduled them, so capture it rather than touching self.
    deinit {
        let timer = progressTimer
        DispatchQueue.main.async { timer?.invalidate() }
    }

    private func emitProgress() {
        guard !isReleased, _onProgressUpdated != nil else { return }
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let client = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient,
              let mediaStatus = client.mediaStatus
        else { return }

        let positionMs = Double(client.approximateStreamPosition()) * 1000.0
        // Live streams report a non-finite duration; normalise to 0 like Android.
        let duration = mediaStatus.mediaInformation?.streamDuration ?? 0
        let durationMs = duration.isFinite && duration > 0 ? duration * 1000.0 : 0

        reportProgress(positionMs: positionMs, durationMs: durationMs)
        dispatchIfActive { $0._onProgressUpdated?(positionMs, durationMs) }
    }

    // MARK: - Queue Management

    func loadQueue(items: [CastMediaItem], startIndex: Double, startPositionMs: Double) throws -> Promise<Void> {
        guard GCKCastContext.isSharedInstanceInitialized() else {
            return Promise.resolved()
        }
        guard let remoteMediaClient = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient else {
            return Promise.resolved()
        }

        var queueItems: [GCKMediaQueueItem] = []
        for item in items {
            guard let contentURL = URL(string: item.uri) else { continue }

            let metadata = GCKMediaMetadata(metadataType: .generic)
            if let title = item.title {
                metadata.setString(title, forKey: kGCKMetadataKeyTitle)
            }
            if let imageUrl = item.imageUrl, let url = URL(string: imageUrl) {
                metadata.addImage(GCKImage(url: url, width: 480, height: 270))
            }

            let builder = GCKMediaInformationBuilder(contentURL: contentURL)
            builder.contentType = item.contentType ?? "video/mp4"
            builder.streamType = .buffered
            builder.metadata = metadata
            let mediaInfo = builder.build()

            let queueItem = GCKMediaQueueItem(mediaInformation: mediaInfo, autoplay: true, startTime: 0, preloadTime: 10.0, activeTrackIDs: nil, customData: nil)
            queueItems.append(queueItem)
        }

        let options = GCKMediaQueueLoadOptions()
        options.startIndex = UInt(startIndex)
        options.playPosition = startPositionMs / 1000.0
        options.repeatMode = .off

        remoteMediaClient.queueLoad(queueItems, with: options)
        return Promise.resolved()
    }

    func queueNext() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.queueNextItem()
    }

    func queuePrev() throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.queuePreviousItem()
    }

    func setRepeatMode(mode: CastRepeatMode) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let mappedMode: GCKMediaRepeatMode = switch mode {
        case .off:
            .off
        case .one:
            .single
        case .all:
            .all
        }
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.queueSetRepeatMode(mappedMode)
    }

    func insertQueueItem(item: CastMediaItem, beforeItemId: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let remoteMediaClient = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient else { return }
        guard let contentURL = URL(string: item.uri) else { return }

        let metadata = GCKMediaMetadata(metadataType: .generic)
        if let title = item.title {
            metadata.setString(title, forKey: kGCKMetadataKeyTitle)
        }
        if let imageUrl = item.imageUrl, let url = URL(string: imageUrl) {
            metadata.addImage(GCKImage(url: url, width: 480, height: 270))
        }

        let builder = GCKMediaInformationBuilder(contentURL: contentURL)
        builder.contentType = item.contentType ?? "video/mp4"
        builder.streamType = .buffered
        builder.metadata = metadata
        let mediaInfo = builder.build()

        let queueItem = GCKMediaQueueItem(mediaInformation: mediaInfo, autoplay: true, startTime: 0, preloadTime: 10.0, activeTrackIDs: nil, customData: nil)

        if beforeItemId > 0 {
            remoteMediaClient.queueInsert(queueItem, beforeItemWithID: UInt(beforeItemId))
        } else {
            remoteMediaClient.queueInsertAndPlay(queueItem, beforeItemWithID: kGCKMediaQueueInvalidItemID)
        }
    }

    func removeQueueItem(itemId: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let remoteMediaClient = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient else { return }
        remoteMediaClient.queueRemoveItems(withIDs: [NSNumber(value: UInt(itemId))])
    }

    func reorderQueueItems(itemIds: [Double], beforeItemId: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        guard let remoteMediaClient = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient else { return }
        let mappedIds = itemIds.map { NSNumber(value: UInt($0)) }
        let targetId: UInt = beforeItemId > 0 ? UInt(beforeItemId) : kGCKMediaQueueInvalidItemID
        remoteMediaClient.queueReorderItems(withIDs: mappedIds, insertBeforeItemWithID: targetId)
    }

    // MARK: - Auto-advance detection

    fileprivate var _lastCastItemId: UInt = 0
    fileprivate var _onQueueItemChanged: ((_ itemId: Double) -> Void)?

    func onQueueItemChanged(callback: @escaping (_ itemId: Double) -> Void) throws {
        _onQueueItemChanged = callback
        registerRemoteMediaClientListener()
    }

    // MARK: - Media Status

    fileprivate var _onMediaStatusUpdated: ((_ status: CastMediaStatus) -> Void)?

    func onMediaStatusUpdated(callback: @escaping (_ status: CastMediaStatus) -> Void) throws {
        _onMediaStatusUpdated = callback
        registerRemoteMediaClientListener()
    }

    func setPlaybackRate(rate: Double) throws {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let clamped = max(0.5, min(2.0, rate))
        GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.setPlaybackRate(Float(clamped))
    }

    // MARK: - Position

    var currentPositionMs: Double {
        guard GCKCastContext.isSharedInstanceInitialized() else { return 0.0 }
        let position = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.approximateStreamPosition() ?? 0
        return Double(position) * 1000.0
    }
}

// MARK: - NSObject delegate bridge for GCK protocols

//
// GCKSessionManagerListener and GCKRemoteMediaClientListener are ObjC protocols
// requiring NSObject conformance. Nitro HybridObjects are C++ classes and cannot
// inherit from NSObject. This bridge object holds a weak reference back to the
// controller and forwards all delegate calls.

class CastControllerDelegateBridge: NSObject, GCKSessionManagerListener, GCKRemoteMediaClientListener {
    weak var controller: HybridCastController?

    init(controller: HybridCastController) {
        self.controller = controller
        super.init()
    }

    // MARK: - GCKSessionManagerListener

    func sessionManager(_: GCKSessionManager,
                        didStart _: GCKCastSession)
    {
        guard controller?.isReleased == false else { return }
        controller?.handleSessionStarted()
    }

    func sessionManager(_: GCKSessionManager,
                        didResume _: GCKCastSession)
    {
        guard controller?.isReleased == false else { return }
        controller?.handleSessionStarted()
    }

    func sessionManager(_: GCKSessionManager,
                        didEnd _: GCKCastSession, withError _: Error?)
    {
        controller?.clearOutput()
        controller?.dispatchIfActive {
            $0._onSessionEnded?()
        }
    }

    func sessionManager(_: GCKSessionManager,
                        didFailToStart _: GCKCastSession, withError _: Error)
    {
        controller?.clearOutput()
        controller?.dispatchIfActive {
            $0._onDisconnected?()
        }
    }

    func sessionManager(_: GCKSessionManager,
                        didSuspend _: GCKCastSession, with _: GCKConnectionSuspendReason)
    {
        controller?.clearOutput()
        controller?.dispatchIfActive {
            $0._onDisconnected?()
        }
    }

    // MARK: - GCKRemoteMediaClientListener

    func remoteMediaClient(_: GCKRemoteMediaClient, didUpdate mediaStatus: GCKMediaStatus?) {
        guard let mediaStatus, let controller else { return }
        guard !controller.isReleased else { return }

        controller.reportPlayerState(mediaStatus.playerState)

        // Volume callback
        let volume = Double(mediaStatus.volume)
        let muted = mediaStatus.isMuted
        controller.dispatchIfActive {
            $0._onVolumeChanged?(volume, muted)
        }

        // Media status callback
        let mappedStatus: CastMediaStatus = switch mediaStatus.playerState {
        case .playing:
            .playing
        case .paused:
            .paused
        case .buffering:
            .buffering
        case .loading:
            .loading
        default:
            .idle
        }
        controller.dispatchIfActive {
            $0._onMediaStatusUpdated?(mappedStatus)
        }

        // Auto-advance detection
        let currentItemId = mediaStatus.currentItemID
        if currentItemId != controller._lastCastItemId, currentItemId != kGCKMediaQueueInvalidItemID {
            controller._lastCastItemId = currentItemId
            controller.dispatchIfActive {
                $0._onQueueItemChanged?(Double(currentItemId))
            }
        }
    }
}

// MARK: - ObjC bridge for the engine's playback output

/// Crosses the ObjC boundary on the controller's behalf.
///
/// `HybridCastController` cannot conform to `AviationPlaybackOutput` directly:
/// it is a Nitro spec subclass, and the engine holds its output strongly, which
/// would retain the controller past `release()`. This holds the controller
/// weakly instead.
final class CastPlaybackOutput: NSObject, AviationPlaybackOutput {
    private weak var controller: HybridCastController?

    init(controller: HybridCastController) {
        self.controller = controller
    }

    func outputLoad(withUri uri: String, metadata: [String: String], startPositionMs: Double) {
        controller?.outputLoad(uri: uri, metadata: metadata, startPositionMs: startPositionMs)
    }

    func outputPlay() { controller?.outputCommand { $0.play() } }
    func outputPause() { controller?.outputCommand { $0.pause() } }
    func outputSeek(to positionMs: Double) {
        controller?.outputCommand { client in
            let options = GCKMediaSeekOptions()
            options.interval = positionMs / 1000.0
            client.seek(with: options)
        }
    }

    func outputStop() { controller?.outputCommand { $0.stop() } }
    func outputSetRate(_ rate: Double) {
        controller?.outputCommand { $0.setPlaybackRate(Float(max(0.5, min(2.0, rate)))) }
    }

    func outputSetVolume(_ volume: Double) {
        controller?.outputCommand { $0.setStreamVolume(Float(max(0.0, min(1.0, volume)))) }
    }

    func outputSetMuted(_ muted: Bool) {
        controller?.outputCommand { $0.setStreamMuted(muted) }
    }
}
