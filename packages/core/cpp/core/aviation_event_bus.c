/**
 * aviation_event_bus.c — Thread-safe event pub/sub implementation.
 *
 * Uses pthread_mutex for thread safety and snapshot-then-fire pattern
 * to prevent deadlocks from re-entrant listeners.
 */

#include "aviation_event_bus.h"
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

/* ─── Internal types ──────────────────────────────────────────────── */

typedef struct {
    uint32_t id;
    AviationCommandListener listener;
    void *user_data;
    bool active;
} CommandListenerEntry;

typedef struct {
    uint32_t id;
    AviationDomainListener listener;
    void *user_data;
    bool active;
} DomainListenerEntry;

struct AviationEventBus {
    pthread_mutex_t mutex;
    uint32_t next_id;

    CommandListenerEntry command_listeners[AVIATION_MAX_LISTENERS];
    int command_count;

    DomainListenerEntry domain_listeners[AVIATION_MAX_LISTENERS];
    int domain_count;
};

/* ─── Lifecycle ───────────────────────────────────────────────────── */

AviationEventBus *aviation_event_bus_create(void) {
    AviationEventBus *bus = (AviationEventBus *)calloc(1, sizeof(AviationEventBus));
    if (!bus)
        return NULL;

    pthread_mutex_init(&bus->mutex, NULL);
    bus->next_id = 1;
    bus->command_count = 0;
    bus->domain_count = 0;
    return bus;
}

void aviation_event_bus_destroy(AviationEventBus *bus) {
    if (!bus)
        return;
    pthread_mutex_destroy(&bus->mutex);
    free(bus);
}

/* ─── Command event channel ───────────────────────────────────────── */

uint32_t aviation_event_bus_subscribe_commands(AviationEventBus *bus, AviationCommandListener listener,
                                               void *user_data) {
    if (!bus || !listener)
        return 0;

    pthread_mutex_lock(&bus->mutex);

    if (bus->command_count >= AVIATION_MAX_LISTENERS) {
        pthread_mutex_unlock(&bus->mutex);
        return 0;
    }

    uint32_t id = bus->next_id++;
    CommandListenerEntry *entry = &bus->command_listeners[bus->command_count];
    entry->id = id;
    entry->listener = listener;
    entry->user_data = user_data;
    entry->active = true;
    bus->command_count++;

    pthread_mutex_unlock(&bus->mutex);
    return id;
}

void *aviation_event_bus_unsubscribe_commands(AviationEventBus *bus, uint32_t subscription_id) {
    if (!bus || subscription_id == 0)
        return NULL;

    void *user_data = NULL;
    pthread_mutex_lock(&bus->mutex);

    for (int i = 0; i < bus->command_count; i++) {
        if (bus->command_listeners[i].id == subscription_id) {
            user_data = bus->command_listeners[i].user_data;
            /* Shift remaining entries down */
            for (int j = i; j < bus->command_count - 1; j++) {
                bus->command_listeners[j] = bus->command_listeners[j + 1];
            }
            bus->command_count--;
            break;
        }
    }

    pthread_mutex_unlock(&bus->mutex);
    return user_data;
}

void aviation_event_bus_emit_command(AviationEventBus *bus, const AviationCommandEvent *event) {
    if (!bus || !event)
        return;

    /* Snapshot-then-fire: copy listeners under lock, invoke outside lock */
    CommandListenerEntry snapshot[AVIATION_MAX_LISTENERS];
    int count;

    pthread_mutex_lock(&bus->mutex);
    count = bus->command_count;
    memcpy(snapshot, bus->command_listeners, (size_t)count * sizeof(CommandListenerEntry));
    pthread_mutex_unlock(&bus->mutex);

    for (int i = 0; i < count; i++) {
        if (snapshot[i].active && snapshot[i].listener) {
            snapshot[i].listener(event, snapshot[i].user_data);
        }
    }
}

/* ─── Domain event channel ────────────────────────────────────────── */

uint32_t aviation_event_bus_subscribe_domain(AviationEventBus *bus, AviationDomainListener listener, void *user_data) {
    if (!bus || !listener)
        return 0;

    pthread_mutex_lock(&bus->mutex);

    if (bus->domain_count >= AVIATION_MAX_LISTENERS) {
        pthread_mutex_unlock(&bus->mutex);
        return 0;
    }

    uint32_t id = bus->next_id++;
    DomainListenerEntry *entry = &bus->domain_listeners[bus->domain_count];
    entry->id = id;
    entry->listener = listener;
    entry->user_data = user_data;
    entry->active = true;
    bus->domain_count++;

    pthread_mutex_unlock(&bus->mutex);
    return id;
}

void *aviation_event_bus_unsubscribe_domain(AviationEventBus *bus, uint32_t subscription_id) {
    if (!bus || subscription_id == 0)
        return NULL;

    void *user_data = NULL;
    pthread_mutex_lock(&bus->mutex);

    for (int i = 0; i < bus->domain_count; i++) {
        if (bus->domain_listeners[i].id == subscription_id) {
            user_data = bus->domain_listeners[i].user_data;
            for (int j = i; j < bus->domain_count - 1; j++) {
                bus->domain_listeners[j] = bus->domain_listeners[j + 1];
            }
            bus->domain_count--;
            break;
        }
    }

    pthread_mutex_unlock(&bus->mutex);
    return user_data;
}

void aviation_event_bus_emit_domain(AviationEventBus *bus, const AviationDomainEvent *event) {
    if (!bus || !event)
        return;

    DomainListenerEntry snapshot[AVIATION_MAX_LISTENERS];
    int count;

    pthread_mutex_lock(&bus->mutex);
    count = bus->domain_count;
    memcpy(snapshot, bus->domain_listeners, (size_t)count * sizeof(DomainListenerEntry));
    pthread_mutex_unlock(&bus->mutex);

    for (int i = 0; i < count; i++) {
        if (snapshot[i].active && snapshot[i].listener) {
            snapshot[i].listener(event, snapshot[i].user_data);
        }
    }
}

/* ─── Teardown ────────────────────────────────────────────────────── */

void aviation_event_bus_remove_all_listeners(AviationEventBus *bus) {
    if (!bus)
        return;

    pthread_mutex_lock(&bus->mutex);
    bus->command_count = 0;
    bus->domain_count = 0;
    pthread_mutex_unlock(&bus->mutex);
}
