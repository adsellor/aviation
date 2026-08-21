package com.margelo.nitro.aviation.bridge

/**
 * Decoder command ordinals, mirrored from `aviation_types.h`.
 *
 * One home rather than a private copy on the engine, so the routing policy
 * below and the engine that applies it cannot drift apart.
 */
internal object DecoderCommand {
    const val LOAD = 0
    const val PLAY = 1
    const val PAUSE = 2
    const val SEEK = 3
    const val STOP = 4
    const val DESTROY = 5
    const val SET_RATE = 6
    const val SET_VOLUME = 7
    const val SET_MUTED = 8

    val ALL = setOf(LOAD, PLAY, PAUSE, SEEK, STOP, DESTROY, SET_RATE, SET_VOLUME, SET_MUTED)
}

/** Where a decoder command ends up. */
internal enum class CommandSink {
    /** A guard vetoed it. Nothing runs. */
    SUPPRESSED,

    /** An output owns playback; it takes the command instead of the decoder. */
    OUTPUT,

    /** The local decoder. */
    DECODER,
}

/**
 * Which sink a decoder command belongs to.
 *
 * Extracted from the engine deliberately. The engine extends a generated Nitro
 * spec whose constructor runs JNI, and holds a JNI coordinator besides, so it
 * cannot be built on the host JVM — anything decided inside it is reachable
 * only from a device. This policy is pure, so it is testable, and the two
 * asymmetries below become reviewable instead of buried in a `when` block:
 *
 *  - **Only PLAY and SEEK consult the guard.** Inherited from IMA's ad-break
 *    suppression, which needed exactly those two. Whether STOP or the SET_*
 *    commands should also be suppressed mid-ad-break is an open question; this
 *    encodes today's answer rather than deciding it.
 *  - **DESTROY never redirects.** It is local teardown. An output's lifetime
 *    belongs to whoever installed it, not to the engine's decoder, so sending
 *    DESTROY onward would tear down a receiver the app still expects to be
 *    playing.
 *
 * [suppress] is consulted only for the commands that are guarded, so "which
 * commands consult the guard" is part of what this decides — not something the
 * caller has to know.
 */
internal fun routeDecoderCommand(
    commandType: Int,
    hasOutput: Boolean,
    suppress: (Int) -> Boolean
): CommandSink {
    val guarded = commandType == DecoderCommand.PLAY || commandType == DecoderCommand.SEEK
    if (guarded && suppress(commandType)) return CommandSink.SUPPRESSED

    if (commandType == DecoderCommand.DESTROY) return CommandSink.DECODER

    return if (hasOutput) CommandSink.OUTPUT else CommandSink.DECODER
}

/**
 * Becoming-noisy policy: whether the decoder should pause on the OS
 * "headphones unplugged" broadcast. Extracted from the engine so the default
 * and the mapping are pinned by test, DecoderCommandRouting-style.
 */
internal fun becomingNoisyHandlesBroadcasts(
    behavior: com.margelo.nitro.aviation.BecomingNoisyBehavior
): Boolean = behavior == com.margelo.nitro.aviation.BecomingNoisyBehavior.PAUSE
