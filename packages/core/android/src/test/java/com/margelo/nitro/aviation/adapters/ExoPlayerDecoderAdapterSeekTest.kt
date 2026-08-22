package com.margelo.nitro.aviation.adapters

import androidx.media3.common.Player
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.test.utils.FakeMediaSource
import androidx.media3.test.utils.FakeTimeline
import androidx.media3.test.utils.robolectric.RobolectricUtil
import androidx.test.core.app.ApplicationProvider
import com.margelo.nitro.aviation.ports.DecoderLoadRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import android.os.Looper

/**
 * Seeking while paused must still report the landed position.
 *
 * The position-streaming job only runs during playback, so a seek that lands
 * while paused has no collector to carry it. Without an immediate emit the
 * engine keeps reporting the pre-seek position: progress UI freezes, and a
 * relative seek ("+30s") recomputes from a stale base and appears to work only
 * once.
 *
 * Assertions split by consumer, deliberately:
 * - Sync state (`cachedCurrentTimeMs`) is what engines read to build relative
 *   seeks; asserted directly, deterministically.
 * - Callback delivery is asserted by COUNT only. Under Robolectric the
 *   discontinuity event's position snapshot can race the applied seek (it has
 *   been observed carrying 0 for a 3s seek), so matching the delivered VALUE
 *   here would be testing the fake timeline, not the adapter.
 */
@RunWith(RobolectricTestRunner::class)
// The module targets SDK 36; Robolectric ships sandboxes up to 35. Nothing here
// is version-sensitive, so pin rather than chase the target.
@Config(sdk = [35])
class ExoPlayerDecoderAdapterSeekTest {

    private lateinit var adapter: ExoPlayerDecoderAdapter
    private val reportedPositions = java.util.concurrent.CopyOnWriteArrayList<Double>()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /**
     * Position reports are posted to the adapter's own callback HandlerThread,
     * not the main looper, so idling main proves nothing about whether one has
     * landed. Poll with a plain sleep loop — both threads are live, there is
     * nothing to pump.
     */
    private fun awaitReportCount(minCount: Int) {
        val deadline = System.currentTimeMillis() + 5_000
        while (reportedPositions.size < minCount && System.currentTimeMillis() < deadline) {
            Thread.sleep(10)
        }
        assertTrue(
            "expected $minCount position reports, got ${reportedPositions.size}",
            reportedPositions.size >= minCount
        )
    }

    @Before
    fun setUp() {
        adapter = ExoPlayerDecoderAdapter(ApplicationProvider.getApplicationContext())
        adapter.callbacks.onTimeUpdate = { currentMs, _, _, _, _ ->
            reportedPositions.add(currentMs)
        }

        val source: MediaSource = FakeMediaSource(FakeTimeline(1))
        adapter.handleLoad(
            DecoderLoadRequest(uri = "https://example.com/audio.mp3").apply {
                preparedMediaSource = source
            }
        )
        idle()

        RobolectricUtil.runMainLooperUntil {
            adapter.exoPlayer?.playbackState == Player.STATE_READY
        }
        reportedPositions.clear()
    }

    @After
    fun tearDown() {
        adapter.handleDestroy()
        idle()
    }

    @Test
    fun `seek while paused reports the landed position`() {
        // Never played, so the position job was never started.
        adapter.handleSeek(3_000.0)
        idle()

        assertEquals(3_000.0, adapter.cachedCurrentTimeMs, 250.0)
        awaitReportCount(1)
    }

    @Test
    fun `successive relative seeks while paused compound`() {
        // The symptom the immediate emit exists to prevent: each seek must move
        // the reported position, or the next relative seek reuses a stale base.
        adapter.handleSeek(3_000.0)
        idle()
        awaitReportCount(1)
        val afterFirst = adapter.cachedCurrentTimeMs

        adapter.handleSeek(afterFirst + 3_000.0)
        idle()

        assertEquals(6_000.0, adapter.cachedCurrentTimeMs, 250.0)
        awaitReportCount(2)
    }
}
