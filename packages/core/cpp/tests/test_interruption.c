/**
 * Interruption policy matrix — pure C, no platform deps.
 *
 * Covers acceptance for v0.6 §6.2: three modes × began/ended × should_resume,
 * plus mid-playback mode switches. The coordinator is driven through
 * IDLE -> LOADING -> READY -> PLAYING exactly as a real decoder would.
 *
 * Run via scripts/test-core-c.sh.
 */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "aviation_coordinator.h"
#include "aviation_event_bus.h"

#define MAX_CAPTURED 64

typedef struct {
    AviationDomainEvent events[MAX_CAPTURED];
    int count;
} EventCapture;

static void capture_listener(const AviationDomainEvent *event, void *user_data) {
    EventCapture *capture = (EventCapture *)user_data;
    if (capture->count < MAX_CAPTURED) {
        capture->events[capture->count++] = *event;
    }
}

static int checks = 0;

static void check_fail(const char *file, int line, const char *expr) {
    fprintf(stderr, "FAIL %s:%d: %s\n", file, line, expr);
    exit(1);
}

#define CHECK(cond)                                                                                                    \
    do {                                                                                                               \
        if (!(cond)) {                                                                                                 \
            check_fail(__FILE__, __LINE__, #cond);                                                                     \
        }                                                                                                              \
        checks++;                                                                                                      \
    } while (0)

/** Fresh coordinator at PLAYING with an event capture attached. */
static AviationCoordinator *playing_engine(EventCapture *capture) {
    memset(capture, 0, sizeof(*capture));

    AviationCoordinator *coord = aviation_coordinator_create(NULL, NULL);
    assert(coord != NULL);
    uint32_t sub =
        aviation_event_bus_subscribe_domain(aviation_coordinator_get_event_bus(coord), capture_listener, capture);
    assert(sub != 0);

    AviationMediaItem item;
    memset(&item, 0, sizeof(item));
    strncpy(item.id, "item-1", sizeof(item.id) - 1);
    strncpy(item.uri, "https://example.com/a.mp3", sizeof(item.uri) - 1);
    item.mediaType = AVIATION_MEDIA_AUDIO_ON_DEMAND;

    aviation_coordinator_load(coord, &item, AVIATION_SOURCE_DIRECT, -1);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_LOADING);

    AviationDecoderEvent ready;
    memset(&ready, 0, sizeof(ready));
    ready.type = AVIATION_DECODER_EVT_STATE_CHANGED;
    ready.decoderState = AVIATION_DECODER_READY;
    aviation_coordinator_on_decoder_event(coord, &ready);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_READY);

    aviation_coordinator_play(coord);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);

    capture->count = 0;
    return coord;
}

static int interruption_events(const EventCapture *capture, AviationDomainEvent *out) {
    int n = 0;
    for (int i = 0; i < capture->count; i++) {
        if (capture->events[i].type == AVIATION_EVT_INTERRUPTION && n < 8) {
            out[n++] = capture->events[i];
        }
    }
    return n;
}

int main(void) {
    /* ── RESUME (default): pause on begin, resume iff OS says so ── */

    EventCapture cap;
    AviationCoordinator *coord = playing_engine(&cap);

    aviation_coordinator_on_interruption(coord, true, false);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);

    AviationDomainEvent evts[8];
    CHECK(interruption_events(&cap, evts) == 1);
    CHECK(evts[0].interruptionBegan == true);
    CHECK(evts[0].interruptionShouldResume == false);
    CHECK(evts[0].interruptionResumePolicy == AVIATION_INTERRUPTION_RESUME);
    aviation_coordinator_on_interruption(coord, false, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);
    CHECK(interruption_events(&cap, evts) == 2);
    CHECK(evts[1].interruptionBegan == false);
    CHECK(evts[1].interruptionShouldResume == true);

    aviation_coordinator_destroy(coord);

    /* Resume hint withheld: stays paused. */
    coord = playing_engine(&cap);
    aviation_coordinator_on_interruption(coord, true, false);
    aviation_coordinator_on_interruption(coord, false, false);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);
    aviation_coordinator_destroy(coord);

    /* ── PAUSE: never auto-resumes, but events keep flowing ── */

    coord = playing_engine(&cap);
    aviation_coordinator_set_interruption_mode(coord, AVIATION_INTERRUPTION_PAUSE);
    CHECK(aviation_coordinator_get_interruption_mode(coord) == AVIATION_INTERRUPTION_PAUSE);

    aviation_coordinator_on_interruption(coord, true, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);
    aviation_coordinator_on_interruption(coord, false, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);

    CHECK(interruption_events(&cap, evts) == 2);
    CHECK(evts[0].interruptionResumePolicy == AVIATION_INTERRUPTION_PAUSE);
    CHECK(evts[1].interruptionBegan == false);
    CHECK(evts[1].interruptionResumePolicy == AVIATION_INTERRUPTION_PAUSE);
    aviation_coordinator_destroy(coord);

    /* ── IGNORE: transport untouched, observers still informed ── */

    coord = playing_engine(&cap);
    aviation_coordinator_set_interruption_mode(coord, AVIATION_INTERRUPTION_IGNORE);

    aviation_coordinator_on_interruption(coord, true, false);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);
    aviation_coordinator_on_interruption(coord, false, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);

    CHECK(interruption_events(&cap, evts) == 2);
    CHECK(evts[0].interruptionBegan == true);
    CHECK(evts[0].interruptionResumePolicy == AVIATION_INTERRUPTION_IGNORE);
    CHECK(evts[1].interruptionResumePolicy == AVIATION_INTERRUPTION_IGNORE);
    aviation_coordinator_destroy(coord);

    /* ── Mid-playback switch takes effect for the next interruption ── */

    coord = playing_engine(&cap);
    aviation_coordinator_set_interruption_mode(coord, AVIATION_INTERRUPTION_IGNORE);
    aviation_coordinator_on_interruption(coord, true, false);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);

    /* Switch after an IGNOREd begin; the matching end must not resurrect
     * playback state from the ignored interruption. */
    aviation_coordinator_set_interruption_mode(coord, AVIATION_INTERRUPTION_RESUME);
    aviation_coordinator_on_interruption(coord, false, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);

    /* A full new interruption under RESUME behaves normally again. */
    aviation_coordinator_on_interruption(coord, true, false);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);
    aviation_coordinator_on_interruption(coord, false, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);
    aviation_coordinator_destroy(coord);

    /* Interrupting while paused records nothing to resume. */
    coord = playing_engine(&cap);
    aviation_coordinator_pause(coord);
    aviation_coordinator_on_interruption(coord, true, true);
    aviation_coordinator_on_interruption(coord, false, true);
    CHECK(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);
    aviation_coordinator_destroy(coord);

    printf("interruption matrix: %d checks passed\n", checks);
    return 0;
}
