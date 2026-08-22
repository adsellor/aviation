/**
 * aviation_coordinator.h — Top-level orchestrator for the domain core.
 *
 * The coordinator is the single entry point for ALL playback operations.
 * It owns:
 * 1. The playback state machine (current state + transitions)
 * 2. The event bus (command + domain event channels)
 * 3. The playback context (current item, position, properties)
 * 4. The queue manager (items, shuffle, repeat, navigation)
 * 5. Auto-play logic, interruption handling, ad break coordination
 *
 * Thread safety:
 * All public methods acquire an internal mutex. The mutex is released
 * before firing events (snapshot-then-fire in the EventBus) to prevent
 * deadlocks if a listener re-enters the coordinator.
 *
 * Pure C. No platform imports.
 */

#ifndef AVIATION_COORDINATOR_H
#define AVIATION_COORDINATOR_H

#include "aviation_event_bus.h"
#include "aviation_queue.h"
#include "aviation_state_machine.h"
#include "aviation_types.h"

#ifdef __cplusplus
extern "C" {
#endif

/*
 * State transitions enqueue their events while holding the coordinator
 * mutex and fire them after release (see unlock_and_emit_pending). This
 * bounds that deferral window: if a transition enqueues more events than
 * fit, the newest are dropped and ONE AVIATION_EVT_ERROR_OCCURRED event
 * with code "EVENT_OVERFLOW" is emitted once the backlog flushes. The cap
 * lives here because both platforms size their callback plumbing against
 * it; 16 comfortably covers any single transition's fan-out.
 */
#define AVIATION_COORDINATOR_MAX_PENDING_EVENTS 16

/** Opaque handle to a coordinator instance. */
typedef struct AviationCoordinator AviationCoordinator;

/* ─── Lifecycle ───────────────────────────────────────────────────── */

/** Create a new coordinator. Caller must destroy with aviation_coordinator_destroy(). */
AviationCoordinator *aviation_coordinator_create(NativeHandleRetain retain_fn, NativeHandleRelease release_fn);

/** Destroy a coordinator and free all resources. */
void aviation_coordinator_destroy(AviationCoordinator *coord);

/* ─── Inbound commands (from JS/UI) ───────────────────────────────── */

/**
 * Load a media item without starting playback.
 *
 * Stops current playback if any, sets the item, emits CURRENT_ITEM_CHANGED,
 * transitions to Loading, but does not auto-play.
 */
void aviation_coordinator_load(AviationCoordinator *coord, const AviationMediaItem *item, AviationItemSource source,
                               int queue_index);

/**
 * Load a media item and start playback.
 *
 * Stops current playback if any, sets the item, emits CURRENT_ITEM_CHANGED,
 * transitions to Loading, and tracks auto-play pending.
 */
void aviation_coordinator_load_and_play(AviationCoordinator *coord, const AviationMediaItem *item,
                                        AviationItemSource source, int queue_index);

/** Start or resume playback. */
void aviation_coordinator_play(AviationCoordinator *coord);

/** Pause playback. */
void aviation_coordinator_pause(AviationCoordinator *coord);

/** Seek to a position in milliseconds. */
void aviation_coordinator_seek_to(AviationCoordinator *coord, int64_t position_ms);

/** Stop playback and clear the current item. */
void aviation_coordinator_stop(AviationCoordinator *coord);

/** Set playback rate. */
void aviation_coordinator_set_rate(AviationCoordinator *coord, double rate);

/** Set volume. */
void aviation_coordinator_set_volume(AviationCoordinator *coord, double volume);

/** Set muted. */
void aviation_coordinator_set_muted(AviationCoordinator *coord, bool muted);

/** Set loop mode. */
void aviation_coordinator_set_loop(AviationCoordinator *coord, bool loop);

/* ─── Queue operations (centralized, thread-safe) ─────────────────── */

/**
 * Set the entire queue contents.
 * Returns 0 on success, -1 on error.
 */
int aviation_coordinator_queue_set(AviationCoordinator *coord, const AviationMediaItem *items, int count);

/** Append an item to the queue. */
int aviation_coordinator_queue_add(AviationCoordinator *coord, const AviationMediaItem *item);

/** Insert an item after the given index. */
int aviation_coordinator_queue_insert_after(AviationCoordinator *coord, const AviationMediaItem *item, int after_index);

/** Remove the item at the given index. */
int aviation_coordinator_queue_remove(AviationCoordinator *coord, int index);

/** Move an item from one index to another. */
int aviation_coordinator_queue_move(AviationCoordinator *coord, int from_index, int to_index);

/** Clear all items from the queue. */
void aviation_coordinator_queue_clear(AviationCoordinator *coord);

/**
 * Skip to the next item in the queue (respects shuffle + repeat).
 * Loads and plays the item. Returns the new queue index, or -1 if queue ended.
 */
int aviation_coordinator_skip_next(AviationCoordinator *coord);

/**
 * Skip to the previous item in the queue (respects shuffle + repeat).
 * Returns the new queue index, or -1 if no previous.
 */
int aviation_coordinator_skip_previous(AviationCoordinator *coord);

/**
 * Skip to a specific queue index and begin playback (auto-play).
 * Returns 0 on success, -1 on invalid index.
 */
int aviation_coordinator_skip_to_index(AviationCoordinator *coord, int index);

/**
 * Skip to a specific queue index.
 * When auto_play is true the item begins playing once loaded; when false it is
 * positioned and loaded but left paused (settles at READY). This is the native
 * primitive behind "position without autoplay".
 * Returns 0 on success, -1 on invalid index.
 */
int aviation_coordinator_skip_to_index_ex(AviationCoordinator *coord, int index, bool auto_play);

/**
 * Resolve the next N queue indices from the current position.
 * Thread-safe wrapper around aviation_queue_resolve_next_n().
 * Returns the number of indices written to out_indices.
 */
int aviation_coordinator_queue_resolve_next_n(AviationCoordinator *coord, int *out_indices, int max_count);

/** Get current queue index. */
int aviation_coordinator_queue_get_index(const AviationCoordinator *coord);

/** Get queue item count. */
int aviation_coordinator_queue_get_count(const AviationCoordinator *coord);

/** Get a queue item by index. Returns NULL if invalid. */
const AviationMediaItem *aviation_coordinator_queue_get_item(const AviationCoordinator *coord, int index);

/** Set shuffle mode. */
void aviation_coordinator_queue_set_shuffle(AviationCoordinator *coord, bool enabled);

/** Get shuffle mode. */
bool aviation_coordinator_queue_get_shuffle(const AviationCoordinator *coord);

/** Set repeat mode. */
void aviation_coordinator_queue_set_repeat(AviationCoordinator *coord, AviationRepeatMode mode);

/** Get repeat mode. */
AviationRepeatMode aviation_coordinator_queue_get_repeat(const AviationCoordinator *coord);

/**
 * Handle queue auto-advance when playback ends.
 * Called internally by the coordinator when it receives PLAYBACK_ENDED.
 * Public for bridge layers that need to trigger it explicitly.
 */
void aviation_coordinator_queue_auto_advance(AviationCoordinator *coord);

/* ─── Ad break coordination ───────────────────────────────────────── */

/** Pause content for an ad break. */
void aviation_coordinator_content_pause_requested(AviationCoordinator *coord);

/** Resume content after an ad break. */
void aviation_coordinator_content_resume_requested(AviationCoordinator *coord);

/** Whether an ad break is currently in progress. */
bool aviation_coordinator_is_in_ad_break(const AviationCoordinator *coord);

/* ─── Inbound events (from native adapters) ───────────────────────── */

/**
 * Report a decoder event from the native adapter.
 */
void aviation_coordinator_on_decoder_event(AviationCoordinator *coord, const AviationDecoderEvent *event);

/**
 * Set the interruption policy. Default RESUME. A switch takes effect for the
 * next interruption; in-flight interruptions are not retroactively re-run.
 */
void aviation_coordinator_set_interruption_mode(AviationCoordinator *coord, AviationInterruptionPolicy mode);

/** Get the interruption policy. */
AviationInterruptionPolicy aviation_coordinator_get_interruption_mode(const AviationCoordinator *coord);

/**
 * Handle an audio interruption event.
 */
void aviation_coordinator_on_interruption(AviationCoordinator *coord, bool began, bool should_resume);

/* ─── State queries (thread-safe) ─────────────────────────────────── */

/** Get the current playback state. */
AviationPlaybackState aviation_coordinator_get_state(const AviationCoordinator *coord);

/** Get the current media position. */
AviationMediaPosition aviation_coordinator_get_position(const AviationCoordinator *coord);

/** Whether there is a current item loaded. */
bool aviation_coordinator_has_current_item(const AviationCoordinator *coord);

/** Get the current item. Returns a zero-initialized item if none. */
AviationMediaItem aviation_coordinator_get_current_item(const AviationCoordinator *coord);

/** Get the current item source. */
AviationItemSource aviation_coordinator_get_item_source(const AviationCoordinator *coord);

/** Get the current queue index. */
int aviation_coordinator_get_queue_index(const AviationCoordinator *coord);

/** Get playback rate. */
double aviation_coordinator_get_rate(const AviationCoordinator *coord);

/** Get volume. */
double aviation_coordinator_get_volume(const AviationCoordinator *coord);

/** Get muted state. */
bool aviation_coordinator_get_muted(const AviationCoordinator *coord);

/** Get loop state. */
bool aviation_coordinator_get_loop(const AviationCoordinator *coord);

/* ─── EventBus access ─────────────────────────────────────────────── */

/**
 * Get the event bus for subscribing to command and domain events.
 * The returned pointer is valid for the lifetime of the coordinator.
 */
AviationEventBus *aviation_coordinator_get_event_bus(AviationCoordinator *coord);

#ifdef __cplusplus
}
#endif

#endif /* AVIATION_COORDINATOR_H */
