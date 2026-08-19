package com.margelo.nitro.aviation.bridge

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The routing policy the engine applies to every decoder command.
 *
 * Plain JUnit: this is why the policy was pulled out of HybridPlaybackEngine.
 * The engine extends a generated Nitro spec whose constructor runs JNI and
 * holds a JNI coordinator besides, so nothing decided inside it is reachable
 * from the host JVM. Decided out here, it is.
 */
class DecoderCommandRoutingTest {

    private val neverSuppress: (Int) -> Boolean = { false }
    private val alwaysSuppress: (Int) -> Boolean = { true }

    @Test
    fun `without an output every command goes to the decoder`() {
        for (command in DecoderCommand.ALL) {
            assertEquals(
                "command $command",
                CommandSink.DECODER,
                routeDecoderCommand(command, hasOutput = false, suppress = neverSuppress)
            )
        }
    }

    @Test
    fun `with an output every command except destroy is redirected`() {
        val redirected = DecoderCommand.ALL - DecoderCommand.DESTROY
        for (command in redirected) {
            assertEquals(
                "command $command",
                CommandSink.OUTPUT,
                routeDecoderCommand(command, hasOutput = true, suppress = neverSuppress)
            )
        }
    }

    @Test
    fun `destroy is never redirected`() {
        // Local teardown. Sending it onward would tear down a receiver the app
        // still expects to be playing.
        assertEquals(
            CommandSink.DECODER,
            routeDecoderCommand(DecoderCommand.DESTROY, hasOutput = true, suppress = neverSuppress)
        )
    }

    @Test
    fun `only play and seek consult the guard`() {
        val consulted = mutableListOf<Int>()
        val recording: (Int) -> Boolean = { consulted.add(it); false }

        for (command in DecoderCommand.ALL) {
            routeDecoderCommand(command, hasOutput = false, suppress = recording)
        }

        // Inherited from IMA's ad-break suppression, which needed exactly these
        // two. Pinned so widening it is a deliberate change rather than a drift.
        assertEquals(listOf(DecoderCommand.PLAY, DecoderCommand.SEEK), consulted.sorted())
    }

    @Test
    fun `a suppressing guard stops play and seek at both sinks`() {
        for (hasOutput in listOf(false, true)) {
            for (command in listOf(DecoderCommand.PLAY, DecoderCommand.SEEK)) {
                assertEquals(
                    "command $command, hasOutput=$hasOutput",
                    CommandSink.SUPPRESSED,
                    routeDecoderCommand(command, hasOutput, alwaysSuppress)
                )
            }
        }
    }

    @Test
    fun `a suppressing guard does not stop the unguarded commands`() {
        val unguarded = DecoderCommand.ALL - DecoderCommand.PLAY - DecoderCommand.SEEK

        for (command in unguarded) {
            val sink = routeDecoderCommand(command, hasOutput = true, suppress = alwaysSuppress)
            assertEquals(
                "command $command",
                if (command == DecoderCommand.DESTROY) CommandSink.DECODER else CommandSink.OUTPUT,
                sink
            )
        }
    }
}
