import AVFoundation
import NitroModules

/**
 * HybridAudioSession — AVAudioSession wrapper.
 *
 * Manages the app's audio environment: category, mode, activation,
 * interruption handling, and route change notifications.
 *
 * Threading:
 * configure() / activate() / deactivate() run inside Promise.async (background
 * thread). AVAudioSession methods are thread-safe per Apple docs. The readonly
 * state properties (isActive, currentCategory, currentMode) are mutated from
 * the Promise.async thread and read from the JS thread. This is a benign data
 * race on value types — worst case is a stale read. These properties are set
 * once during setup and rarely queried, so the risk is negligible.
 *
 * Observation: NotificationCenter only. No KVO.
 */
class HybridAudioSession: HybridAudioSessionSpec {
    // MARK: - HybridObject

    var memorySize: Int {
        MemoryLayout<HybridAudioSession>.size
    }

    // MARK: - Private state

    private let session = AVAudioSession.sharedInstance()
    private var interruptionObserver: NSObjectProtocol?
    private var routeChangeObserver: NSObjectProtocol?

    /// Callbacks registered from JS
    private var interruptionCallback: ((_ began: Bool, _ shouldResume: Bool) -> Void)?
    private var routeChangeCallback: ((_ reason: RouteChangeReason, _ previousRoute: String) -> Void)?

    // MARK: - Protocol properties (readonly)

    private(set) var isActive: Bool = false
    private(set) var currentCategory: AudioSessionCategory = .soloambient
    private(set) var currentMode: AudioSessionMode = .default

    override init() {
        // Observers live for the session's lifetime, independent of
        // activate/deactivate cycles: interruptions can begin or end while
        // inactive (a call arriving during a pause must still report its end),
        // and re-registering per cycle risks missing events across the seam.
        super.init()
        setupObservers()
    }

    // MARK: - Protocol methods

    func configure(config: AudioSessionConfig) throws -> Promise<Void> {
        Promise.async { [self] in
            var categoryOptions: AVAudioSession.CategoryOptions = []
            if config.mixWithOthers == true { categoryOptions.insert(.mixWithOthers) }
            if config.duckOthers == true { categoryOptions.insert(.duckOthers) }
            if config.allowBluetooth == true { categoryOptions.insert(.allowBluetoothA2DP) }
            if config.allowAirPlay == true { categoryOptions.insert(.allowAirPlay) }

            let avCategory = mapCategory(config.category)
            let avMode = mapMode(config.mode ?? .default)

            try session.setCategory(avCategory, mode: avMode, options: categoryOptions)
            currentCategory = config.category
            currentMode = config.mode ?? .default
        }
    }

    func activate() throws -> Promise<Void> {
        Promise.async { [self] in
            try session.setActive(true)
            isActive = true
        }
    }

    func deactivate() throws -> Promise<Void> {
        Promise.async { [self] in
            try session.setActive(false, options: .notifyOthersOnDeactivation)
            isActive = false
        }
    }

    func onInterruption(callback: @escaping (_ began: Bool, _ shouldResume: Bool) -> Void) throws {
        interruptionCallback = callback
    }

    func onRouteChange(callback: @escaping (_ reason: RouteChangeReason, _ previousRoute: String) -> Void) throws {
        routeChangeCallback = callback
    }

    // MARK: - NotificationCenter observers (NO KVO)

    private func setupObservers() {
        teardownObservers()

        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            self?.handleInterruption(notification)
        }

        routeChangeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            self?.handleRouteChange(notification)
        }
    }

    private func teardownObservers() {
        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            interruptionObserver = nil
        }
        if let observer = routeChangeObserver {
            NotificationCenter.default.removeObserver(observer)
            routeChangeObserver = nil
        }
    }

    // MARK: - Notification handlers

    private func handleInterruption(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue)
        else {
            return
        }

        let began = type == .began
        var shouldResume = false

        if type == .ended {
            if let optionsValue = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt {
                let options = AVAudioSession.InterruptionOptions(rawValue: optionsValue)
                shouldResume = options.contains(.shouldResume)
            }
        }

        interruptionCallback?(began, shouldResume)
    }

    private func handleRouteChange(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let reasonValue = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: reasonValue)
        else {
            return
        }

        let nitroReason: RouteChangeReason = switch reason {
        case .newDeviceAvailable: .newdeviceavailable
        case .oldDeviceUnavailable: .olddeviceunavailable
        case .categoryChange: .categorychange
        case .override: .override
        default: .unknown
        }

        let previousRoute = userInfo[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
        let previousPortName = previousRoute?.outputs.first?.portName ?? "unknown"

        routeChangeCallback?(nitroReason, previousPortName)
    }

    // MARK: - Enum mapping

    private func mapCategory(_ category: AudioSessionCategory) -> AVAudioSession.Category {
        switch category {
        case .ambient: .ambient
        case .soloambient: .soloAmbient
        case .playback: .playback
        case .playandrecord: .playAndRecord
        }
    }

    private func mapMode(_ mode: AudioSessionMode) -> AVAudioSession.Mode {
        switch mode {
        case .default: .default
        case .movieplayback: .moviePlayback
        case .spokenaudio: .spokenAudio
        case .voicechat: .voiceChat
        case .videochat: .videoChat
        }
    }

    // MARK: - Lifecycle

    deinit {
        teardownObservers()
    }
}
