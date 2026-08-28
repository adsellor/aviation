import AVFoundation
import Foundation
import NitroModules

final class HybridRecorder: HybridRecorderSpec {
    private enum Defaults {
        static let sampleRate: Double = 16000
        static let channels: Double = 1
        static let bitrate = 24000
        static let minFreeBytes: Int64 = 16 * 1024 * 1024
        static let peaksPerSecond: Double = 20
        static let historySeconds: Double = 2
        static let levelIntervalFrames: Double = 0.1
    }

    // MARK: - State

    /// Every lifecycle transition runs here. The capture thread may *request*
    /// a finalize but never performs one, so exactly one flow can finish a
    /// recording no matter which path triggers it.
    private let lifecycle = DispatchQueue(label: "com.margelo.aviation.recorder.lifecycle")

    /// Shared with the capture tap, so guarded rather than bare — see Guarded.swift.
    @Guarded private var finalizing = false

    @Guarded private var _state: RecorderState = .idle

    // Session snapshot taken at capture start and restored at teardown.
    // AVAudioEngine's input tap only produces data in a record-capable
    // category, but leaving that category installed after capture silently
    // changes routing/volume for every player in the process — the app's
    // pre-recording configuration must win once we're done.
    private var savedCategory: AVAudioSession.Category?
    private var savedOptions: AVAudioSession.CategoryOptions = []
    private var savedMode: AVAudioSession.Mode?

    // Engines this recorder paused at start; resumed on every stop path.
    @Guarded private var pausedReceipts: [AviationPauseReceipt] = []
    var state: RecorderState { _state }

    private var engine: AVAudioEngine?
    private var converter: AVAudioConverter?
    private var targetFormat: AVAudioFormat?
    private var writer: RecordingWriter?
    private var ring: FrameRing?
    private var peaks: PeakAccumulator?
    private var journal: RecordingJournal?

    private var recordingId = ""
    private var createdAtEpochMs: Double = 0
    /// Written by the capture tap, read by the lifecycle queue.
    @Guarded private var framesCaptured: Int64 = 0
    @Guarded private var framesAtLevelEmit: Int64 = 0
    @Guarded private var framesAtJournalWrite: Int64 = 0
    private var maxFrames: Int64 = 0
    private var minFreeBytes = Defaults.minFreeBytes
    private var gaps: [RecordingGap] = []
    @Guarded private var pauseStartFrame: Int64 = 0
    private var pauseStartedAt: Date?
    private var pendingGapReason: RecorderGapReason?
    private var interruptionToken: NSNumber?
    private var encoding: RecorderEncoding = .float32
    private var destinationDirectory: URL?
    @Guarded private var framesAtStorageCheck: Int64 = 0
    private var lastResult: Recording?

    /// A finalize that threw, so a retry reports it rather than "idle".
    private var lastFailure: Error?

    /// Single-slot callbacks with generation-stamped unsubscribes: installing a
    /// new callback supersedes the old one, and the superseded unsubscribe is a
    /// no-op rather than clearing its replacement.
    private var framesCallback: ((ArrayBuffer, Double) -> Void)?
    private var framesGeneration = 0
    private var eventCallback: ((RecorderEvent) -> Void)?
    private var eventGeneration = 0

    private var boundAttachment: AviationEngineAttachment?

    /// Identity token for the engine's command guard, which keys owners by
    /// NSObject. HybridRecorder is not one.
    private let guardToken = NSObject()

    // MARK: - Lifecycle

    func start(options: RecordingOptions) throws -> Promise<Void> {
        Promise.async { [self] in
            // Outside the lifecycle queue on purpose: this can show a system
            // dialog, and blocking the queue on the user would stall stop().
            try requireMicrophonePermission()
            // Capture competes with playback for the microphone; library
            // policy is pause-on-record, resume-on-stop (policy-gated).
            let receipts = AviationEngineRegistry.pausePlayingEngines()
            pausedReceipts = receipts
            do {
                try lifecycle.sync { try beginCapture(options: options) }
            } catch {
                AviationEngineRegistry.resumeEngines(receipts)
                pausedReceipts = []
                throw error
            }
        }
    }

    private func requireMicrophonePermission() throws {
        let semaphore = DispatchSemaphore(value: 0)
        var granted = false

        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission { allowed in
                granted = allowed
                semaphore.signal()
            }
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission { allowed in
                granted = allowed
                semaphore.signal()
            }
        }

        semaphore.wait()
        guard granted else { throw RecorderError.permissionDenied }
    }

    private func beginCapture(options: RecordingOptions) throws {
        guard _state == .idle else {
            throw RecorderError.busy(String(describing: _state))
        }

        let destination = URL(fileURLWithPath: options.destination)

        // Capture needs a record-capable category; remember the app's
        // current configuration so finishCapture can restore it verbatim.
        let session = AVAudioSession.sharedInstance()
        savedCategory = session.category
        savedOptions = session.categoryOptions
        savedMode = session.mode
        #if DEBUG
            NSLog("[AviationRecorder] capture start: saved %@", "\(savedCategory!.rawValue)/\(savedOptions.rawValue)/\(savedMode?.rawValue ?? "-")")
        #endif

        // Everything past this point assumes the record-capable category is
        // installed. Any throw must roll the session back: leaving
        // .playAndRecord installed silently reroutes every player in the
        // process, AND the next successful start() would snapshot the
        // polluted state as the "original" configuration — making the
        // damage permanent across stop-time restores.
        do {
            if session.category != .playAndRecord {
                try session.setMode(.default)
                try session.setCategory(
                    .playAndRecord,
                    options: [.defaultToSpeaker, .allowBluetoothA2DP]
                )
                try session.setActive(true)
            }
            try beginCapturePipeline(options: options, destination: destination)
        } catch {
            restoreSessionConfiguration()
            throw error
        }
    }

    /// Session-mutating tail of capture setup. Runs with the record-capable
    /// category already installed; any throw unwinds into beginCapture's
    /// rollback.
    private func beginCapturePipeline(options: RecordingOptions, destination: URL) throws {
        let sampleRate = options.sampleRate ?? Defaults.sampleRate
        let channels = options.channels ?? Defaults.channels
        let container = options.container ?? .aac
        encoding = options.encoding ?? .float32
        minFreeBytes = Int64(options.minFreeBytes ?? Double(Defaults.minFreeBytes))

        let directory = destination.deletingLastPathComponent()
        destinationDirectory = directory
        try preflightStorage(at: directory)

        let engine = AVAudioEngine()
        let input = engine.inputNode
        let hardwareFormat = input.outputFormat(forBus: 0)
        guard hardwareFormat.sampleRate > 0, hardwareFormat.channelCount > 0 else {
            throw RecorderError.inputUnavailable
        }

        // Interleaved on purpose: a planar buffer hands out one pointer per
        // channel, and the ring, peaks and onFrames paths all take a single
        // pointer — so a planar target would silently observe channel 0 only.
        guard let target = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: sampleRate,
            channels: AVAudioChannelCount(channels),
            interleaved: true
        ) else {
            throw RecorderError.unsupportedFormat(sampleRate, channels)
        }

        if hardwareFormat != target {
            guard let converter = AVAudioConverter(from: hardwareFormat, to: target) else {
                throw RecorderError.unsupportedFormat(sampleRate, channels)
            }
            converter.sampleRateConverterQuality = AVAudioQuality.high.rawValue
            self.converter = converter
        }

        writer = try makeWriter(container: container, destination: destination, format: target, options: options)
        targetFormat = target
        ring = FrameRing(capacity: Int(sampleRate * Defaults.historySeconds) * Int(channels))
        peaks = PeakAccumulator(
            sampleRate: sampleRate,
            peaksPerSecond: Defaults.peaksPerSecond,
            channels: Int(channels)
        )

        recordingId = UUID().uuidString
        createdAtEpochMs = Date().timeIntervalSince1970 * 1000
        framesCaptured = 0
        framesAtLevelEmit = 0
        framesAtJournalWrite = 0
        framesAtStorageCheck = 0
        pauseStartedAt = nil
        pendingGapReason = nil
        gaps = []
        lastResult = nil
        lastFailure = nil
        maxFrames = Int64((options.maxDurationSeconds ?? 0) * sampleRate)

        journal = RecordingJournal(
            id: recordingId,
            destination: destination.path,
            container: String(describing: container),
            sampleRate: sampleRate,
            channels: channels,
            createdAtEpochMs: createdAtEpochMs,
            frameCount: 0
        )
        journal?.save()

        let tapSize = AVAudioFrameCount(hardwareFormat.sampleRate * 0.1)
        input.installTap(onBus: 0, bufferSize: tapSize, format: hardwareFormat) { [weak self] buffer, _ in
            self?.consume(buffer)
        }

        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            writer?.discard()
            journal?.remove()
            reset()
            throw RecorderError.inputUnavailable
        }

        interruptionToken = AviationInterruptionBroadcaster.addObserver { [weak self] began, shouldResume in
            self?.handleInterruption(began: began, shouldResume: shouldResume)
        }

        self.engine = engine
        finalizing = false
        _state = .recording
    }

    func stop() throws -> Promise<Recording> {
        Promise.async { [self] in
            try lifecycle.sync { try finishCapture(reason: .stopped) }
        }
    }

    func pause() throws {
        lifecycle.sync {
            guard _state == .recording else { return }
            engine?.pause()
            pauseStartFrame = framesCaptured
            pauseStartedAt = Date()
            pendingGapReason = .paused
            _state = .paused
        }
    }

    func resume() throws {
        lifecycle.sync {
            guard _state == .paused else { return }
            try? engine?.start()
            appendGap()
            _state = .recording
        }
    }

    // MARK: - Frame access

    func readFrames(into: ArrayBuffer) throws -> Double {
        guard let ring else { return 0 }
        let channels = Int(targetFormat?.channelCount ?? 1)

        if encoding == .int16 {
            let capacity = into.size / MemoryLayout<Int16>.size
            // Frames are interleaved, so only whole frames may be handed back —
            // a partial one would shift every later channel by one slot.
            let aligned = capacity - capacity % channels
            guard aligned > 0 else { return 0 }

            var scratch = [Float](repeating: 0, count: aligned)
            let count = scratch.withUnsafeMutableBufferPointer {
                ring.read(into: $0.baseAddress!, capacity: aligned)
            }
            let destination = UnsafeMutableRawPointer(into.data)
                .bindMemory(to: Int16.self, capacity: capacity)
            for index in 0 ..< count {
                destination[index] = Self.toInt16(scratch[index])
            }
            return Double(count / channels)
        }

        let capacity = into.size / MemoryLayout<Float>.size
        let destination = UnsafeMutableRawPointer(into.data)
            .bindMemory(to: Float.self, capacity: capacity)
        // Frames are interleaved, so only whole frames may be handed back —
        // a partial one would shift every later channel by one slot.
        let aligned = capacity - capacity % channels
        return Double(ring.read(into: destination, capacity: aligned) / channels)
    }

    private static func toInt16(_ sample: Float) -> Int16 {
        Int16(max(-1, min(1, sample)) * 32767)
    }

    func onFrames(
        callback: @escaping (ArrayBuffer, Double) -> Void
    ) throws -> () -> Void {
        framesGeneration += 1
        let generation = framesGeneration
        framesCallback = callback
        return { [weak self] in
            guard let self, framesGeneration == generation else { return }
            framesCallback = nil
        }
    }

    func onEvent(callback: @escaping (RecorderEvent) -> Void) throws -> () -> Void {
        eventGeneration += 1
        let generation = eventGeneration
        eventCallback = callback
        return { [weak self] in
            guard let self, eventGeneration == generation else { return }
            eventCallback = nil
        }
    }

    // MARK: - Engine binding

    /// Binds through core's engine attachment rather than sharing its state
    /// vocabulary: the recorder reads its own `_state` and translates at the
    /// port. Nothing here teaches playback what recording is, or vice versa.
    func bindToEngine(engineId: String) throws {
        lifecycle.sync {
            releaseBinding()

            guard let attachment = AviationEngineRegistry.attachment(engineId: engineId) else {
                return
            }
            boundAttachment = attachment

            attachment.installCommandGuard(withOwner: guardToken) { [weak self] command in
                guard let self else { return false }
                return command == AviationGuardedCommand.play.rawValue && _state == .recording
            }
        }
    }

    func unbindFromEngine() throws {
        lifecycle.sync { releaseBinding() }
    }

    private func releaseBinding() {
        boundAttachment?.clearCommandGuard(withOwner: guardToken)
        boundAttachment = nil
    }

    // MARK: - Capture

    private func consume(_ buffer: AVAudioPCMBuffer) {
        guard _state == .recording, !finalizing, let targetFormat else { return }

        let converted: AVAudioPCMBuffer
        if let converter {
            guard let output = convert(buffer, with: converter, to: targetFormat) else { return }
            converted = output
        } else {
            converted = buffer
        }

        guard let samples = converted.floatChannelData?[0] else { return }
        let frameCount = Int(converted.frameLength)
        guard frameCount > 0 else { return }

        // Interleaved target: one pointer, `channelCount` samples per frame.
        let sampleCount = frameCount * Int(targetFormat.channelCount)
        let firstFrameIndex = framesCaptured

        let overrunsBefore = ring?.overruns ?? 0
        ring?.write(samples, count: sampleCount)
        if let ring, ring.overruns != overrunsBefore {
            emit(RecorderEvent(type: .overrun, level: nil, bytesRemaining: nil, message: nil))
        }
        peaks?.append(samples, count: sampleCount)

        do {
            try writer?.write(converted)
        } catch {
            emit(RecorderEvent(type: .capturelost, level: nil, bytesRemaining: nil, message: error.localizedDescription))
            requestFinalize(reason: .capturelost)
            return
        }

        framesCaptured += Int64(frameCount)

        if let framesCallback {
            if encoding == .int16 {
                var converted = [Int16](repeating: 0, count: sampleCount)
                for index in 0 ..< sampleCount {
                    converted[index] = Self.toInt16(samples[index])
                }
                let bytes = sampleCount * MemoryLayout<Int16>.size
                converted.withUnsafeBufferPointer { buffer in
                    buffer.baseAddress!.withMemoryRebound(to: UInt8.self, capacity: bytes) { raw in
                        framesCallback(ArrayBuffer.copy(of: raw, size: bytes), Double(firstFrameIndex))
                    }
                }
            } else {
                let bytes = sampleCount * MemoryLayout<Float>.size
                samples.withMemoryRebound(to: UInt8.self, capacity: bytes) { raw in
                    framesCallback(ArrayBuffer.copy(of: raw, size: bytes), Double(firstFrameIndex))
                }
            }
        }

        emitLevelIfDue(sampleRate: targetFormat.sampleRate)
        persistJournalIfDue(sampleRate: targetFormat.sampleRate)
        if checkStorageIfDue(sampleRate: targetFormat.sampleRate) { return }

        if maxFrames > 0, framesCaptured >= maxFrames {
            requestFinalize(reason: .maxduration)
        }
    }

    private func convert(
        _ buffer: AVAudioPCMBuffer,
        with converter: AVAudioConverter,
        to format: AVAudioFormat
    ) -> AVAudioPCMBuffer? {
        let capacity = AVAudioFrameCount(
            Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate
        ) + 1
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
            return nil
        }

        var consumed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if consumed {
                status.pointee = .noDataNow
                return nil
            }
            consumed = true
            status.pointee = .haveData
            return buffer
        }

        return error == nil && output.frameLength > 0 ? output : nil
    }

    // MARK: - Finalize

    /// Hands a finalize off to the lifecycle queue. Called from the capture
    /// thread, which must never finalize inline.
    private func requestFinalize(reason: RecordingEndReason) {
        guard !finalizing else { return }
        finalizing = true
        lifecycle.async { [weak self] in
            _ = try? self?.finishCapture(reason: reason)
        }
    }

    /// The single finalize path. Whoever arrives first finishes the recording;
    /// everyone after gets the same result rather than a second finalize.
    private func finishCapture(reason: RecordingEndReason) throws -> Recording {
        // Every teardown path — stop, error finalize, device failure — hands
        // the paused transports back. defer() can neither swallow nor
        // reorder the thrown error.
        defer {
            let receipts = pausedReceipts
            pausedReceipts = []
            if !receipts.isEmpty {
                AviationEngineRegistry.resumeEngines(receipts)
            }
        }
        return try finishCaptureInternal(reason: reason)
    }

    private func finishCaptureInternal(reason: RecordingEndReason) throws -> Recording {
        if _state == .idle {
            if let lastResult { return lastResult }
            throw lastFailure ?? RecorderError.busy("idle")
        }
        finalizing = true

        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        // A stopped-but-loaded graph can keep the input audio-unit path
        // resident, which pins the record-time gain/route staging. Reset
        // releases it so the restored session takes effect immediately.
        engine?.reset()
        restoreSessionConfiguration()

        guard let writer, let targetFormat else {
            reset()
            throw RecorderError.io("no active recording")
        }

        // Always drop the writer/ring/peaks/journal references — a failed
        // finalize must not wedge the recorder or leak into the next start().
        defer { reset() }

        appendGap()

        let result: WriterResult
        do {
            result = try writer.finish()
        } catch {
            // The journal and the .part file stay put: pendingRecordings() can
            // still recover the audio next launch. Remember the failure so a
            // retry reports it instead of a misleading "idle".
            lastFailure = error
            throw error
        }
        let envelope = peaks?.finish() ?? Data()

        let recording = Recording(
            id: recordingId,
            uri: result.url.absoluteString,
            durationSeconds: Double(framesCaptured) / targetFormat.sampleRate,
            sampleRate: targetFormat.sampleRate,
            channels: Double(targetFormat.channelCount),
            byteSize: Double(result.byteSize),
            createdAtEpochMs: createdAtEpochMs,
            contentHash: result.contentHash,
            peaks: envelope.withUnsafeBytes { raw in
                ArrayBuffer.copy(of: raw.bindMemory(to: UInt8.self).baseAddress!, size: raw.count)
            },
            gaps: gaps,
            overruns: Double(ring?.overruns ?? 0),
            endedReason: reason
        )

        journal?.remove()
        lastResult = recording
        return recording
    }

    private func appendGap() {
        guard let startedAt = pauseStartedAt, let reason = pendingGapReason else { return }
        let elapsed = Date().timeIntervalSince(startedAt)
        let sampleRate = targetFormat?.sampleRate ?? 0
        gaps.append(RecordingGap(
            startFrame: Double(pauseStartFrame),
            frameCount: Double(max(Int64(elapsed * sampleRate), 0)),
            reason: reason
        ))
        pauseStartedAt = nil
        pendingGapReason = nil
    }

    private func handleInterruption(began: Bool, shouldResume _: Bool) {
        lifecycle.async { [self] in
            if began {
                guard _state == .recording else { return }
                engine?.pause()
                pauseStartFrame = framesCaptured
                pauseStartedAt = Date()
                pendingGapReason = .interruption
                _state = .interrupted
                emit(RecorderEvent(type: .interrupted, level: nil, bytesRemaining: nil, message: nil))
            } else {
                guard _state == .interrupted else { return }
                do {
                    try AVAudioSession.sharedInstance().setActive(true)
                    try engine?.start()
                } catch {
                    emit(RecorderEvent(
                        type: .capturelost,
                        level: nil,
                        bytesRemaining: nil,
                        message: error.localizedDescription
                    ))
                    _ = try? finishCapture(reason: .capturelost)
                    return
                }
                appendGap()
                _state = .recording
                emit(RecorderEvent(type: .resumed, level: nil, bytesRemaining: nil, message: nil))
            }
        }
    }

    private func reset() {
        AviationInterruptionBroadcaster.removeObserver(interruptionToken)
        interruptionToken = nil
        engine = nil
        converter = nil
        targetFormat = nil
        writer = nil
        ring = nil
        peaks = nil
        journal = nil
        destinationDirectory = nil
        _state = .idle
    }

    // MARK: - Helpers

    private func makeWriter(
        container: RecorderContainer,
        destination: URL,
        format: AVAudioFormat,
        options: RecordingOptions
    ) throws -> RecordingWriter {
        switch container {
        case .aac:
            try ADTSAACWriter(
                url: destination,
                sourceFormat: format,
                bitrate: Int(options.bitrate ?? Double(Defaults.bitrate))
            )
        case .caf, .wav:
            try PCMFileWriter(url: destination, format: format, container: container)
        }
    }

    private func freeBytes(at directory: URL) -> Int64 {
        let attributes = try? FileManager.default.attributesOfFileSystem(forPath: directory.path)
        return (attributes?[.systemFreeSize] as? NSNumber)?.int64Value ?? .max
    }

    private func preflightStorage(at directory: URL) throws {
        if freeBytes(at: directory) < minFreeBytes {
            throw RecorderError.outOfSpace(minFreeBytes)
        }
    }

    private func checkStorageIfDue(sampleRate: Double) -> Bool {
        guard let directory = destinationDirectory else { return false }
        guard framesCaptured - framesAtStorageCheck >= Int64(sampleRate) else { return false }
        framesAtStorageCheck = framesCaptured
        let free = freeBytes(at: directory)
        guard free < minFreeBytes else { return false }
        emit(RecorderEvent(
            type: .storagelow,
            level: nil,
            bytesRemaining: Double(free),
            message: nil
        ))
        requestFinalize(reason: .storagelow)
        return true
    }

    private func emitLevelIfDue(sampleRate: Double) {
        let interval = Int64(sampleRate * Defaults.levelIntervalFrames)
        guard framesCaptured - framesAtLevelEmit >= interval else { return }
        framesAtLevelEmit = framesCaptured
        emit(RecorderEvent(
            type: .level,
            level: Double(peaks?.lastLevel ?? 0),
            bytesRemaining: nil,
            message: nil
        ))
    }

    private func persistJournalIfDue(sampleRate: Double) {
        guard framesCaptured - framesAtJournalWrite >= Int64(sampleRate) else { return }
        framesAtJournalWrite = framesCaptured
        journal?.frameCount = Double(framesCaptured)
        journal?.save()
    }

    private func emit(_ event: RecorderEvent) {
        eventCallback?(event)
    }

    deinit {
        AviationInterruptionBroadcaster.removeObserver(interruptionToken)
        releaseBinding()
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        writer?.discard()
    }

    /// Put the session back exactly as the app had it before capture. Runs
    /// on every teardown path (stop/pause-end/error) via finishCapture.
    private func restoreSessionConfiguration() {
        guard let category = savedCategory else { return }
        let session = AVAudioSession.sharedInstance()
        #if DEBUG
            NSLog("[AviationRecorder] restore: target %@ | current %@ | outputs %@", "\(category.rawValue)/\(savedOptions.rawValue)/\(savedMode?.rawValue ?? "-")", "\(session.category.rawValue)/\(session.categoryOptions.rawValue)/\(session.mode.rawValue)", "\(session.currentRoute.outputs.map(\.portType.rawValue))")
        #endif
        do {
            try session.setMode(savedMode ?? .default)
            try session.setCategory(category, options: savedOptions)
            // Drop any record-time port override and force the route to
            // re-evaluate against the restored category.
            try session.overrideOutputAudioPort(.none)
            try session.setActive(true)
            #if DEBUG
                NSLog("[AviationRecorder] restore OK -> %@", "\(session.currentRoute.outputs.map(\.portType.rawValue))")
            #endif
        } catch {
            // Never silent again: a failed restore is the exact cause of
            // 'quiet forever' reports. Ungated on purpose — this must be
            // visible in the wild.
            NSLog("[AviationRecorder] RESTORE FAILED: %@ — leaving %@", String(describing: error), session.category.rawValue)
        }
        savedCategory = nil
        savedOptions = []
        savedMode = nil
    }
}
