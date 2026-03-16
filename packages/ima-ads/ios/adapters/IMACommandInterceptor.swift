/// IMACommandInterceptor — Command guard for IMA ad breaks.
///
/// Registered on AviationEngineRegistry.commandGuardBlock. When an ad
/// break is active, suppresses play and seek commands as defense-in-depth
/// (the IMA SDK's contentPauseRequested/contentResumeRequested is primary).
///
/// This class lives in the IMA package (not core) to preserve the
/// package boundary where IMA is an optional add-on.
class IMACommandInterceptor {
    private weak var adAdapter: IMAAdAdapter?

    init(adAdapter: IMAAdAdapter) {
        self.adAdapter = adAdapter
    }

    /// Returns true if the command should be suppressed.
    /// Only suppresses play and seek during active ad breaks.
    func shouldSuppressCommand(_ commandType: UInt32) -> Bool {
        guard let adapter = adAdapter, adapter.isPlayingAd else { return false }
        // Values from aviation_types.h:
        // AVIATION_CMD_DECODER_PLAY = 1
        // AVIATION_CMD_DECODER_SEEK = 3
        return commandType == 1 || commandType == 3
    }
}
