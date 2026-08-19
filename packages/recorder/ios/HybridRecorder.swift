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
            try lifecycle.sync { try beginCapture(options: options) }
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
        let sampleRate = options.sampleRate ?? Defaults.sampleRate
        let channels = options.channels ?? Defaults.channels
        let container = options.container ?? .aac
        minFreeBytes = Int64(options.minFreeBytes ?? Double(Defaults.minFreeBytes))

        try preflightStorage(at: destination.deletingLastPathComponent())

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
            _state = .paused
        }
    }

    func resume() throws {
        lifecycle.sync {
            guard _state == .paused else { return }
            try? engine?.start()
            gaps.append(RecordingGap(
                startFrame: Double(pauseStartFrame),
                frameCount: 0,
                reason: .paused
            ))
            _state = .recording
        }
    }

    // MARK: - Frame access

    func readFrames(into: ArrayBuffer) throws -> Double {
        guard let ring else { return 0 }
        let channels = Int(targetFormat?.channelCount ?? 1)
        let capacity = into.size / MemoryLayout<Float>.size
        let destination = UnsafeMutableRawPointer(into.data)
            .bindMemory(to: Float.self, capacity: capacity)
        // Frames are interleaved, so only whole frames may be handed back —
        // a partial one would shift every later channel by one slot.
        let aligned = capacity - capacity % channels
        return Double(ring.read(into: destination, capacity: aligned) / channels)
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

        ring?.write(samples, count: sampleCount)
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
            let bytes = sampleCount * MemoryLayout<Float>.size
            samples.withMemoryRebound(to: UInt8.self, capacity: bytes) { raw in
                framesCallback(ArrayBuffer.copy(of: raw, size: bytes), Double(firstFrameIndex))
            }
        }

        emitLevelIfDue(sampleRate: targetFormat.sampleRate)
        persistJournalIfDue(sampleRate: targetFormat.sampleRate)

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
        if _state == .idle {
            if let lastResult { return lastResult }
            throw lastFailure ?? RecorderError.busy("idle")
        }
        finalizing = true

        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()

        guard let writer, let targetFormat else {
            reset()
            throw RecorderError.io("no active recording")
        }

        // Always drop the writer/ring/peaks/journal references — a failed
        // finalize must not wedge the recorder or leak into the next start().
        defer { reset() }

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

    private func reset() {
        engine = nil
        converter = nil
        targetFormat = nil
        writer = nil
        ring = nil
        peaks = nil
        journal = nil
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

    private func preflightStorage(at directory: URL) throws {
        let attributes = try? FileManager.default.attributesOfFileSystem(forPath: directory.path)
        let free = (attributes?[.systemFreeSize] as? NSNumber)?.int64Value ?? .max
        if free < minFreeBytes {
            throw RecorderError.outOfSpace(minFreeBytes)
        }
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
        releaseBinding()
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        writer?.discard()
    }
}
