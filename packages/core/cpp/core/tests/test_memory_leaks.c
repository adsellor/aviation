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

    aviation_coordinator_load_and_play(coord, &item1, AVIATION_SOURCE_DIRECT, -1);
    assert(g_retain_count == 1);

    aviation_coordinator_load_and_play(coord, &item2, AVIATION_SOURCE_DIRECT, -1);
    assert(g_retain_count == 2);
    assert(g_release_count == 1);

    aviation_coordinator_stop(coord);
    assert(g_release_count == 2);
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
    assert(g_retain_count == 1);

    aviation_coordinator_skip_next(coord);
    assert(g_retain_count == 2);
    assert(g_release_count == 1);

    aviation_coordinator_skip_next(coord);
    assert(g_retain_count == 3);
    assert(g_release_count == 2);

    aviation_coordinator_queue_clear(coord);
    aviation_coordinator_stop(coord);
    assert(g_release_count == 3);
    assert(g_retain_count == g_release_count);

    aviation_coordinator_destroy(coord);
}

static void dummy_domain_listener(const AviationDomainEvent *evt, void *userdata) {
    (void)evt;
    (void)userdata;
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
    printf("Test 5: Queue manager\n");
    test_queue_manager_lifecycle();
    printf("Test 6: Rapid lifecycle\n");
    test_rapid_lifecycle();
    printf("Test 7: Error paths\n");
    test_error_paths();
    printf("Test 8: Thread safety\n");
    test_thread_safety();

    printf("Tests completed\n");
    printf("Run with: valgrind --leak-check=full --show-leak-kinds=all ./test_memory_leaks\n");

    return 0;
}
