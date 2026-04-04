/**
 * aviation_coordinator.c — Top-level orchestrator implementation.
 *
 * Thread-safe via pthread_mutex. All public methods acquire the mutex.
 * State transitions emit domain events after releasing the mutex
 * (via the EventBus's snapshot-then-fire pattern).
 */

#include "aviation_coordinator.h"
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

/* ─── Internal state ──────────────────────────────────────────────── */

struct AviationCoordinator {
    pthread_mutex_t mutex;
    AviationEventBus *event_bus;
    AviationPlaybackContext context;
    AviationQueueManager *queue;
    AviationPlaybackState state;

    NativeHandleRetain retain_fn;
    NativeHandleRelease release_fn;

    bool auto_play_pending;
    bool was_playing_before_interruption;
    bool in_ad_break;
    bool was_playing_before_ad_break;
};

/* ─── Internal helpers ────────────────────────────────────────────── */

/**
 * Perform a state transition. Must be called with mutex held.
 * The event bus emits via snapshot-then-fire, so it is safe to hold
 * the mutex during emit (the bus copies listeners under its own lock
 * and fires outside of it).
 *
 * HOWEVER: if a listener calls back into the coordinator, it will
 * deadlock because we hold the coordinator mutex. To avoid this,
 * we rely on the convention that listeners MUST NOT re-enter the
 * coordinator synchronously. In practice, all bridge layers dispatch
 * callbacks asynchronously (to main thread or a handler thread).
 */
static void transition(AviationCoordinator *coord, AviationPlaybackState new_state) {
    AviationPlaybackState old_state = coord->state;
    coord->state = new_state;

    if (old_state != new_state) {
        AviationDomainEvent evt;
        memset(&evt, 0, sizeof(evt));
        evt.type = AVIATION_EVT_STATE_CHANGED;
        evt.oldState = (int32_t)old_state;
        evt.newState = (int32_t)new_state;
        aviation_event_bus_emit_domain(coord->event_bus, &evt);
    }
}

static void apply_state_result(AviationCoordinator *coord, AviationStateResult result) {
    if (result.transitioned) {
        transition(coord, result.new_state);
    }
}

static void emit_queue_mutated(AviationCoordinator *coord) {
    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = AVIATION_EVT_QUEUE_ITEM_CHANGED;
    aviation_event_bus_emit_domain(coord->event_bus, &evt);
}

static void emit_current_item_changed(AviationCoordinator *coord) {
    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = AVIATION_EVT_CURRENT_ITEM_CHANGED;
    evt.item = coord->context.current_item;
    evt.itemSource = coord->context.item_source;
    evt.queueIndex = coord->context.queue_index;
    aviation_event_bus_emit_domain(coord->event_bus, &evt);
}

/* ─── Lifecycle ───────────────────────────────────────────────────── */

AviationCoordinator *aviation_coordinator_create(NativeHandleRetain retain_fn, NativeHandleRelease release_fn) {
    AviationCoordinator *coord = (AviationCoordinator *)calloc(1, sizeof(AviationCoordinator));
    if (!coord)
        return NULL;

    pthread_mutex_init(&coord->mutex, NULL);

    coord->retain_fn = retain_fn;
    coord->release_fn = release_fn;

    coord->event_bus = aviation_event_bus_create();
    if (!coord->event_bus) {
        free(coord);
        return NULL;
    }

    aviation_context_init(&coord->context, coord->event_bus);

    coord->queue = aviation_queue_create();
    if (!coord->queue) {
        aviation_event_bus_destroy(coord->event_bus);
        free(coord);
        return NULL;
    }

    coord->state = AVIATION_STATE_IDLE;
    return coord;
}

void aviation_coordinator_destroy(AviationCoordinator *coord) {
    if (!coord)
        return;

    /* Release current item if any */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    aviation_event_bus_remove_all_listeners(coord->event_bus);
    aviation_event_bus_destroy(coord->event_bus);
    aviation_queue_destroy(coord->queue);
    pthread_mutex_destroy(&coord->mutex);
    free(coord);
}

/* ─── Inbound commands ────────────────────────────────────────────── */

void aviation_coordinator_load(AviationCoordinator *coord, const AviationMediaItem *item,
                               AviationItemSource source, int queue_index) {
    if (!coord || !item)
        return;

    pthread_mutex_lock(&coord->mutex);

    /* Stop current playback if not idle/stopped/error */
    if (coord->state != AVIATION_STATE_IDLE && coord->state != AVIATION_STATE_STOPPED &&
        coord->state != AVIATION_STATE_ERROR) {
        AviationStateResult r = aviation_state_stop(coord->state, &coord->context);
        apply_state_result(coord, r);
    }

    /* Release old nativeHandle before replacing */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    /* Set the new item */
    coord->context.current_item = *item;
    coord->context.has_current_item = true;
    coord->context.item_source = (int32_t)source;
    coord->context.queue_index = queue_index;

    /* Retain new nativeHandle */
    if (item->nativeHandle && coord->retain_fn) {
        coord->retain_fn(item->nativeHandle);
    }

    /* Emit item change event */
    emit_current_item_changed(coord);

    /* DO NOT mark auto-play pending - this is the key difference from load_and_play */
    coord->auto_play_pending = false;

    /* Transition to Loading */
    AviationStateResult r = aviation_state_play(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_load_and_play(AviationCoordinator *coord, const AviationMediaItem *item,
                                        AviationItemSource source, int queue_index) {
    if (!coord || !item)
        return;

    pthread_mutex_lock(&coord->mutex);

    /* Stop current playback if not idle/stopped/error */
    if (coord->state != AVIATION_STATE_IDLE && coord->state != AVIATION_STATE_STOPPED &&
        coord->state != AVIATION_STATE_ERROR) {
        AviationStateResult r = aviation_state_stop(coord->state, &coord->context);
        apply_state_result(coord, r);
    }

    /* Release old nativeHandle before replacing */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    /* Set the new item */
    coord->context.current_item = *item;
    coord->context.has_current_item = true;
    coord->context.item_source = (int32_t)source;
    coord->context.queue_index = queue_index;

    /* Retain new nativeHandle */
    if (item->nativeHandle && coord->retain_fn) {
        coord->retain_fn(item->nativeHandle);
    }

    /* Emit item change event */
    emit_current_item_changed(coord);

    /* Mark auto-play pending */
    coord->auto_play_pending = true;

    /* Transition to Loading */
    AviationStateResult r = aviation_state_play(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_play(AviationCoordinator *coord) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    AviationStateResult r = aviation_state_play(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_pause(AviationCoordinator *coord) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->auto_play_pending = false;
    AviationStateResult r = aviation_state_pause(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_seek_to(AviationCoordinator *coord, int64_t position_ms) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    AviationStateResult r = aviation_state_seek(coord->state, position_ms, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_stop(AviationCoordinator *coord) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->auto_play_pending = false;
    AviationStateResult r = aviation_state_stop(coord->state, &coord->context);
    apply_state_result(coord, r);

    /* Release nativeHandle before clearing */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    coord->context.has_current_item = false;
    memset(&coord->context.current_item, 0, sizeof(AviationMediaItem));
    coord->context.position = aviation_position_zero();
    coord->context.item_source = AVIATION_SOURCE_NONE;
    coord->context.queue_index = -1;

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_set_rate(AviationCoordinator *coord, double rate) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->context.rate = rate;

    AviationCommandEvent cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = AVIATION_CMD_DECODER_SET_RATE;
    cmd.rate = rate;
    aviation_event_bus_emit_command(coord->event_bus, &cmd);

    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = AVIATION_EVT_RATE_CHANGED;
    evt.rate = rate;
    aviation_event_bus_emit_domain(coord->event_bus, &evt);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_set_volume(AviationCoordinator *coord, double volume) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->context.volume = volume;

    AviationCommandEvent cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = AVIATION_CMD_DECODER_SET_VOLUME;
    cmd.volume = volume;
    aviation_event_bus_emit_command(coord->event_bus, &cmd);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_set_muted(AviationCoordinator *coord, bool muted) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->context.muted = muted;

    AviationCommandEvent cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = AVIATION_CMD_DECODER_SET_MUTED;
    cmd.muted = muted;
    aviation_event_bus_emit_command(coord->event_bus, &cmd);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_set_loop(AviationCoordinator *coord, bool loop) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);
    coord->context.loop = loop;
    pthread_mutex_unlock(&coord->mutex);
}

/* ─── Queue operations ────────────────────────────────────────────── */

int aviation_coordinator_queue_set(AviationCoordinator *coord, const AviationMediaItem *items, int count) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);
    int result = aviation_queue_set(coord->queue, items, count);
    if (result == 0)
        emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
    return result;
}

int aviation_coordinator_queue_add(AviationCoordinator *coord, const AviationMediaItem *item) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);
    int result = aviation_queue_add(coord->queue, item);
    if (result == 0)
        emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
    return result;
}

int aviation_coordinator_queue_insert_after(AviationCoordinator *coord, const AviationMediaItem *item,
                                            int after_index) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);
    int result = aviation_queue_insert_after(coord->queue, item, after_index);
    if (result == 0)
        emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
    return result;
}

int aviation_coordinator_queue_remove(AviationCoordinator *coord, int index) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);
    int result = aviation_queue_remove(coord->queue, index);
    if (result == 0)
        emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
    return result;
}

int aviation_coordinator_queue_move(AviationCoordinator *coord, int from_index, int to_index) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);
    int result = aviation_queue_move(coord->queue, from_index, to_index);
    if (result == 0)
        emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
    return result;
}

void aviation_coordinator_queue_clear(AviationCoordinator *coord) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);
    aviation_queue_clear(coord->queue);
    emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
}

int aviation_coordinator_skip_next(AviationCoordinator *coord) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);

    int next_index = aviation_queue_resolve_next(coord->queue);
    if (next_index < 0) {
        /* Queue ended */
        AviationDomainEvent evt;
        memset(&evt, 0, sizeof(evt));
        evt.type = AVIATION_EVT_QUEUE_END;
        aviation_event_bus_emit_domain(coord->event_bus, &evt);
        pthread_mutex_unlock(&coord->mutex);
        return -1;
    }

    aviation_queue_set_index(coord->queue, next_index);
    const AviationMediaItem *item = aviation_queue_get_item(coord->queue, next_index);
    if (!item) {
        pthread_mutex_unlock(&coord->mutex);
        return -1;
    }

    /* Stop current, set new item, load and play */
    if (coord->state != AVIATION_STATE_IDLE && coord->state != AVIATION_STATE_STOPPED &&
        coord->state != AVIATION_STATE_ERROR) {
        AviationStateResult r = aviation_state_stop(coord->state, &coord->context);
        apply_state_result(coord, r);
    }

    /* Release old nativeHandle before replacing */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    coord->context.current_item = *item;
    coord->context.has_current_item = true;
    coord->context.item_source = AVIATION_SOURCE_QUEUE;
    coord->context.queue_index = next_index;
    coord->auto_play_pending = true;

    /* Retain new nativeHandle */
    if (item->nativeHandle && coord->retain_fn) {
        coord->retain_fn(item->nativeHandle);
    }

    emit_current_item_changed(coord);

    AviationStateResult r = aviation_state_play(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
    return next_index;
}

int aviation_coordinator_skip_previous(AviationCoordinator *coord) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);

    int prev_index = aviation_queue_resolve_previous(coord->queue);
    if (prev_index < 0) {
        pthread_mutex_unlock(&coord->mutex);
        return -1;
    }

    aviation_queue_set_index(coord->queue, prev_index);
    const AviationMediaItem *item = aviation_queue_get_item(coord->queue, prev_index);
    if (!item) {
        pthread_mutex_unlock(&coord->mutex);
        return -1;
    }

    if (coord->state != AVIATION_STATE_IDLE && coord->state != AVIATION_STATE_STOPPED &&
        coord->state != AVIATION_STATE_ERROR) {
        AviationStateResult r = aviation_state_stop(coord->state, &coord->context);
        apply_state_result(coord, r);
    }

    /* Release old nativeHandle before replacing */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    coord->context.current_item = *item;
    coord->context.has_current_item = true;
    coord->context.item_source = AVIATION_SOURCE_QUEUE;
    coord->context.queue_index = prev_index;
    coord->auto_play_pending = true;

    /* Retain new nativeHandle */
    if (item->nativeHandle && coord->retain_fn) {
        coord->retain_fn(item->nativeHandle);
    }

    emit_current_item_changed(coord);

    AviationStateResult r = aviation_state_play(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
    return prev_index;
}

int aviation_coordinator_skip_to_index(AviationCoordinator *coord, int index) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&coord->mutex);

    const AviationMediaItem *item = aviation_queue_get_item(coord->queue, index);
    if (!item) {
        pthread_mutex_unlock(&coord->mutex);
        return -1;
    }

    aviation_queue_set_index(coord->queue, index);

    if (coord->state != AVIATION_STATE_IDLE && coord->state != AVIATION_STATE_STOPPED &&
        coord->state != AVIATION_STATE_ERROR) {
        AviationStateResult r = aviation_state_stop(coord->state, &coord->context);
        apply_state_result(coord, r);
    }

    /* Release old nativeHandle before replacing */
    if (coord->context.has_current_item && coord->context.current_item.nativeHandle && coord->release_fn) {
        coord->release_fn(coord->context.current_item.nativeHandle);
    }

    coord->context.current_item = *item;
    coord->context.has_current_item = true;
    coord->context.item_source = AVIATION_SOURCE_QUEUE;
    coord->context.queue_index = index;
    coord->auto_play_pending = true;

    /* Retain new nativeHandle */
    if (item->nativeHandle && coord->retain_fn) {
        coord->retain_fn(item->nativeHandle);
    }

    emit_current_item_changed(coord);

    AviationStateResult r = aviation_state_play(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
    return 0;
}

int aviation_coordinator_queue_resolve_next_n(AviationCoordinator *coord, int *out_indices, int max_count) {
    if (!coord)
        return 0;
    pthread_mutex_lock(&coord->mutex);
    int n = aviation_queue_resolve_next_n(coord->queue, out_indices, max_count);
    pthread_mutex_unlock(&coord->mutex);
    return n;
}

int aviation_coordinator_queue_get_index(const AviationCoordinator *coord) {
    if (!coord)
        return -1;
    /* For const query, cast away const for mutex (common C pattern) */
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    int idx = aviation_queue_get_index(coord->queue);
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return idx;
}

int aviation_coordinator_queue_get_count(const AviationCoordinator *coord) {
    if (!coord)
        return 0;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    int count = aviation_queue_get_count(coord->queue);
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return count;
}

const AviationMediaItem *aviation_coordinator_queue_get_item(const AviationCoordinator *coord, int index) {
    if (!coord)
        return NULL;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    const AviationMediaItem *item = aviation_queue_get_item(coord->queue, index);
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return item;
}

void aviation_coordinator_queue_set_shuffle(AviationCoordinator *coord, bool enabled) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);
    aviation_queue_set_shuffle(coord->queue, enabled);
    emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
}

bool aviation_coordinator_queue_get_shuffle(const AviationCoordinator *coord) {
    if (!coord)
        return false;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    bool s = aviation_queue_get_shuffle(coord->queue);
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return s;
}

void aviation_coordinator_queue_set_repeat(AviationCoordinator *coord, AviationRepeatMode mode) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);
    aviation_queue_set_repeat(coord->queue, mode);
    emit_queue_mutated(coord);
    pthread_mutex_unlock(&coord->mutex);
}

AviationRepeatMode aviation_coordinator_queue_get_repeat(const AviationCoordinator *coord) {
    if (!coord)
        return AVIATION_REPEAT_OFF;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    AviationRepeatMode m = aviation_queue_get_repeat(coord->queue);
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return m;
}

void aviation_coordinator_queue_auto_advance(AviationCoordinator *coord) {
    if (!coord)
        return;

    /* Check repeat-one first */
    pthread_mutex_lock(&coord->mutex);
    AviationRepeatMode mode = aviation_queue_get_repeat(coord->queue);
    int current_idx = aviation_queue_get_index(coord->queue);
    bool queue_empty = aviation_queue_is_empty(coord->queue);
    pthread_mutex_unlock(&coord->mutex);

    if (queue_empty || current_idx < 0)
        return;

    if (mode == AVIATION_REPEAT_ONE) {
        aviation_coordinator_skip_to_index(coord, current_idx);
        return;
    }

    int next = aviation_coordinator_skip_next(coord);
    if (next < 0) {
        /* Queue ended — skip_next already emits QUEUE_END */
    }
}

/* ─── Ad break coordination ───────────────────────────────────────── */

void aviation_coordinator_content_pause_requested(AviationCoordinator *coord) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->in_ad_break = true;
    /* Resume after ad break if we were in any active playback state,
       not just PLAYING. Pre-roll ads fire contentPauseRequested before
       the content player reaches PLAYING (still LOADING or READY with
       auto_play_pending). */
    coord->was_playing_before_ad_break = (coord->state == AVIATION_STATE_PLAYING ||
                                          coord->state == AVIATION_STATE_BUFFERING || coord->auto_play_pending);

    AviationStateResult r = aviation_state_pause(coord->state, &coord->context);
    apply_state_result(coord, r);

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_content_resume_requested(AviationCoordinator *coord) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    coord->in_ad_break = false;
    if (coord->was_playing_before_ad_break) {
        coord->was_playing_before_ad_break = false;

        /* The state machine may already think we're PLAYING (auto-play
           fired during the ad), but the decoder's AVPlayer/ExoPlayer was
           controlled by IMA and is now paused. We must emit CMD_DECODER_PLAY
           unconditionally to actually resume the native player.

           If we're in LOADING, set auto_play_pending so playback starts
           once the decoder reports READY. */
        if (coord->state == AVIATION_STATE_LOADING) {
            coord->auto_play_pending = true;
        } else if (coord->state == AVIATION_STATE_PLAYING) {
            /* Force a CMD_DECODER_PLAY even though the state machine
               thinks we're already playing. */
            AviationCommandEvent cmd;
            memset(&cmd, 0, sizeof(cmd));
            cmd.type = AVIATION_CMD_DECODER_PLAY;
            aviation_event_bus_emit_command(coord->event_bus, &cmd);
        } else {
            AviationStateResult r = aviation_state_play(coord->state, &coord->context);
            apply_state_result(coord, r);
        }
    }

    pthread_mutex_unlock(&coord->mutex);
}

bool aviation_coordinator_is_in_ad_break(const AviationCoordinator *coord) {
    if (!coord)
        return false;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    bool result = coord->in_ad_break;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return result;
}

/* ─── Inbound events ──────────────────────────────────────────────── */

void aviation_coordinator_on_decoder_event(AviationCoordinator *coord, const AviationDecoderEvent *event) {
    if (!coord || !event)
        return;
    pthread_mutex_lock(&coord->mutex);

    /* Handle time updates separately — no state transitions */
    if (event->type == AVIATION_DECODER_EVT_TIME_UPDATE) {
        coord->context.position = event->position;

        AviationDomainEvent evt;
        memset(&evt, 0, sizeof(evt));
        evt.type = AVIATION_EVT_POSITION_UPDATED;
        evt.position = event->position;
        aviation_event_bus_emit_domain(coord->event_bus, &evt);

        pthread_mutex_unlock(&coord->mutex);
        return;
    }

    /* Handle bitrate changes separately — no state transitions */
    if (event->type == AVIATION_DECODER_EVT_BITRATE_CHANGE) {
        AviationDomainEvent evt;
        memset(&evt, 0, sizeof(evt));
        evt.type = AVIATION_EVT_BITRATE_CHANGED;
        /* Prefer the new split fields if populated. Fall back to the
           legacy combined bitrateBps for adapters that haven't been
           updated yet (e.g., Android's JNI inbound path currently only
           populates bitrateBps). */
        evt.videoBitrateBps = event->videoBitrateBps
            ? event->videoBitrateBps : event->bitrateBps;
        evt.audioBitrateBps = event->audioBitrateBps;
        aviation_event_bus_emit_domain(coord->event_bus, &evt);

        pthread_mutex_unlock(&coord->mutex);
        return;
    }

    /* Delegate to state machine */
    AviationStateResult r = aviation_state_on_decoder_event(coord->state, event, &coord->context);
    apply_state_result(coord, r);

    /* Auto-play: if we just transitioned to READY and play was pending */
    if (coord->auto_play_pending && coord->state == AVIATION_STATE_READY) {
        coord->auto_play_pending = false;
        AviationStateResult play_r = aviation_state_play(coord->state, &coord->context);
        apply_state_result(coord, play_r);
    }

    pthread_mutex_unlock(&coord->mutex);
}

void aviation_coordinator_on_interruption(AviationCoordinator *coord, bool began, bool should_resume) {
    if (!coord)
        return;
    pthread_mutex_lock(&coord->mutex);

    if (began) {
        coord->was_playing_before_interruption = (coord->state == AVIATION_STATE_PLAYING);
        AviationStateResult r = aviation_state_pause(coord->state, &coord->context);
        apply_state_result(coord, r);
    } else if (should_resume && coord->was_playing_before_interruption) {
        coord->was_playing_before_interruption = false;
        AviationStateResult r = aviation_state_play(coord->state, &coord->context);
        apply_state_result(coord, r);
    }

    pthread_mutex_unlock(&coord->mutex);
}

/* ─── State queries ───────────────────────────────────────────────── */

AviationPlaybackState aviation_coordinator_get_state(const AviationCoordinator *coord) {
    if (!coord)
        return AVIATION_STATE_IDLE;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    AviationPlaybackState s = coord->state;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return s;
}

AviationMediaPosition aviation_coordinator_get_position(const AviationCoordinator *coord) {
    if (!coord)
        return aviation_position_zero();
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    AviationMediaPosition p = coord->context.position;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return p;
}

bool aviation_coordinator_has_current_item(const AviationCoordinator *coord) {
    if (!coord)
        return false;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    bool has = coord->context.has_current_item;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return has;
}

AviationMediaItem aviation_coordinator_get_current_item(const AviationCoordinator *coord) {
    AviationMediaItem item;
    memset(&item, 0, sizeof(item));
    if (!coord)
        return item;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    item = coord->context.current_item;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return item;
}

AviationItemSource aviation_coordinator_get_item_source(const AviationCoordinator *coord) {
    if (!coord)
        return AVIATION_SOURCE_NONE;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    AviationItemSource s = (AviationItemSource)coord->context.item_source;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return s;
}

int aviation_coordinator_get_queue_index(const AviationCoordinator *coord) {
    if (!coord)
        return -1;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    int idx = coord->context.queue_index;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return idx;
}

double aviation_coordinator_get_rate(const AviationCoordinator *coord) {
    if (!coord)
        return 1.0;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    double r = coord->context.rate;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return r;
}

double aviation_coordinator_get_volume(const AviationCoordinator *coord) {
    if (!coord)
        return 1.0;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    double v = coord->context.volume;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return v;
}

bool aviation_coordinator_get_muted(const AviationCoordinator *coord) {
    if (!coord)
        return false;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    bool m = coord->context.muted;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return m;
}

bool aviation_coordinator_get_loop(const AviationCoordinator *coord) {
    if (!coord)
        return false;
    pthread_mutex_lock(&((AviationCoordinator *)coord)->mutex);
    bool l = coord->context.loop;
    pthread_mutex_unlock(&((AviationCoordinator *)coord)->mutex);
    return l;
}

/* ─── EventBus access ─────────────────────────────────────────────── */

AviationEventBus *aviation_coordinator_get_event_bus(AviationCoordinator *coord) {
    return coord ? coord->event_bus : NULL;
}
