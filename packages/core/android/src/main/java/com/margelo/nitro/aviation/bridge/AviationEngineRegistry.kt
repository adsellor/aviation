package com.margelo.nitro.aviation.bridge

import com.margelo.nitro.aviation.PlaybackState
import java.lang.ref.WeakReference

/** One engine paused by the recorder; policy snapshotted at pause time. */
data class EnginePauseReceipt(val engineId: String, val shouldResume: Boolean)

/**
 * Engine lookup by id, for subsystems created independently of a player —
 * a recorder, an analytics sink — that need to observe transitions or guard
 * commands on a specific engine.
 *
 * The iOS counterpart is `AviationEngineRegistry` in
 * `ios/bridge/AviationEngineRegistry.h`. Both hand out scoped attachments;
 * callers never receive the engine itself.
 *
 * References are weak: registration must not keep a released engine alive.
 */
object AviationEngineRegistry {
    private val engines = mutableMapOf<String, WeakReference<HybridPlaybackEngine>>()

    fun register(engine: HybridPlaybackEngine) {
        synchronized(engines) {
            engines[engine.engineId] = WeakReference(engine)
        }
    }

    fun unregister(engineId: String) {
        synchronized(engines) {
            engines.remove(engineId)
        }
    }

    /** Serializes recorder pause/resume cycles with the active flag. */
    private val recorderPauseLock = Any()
    @Volatile var isRecorderPauseActive = false
        private set

    /**
     * Pauses every PLAYING engine for capture. Returns one receipt per
     * engine actually paused; [EnginePauseReceipt.shouldResume] snapshots
     * that engine's auto-resume policy at this moment. Engines already idle
     * are untouched and get no receipt (they must not be resumed later).
     */
    fun pausePlayingEngines(): List<EnginePauseReceipt> {
        synchronized(recorderPauseLock) { isRecorderPauseActive = true }
        val receipts = mutableListOf<EnginePauseReceipt>()
        synchronized(engines) {
            for ((id, ref) in engines.toList()) {
                val engine = ref.get()
                if (engine == null) {
                    engines.remove(id)
                    continue
                }
                if (engine.state != PlaybackState.PLAYING) continue
                try {
                    engine.pause()
                    receipts.add(EnginePauseReceipt(id, engine.interruptionAutoResumes))
                } catch (_: Exception) {
                    // A dying engine must not block its siblings.
                }
            }
        }
        return receipts
    }

    /**
     * Mechanical replay of the receipt: play() only engines still alive and
     * still paused. Policy was captured at pause time — a runtime switch to
     * interruptionMode cannot retroactively change this decision.
     */
    fun resumeEngines(receipts: List<EnginePauseReceipt>) {
        try {
            for (r in receipts) {
                if (!r.shouldResume) continue
                val engine = synchronized(engines) { engines[r.engineId]?.get() } ?: continue
                try {
                    if (engine.state == PlaybackState.PAUSED) engine.play()
                } catch (_: Exception) {}
            }
        } finally {
            synchronized(recorderPauseLock) { isRecorderPauseActive = false }
        }
    }

    fun attachment(engineId: String): AviationEngineAttachment? = synchronized(engines) {
        val engine = engines[engineId]?.get()
        if (engine == null) engines.remove(engineId)
        engine?.let { AviationEngineAttachment(engineId, it) }
    }
}
