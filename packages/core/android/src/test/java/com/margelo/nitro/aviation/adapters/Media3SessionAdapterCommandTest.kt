package com.margelo.nitro.aviation.adapters

import android.os.Looper
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.core.app.ApplicationProvider
import com.margelo.nitro.aviation.RemoteCommand
import com.margelo.nitro.aviation.nowplaying.SessionHolder
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The notification and lock screen talk to the MediaSession, which talks to a
 * ForwardingPlayer, which is supposed to hand transport to the engine rather
 * than to ExoPlayer directly. That indirection is what lets the engine route a
 * command — to an installed output, say — instead of always playing locally.
 *
 * These pin the link. The engine's own redirect cannot be covered here: it
 * extends a generated Nitro spec whose constructor runs JNI, so it cannot be
 * built on the host JVM (see UNIT_TESTING.md).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class Media3SessionAdapterCommandTest {

    private lateinit var adapter: Media3SessionAdapter
    private lateinit var player: ExoPlayer
    private val invoked = mutableListOf<String>()
    private var seekedTo: Long? = null

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        adapter = Media3SessionAdapter(context)
        player = ExoPlayer.Builder(context).build()

        adapter.attach(
            exoPlayer = player,
            defaultPlayAction = { invoked.add("play") },
            defaultPauseAction = { invoked.add("pause") },
            defaultStopAction = { invoked.add("stop") },
            defaultNextAction = { invoked.add("next") },
            defaultPreviousAction = { invoked.add("previous") },
            defaultSeekAction = { positionMs -> seekedTo = positionMs },
        )
        idle()
    }

    @After
    fun tearDown() {
        adapter.detach()
        idle()
        player.release()
        idle()
    }

    /** What the notification actually holds is the wrapper, not the ExoPlayer. */
    private fun sessionPlayer() = SessionHolder.mediaSession!!.player

    @Test
    fun `transport from the session reaches the engine's default actions`() {
        sessionPlayer().play()
        sessionPlayer().pause()
        sessionPlayer().stop()
        sessionPlayer().seekToNextMediaItem()
        sessionPlayer().seekToPreviousMediaItem()
        idle()

        assertEquals(listOf("play", "pause", "stop", "next", "previous"), invoked)
    }

    @Test
    fun `seek from the session carries its position to the engine`() {
        sessionPlayer().seekTo(42_000L)
        idle()

        assertEquals(42_000L, seekedTo)
    }

    @Test
    fun `an overridden command skips the default action but still reports`() {
        val reported = mutableListOf<RemoteCommand>()
        adapter.onRemoteCommand = { command, _, _ -> reported.add(command) }
        adapter.overrideCommand(RemoteCommand.PAUSE)

        sessionPlayer().pause()
        idle()

        // The app took ownership of pause, so the engine must not also act on it.
        assertTrue(invoked.isEmpty())
        assertEquals(listOf(RemoteCommand.PAUSE), reported)
    }
}
