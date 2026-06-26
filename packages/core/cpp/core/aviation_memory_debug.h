#ifndef AVIATION_MEMORY_DEBUG_H
#define AVIATION_MEMORY_DEBUG_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef AVIATION_MEMORY_DEBUG

typedef struct {
    size_t total_allocations;
    size_t total_deallocations;
    size_t current_bytes;
    size_t peak_bytes;
    size_t failed_allocations;
} AviationMemoryStats;

void aviation_mem_track_alloc(void *ptr, size_t size, const char *file, int line);
void aviation_mem_track_free(void *ptr, const char *file, int line);
void aviation_mem_get_stats(AviationMemoryStats *stats);
void aviation_mem_dump_leaks(void);
void aviation_mem_reset_stats(void);

#define AVIATION_MALLOC(size) aviation_debug_malloc(size, __FILE__, __LINE__)
#define AVIATION_CALLOC(count, size) aviation_debug_calloc(count, size, __FILE__, __LINE__)
#define AVIATION_FREE(ptr) aviation_debug_free(ptr, __FILE__, __LINE__)

void *aviation_debug_malloc(size_t size, const char *file, int line);
void *aviation_debug_calloc(size_t count, size_t size, const char *file, int line);
void aviation_debug_free(void *ptr, const char *file, int line);

#else

#define AVIATION_MALLOC(size) malloc(size)
#define AVIATION_CALLOC(count, size) calloc(count, size)
#define AVIATION_FREE(ptr) free(ptr)

#endif

#ifdef __cplusplus
}
#endif

#endif