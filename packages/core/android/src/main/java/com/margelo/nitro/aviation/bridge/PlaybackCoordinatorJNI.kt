package com.margelo.nitro.aviation.bridge

import android.util.Log
import com.margelo.nitro.aviation.AviationInterruptionMode
import com.margelo.nitro.aviation.BuildConfig

/**
 * PlaybackCoordinatorJNI — Kotlin facade for the pure C AviationCoordinator via JNI.
 *
 * This class owns a native pointer to a C AviationCoordinator and provides
 * Kotlin-friendly methods that delegate to JNI. It is the Kotlin-side counterpart
 * of PlaybackCoordinatorJNI.cpp.
 *
 * Lifecycle:
 * - Call [create] to allocate a new C coordinator.
 * - Call methods to control playback, manage queue, report decoder events, subscribe to events.
 * - Call [destroy] when done to release C resources and JNI GlobalRefs.
 *
 * Thread safety:
 * The underlying C coordinator is fully thread-safe (internal pthread_mutex).
 * JNI calls can come from any thread.
 */
class PlaybackCoordinatorJNI private constructor(private var nativePtr: Long) {

    companion object {
        private const val TAG = "Aviation.CoordinatorJNI"

        init {
            // The native library is already loaded by Nitro's module loading.
            // This ensures it's loaded if this class is used standalone.
            try {
                System.loadLibrary("aviation")
            } catch (e: UnsatisfiedLinkError) {
                if (BuildConfig.DEBUG) Log.d(TAG, "Native library already loaded: ${e.message}")
            }
        }

        /** Create a new AviationCoordinator on the C side. */
        fun create(): PlaybackCoordinatorJNI {
            val ptr = nativeCreate()
            return PlaybackCoordinatorJNI(ptr)
        }


        @JvmStatic private external fun nativeCreate(): Long
        @JvmStatic private external fun nativeDestroy(ptr: Long)

        // Commands
        @JvmStatic private external fun nativeLoad(
            ptr: Long,
            itemId: String, uri: String, mediaType: Int,
            title: String?, artist: String?, album: String?, artworkUri: String?,
            durationHintMs: Long, nativeHandle: Long,
            source: Int, queueIndex: Int
        )
        @JvmStatic private external fun nativeLoadAndPlay(
            ptr: Long,
            itemId: String, uri: String, mediaType: Int,
            title: String?, artist: String?, album: String?, artworkUri: String?,
            durationHintMs: Long, nativeHandle: Long,
            source: Int, queueIndex: Int
        )
        @JvmStatic private external fun nativePlay(ptr: Long)
        @JvmStatic private external fun nativePause(ptr: Long)
        @JvmStatic private external fun nativeSeekTo(ptr: Long, positionMs: Long)
        @JvmStatic private external fun nativeStop(ptr: Long)
        @JvmStatic private external fun nativeSetRate(ptr: Long, rate: Double)
        @JvmStatic private external fun nativeSetVolume(ptr: Long, volume: Double)
        @JvmStatic private external fun nativeSetMuted(ptr: Long, muted: Boolean)
        @JvmStatic private external fun nativeSetLoop(ptr: Long, loop: Boolean)

        // Queue operations
        @JvmStatic private external fun nativeQueueSet(
            ptr: Long,
            itemIds: Array<String>, uris: Array<String>, mediaTypes: IntArray,
            titles: Array<String?>, artists: Array<String?>, albums: Array<String?>,
            artworkUris: Array<String?>, durationHints: LongArray, count: Int
        )
        @JvmStatic private external fun nativeQueueAdd(
            ptr: Long,
            itemId: String, uri: String, mediaType: Int,
            title: String?, artist: String?, album: String?, artworkUri: String?,
            durationHintMs: Long
        )
        @JvmStatic private external fun nativeQueueInsertAfter(
            ptr: Long,
            itemId: String, uri: String, mediaType: Int,
            title: String?, artist: String?, album: String?, artworkUri: String?,
            durationHintMs: Long, afterIndex: Int
        )
        @JvmStatic private external fun nativeQueueRemove(ptr: Long, index: Int)
        @JvmStatic private external fun nativeQueueMove(ptr: Long, fromIndex: Int, toIndex: Int)
        @JvmStatic private external fun nativeQueueClear(ptr: Long)
        @JvmStatic private external fun nativeSkipNext(ptr: Long): Int
        @JvmStatic private external fun nativeSkipPrevious(ptr: Long): Int
        @JvmStatic private external fun nativeSkipToIndex(ptr: Long, index: Int, autoPlay: Boolean): Int
        @JvmStatic private external fun nativeQueueGetIndex(ptr: Long): Int
        @JvmStatic private external fun nativeQueueGetCount(ptr: Long): Int
        @JvmStatic private external fun nativeQueueSetShuffle(ptr: Long, enabled: Boolean)
        @JvmStatic private external fun nativeQueueGetShuffle(ptr: Long): Boolean
        @JvmStatic private external fun nativeQueueSetRepeat(ptr: Long, mode: Int)
        @JvmStatic private external fun nativeQueueGetRepeat(ptr: Long): Int
        @JvmStatic private external fun nativeQueueAutoAdvance(ptr: Long)

        // Interruption policy
        @JvmStatic private external fun nativeSetInterruptionMode(ptr: Long, mode: Int)

        // Ad break coordination
        @JvmStatic private external fun nativeContentPauseRequested(ptr: Long)
        @JvmStatic private external fun nativeContentResumeRequested(ptr: Long)
        @JvmStatic private external fun nativeIsInAdBreak(ptr: Long): Boolean

        // Decoder events
        @JvmStatic private external fun nativeOnDecoderStateChanged(ptr: Long, decoderState: Int)
        @JvmStatic private external fun nativeOnDecoderTimeUpdate(
            ptr: Long, currentMs: Long, durationMs: Long,
            seekableStartMs: Long, seekableEndMs: Long, isLive: Boolean
        )
        @JvmStatic private external fun nativeOnDecoderError(ptr: Long, message: String, code: String)
        @JvmStatic private external fun nativeOnDecoderBitrateChanged(ptr: Long, bitrateBps: Long)
        @JvmStatic private external fun nativeOnInterruption(ptr: Long, began: Boolean, shouldResume: Boolean)

        // State queries
        @JvmStatic private external fun nativeGetCurrentState(ptr: Long): Int
        @JvmStatic private external fun nativeGetRate(ptr: Long): Double
        @JvmStatic private external fun nativeGetVolume(ptr: Long): Double
        @JvmStatic private external fun nativeGetMuted(ptr: Long): Boolean
        @JvmStatic private external fun nativeGetLoop(ptr: Long): Boolean

        // EventBus subscriptions
        @JvmStatic private external fun nativeSubscribeCommands(ptr: Long, callback: CommandEventCallback): Int
        @JvmStatic private external fun nativeUnsubscribeCommands(ptr: Long, subscriptionId: Int)
        @JvmStatic private external fun nativeSubscribeDomain(ptr: Long, callback: DomainEventCallback): Int
        @JvmStatic private external fun nativeUnsubscribeDomain(ptr: Long, subscriptionId: Int)

        // Cache event emission
        @JvmStatic private external fun nativeEmitDomainCacheEvent(
            ptr: Long, type: Int, uri: String, bytes: Long
        )

        // Preload event emission
        @JvmStatic private external fun nativeEmitDomainPreloadEvent(
            ptr: Long, type: Int, uri: String, layer: Int, durationMs: Long, error: String?
        )

        // TTFF event emission
        @JvmStatic private external fun nativeEmitDomainTtffEvent(
            ptr: Long, ttffMs: Long, source: String, uri: String
        )

        // Ad event emission
        @JvmStatic private external fun nativeEmitDomainAdEvent(
            ptr: Long, type: Int,
            breakIndex: Int, breakTimeMs: Double, totalAdsInBreak: Int,
            adId: String?, title: String?,
            durationMs: Double, currentMs: Double,
            adIndexInBreak: Int, adTotalAdsInBreak: Int,
            isSkippable: Boolean, skipOffsetMs: Double,
            errorMessage: String?
        )
    }


    /**
     * Callback interface for command events from the C EventBus.
     * The C side calls onCommandEvent via JNI when the state machine
     * emits a command (DECODER_LOAD, DECODER_PLAY, etc.).
     */
    interface CommandEventCallback {
        fun onCommandEvent(
            type: Int, uri: String, mediaType: Int,
            positionMs: Long, rate: Double, volume: Double,
            muted: Boolean, nativeHandle: Long
        )
    }

    /**
     * Callback interface for domain events from the C EventBus.
     * The C side calls onDomainEvent via JNI for every event the
     * coordinator emits, carrying the full AviationDomainEvent payload.
     */
    interface DomainEventCallback {
        fun onDomainEvent(
            type: Int, oldState: Int, newState: Int,
            posCurrentMs: Long, posDurationMs: Long,
            posSeekableStartMs: Long, posSeekableEndMs: Long,
            posIsLive: Boolean,
            itemSource: Int, queueIndex: Int,
            errorMessage: String, errorCode: String,
            rate: Double, volume: Double, muted: Boolean,
            videoBitrateBps: Long, audioBitrateBps: Long,
            cacheUri: String, cacheBytes: Long,
            preloadUri: String, preloadLayer: Int,
            preloadDurationMs: Long, preloadError: String,
            ttffMs: Long, ttffSource: String, ttffUri: String,
            adBreakIndex: Int, adBreakTimeMs: Double, breakTotalAds: Int,
            adId: String?, adTitle: String?,
            adDurationMs: Double, adCurrentMs: Double,
            adIndexInBreak: Int, adTotalAdsInBreak: Int,
            isSkippable: Boolean, skipOffsetMs: Double,
            adErrorMessage: String?,
            interruptionBegan: Boolean, interruptionShouldResume: Boolean,
            interruptionPolicy: Int
        )
    }


    val isValid: Boolean get() = nativePtr != 0L

    fun load(
        itemId: String, uri: String, mediaType: Int,
        title: String?, artist: String?, album: String?, artworkUri: String?,
        durationHintMs: Long, nativeHandle: Long,
        source: Int, queueIndex: Int
    ) {
        if (nativePtr == 0L) return
        nativeLoad(nativePtr, itemId, uri, mediaType,
            title, artist, album, artworkUri,
            durationHintMs, nativeHandle, source, queueIndex)
    }

    fun loadAndPlay(
        itemId: String, uri: String, mediaType: Int,
        title: String?, artist: String?, album: String?, artworkUri: String?,
        durationHintMs: Long, nativeHandle: Long,
        source: Int, queueIndex: Int
    ) {
        if (nativePtr == 0L) return
        nativeLoadAndPlay(nativePtr, itemId, uri, mediaType,
            title, artist, album, artworkUri,
            durationHintMs, nativeHandle, source, queueIndex)
    }

    fun play() {
        if (nativePtr == 0L) return
        nativePlay(nativePtr)
    }

    fun pause() {
        if (nativePtr == 0L) return
        nativePause(nativePtr)
    }

    fun seekTo(positionMs: Long) {
        if (nativePtr == 0L) return
        nativeSeekTo(nativePtr, positionMs)
    }

    fun stop() {
        if (nativePtr == 0L) return
        nativeStop(nativePtr)
    }

    fun setRate(rate: Double) {
        if (nativePtr == 0L) return
        nativeSetRate(nativePtr, rate)
    }

    fun setVolume(volume: Double) {
        if (nativePtr == 0L) return
        nativeSetVolume(nativePtr, volume)
    }

    fun setMuted(muted: Boolean) {
        if (nativePtr == 0L) return
        nativeSetMuted(nativePtr, muted)
    }

    fun setLoop(loop: Boolean) {
        if (nativePtr == 0L) return
        nativeSetLoop(nativePtr, loop)
    }


    fun queueSet(
        itemIds: Array<String>, uris: Array<String>, mediaTypes: IntArray,
        titles: Array<String?>, artists: Array<String?>, albums: Array<String?>,
        artworkUris: Array<String?>, durationHints: LongArray, count: Int
    ) {
        if (nativePtr == 0L) return
        nativeQueueSet(nativePtr, itemIds, uris, mediaTypes,
            titles, artists, albums, artworkUris, durationHints, count)
    }

    fun queueAdd(
        itemId: String, uri: String, mediaType: Int,
        title: String?, artist: String?, album: String?, artworkUri: String?,
        durationHintMs: Long
    ) {
        if (nativePtr == 0L) return
        nativeQueueAdd(nativePtr, itemId, uri, mediaType,
            title, artist, album, artworkUri, durationHintMs)
    }

    fun queueInsertAfter(
        itemId: String, uri: String, mediaType: Int,
        title: String?, artist: String?, album: String?, artworkUri: String?,
        durationHintMs: Long, afterIndex: Int
    ) {
        if (nativePtr == 0L) return
        nativeQueueInsertAfter(nativePtr, itemId, uri, mediaType,
            title, artist, album, artworkUri, durationHintMs, afterIndex)
    }

    fun queueRemove(index: Int) {
        if (nativePtr == 0L) return
        nativeQueueRemove(nativePtr, index)
    }

    fun queueMove(fromIndex: Int, toIndex: Int) {
        if (nativePtr == 0L) return
        nativeQueueMove(nativePtr, fromIndex, toIndex)
    }

    fun queueClear() {
        if (nativePtr == 0L) return
        nativeQueueClear(nativePtr)
    }

    fun skipNext(): Int {
        if (nativePtr == 0L) return -1
        return nativeSkipNext(nativePtr)
    }

    fun skipPrevious(): Int {
        if (nativePtr == 0L) return -1
        return nativeSkipPrevious(nativePtr)
    }

    fun skipToIndex(index: Int, autoPlay: Boolean): Int {
        if (nativePtr == 0L) return -1
        return nativeSkipToIndex(nativePtr, index, autoPlay)
    }

    fun queueGetIndex(): Int {
        if (nativePtr == 0L) return -1
        return nativeQueueGetIndex(nativePtr)
    }

    fun queueGetCount(): Int {
        if (nativePtr == 0L) return 0
        return nativeQueueGetCount(nativePtr)
    }

    fun queueSetShuffle(enabled: Boolean) {
        if (nativePtr == 0L) return
        nativeQueueSetShuffle(nativePtr, enabled)
    }

    fun queueGetShuffle(): Boolean {
        if (nativePtr == 0L) return false
        return nativeQueueGetShuffle(nativePtr)
    }

    fun queueSetRepeat(mode: Int) {
        if (nativePtr == 0L) return
        nativeQueueSetRepeat(nativePtr, mode)
    }

    /**
     * Takes the generated JSI enum (PAUSE=0, RESUME=1, IGNORE=2) and converts
     * to the C vocabulary (RESUME=0, PAUSE=1, IGNORE=2) by name — the
     * ordinals differ and must never be passed through raw.
     */
    fun setInterruptionMode(mode: AviationInterruptionMode) {
        if (nativePtr == 0L) return
        val cMode = when (mode) {
            AviationInterruptionMode.RESUME -> 0
            AviationInterruptionMode.PAUSE -> 1
            AviationInterruptionMode.IGNORE -> 2
        }
        nativeSetInterruptionMode(nativePtr, cMode)
    }

    fun queueGetRepeat(): Int {
        if (nativePtr == 0L) return 0
        return nativeQueueGetRepeat(nativePtr)
    }

    fun queueAutoAdvance() {
        if (nativePtr == 0L) return
        nativeQueueAutoAdvance(nativePtr)
    }


    fun contentPauseRequested() {
        if (nativePtr == 0L) return
        nativeContentPauseRequested(nativePtr)
    }

    fun contentResumeRequested() {
        if (nativePtr == 0L) return
        nativeContentResumeRequested(nativePtr)
    }

    fun isInAdBreak(): Boolean {
        if (nativePtr == 0L) return false
        return nativeIsInAdBreak(nativePtr)
    }


    fun onDecoderStateChanged(decoderState: Int) {
        if (nativePtr == 0L) return
        nativeOnDecoderStateChanged(nativePtr, decoderState)
    }

    fun onDecoderTimeUpdate(
        currentMs: Long, durationMs: Long,
        seekableStartMs: Long, seekableEndMs: Long, isLive: Boolean
    ) {
        if (nativePtr == 0L) return
        nativeOnDecoderTimeUpdate(nativePtr, currentMs, durationMs,
            seekableStartMs, seekableEndMs, isLive)
    }

    fun onDecoderError(message: String, code: String) {
        if (nativePtr == 0L) return
        nativeOnDecoderError(nativePtr, message, code)
    }

    fun onDecoderBitrateChanged(bitrateBps: Long) {
        if (nativePtr == 0L) return
        nativeOnDecoderBitrateChanged(nativePtr, bitrateBps)
    }

    fun onInterruption(began: Boolean, shouldResume: Boolean) {
        if (nativePtr == 0L) return
        nativeOnInterruption(nativePtr, began, shouldResume)
    }


    fun getCurrentState(): Int {
        if (nativePtr == 0L) return 0
        return nativeGetCurrentState(nativePtr)
    }

    fun getRate(): Double = if (nativePtr != 0L) nativeGetRate(nativePtr) else 1.0
    fun getVolume(): Double = if (nativePtr != 0L) nativeGetVolume(nativePtr) else 1.0
    fun getMuted(): Boolean = if (nativePtr != 0L) nativeGetMuted(nativePtr) else false
    fun getLoop(): Boolean = if (nativePtr != 0L) nativeGetLoop(nativePtr) else false


    fun subscribeCommands(callback: CommandEventCallback): Int {
        if (nativePtr == 0L) return 0
        return nativeSubscribeCommands(nativePtr, callback)
    }

    fun unsubscribeCommands(subscriptionId: Int) {
        if (nativePtr == 0L) return
        nativeUnsubscribeCommands(nativePtr, subscriptionId)
    }

    fun subscribeDomain(callback: DomainEventCallback): Int {
        if (nativePtr == 0L) return 0
        return nativeSubscribeDomain(nativePtr, callback)
    }

    fun unsubscribeDomain(subscriptionId: Int) {
        if (nativePtr == 0L) return
        nativeUnsubscribeDomain(nativePtr, subscriptionId)
    }


    fun emitDomainCacheEvent(type: Int, uri: String, bytes: Long) {
        if (nativePtr == 0L) return
        nativeEmitDomainCacheEvent(nativePtr, type, uri, bytes)
    }


    fun emitDomainPreloadEvent(type: Int, uri: String, layer: Int, durationMs: Long, error: String?) {
        if (nativePtr == 0L) return
        nativeEmitDomainPreloadEvent(nativePtr, type, uri, layer, durationMs, error)
    }


    fun emitDomainTtffEvent(ttffMs: Long, source: String, uri: String) {
        if (nativePtr == 0L) return
        nativeEmitDomainTtffEvent(nativePtr, ttffMs, source, uri)
    }


    fun emitDomainAdEvent(
        type: Int,
        breakIndex: Int, breakTimeMs: Double, totalAdsInBreak: Int,
        adId: String? = null, title: String? = null,
        durationMs: Double = 0.0, currentMs: Double = 0.0,
        adIndexInBreak: Int = 0, adTotalAdsInBreak: Int = 0,
        isSkippable: Boolean = false, skipOffsetMs: Double = 0.0,
        errorMessage: String? = null
    ) {
        if (nativePtr == 0L) return
        nativeEmitDomainAdEvent(
            nativePtr, type,
            breakIndex, breakTimeMs, totalAdsInBreak,
            adId, title, durationMs, currentMs,
            adIndexInBreak, adTotalAdsInBreak,
            isSkippable, skipOffsetMs, errorMessage
        )
    }


    fun destroy() {
        if (nativePtr == 0L) return
        nativeDestroy(nativePtr)
        nativePtr = 0
    }

    protected fun finalize() {
        if (nativePtr != 0L) {
            Log.w(TAG, "PlaybackCoordinatorJNI was not explicitly destroyed, cleaning up in finalizer")
            destroy()
        }
    }
}
