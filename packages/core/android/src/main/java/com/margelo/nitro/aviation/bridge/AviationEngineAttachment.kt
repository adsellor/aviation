package com.margelo.nitro.aviation.bridge

import com.margelo.nitro.aviation.PlaybackState
import com.margelo.nitro.aviation.ports.PlaybackOutputPort

/**
 * Scoped sidecar contract handed out by [AviationEngineRegistry.attachment].
 *
 * Mirrors the iOS AviationEngineAttachment (`ios/bridge/AviationEngineRegistry.h`):
 * plugin packages observe transitions and guard commands through this surface
 * rather than reaching into [HybridPlaybackEngine] internals.
 */
open class AviationEngineAttachment internal constructor(
    val engineId: String,
    internal val engine: HybridPlaybackEngine
) {
    fun installCommandGuard(owner: Any, guard: CommandGuard) {
        engine.installCommandGuard(owner, guard)
    }

    fun clearCommandGuard(owner: Any) {
        engine.clearCommandGuard(owner)
    }

    fun installPlaybackOutput(owner: Any, port: PlaybackOutputPort) {
        engine.installPlaybackOutput(owner, port)
    }

    fun clearPlaybackOutput(owner: Any) {
        engine.clearPlaybackOutput(owner)
    }

    /**
     * Subscribes to every domain event the C coordinator emits, mirroring
     * iOS subscribeToDomainEvents. Returns an id for
     * [unsubscribeFromDomainEvents]; 0 when the bus refused the subscription.
     */
    fun subscribeToDomainEvents(callback: (type: Int, queueIndex: Int) -> Unit): Int =
        engine.subscribeToDomainEvents(callback)

    fun unsubscribeFromDomainEvents(subscriptionId: Int) {
        engine.unsubscribeFromDomainEvents(subscriptionId)
    }

    fun subscribeToStateChanges(callback: (PlaybackState) -> Unit): () -> Unit =
        engine.subscribeToStateChanges(callback)

    /** Fires on every current-item change; returns a removal closure. */
    fun subscribeToItemChanges(callback: () -> Unit): () -> Unit =
        engine.subscribeToItemChanges(callback)
}
