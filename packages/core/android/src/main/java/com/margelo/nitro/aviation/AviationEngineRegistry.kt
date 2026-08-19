package com.margelo.nitro.aviation

import com.margelo.nitro.aviation.bridge.AviationEngineAttachment
import com.margelo.nitro.aviation.bridge.HybridPlaybackEngine
import java.lang.ref.WeakReference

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

    fun attachment(engineId: String): AviationEngineAttachment? = synchronized(engines) {
        val engine = engines[engineId]?.get()
        if (engine == null) engines.remove(engineId)
        engine?.let { AviationEngineAttachment(engineId, it) }
    }
}
