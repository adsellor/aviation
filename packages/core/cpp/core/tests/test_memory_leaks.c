#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <pthread.h>
#include "../aviation_coordinator.h"
#include "../aviation_event_bus.h"
#include "../aviation_queue.h"

static int g_retain_count = 0;
static int g_release_count = 0;

static void test_retain(void *handle) {
    (void)handle;
    g_retain_count++;
}

static void test_release(void *handle) {
    (void)handle;
    g_release_count++;
}

static void reset_counts(void) {
    g_retain_count = 0;
    g_release_count = 0;
}

static void test_coordinator_basic_lifecycle(void) {
    AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
    assert(coord != NULL);
    aviation_coordinator_destroy(coord);
}

static void test_coordinator_item_lifecycle(void) {
    reset_counts();

    AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
    assert(coord != NULL);

    AviationMediaItem item1 = {0};
    strncpy(item1.uri, "test1.mp3", AVIATION_MAX_URI_LEN - 1);
    item1.nativeHandle = (void*)0x1234;

    AviationMediaItem item2 = {0};
    strncpy(item2.uri, "test2.mp3", AVIATION_MAX_URI_LEN - 1);
    item2.nativeHandle = (void*)0x5678;

    /* Event-lifetime retains come and go with the flush, so assert the
       live balance (retains minus releases) rather than absolute counts. */
    aviation_coordinator_load_and_play(coord, &item1, AVIATION_SOURCE_DIRECT, -1);
    assert(g_retain_count - g_release_count == 1);

    aviation_coordinator_load_and_play(coord, &item2, AVIATION_SOURCE_DIRECT, -1);
    assert(g_retain_count - g_release_count == 1);

    aviation_coordinator_stop(coord);
    assert(g_retain_count == g_release_count);

    aviation_coordinator_destroy(coord);
}

static void test_coordinator_queue_lifecycle(void) {
    reset_counts();

    AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
    assert(coord != NULL);

    AviationMediaItem items[3];
    for (int i = 0; i < 3; i++) {
        memset(&items[i], 0, sizeof(AviationMediaItem));
        strncpy(items[i].uri, "test.mp3", AVIATION_MAX_URI_LEN - 1);
        items[i].nativeHandle = (void*)(intptr_t)(0x1000 + i);
    }

    aviation_coordinator_queue_set(coord, items, 3);

    aviation_coordinator_skip_to_index(coord, 0);
    assert(g_retain_count - g_release_count == 1);

    aviation_coordinator_skip_next(coord);
    assert(g_retain_count - g_release_count == 1);

    aviation_coordinator_skip_next(coord);
    assert(g_retain_count - g_release_count == 1);

    aviation_coordinator_queue_clear(coord);
    aviation_coordinator_stop(coord);
    assert(g_retain_count == g_release_count);

    aviation_coordinator_destroy(coord);
}

static void dummy_domain_listener(const AviationDomainEvent *evt, void *userdata) {
    (void)evt;
    (void)userdata;
}

typedef struct {
    AviationEventBus *bus;
    uint32_t self_subscription_id;
    uint32_t second_subscription_id;
    int first_calls;
    int second_calls;
    int remove_all_calls;
} UnsubscribeDuringEmitContext;

static void first_unsubscribing_domain_listener(const AviationDomainEvent *evt, void *userdata) {
    (void)evt;
    UnsubscribeDuringEmitContext *ctx = (UnsubscribeDuringEmitContext *)userdata;
    ctx->first_calls++;
    void *returned = aviation_event_bus_unsubscribe_domain(ctx->bus, ctx->second_subscription_id);
    assert(returned == ctx);
}

static void second_domain_listener_should_not_run(const AviationDomainEvent *evt, void *userdata) {
    (void)evt;
    UnsubscribeDuringEmitContext *ctx = (UnsubscribeDuringEmitContext *)userdata;
    ctx->second_calls++;
}

static void self_unsubscribing_domain_listener(const AviationDomainEvent *evt, void *userdata) {
    (void)evt;
    UnsubscribeDuringEmitContext *ctx = (UnsubscribeDuringEmitContext *)userdata;
    ctx->first_calls++;
    void *returned = aviation_event_bus_unsubscribe_domain(ctx->bus, ctx->self_subscription_id);
    assert(returned == ctx);
}

static void remove_all_domain_listener(const AviationDomainEvent *evt, void *userdata) {
    (void)evt;
    UnsubscribeDuringEmitContext *ctx = (UnsubscribeDuringEmitContext *)userdata;
    ctx->remove_all_calls++;
    aviation_event_bus_remove_all_listeners(ctx->bus);
}

static void test_event_bus_lifecycle(void) {
    AviationEventBus *bus = aviation_event_bus_create();
    assert(bus != NULL);

    uint32_t ids[50];
    for (int i = 0; i < 50; i++) {
        ids[i] = aviation_event_bus_subscribe_domain(bus, dummy_domain_listener, (void*)(intptr_t)i);
        assert(ids[i] != 0);
    }

    for (int i = 0; i < 25; i++) {
        aviation_event_bus_unsubscribe_domain(bus, ids[i]);
    }

    AviationDomainEvent evt = {0};
    evt.type = AVIATION_EVT_STATE_CHANGED;
    aviation_event_bus_emit_domain(bus, &evt);

    aviation_event_bus_destroy(bus);
}

static void test_event_bus_unsubscribe_before_snapshot_listener_runs(void) {
    AviationEventBus *bus = aviation_event_bus_create();
    assert(bus != NULL);

    UnsubscribeDuringEmitContext ctx = {
        .bus = bus,
        .self_subscription_id = 0,
        .second_subscription_id = 0,
        .first_calls = 0,
        .second_calls = 0,
        .remove_all_calls = 0,
    };

    uint32_t first_id = aviation_event_bus_subscribe_domain(bus, first_unsubscribing_domain_listener, &ctx);
    assert(first_id != 0);
    ctx.second_subscription_id =
        aviation_event_bus_subscribe_domain(bus, second_domain_listener_should_not_run, &ctx);
    assert(ctx.second_subscription_id != 0);

    AviationDomainEvent evt = {0};
    evt.type = AVIATION_EVT_STATE_CHANGED;
    aviation_event_bus_emit_domain(bus, &evt);

    assert(ctx.first_calls == 1);
    assert(ctx.second_calls == 0);

    aviation_event_bus_destroy(bus);
}

static void test_event_bus_listener_can_unsubscribe_itself(void) {
    AviationEventBus *bus = aviation_event_bus_create();
    assert(bus != NULL);

    UnsubscribeDuringEmitContext ctx = {
        .bus = bus,
        .self_subscription_id = 0,
        .second_subscription_id = 0,
        .first_calls = 0,
        .second_calls = 0,
        .remove_all_calls = 0,
    };

    ctx.self_subscription_id = aviation_event_bus_subscribe_domain(bus, self_unsubscribing_domain_listener, &ctx);
    assert(ctx.self_subscription_id != 0);

    AviationDomainEvent evt = {0};
    evt.type = AVIATION_EVT_STATE_CHANGED;
    aviation_event_bus_emit_domain(bus, &evt);
    aviation_event_bus_emit_domain(bus, &evt);

    assert(ctx.first_calls == 1);

    aviation_event_bus_destroy(bus);
}

static void test_event_bus_listener_can_remove_all_listeners(void) {
    AviationEventBus *bus = aviation_event_bus_create();
    assert(bus != NULL);

    UnsubscribeDuringEmitContext ctx = {
        .bus = bus,
        .self_subscription_id = 0,
        .second_subscription_id = 0,
        .first_calls = 0,
        .second_calls = 0,
        .remove_all_calls = 0,
    };

    uint32_t first_id = aviation_event_bus_subscribe_domain(bus, remove_all_domain_listener, &ctx);
    assert(first_id != 0);
    ctx.second_subscription_id =
        aviation_event_bus_subscribe_domain(bus, second_domain_listener_should_not_run, &ctx);
    assert(ctx.second_subscription_id != 0);

    AviationDomainEvent evt = {0};
    evt.type = AVIATION_EVT_STATE_CHANGED;
    aviation_event_bus_emit_domain(bus, &evt);
    aviation_event_bus_emit_domain(bus, &evt);

    assert(ctx.remove_all_calls == 1);
    assert(ctx.second_calls == 0);

    aviation_event_bus_destroy(bus);
}

typedef struct {
    AviationCoordinator *coord;
    int reentrant_calls;
} ReentrantListenerContext;

static void reentrant_domain_listener(const AviationDomainEvent *evt, void *userdata) {
    ReentrantListenerContext *ctx = (ReentrantListenerContext *)userdata;
    if (evt->type == AVIATION_EVT_CURRENT_ITEM_CHANGED || evt->type == AVIATION_EVT_STATE_CHANGED) {
        (void)aviation_coordinator_get_state(ctx->coord);
        ctx->reentrant_calls++;
    }
}

static void test_coordinator_events_allow_reentrant_queries(void) {
    AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
    assert(coord != NULL);

    ReentrantListenerContext ctx = {
        .coord = coord,
        .reentrant_calls = 0,
    };
    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    uint32_t sub_id = aviation_event_bus_subscribe_domain(bus, reentrant_domain_listener, &ctx);
    assert(sub_id != 0);

    AviationMediaItem item = {0};
    strncpy(item.uri, "reentrant.mp3", AVIATION_MAX_URI_LEN - 1);

    aviation_coordinator_load(coord, &item, AVIATION_SOURCE_DIRECT, -1);
    assert(ctx.reentrant_calls > 0);

    aviation_coordinator_destroy(coord);
}

static void test_queue_manager_lifecycle(void) {
    AviationQueueManager *queue = aviation_queue_create();
    assert(queue != NULL);

    AviationMediaItem item = {0};
    strncpy(item.uri, "test.mp3", AVIATION_MAX_URI_LEN - 1);

    for (int i = 0; i < 50; i++) {
        aviation_queue_add(queue, &item);
    }

    aviation_queue_set_shuffle(queue, true);
    aviation_queue_set_repeat(queue, AVIATION_REPEAT_ALL);

    aviation_queue_move(queue, 0, 25);
    aviation_queue_move(queue, 10, 40);

    for (int i = 0; i < 10; i++) {
        aviation_queue_remove(queue, i);
    }

    aviation_queue_destroy(queue);
}

static void test_queue_set_leaves_no_current_item(void) {
    AviationQueueManager *queue = aviation_queue_create();
    assert(queue != NULL);

    AviationMediaItem items[2];
    for (int i = 0; i < 2; i++) {
        memset(&items[i], 0, sizeof(AviationMediaItem));
        strncpy(items[i].uri, "queued.mp3", AVIATION_MAX_URI_LEN - 1);
    }

    assert(aviation_queue_set(queue, items, 2) == 0);
    assert(aviation_queue_get_index(queue) == -1);
    assert(aviation_queue_resolve_next(queue) == 0);
    assert(aviation_queue_resolve_previous(queue) == -1);

    aviation_queue_destroy(queue);
}

static void test_rapid_lifecycle(void) {
    for (int i = 0; i < 1000; i++) {
        AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
        assert(coord != NULL);

        AviationMediaItem item = {0};
        strncpy(item.uri, "test.mp3", AVIATION_MAX_URI_LEN - 1);
        item.nativeHandle = (void*)0x1234;

        aviation_coordinator_load_and_play(coord, &item, AVIATION_SOURCE_DIRECT, -1);
        aviation_coordinator_pause(coord);
        aviation_coordinator_play(coord);
        aviation_coordinator_stop(coord);

        aviation_coordinator_destroy(coord);
    }
}

static void test_error_paths(void) {
    aviation_coordinator_destroy(NULL);
    aviation_event_bus_destroy(NULL);
    aviation_queue_destroy(NULL);

    AviationMediaItem item = {0};
    aviation_coordinator_load(NULL, &item, AVIATION_SOURCE_DIRECT, -1);
    aviation_coordinator_play(NULL);
    aviation_coordinator_pause(NULL);
    aviation_coordinator_stop(NULL);
}

static void *thread_worker(void *arg) {
    AviationCoordinator *coord = (AviationCoordinator *)arg;

    for (int i = 0; i < 100; i++) {
        AviationMediaItem item = {0};
        strncpy(item.uri, "thread_test.mp3", AVIATION_MAX_URI_LEN - 1);
        item.nativeHandle = (void*)(intptr_t)i;

        aviation_coordinator_load_and_play(coord, &item, AVIATION_SOURCE_DIRECT, -1);
        usleep(1000);
        aviation_coordinator_pause(coord);
        usleep(1000);
        aviation_coordinator_play(coord);
        usleep(1000);
    }

    return NULL;
}

static void test_thread_safety(void) {
    reset_counts();

    AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
    assert(coord != NULL);

    pthread_t threads[4];
    for (int i = 0; i < 4; i++) {
        pthread_create(&threads[i], NULL, thread_worker, coord);
    }

    for (int i = 0; i < 4; i++) {
        pthread_join(threads[i], NULL);
    }

    aviation_coordinator_stop(coord);
    aviation_coordinator_destroy(coord);
}

/* External transport changes (PiP, fullscreen transport, media
 * notifications) reach the coordinator as decoder PAUSED/PLAYING events.
 * The machine must sync to them, stay idempotent for command-driven
 * duplicates, and still auto-advance when ENDED lands after the pause. */
static void test_external_transport_sync(void) {
    reset_counts();

    AviationCoordinator *coord = aviation_coordinator_create(test_retain, test_release);
    assert(coord != NULL);

    AviationMediaItem item = {0};
    strncpy(item.uri, "test.mp3", AVIATION_MAX_URI_LEN - 1);
    item.nativeHandle = (void *)0x1234;

    aviation_coordinator_load_and_play(coord, &item, AVIATION_SOURCE_DIRECT, -1);
    AviationDecoderEvent ev = {0};
    ev.type = AVIATION_DECODER_EVT_STATE_CHANGED;
    ev.decoderState = AVIATION_DECODER_READY;
    aviation_coordinator_on_decoder_event(coord, &ev);
    assert(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);

    /* External pause (e.g. PiP pause button) syncs the machine. */
    ev.decoderState = AVIATION_DECODER_PAUSED;
    aviation_coordinator_on_decoder_event(coord, &ev);
    assert(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);

    /* Command-confirmation duplicate is a no-op. */
    aviation_coordinator_on_decoder_event(coord, &ev);
    assert(aviation_coordinator_get_state(coord) == AVIATION_STATE_PAUSED);

    /* External resume syncs back to playing. */
    ev.decoderState = AVIATION_DECODER_PLAYING;
    aviation_coordinator_on_decoder_event(coord, &ev);
    assert(aviation_coordinator_get_state(coord) == AVIATION_STATE_PLAYING);

    /* Platform may report the end-of-item pause before ENDED; the
     * machine must still stop (and emit PLAYBACK_ENDED for auto-advance). */
    ev.decoderState = AVIATION_DECODER_PAUSED;
    aviation_coordinator_on_decoder_event(coord, &ev);
    ev.decoderState = AVIATION_DECODER_ENDED;
    aviation_coordinator_on_decoder_event(coord, &ev);
    assert(aviation_coordinator_get_state(coord) == AVIATION_STATE_STOPPED);

    aviation_coordinator_destroy(coord);
    assert(g_retain_count == g_release_count);
}

int main(void) {
    printf("Running memory leak tests\n");

    printf("Test 1: Basic lifecycle\n");
    test_coordinator_basic_lifecycle();
    printf("Test 2: Item lifecycle\n");
    test_coordinator_item_lifecycle();
    printf("Test 3: Queue lifecycle\n");
    test_coordinator_queue_lifecycle();
    printf("Test 4: Event bus\n");
    test_event_bus_lifecycle();
    printf("Test 5: Event bus unsubscribe during emit\n");
    test_event_bus_unsubscribe_before_snapshot_listener_runs();
    printf("Test 6: Event bus self unsubscribe\n");
    test_event_bus_listener_can_unsubscribe_itself();
    printf("Test 7: Event bus remove all during emit\n");
    test_event_bus_listener_can_remove_all_listeners();
    printf("Test 8: Coordinator event re-entry\n");
    test_coordinator_events_allow_reentrant_queries();
    printf("Test 9: Queue manager\n");
    test_queue_manager_lifecycle();
    printf("Test 10: Queue set leaves no current item\n");
    test_queue_set_leaves_no_current_item();
    printf("Test 11: Rapid lifecycle\n");
    test_rapid_lifecycle();
    printf("Test 12: Error paths\n");
    test_error_paths();
    printf("Test 13: Thread safety\n");
    test_thread_safety();
    printf("Test 14: External transport sync\n");
    test_external_transport_sync();

    printf("Tests completed\n");
    printf("Run with: valgrind --leak-check=full --show-leak-kinds=all ./test_memory_leaks\n");

    return 0;
}
