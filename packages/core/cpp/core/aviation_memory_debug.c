#ifdef AVIATION_MEMORY_DEBUG

#include "aviation_memory_debug.h"
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <pthread.h>

#define MAX_ALLOCATIONS 10000

typedef struct {
    void *ptr;
    size_t size;
    const char *file;
    int line;
    bool active;
} AllocationEntry;

static struct {
    pthread_mutex_t mutex;
    AllocationEntry entries[MAX_ALLOCATIONS];
    AviationMemoryStats stats;
    bool initialized;
} g_mem_tracker = { .initialized = false };

static void ensure_initialized() {
    if (!g_mem_tracker.initialized) {
        pthread_mutex_init(&g_mem_tracker.mutex, NULL);
        memset(&g_mem_tracker.stats, 0, sizeof(AviationMemoryStats));
        memset(g_mem_tracker.entries, 0, sizeof(g_mem_tracker.entries));
        g_mem_tracker.initialized = true;
    }
}

void aviation_mem_track_alloc(void *ptr, size_t size, const char *file, int line) {
    if (!ptr) return;
    
    ensure_initialized();
    pthread_mutex_lock(&g_mem_tracker.mutex);
    
    for (int i = 0; i < MAX_ALLOCATIONS; i++) {
        if (!g_mem_tracker.entries[i].active) {
            g_mem_tracker.entries[i].ptr = ptr;
            g_mem_tracker.entries[i].size = size;
            g_mem_tracker.entries[i].file = file;
            g_mem_tracker.entries[i].line = line;
            g_mem_tracker.entries[i].active = true;
            
            g_mem_tracker.stats.total_allocations++;
            g_mem_tracker.stats.current_bytes += size;
            if (g_mem_tracker.stats.current_bytes > g_mem_tracker.stats.peak_bytes) {
                g_mem_tracker.stats.peak_bytes = g_mem_tracker.stats.current_bytes;
            }
            break;
        }
    }
    
    pthread_mutex_unlock(&g_mem_tracker.mutex);
}

void aviation_mem_track_free(void *ptr, const char *file, int line) {
    if (!ptr) return;
    
    ensure_initialized();
    pthread_mutex_lock(&g_mem_tracker.mutex);
    
    for (int i = 0; i < MAX_ALLOCATIONS; i++) {
        if (g_mem_tracker.entries[i].active && g_mem_tracker.entries[i].ptr == ptr) {
            g_mem_tracker.stats.total_deallocations++;
            g_mem_tracker.stats.current_bytes -= g_mem_tracker.entries[i].size;
            g_mem_tracker.entries[i].active = false;
            break;
        }
    }
    
    pthread_mutex_unlock(&g_mem_tracker.mutex);
}

void aviation_mem_get_stats(AviationMemoryStats *stats) {
    ensure_initialized();
    pthread_mutex_lock(&g_mem_tracker.mutex);
    *stats = g_mem_tracker.stats;
    pthread_mutex_unlock(&g_mem_tracker.mutex);
}

void aviation_mem_dump_leaks() {
    ensure_initialized();
    pthread_mutex_lock(&g_mem_tracker.mutex);
    
    int leak_count = 0;
    size_t leak_bytes = 0;
    
    for (int i = 0; i < MAX_ALLOCATIONS; i++) {
        if (g_mem_tracker.entries[i].active) {
            if (leak_count == 0) {
                fprintf(stderr, "\n=== Memory Leaks Detected ===\n");
            }
            fprintf(stderr, "Leak: %zu bytes at %p (%s:%d)\n",
                   g_mem_tracker.entries[i].size,
                   g_mem_tracker.entries[i].ptr,
                   g_mem_tracker.entries[i].file,
                   g_mem_tracker.entries[i].line);
            leak_count++;
            leak_bytes += g_mem_tracker.entries[i].size;
        }
    }
    
    if (leak_count > 0) {
        fprintf(stderr, "Total: %d leaks, %zu bytes\n", leak_count, leak_bytes);
    }
    
    pthread_mutex_unlock(&g_mem_tracker.mutex);
}

void aviation_mem_reset_stats() {
    ensure_initialized();
    pthread_mutex_lock(&g_mem_tracker.mutex);
    memset(&g_mem_tracker.stats, 0, sizeof(AviationMemoryStats));
    memset(g_mem_tracker.entries, 0, sizeof(g_mem_tracker.entries));
    pthread_mutex_unlock(&g_mem_tracker.mutex);
}

void *aviation_debug_malloc(size_t size, const char *file, int line) {
    void *ptr = malloc(size);
    if (ptr) {
        aviation_mem_track_alloc(ptr, size, file, line);
    } else {
        ensure_initialized();
        pthread_mutex_lock(&g_mem_tracker.mutex);
        g_mem_tracker.stats.failed_allocations++;
        pthread_mutex_unlock(&g_mem_tracker.mutex);
    }
    return ptr;
}

void *aviation_debug_calloc(size_t count, size_t size, const char *file, int line) {
    void *ptr = calloc(count, size);
    if (ptr) {
        aviation_mem_track_alloc(ptr, count * size, file, line);
    } else {
        ensure_initialized();
        pthread_mutex_lock(&g_mem_tracker.mutex);
        g_mem_tracker.stats.failed_allocations++;
        pthread_mutex_unlock(&g_mem_tracker.mutex);
    }
    return ptr;
}

void aviation_debug_free(void *ptr, const char *file, int line) {
    aviation_mem_track_free(ptr, file, line);
    free(ptr);
}

#endif