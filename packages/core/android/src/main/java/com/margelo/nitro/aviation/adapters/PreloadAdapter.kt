package com.margelo.nitro.aviation.adapters

import android.net.Uri
import com.margelo.nitro.aviation.bridge.ExtCodes
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import com.margelo.nitro.aviation.BuildConfig
import androidx.media3.common.MediaItem as Media3MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.cache.CacheWriter
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import com.margelo.nitro.aviation.HybridMediaItemSpec
import com.margelo.nitro.aviation.MediaType
import com.margelo.nitro.aviation.PlaybackMetricEvent
import com.margelo.nitro.aviation.PlaybackMetricType
import com.margelo.nitro.aviation.pipeline.AdapterPipeline
import com.margelo.nitro.aviation.pipeline.CommandInterceptor
import com.margelo.nitro.aviation.pipeline.LoadContext
import com.margelo.nitro.aviation.player.HybridMediaItem
import okhttp3.OkHttpClient
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

private const val TAG = "Aviation.Preload"

/**
 * PreloadAdapter — Two-layer preload system for near-instant track transitions.
 *
 * Layer 1 (pre-download): Uses CacheWriter to pre-populate SimpleCache with
 * upcoming items. Runs on a background executor.
 *
 * Layer 2 (warm pool): Constructs MediaSource instances through the full
 * DRM+Cache pipeline so they're ready for immediate playback. Warm items
 * are consumed during CMD_DECODER_LOAD via LoadContext.preloadedMediaSource.
 *
 * Eviction triggers:
 * - Queue change: evicts items no longer in upcoming positions
 * - Memory pressure: onTrimMemory clears all warm items
 * - TTL: 5-minute expiry on warm pool items
 *
 * Thread safety:
 * - warmPool and warmPoolTimestamps use ConcurrentHashMap
 * - Layer 1 downloads run on a single-thread executor
 * - Layer 2 pipeline dispatch runs on main thread (via handler)
 * - intercept() runs on main thread — ConcurrentHashMap lookup is safe
 */
@OptIn(UnstableApi::class)
class PreloadAdapter(
    private val cacheAdapter: CacheAdapter,
    private val drmAdapter: DRMAdapter,
    private val pipeline: WeakReference<AdapterPipeline>,
    private val okHttpClient: OkHttpClient,
    private val preloadEventEmitter: (type: Int, uri: String, layer: Int, durationMs: Long, error: String?) -> Unit,
    private val metricCallback: (PlaybackMetricEvent) -> Unit
) : CommandInterceptor {

    /** Whether preloading is active. When false, intercept() passes through. */
    var enabled: Boolean = false

    /** Number of upcoming items to preload. Configurable 1-5. */
    var itemCount: Int = 2

    /** Time-to-live for warm pool items in milliseconds (configurable via setPreloadConfig). */
    var ttlMs: Long = 300_000L // 5 minutes

    /**
     * Per-item size cap for Layer 1 pre-downloads, in bytes.
     * Once the cached portion exceeds this, the in-flight CacheWriter is cancelled.
     * Default 100 MB. Set to 0 to disable.
     */
    var maxBytesPerItem: Long = 100L * 1024L * 1024L

    // Warm pool: pre-constructed MediaSource instances keyed by
    // uri::mimeType. URI alone collides when a queue legitimately contains
    // the same clip with different container types (e.g., the same local
    // fixture as both an mp4 VOD entry and an HLS entry) — the last-built
    // source would silently replace earlier ones and item 1 would play
    // through the wrong parser.
    private val warmPool = ConcurrentHashMap<String, MediaSource>()

    private fun warmKey(uri: String, mimeType: String?): String = "$uri::$mimeType" 
    private val warmPoolTimestamps = ConcurrentHashMap<String, Long>()

    // Active Layer 1 downloads — cancel on eviction
    private val activeDownloads = ConcurrentHashMap<String, CacheWriter>()

    // Background executor for Layer 1 pre-downloads
    private val preloadExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "Aviation.PreloadWorker").apply { isDaemon = true }
    }

    // Main handler for Layer 2 pipeline dispatch
    private val mainHandler = Handler(Looper.getMainLooper())

    // ─── CommandInterceptor ─────────────────────────────────────────

    /**
     * Consume warm pool items during CMD_DECODER_LOAD.
     * If a warm MediaSource exists for the requested URI, set it on the context
     * and mark as cache hit. Always calls next().
     */
    override fun intercept(uri: String, mediaType: Int, context: LoadContext, next: () -> Unit) {
        // Skip entirely if preloading is disabled
        if (!enabled) { next(); return }

        val key = warmKey(uri, context.nativeItem?.mimeType)
        val warmSource = warmPool.remove(key)
        if (warmSource != null) {
            warmPoolTimestamps.remove(key)
            context.preloadedMediaSource = warmSource
            context.cacheHit = true
            if (BuildConfig.DEBUG) Log.d(TAG, "Warm pool hit for $key")
        }
        next()
    }

    // ─── Imperative preload ────────────────────────────────────────

    /**
     * Imperatively preload a list of items (both L1 + L2).
     * Called from the bridge's preload(items:) method.
     * Unlike automatic preloading, this does NOT evict stale items
     * (the caller explicitly chose these items).
     */
    fun preloadItems(items: List<HybridMediaItemSpec>) {
        if (!enabled) return

        evictExpiredItems()

        for (item in items) {
            val uri = item.uri
            val mediaItem = item as? HybridMediaItem ?: continue

            if (warmPool.containsKey(uri)) continue

            preDownloadItem(uri, mediaItem)
            warmUpItem(uri, mediaItem)
        }
    }

    // ─── Preload trigger ────────────────────────────────────────────

    /**
     * Preload upcoming items. Called by bridge on EVT_CURRENT_ITEM_CHANGED
     * and EVT_QUEUE_ITEM_CHANGED.
     *
     * 1. Evicts stale items not in upcoming set
     * 2. Evicts TTL-expired items
     * 3. For each upcoming item not already warm or downloading:
     *    - Layer 1: pre-download into disk cache
     *    - Layer 2: construct warm MediaSource through pipeline
     */
    fun preloadUpcomingItems(items: List<HybridMediaItemSpec>) {
        // Skip background preloading when disabled
        if (!enabled) return

        val upcomingUris = items.map { it.uri }.toSet()

        // Evict stale and expired items
        evictStaleItems(upcomingUris)
        evictExpiredItems()

        for (item in items) {
            val uri = item.uri
            val mediaItem = item as? HybridMediaItem ?: continue

            // Skip if already warm
            if (warmPool.containsKey(uri)) continue

            // Layer 1: pre-download (runs on background executor)
            preDownloadItem(uri, mediaItem)

            // Layer 2: warm pool construction (dispatches through pipeline on main)
            warmUpItem(uri, mediaItem)
        }
    }

    // ─── Layer 1: Pre-download ──────────────────────────────────────

    private fun preDownloadItem(uri: String, mediaItem: HybridMediaItem) {
        // Skip if already cached or already downloading
        if (cacheAdapter.isCached(uri)) return
        if (activeDownloads.containsKey(uri)) return

        // Skip DRM content for Layer 1 (can't pre-download encrypted content meaningfully)
        if (mediaItem.hasDrm) return

        // Skip live content
        if (mediaItem.mediaType == MediaType.AUDIOLIVE || mediaItem.mediaType == MediaType.VIDEOLIVE) return

        emitPreloadMetric(PlaybackMetricType.PRELOADSTARTED, uri, 1, 0, null)
        preloadEventEmitter(ExtCodes.PRELOAD_STARTED, uri, 1, 0, null)

        val startTime = SystemClock.elapsedRealtime()

        preloadExecutor.execute {
            try {
                val upstream = OkHttpDataSource.Factory(okHttpClient)
                mediaItem.headers?.takeIf { it.isNotEmpty() }?.let {
                    upstream.setDefaultRequestProperties(it)
                }
                val cacheFactory = cacheAdapter.createCacheDataSourceFactory(upstream)
                val dataSpec = DataSpec(Uri.parse(uri))

                // Lazily assigned so the progress listener can cancel its owner when the budget is hit.
                val budget = maxBytesPerItem
                val writerRef = arrayOfNulls<CacheWriter>(1)
                val progress = if (budget > 0L) {
                    CacheWriter.ProgressListener { _, bytesCached, _ ->
                        if (bytesCached > budget) {
                            writerRef[0]?.cancel()
                            Log.w(TAG, "L1 cancelled $uri — exceeded maxBytesPerItem ($budget bytes)")
                        }
                    }
                } else {
                    null
                }

                val cacheWriter = CacheWriter(
                    cacheFactory.createDataSource(),
                    dataSpec,
                    /* temporaryBuffer= */ null,
                    progress
                )
                writerRef[0] = cacheWriter

                activeDownloads[uri] = cacheWriter
                cacheWriter.cache()
                activeDownloads.remove(uri)

                val durationMs = SystemClock.elapsedRealtime() - startTime
                emitPreloadMetric(PlaybackMetricType.PRELOADCOMPLETED, uri, 1, durationMs, null)
                preloadEventEmitter(ExtCodes.PRELOAD_COMPLETED, uri, 1, durationMs, null)
                if (BuildConfig.DEBUG) Log.d(TAG, "L1 pre-download complete: $uri (${durationMs}ms)")
            } catch (e: Exception) {
                activeDownloads.remove(uri)
                Log.w(TAG, "L1 pre-download failed for $uri: ${e.message}")
                emitPreloadMetric(PlaybackMetricType.PRELOADFAILED, uri, 1, 0, e.message)
                // C bus: emit COMPLETED with error string to indicate failure
                preloadEventEmitter(ExtCodes.PRELOAD_COMPLETED, uri, 1, 0, e.message)
            }
        }
    }

    // ─── Layer 2: Warm pool construction ────────────────────────────

    private fun warmUpItem(uri: String, mediaItem: HybridMediaItem) {
        // Skip if already warm or if there's no pipeline
        if (warmPool.containsKey(uri)) return
        val pipelineRef = pipeline.get() ?: return

        // Skip live content
        if (mediaItem.mediaType == MediaType.AUDIOLIVE || mediaItem.mediaType == MediaType.VIDEOLIVE) return

        emitPreloadMetric(PlaybackMetricType.PRELOADSTARTED, uri, 2, 0, null)
        preloadEventEmitter(ExtCodes.PRELOAD_STARTED, uri, 2, 0, null)

        val startTime = SystemClock.elapsedRealtime()

        // Create synthetic LoadContext for this item
        val context = LoadContext(
            uri = uri,
            mediaType = mediaItem.mediaType?.ordinal ?: 0,
            nativeItem = mediaItem,
            hasDrm = mediaItem.hasDrm,
            isLive = false
        )

        // Dispatch through DRM+Cache pipeline on main thread
        mainHandler.post {
            try {
                pipelineRef.dispatchPreload(uri, context.mediaType, context) { ctx ->
                    // Build MediaSource from prepared context
                    val dataSourceFactory = ctx.dataSourceFactory ?: run {
                        // No data source factory — create a basic one
                        val upstream = OkHttpDataSource.Factory(okHttpClient)
                        mediaItem.headers?.takeIf { it.isNotEmpty() }?.let {
                            upstream.setDefaultRequestProperties(it)
                        }
                        ctx.dataSourceFactory = upstream
                        upstream
                    }

                    val media3ItemBuilder = Media3MediaItem.Builder()
                        .setUri(uri)
                        .setMediaMetadata(
                            MediaMetadata.Builder()
                                .setTitle(mediaItem.title)
                                .setArtist(mediaItem.artist)
                                .setAlbumTitle(mediaItem.album)
                                .setArtworkUri(mediaItem.artworkUri?.let { Uri.parse(it) })
                                .build()
                        )

                    mediaItem.mimeType?.let { media3ItemBuilder.setMimeType(it) }

                    // Apply DRM configuration if present
                    ctx.drmConfiguration?.let { drmConfig ->
                        media3ItemBuilder.setDrmConfiguration(drmConfig)
                    }

                    // Apply clipping
                    mediaItem.startPositionMs?.let { startMs ->
                        media3ItemBuilder.setClipStartPositionMs(startMs.toLong())
                    }
                    mediaItem.endPositionMs?.let { endMs ->
                        media3ItemBuilder.setClipEndPositionMs(endMs.toLong())
                    }

                    val media3Item = media3ItemBuilder.build()
                    val mediaSourceFactory = DefaultMediaSourceFactory(dataSourceFactory)
                    val mediaSource = mediaSourceFactory.createMediaSource(media3Item)

                    val poolKey = warmKey(uri, mediaItem.mimeType)
                    warmPool[poolKey] = mediaSource
                    warmPoolTimestamps[poolKey] = SystemClock.elapsedRealtime()

                    val durationMs = SystemClock.elapsedRealtime() - startTime
                    emitPreloadMetric(PlaybackMetricType.PRELOADCOMPLETED, uri, 2, durationMs, null)
                    preloadEventEmitter(ExtCodes.PRELOAD_COMPLETED, uri, 2, durationMs, null)
                    if (BuildConfig.DEBUG) Log.d(TAG, "L2 warm pool ready: $uri (${durationMs}ms)")
                }
            } catch (e: Exception) {
                Log.w(TAG, "L2 warm pool failed for $uri: ${e.message}")
                emitPreloadMetric(PlaybackMetricType.PRELOADFAILED, uri, 2, 0, e.message)
            }
        }
    }

    // ─── Eviction ───────────────────────────────────────────────────

    /**
     * Evict warm pool items and cancel downloads for URIs not in the upcoming set.
     */
    private fun evictStaleItems(upcomingUris: Set<String>) {
        // Evict warm pool items not in upcoming
        val staleWarm = warmPool.keys().toList().filter { it.substringBeforeLast("::") !in upcomingUris }
        for (uri in staleWarm) {
            warmPool.remove(uri)
            warmPoolTimestamps.remove(uri)
            if (BuildConfig.DEBUG) Log.d(TAG, "Evicted stale warm item: $uri")
        }

        // Cancel active downloads not in upcoming
        val staleDownloads = activeDownloads.keys().toList().filter { it !in upcomingUris }
        for (uri in staleDownloads) {
            activeDownloads.remove(uri)?.cancel()
            if (BuildConfig.DEBUG) Log.d(TAG, "Cancelled stale download: $uri")
        }
    }

    /**
     * Evict warm pool items that have exceeded the TTL.
     */
    private fun evictExpiredItems() {
        val now = SystemClock.elapsedRealtime()
        val expired = warmPoolTimestamps.entries.filter { (_, timestamp) ->
            now - timestamp > ttlMs
        }
        for ((uri, _) in expired) {
            warmPool.remove(uri)
            warmPoolTimestamps.remove(uri)
            if (BuildConfig.DEBUG) Log.d(TAG, "Evicted TTL-expired warm item: $uri")
        }
    }

    /**
     * Handle memory pressure — evict all warm items and cancel all downloads.
     * Called by bridge from ComponentCallbacks2.onTrimMemory.
     */
    fun handleTrimMemory() {
        if (BuildConfig.DEBUG) Log.d(TAG, "Memory pressure: evicting ${warmPool.size} warm items, cancelling ${activeDownloads.size} downloads")
        warmPool.clear()
        warmPoolTimestamps.clear()

        for ((_, writer) in activeDownloads) {
            writer.cancel()
        }
        activeDownloads.clear()
    }

    // ─── Metric emission ────────────────────────────────────────────

    private fun emitPreloadMetric(
        type: PlaybackMetricType,
        uri: String,
        layer: Int,
        durationMs: Long,
        error: String?
    ) {
        val metric = PlaybackMetricEvent(
            type = type,
            uri = uri,
            bytes = null,
            layer = layer.toDouble(),
            durationMs = if (durationMs > 0) durationMs.toDouble() else null,
            source = null,
            error = error
        )
        metricCallback(metric)
    }

    // ─── Teardown ───────────────────────────────────────────────────

    /**
     * Release all resources. Called on engine release().
     */
    fun teardown() {
        // Cancel all active downloads
        for ((_, writer) in activeDownloads) {
            writer.cancel()
        }
        activeDownloads.clear()

        // Clear warm pool
        warmPool.clear()
        warmPoolTimestamps.clear()

        // Shut down executor
        preloadExecutor.shutdownNow()
        if (BuildConfig.DEBUG) Log.d(TAG, "PreloadAdapter teardown complete")
    }
}
