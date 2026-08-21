package com.margelo.nitro.aviation.ima.adapters

/**
 * IMACommandInterceptor -- Command guard for IMA ad breaks on Android.
 *
 * Registered on the engine attachment as a command guard. When an ad
 * break is active, suppresses play and seek commands as defense-in-depth
 * (Media3 IMA's own ad scheduling is the primary control).
 */
class IMACommandInterceptor(private val adAdapter: IMAAdAdapter) {

    companion object {
        // From aviation_types.h
        private const val CMD_DECODER_PLAY = 1
        private const val CMD_DECODER_SEEK = 3
    }

    /**
     * Returns true if the command should be suppressed.
     */
    fun shouldSuppressCommand(commandType: Int): Boolean {
        if (!adAdapter.isPlayingAd) return false
        return commandType == CMD_DECODER_PLAY || commandType == CMD_DECODER_SEEK
    }
}
