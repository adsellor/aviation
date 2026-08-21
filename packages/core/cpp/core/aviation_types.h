/**
 * aviation_types.h — All domain types for the Aviation media player core.
 *
 * Pure C. Zero platform imports. This file defines every enum, struct,
 * and constant used by the domain core. All types are prefixed with
 * `Aviation` to avoid namespace collisions.
 *
 * Design notes:
 * - Fixed-size char arrays instead of std::string (no heap allocation
 *   for typical metadata). Callers must ensure null-termination.
 * - Sentinel values instead of std::optional.
 * - Function pointers with void* user_data instead of std::function.
 */

#ifndef AVIATION_TYPES_H
#define AVIATION_TYPES_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ─── String buffer sizes ─────────────────────────────────────────── */

#define AVIATION_MAX_URI_LEN 2048
#define AVIATION_MAX_TITLE_LEN 512
#define AVIATION_MAX_ARTIST_LEN 256
#define AVIATION_MAX_ALBUM_LEN 256
#define AVIATION_MAX_ARTWORK_LEN 2048
#define AVIATION_MAX_ERROR_LEN 1024
#define AVIATION_MAX_ERROR_CODE_LEN 128
#define AVIATION_MAX_ID_LEN 512
#define AVIATION_MAX_AD_ID_LEN 256

/* ─── Queue limits ────────────────────────────────────────────────── */

#define AVIATION_MAX_QUEUE_SIZE 1024

/* ─── Event bus limits ────────────────────────────────────────────── */

#define AVIATION_MAX_LISTENERS 64

/* ─── Enums ───────────────────────────────────────────────────────── */

/**
 * Domain-level playback state.
 *
 * This is the domain's own state — not AVPlayer's or ExoPlayer's state.
 * Platform decoder states are translated into AviationDecoderState and
 * fed into the state machine, which maintains AviationPlaybackState.
 */
typedef enum {
    AVIATION_STATE_IDLE = 0,
    AVIATION_STATE_LOADING = 1,
    AVIATION_STATE_READY = 2,
    AVIATION_STATE_PLAYING = 3,
    AVIATION_STATE_PAUSED = 4,
    AVIATION_STATE_BUFFERING = 5,
    AVIATION_STATE_STOPPED = 6,
    AVIATION_STATE_ERROR = 7,
} AviationPlaybackState;

/**
 * Decoder state reported by the native decoder adapter.
 *
 * The decoder adapter translates platform-specific states
 * (AVPlayerItem.status, ExoPlayer playback state) into these values.
 */
typedef enum {
    AVIATION_DECODER_IDLE = 0,
    AVIATION_DECODER_LOADING = 1,
    AVIATION_DECODER_READY = 2,
    AVIATION_DECODER_BUFFERING = 3,
    AVIATION_DECODER_ENDED = 4,
    AVIATION_DECODER_ERROR = 5,
    /* Externally observed transport changes (PiP controls, native
       fullscreen transport, media notifications, interruptions). The
       platform decoder was paused/resumed by an actor other than the
       coordinator; the state machine syncs to it. Command-driven
       pauses/plays also report these — the transitions are idempotent. */
    AVIATION_DECODER_PAUSED = 6,
    AVIATION_DECODER_PLAYING = 7,
} AviationDecoderState;

/**
 * Media type classification.
 */
typedef enum {
    AVIATION_MEDIA_AUDIO_ON_DEMAND = 0,
    AVIATION_MEDIA_VIDEO_ON_DEMAND = 1,
    AVIATION_MEDIA_AUDIO_LIVE = 2,
    AVIATION_MEDIA_VIDEO_LIVE = 3,
} AviationMediaType;

/**
 * How the current item was loaded.
 */
typedef enum {
    AVIATION_SOURCE_NONE = 0,
    AVIATION_SOURCE_QUEUE = 1,
    AVIATION_SOURCE_DIRECT = 2,
    AVIATION_SOURCE_EXTERNAL = 3,
} AviationItemSource;

/**
 * Repeat mode for queue playback.
 */
typedef enum {
    AVIATION_REPEAT_OFF = 0,
    AVIATION_REPEAT_ONE = 1,
    AVIATION_REPEAT_ALL = 2,
} AviationRepeatMode;

/**
 * Interruption resume policy, applied by the coordinator when the audio
 * session is interrupted (phone call, focus loss). Named ...Policy rather
 * than ...Mode because the JS-facing type AviationInterruptionMode exists
 * separately on the Nitro boundary.
 */
typedef enum {
    /* Pause on begin; on end resume iff the OS says should_resume and
     * playback was interrupted while playing. Default. */
    AVIATION_INTERRUPTION_RESUME = 0,
    /* Pause on begin; never auto-resume (audiobook-style). */
    AVIATION_INTERRUPTION_PAUSE = 1,
    /* Do not touch transport (session-only or recording use cases). */
    AVIATION_INTERRUPTION_IGNORE = 2,
} AviationInterruptionPolicy;

/**
 * Command event types — outbound from domain to adapters.
 *
 * The state machine emits these when it needs an adapter to perform
 * an action. Native adapters subscribe to command events and execute
 * the corresponding platform API calls.
 */
typedef enum {
    /* Decoder commands */
    AVIATION_CMD_DECODER_LOAD = 0,
    AVIATION_CMD_DECODER_PLAY = 1,
    AVIATION_CMD_DECODER_PAUSE = 2,
    AVIATION_CMD_DECODER_SEEK = 3,
    AVIATION_CMD_DECODER_STOP = 4,
    AVIATION_CMD_DECODER_DESTROY = 5,
    AVIATION_CMD_DECODER_SET_RATE = 6,
    AVIATION_CMD_DECODER_SET_VOLUME = 7,
    AVIATION_CMD_DECODER_SET_MUTED = 8,

    /* Audio session commands */
    AVIATION_CMD_AUDIO_SESSION_ACTIVATE = 9,
    AVIATION_CMD_AUDIO_SESSION_DEACTIVATE = 10,

    /* Media session commands */
    AVIATION_CMD_MEDIA_SESSION_SET_NOW_PLAYING = 11,
    AVIATION_CMD_MEDIA_SESSION_SET_PLAYBACK_STATE = 12,
    AVIATION_CMD_MEDIA_SESSION_DESTROY = 13,

    /* Video surface commands */
    AVIATION_CMD_VIDEO_SURFACE_ATTACH = 14,
    AVIATION_CMD_VIDEO_SURFACE_DETACH = 15,
} AviationCommandType;

/**
 * Domain event types — outbound from domain to observers.
 *
 * These represent meaningful domain-level occurrences that the UI layer,
 * analytics, and logging subscribe to.
 */
typedef enum {
    /* State */
    AVIATION_EVT_STATE_CHANGED = 0,
    AVIATION_EVT_POSITION_UPDATED = 1,
    AVIATION_EVT_BUFFERING_STARTED = 2,
    AVIATION_EVT_BUFFERING_ENDED = 3,

    /* Item tracking */
    AVIATION_EVT_CURRENT_ITEM_CHANGED = 4,
    AVIATION_EVT_PLAYBACK_ENDED = 5,

    /* Queue */
    AVIATION_EVT_QUEUE_END = 6,
    AVIATION_EVT_QUEUE_ITEM_CHANGED = 7,

    /* Error */
    AVIATION_EVT_ERROR_OCCURRED = 8,

    /* Player properties */
    AVIATION_EVT_RATE_CHANGED = 9,
    AVIATION_EVT_VOLUME_CHANGED = 10,
    AVIATION_EVT_MUTED_CHANGED = 11,

    /* Ads */
    AVIATION_EVT_AD_BREAK_STARTED = 12,
    AVIATION_EVT_AD_BREAK_ENDED = 13,
    AVIATION_EVT_AD_STARTED = 14,
    AVIATION_EVT_AD_COMPLETED = 15,
    AVIATION_EVT_AD_PROGRESS = 16,
    AVIATION_EVT_AD_SKIPPED = 17,
    AVIATION_EVT_AD_TAPPED = 18,
    AVIATION_EVT_AD_ERROR = 19,
    AVIATION_EVT_AD_BUFFERING = 20,
    AVIATION_EVT_ALL_ADS_COMPLETED = 21,

    /* Cache observability (emitted in Phase 6) */
    AVIATION_EVT_CACHE_HIT = 22,
    AVIATION_EVT_CACHE_MISS = 23,

    /* Preload lifecycle (emitted in Phase 7) */
    AVIATION_EVT_PRELOAD_STARTED = 24,
    AVIATION_EVT_PRELOAD_COMPLETED = 25,

    /* Performance metrics (emitted in Phase 7/9) */
    AVIATION_EVT_TTFF = 26,

    /* Bitrate observability (emitted when ABR switches quality) */
    AVIATION_EVT_BITRATE_CHANGED = 27,

    /* Interruption began/ended — emitted on every transition regardless of
     * policy, so observers are symmetric across modes. */
    AVIATION_EVT_INTERRUPTION = 28,
} AviationDomainEventType;

/**
 * Decoder event types — inbound from native adapter to domain.
 */
typedef enum {
    AVIATION_DECODER_EVT_STATE_CHANGED = 0,
    AVIATION_DECODER_EVT_TIME_UPDATE = 1,
    AVIATION_DECODER_EVT_ERROR = 2,
    AVIATION_DECODER_EVT_BITRATE_CHANGE = 3,
} AviationDecoderEventType;

/* ─── Structs ─────────────────────────────────────────────────────── */

/**
 * Unified time model for live and on-demand media.
 *
 * For on-demand: durationMs is finite, progress is meaningful.
 * For live: durationMs is INT64_MAX, liveEdgeOffsetMs is meaningful.
 */
typedef struct {
    int64_t currentMs;
    int64_t durationMs; /* INT64_MAX for live streams */
    int64_t seekableStartMs;
    int64_t seekableEndMs;
    bool isLive;
} AviationMediaPosition;

/**
 * Domain media item — platform-agnostic descriptor.
 *
 * Contains only what the domain needs for coordination.
 * Platform-specific details (DRM, headers) live in the native
 * HybridMediaItem and are accessed via nativeHandle.
 */
typedef struct {
    char id[AVIATION_MAX_ID_LEN];
    char uri[AVIATION_MAX_URI_LEN];
    int32_t mediaType; /* AviationMediaType */
    char title[AVIATION_MAX_TITLE_LEN];
    char artist[AVIATION_MAX_ARTIST_LEN];
    char album[AVIATION_MAX_ALBUM_LEN];
    char artworkUri[AVIATION_MAX_ARTWORK_LEN];
    int64_t durationHintMs;

    /**
     * Opaque native handle — allows the coordinator to pass the original
     * native media item reference back to the decoder adapter without
     * the domain needing to know its contents.
     *
     * On iOS: bridged pointer to HybridMediaItem
     * On Android: JNI-related handle
     *
     * The domain NEVER dereferences this pointer. It just passes it through.
     */
    void *nativeHandle;
} AviationMediaItem;

/**
 * Ad break info — describes a pre-roll, mid-roll, or post-roll break.
 */
typedef struct {
    int32_t breakIndex;
    double breakTimeMs; /* 0 = pre-roll, -1 = post-roll, >0 = mid-roll */
    int32_t totalAdsInBreak;
} AviationAdBreakInfo;

/**
 * Ad info — describes a single ad within a break.
 */
typedef struct {
    char adId[AVIATION_MAX_AD_ID_LEN];
    char title[AVIATION_MAX_TITLE_LEN];
    double durationMs;
    double currentMs;
    int32_t adIndexInBreak;
    int32_t totalAdsInBreak;
    bool isSkippable;
    double skipOffsetMs;
} AviationAdInfo;

/**
 * Command event — outbound from state machine to adapters.
 *
 * Tagged union: check `type` to know which fields are valid.
 */
typedef struct {
    int32_t type; /* AviationCommandType */

    /* DECODER_LOAD payload */
    char uri[AVIATION_MAX_URI_LEN];
    int32_t mediaType; /* AviationMediaType */
    void *nativeHandle;

    /* DECODER_SEEK payload */
    int64_t positionMs;

    /* DECODER_SET_RATE payload */
    double rate;

    /* DECODER_SET_VOLUME payload */
    double volume;

    /* DECODER_SET_MUTED payload */
    bool muted;
} AviationCommandEvent;

/**
 * Domain event — outbound from domain to observers.
 *
 * Tagged union: check `type` to know which fields are valid.
 */
typedef struct {
    int32_t type; /* AviationDomainEventType */

    /* STATE_CHANGED */
    int32_t oldState; /* AviationPlaybackState */
    int32_t newState; /* AviationPlaybackState */

    /* POSITION_UPDATED */
    AviationMediaPosition position;

    /* CURRENT_ITEM_CHANGED */
    AviationMediaItem item;
    int32_t itemSource; /* AviationItemSource */
    int32_t queueIndex;

    /* ERROR */
    char errorMessage[AVIATION_MAX_ERROR_LEN];
    char errorCode[AVIATION_MAX_ERROR_CODE_LEN];

    /* Property changes */
    double rate;
    double volume;
    bool muted;

    /* BUFFERING */
    int64_t bufferingDurationMs;

    /* AD payloads */
    AviationAdBreakInfo adBreakInfo;
    AviationAdInfo adInfo;
    char adErrorMessage[AVIATION_MAX_ERROR_LEN];

    /* CACHE_HIT / CACHE_MISS payload */
    char cacheUri[AVIATION_MAX_URI_LEN];
    int64_t cacheBytes; /* bytes cached (CACHE_HIT only, 0 for MISS) */

    /* PRELOAD_STARTED / PRELOAD_COMPLETED / PRELOAD_FAILED payload */
    char preloadUri[AVIATION_MAX_URI_LEN];
    int32_t preloadLayer;                      /* 1 = cache pre-download, 2 = warm pool */
    int64_t preloadDurationMs;                 /* milliseconds, COMPLETED only */
    char preloadError[AVIATION_MAX_ERROR_LEN]; /* FAILED only */

    /* TTFF payload */
    int64_t ttffMs;      /* milliseconds */
    char ttffSource[32]; /* "cold", "cache_hit", "warm_pool" */
    char ttffUri[AVIATION_MAX_URI_LEN];

    /* BITRATE_CHANGED payload */
    int64_t videoBitrateBps; /* 0 = unavailable */
    int64_t audioBitrateBps; /* 0 = unavailable */

    /* INTERRUPTION payload */
    bool interruptionBegan;           /* true = began, false = ended */
    bool interruptionShouldResume;    /* OS resume hint; meaningful on end */
    int32_t interruptionResumePolicy; /* AviationInterruptionPolicy in effect */
} AviationDomainEvent;

/**
 * Decoder event — inbound from native adapter to domain.
 */
typedef struct {
    int32_t type; /* AviationDecoderEventType */

    /* STATE_CHANGED */
    int32_t decoderState; /* AviationDecoderState */

    /* TIME_UPDATE */
    AviationMediaPosition position;

    /* ERROR */
    char errorMessage[AVIATION_MAX_ERROR_LEN];
    char errorCode[AVIATION_MAX_ERROR_CODE_LEN];

    /* BITRATE_CHANGE */
    int64_t bitrateBps;
    int64_t videoBitrateBps; /* video-only bitrate, 0 if unavailable */
    int64_t audioBitrateBps; /* audio-only bitrate, 0 if unavailable */
} AviationDecoderEvent;

/* ─── Callback types ──────────────────────────────────────────────── */

/** Command event listener. */
typedef void (*AviationCommandListener)(const AviationCommandEvent *event, void *user_data);

/** Domain event listener. */
typedef void (*AviationDomainListener)(const AviationDomainEvent *event, void *user_data);

/** Native handle retain/release — for platform bridges to manage opaque pointer lifetimes. */
typedef void (*NativeHandleRetain)(void *);
typedef void (*NativeHandleRelease)(void *);

/* ─── Helper functions ────────────────────────────────────────────── */

/** Compute normalized progress (0.0–1.0) for on-demand, 0.0 for live. */
static inline double aviation_position_progress(const AviationMediaPosition *pos) {
    if (pos->isLive || pos->durationMs <= 0)
        return 0.0;
    double p = (double)pos->currentMs / (double)pos->durationMs;
    if (p < 0.0)
        return 0.0;
    if (p > 1.0)
        return 1.0;
    return p;
}

/** Compute live edge offset in ms. 0 for on-demand. */
static inline int64_t aviation_position_live_edge_offset(const AviationMediaPosition *pos) {
    if (!pos->isLive)
        return 0;
    int64_t offset = pos->seekableEndMs - pos->currentMs;
    return offset > 0 ? offset : 0;
}

/** Whether position is at the live edge (within threshold). */
static inline bool aviation_position_is_at_live_edge(const AviationMediaPosition *pos, int64_t thresholdMs) {
    return pos->isLive && aviation_position_live_edge_offset(pos) < thresholdMs;
}

/** Create a zero MediaPosition. */
static inline AviationMediaPosition aviation_position_zero(void) {
    AviationMediaPosition pos = {0};
    return pos;
}

/** Check if a media type is video. */
static inline bool aviation_media_type_is_video(int32_t mediaType) {
    return mediaType == AVIATION_MEDIA_VIDEO_ON_DEMAND || mediaType == AVIATION_MEDIA_VIDEO_LIVE;
}

/** Check if a media type is live. */
static inline bool aviation_media_type_is_live(int32_t mediaType) {
    return mediaType == AVIATION_MEDIA_AUDIO_LIVE || mediaType == AVIATION_MEDIA_VIDEO_LIVE;
}

#ifdef __cplusplus
}
#endif

#endif /* AVIATION_TYPES_H */
