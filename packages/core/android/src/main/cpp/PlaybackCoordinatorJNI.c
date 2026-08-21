/**
 * PlaybackCoordinatorJNI.cpp — JNI bridge between Kotlin and pure C domain core.
 *
 * This file provides JNI functions that create and operate on AviationCoordinator
 * instances (pure C). The coordinator pointer is stored as a jlong in Kotlin.
 *
 * Event flow:
 *   Kotlin HybridPlaybackEngine -> JNI functions here -> C aviation_coordinator_*()
 *   C EventBus -> JNI callbacks -> Kotlin lambdas (via JNI GlobalRef'd objects)
 *
 * All C coordinator methods are thread-safe (internal pthread_mutex), so JNI calls
 * can come from any thread.
 */

#include <android/log.h>
#include <jni.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#include "aviation_coordinator.h"

#define LOG_TAG "Aviation.CoordinatorJNI"
#define LOGD(...) __android_log_print(ANDROID_LOG_DEBUG, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

/* ─── Global JVM reference (set during JNI_OnLoad) ──────────────────── */

static JavaVM *gJavaVM = NULL;

static JNIEnv *attachAndGetEnv(void) {
    JNIEnv *env = NULL;
    if (gJavaVM) {
        if ((*gJavaVM)->GetEnv(gJavaVM, (void **)&env, JNI_VERSION_1_6) == JNI_EDETACHED) {
            (*gJavaVM)->AttachCurrentThread(gJavaVM, &env, NULL);
        }
    }
    return env;
}

/* ─── Subscription tracking ──────────────────────────────────────────── */

/*
 * Track JNI GlobalRefs for event callbacks to prevent leaks.
 * Simple fixed-size array since we have a known maximum.
 */
#define MAX_JNI_SUBSCRIPTIONS 64

typedef struct {
    jobject callbackRef; /* JNI GlobalRef to Kotlin callback object */
    jmethodID methodId;  /* Cached method ID */
    uint32_t cSubId;     /* C EventBus subscription ID */
    int64_t coordPtr;    /* Coordinator pointer this belongs to */
    int active;          /* Whether this slot is in use */
} JniSubscription;

static JniSubscription gSubscriptions[MAX_JNI_SUBSCRIPTIONS];
static pthread_mutex_t gSubMutex = PTHREAD_MUTEX_INITIALIZER;

static int findFreeSlot(void) {
    for (int i = 0; i < MAX_JNI_SUBSCRIPTIONS; i++) {
        if (!gSubscriptions[i].active)
            return i;
    }
    return -1;
}

/* ─── String copy helper ─────────────────────────────────────────────── */

static void jstring_to_cstr(JNIEnv *env, jstring jstr, char *dest, size_t maxLen) {
    if (!jstr) {
        dest[0] = '\0';
        return;
    }
    const char *utf = (*env)->GetStringUTFChars(env, jstr, NULL);
    if (utf) {
        strncpy(dest, utf, maxLen - 1);
        dest[maxLen - 1] = '\0';
        (*env)->ReleaseStringUTFChars(env, jstr, utf);
    } else {
        dest[0] = '\0';
    }
}

/* ─── Coordinator pointer helper ─────────────────────────────────────── */

static inline AviationCoordinator *toCoordinator(jlong ptr) { return (AviationCoordinator *)(intptr_t)ptr; }

/* ─── JNI class name ──────────────────────────────────────────────────── */

/* All functions are registered as native methods of:
 * com.margelo.nitro.aviation.bridge.PlaybackCoordinatorJNI */

#ifdef __cplusplus
extern "C" {
#endif

/* ─── Initialization (called from cpp-adapter.cpp) ────────────────────── */

void PlaybackCoordinatorJNI_setJavaVM(JavaVM *vm) { gJavaVM = vm; }

/* ─── Create / Destroy ────────────────────────────────────────────────── */

JNIEXPORT jlong JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeCreate(JNIEnv *env,
                                                                                                   jclass clazz) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = aviation_coordinator_create(NULL, NULL);
    return (jlong)(intptr_t)coord;
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeDestroy(JNIEnv *env,
                                                                                                   jclass clazz,
                                                                                                   jlong ptr) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    /* Remove all event bus listeners first */
    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    aviation_event_bus_remove_all_listeners(bus);

    /* Clean up JNI GlobalRefs for this coordinator */
    pthread_mutex_lock(&gSubMutex);
    for (int i = 0; i < MAX_JNI_SUBSCRIPTIONS; i++) {
        if (gSubscriptions[i].active && gSubscriptions[i].coordPtr == ptr) {
            (*env)->DeleteGlobalRef(env, gSubscriptions[i].callbackRef);
            gSubscriptions[i].active = 0;
        }
    }
    pthread_mutex_unlock(&gSubMutex);

    aviation_coordinator_destroy(coord);
}

/* ─── Playback commands ───────────────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeLoad(
    JNIEnv *env, jclass clazz, jlong ptr, jstring itemId, jstring uri, jint mediaType, jstring title, jstring artist,
    jstring album, jstring artworkUri, jlong durationHintMs, jlong nativeHandle, jint source, jint queueIndex) {
    (void)clazz;

    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationMediaItem item;
    memset(&item, 0, sizeof(item));

    jstring_to_cstr(env, itemId, item.id, AVIATION_MAX_ID_LEN);
    jstring_to_cstr(env, uri, item.uri, AVIATION_MAX_URI_LEN);
    item.mediaType = (int32_t)mediaType;
    jstring_to_cstr(env, title, item.title, AVIATION_MAX_TITLE_LEN);
    jstring_to_cstr(env, artist, item.artist, AVIATION_MAX_ARTIST_LEN);
    jstring_to_cstr(env, album, item.album, AVIATION_MAX_ALBUM_LEN);
    jstring_to_cstr(env, artworkUri, item.artworkUri, AVIATION_MAX_ARTWORK_LEN);
    item.durationHintMs = (int64_t)durationHintMs;
    item.nativeHandle = (void *)(intptr_t)nativeHandle;

    aviation_coordinator_load(coord, &item, (AviationItemSource)source, (int)queueIndex);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeLoadAndPlay(
    JNIEnv *env, jclass clazz, jlong ptr, jstring itemId, jstring uri, jint mediaType, jstring title, jstring artist,
    jstring album, jstring artworkUri, jlong durationHintMs, jlong nativeHandle, jint source, jint queueIndex) {
    (void)clazz;

    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationMediaItem item;
    memset(&item, 0, sizeof(item));

    jstring_to_cstr(env, itemId, item.id, AVIATION_MAX_ID_LEN);
    jstring_to_cstr(env, uri, item.uri, AVIATION_MAX_URI_LEN);
    item.mediaType = (int32_t)mediaType;
    jstring_to_cstr(env, title, item.title, AVIATION_MAX_TITLE_LEN);
    jstring_to_cstr(env, artist, item.artist, AVIATION_MAX_ARTIST_LEN);
    jstring_to_cstr(env, album, item.album, AVIATION_MAX_ALBUM_LEN);
    jstring_to_cstr(env, artworkUri, item.artworkUri, AVIATION_MAX_ARTWORK_LEN);
    item.durationHintMs = (int64_t)durationHintMs;
    item.nativeHandle = (void *)(intptr_t)nativeHandle;

    aviation_coordinator_load_and_play(coord, &item, (AviationItemSource)source, (int)queueIndex);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativePlay(JNIEnv *env,
                                                                                                jclass clazz,
                                                                                                jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_play(coord);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativePause(JNIEnv *env,
                                                                                                 jclass clazz,
                                                                                                 jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_pause(coord);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSeekTo(JNIEnv *env,
                                                                                                  jclass clazz,
                                                                                                  jlong ptr,
                                                                                                  jlong positionMs) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_seek_to(coord, (int64_t)positionMs);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeStop(JNIEnv *env,
                                                                                                jclass clazz,
                                                                                                jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_stop(coord);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSetRate(JNIEnv *env,
                                                                                                   jclass clazz,
                                                                                                   jlong ptr,
                                                                                                   jdouble rate) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_set_rate(coord, rate);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSetVolume(JNIEnv *env,
                                                                                                     jclass clazz,
                                                                                                     jlong ptr,
                                                                                                     jdouble volume) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_set_volume(coord, volume);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSetMuted(JNIEnv *env,
                                                                                                    jclass clazz,
                                                                                                    jlong ptr,
                                                                                                    jboolean muted) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_set_muted(coord, (bool)muted);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSetLoop(JNIEnv *env,
                                                                                                   jclass clazz,
                                                                                                   jlong ptr,
                                                                                                   jboolean loop) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_set_loop(coord, (bool)loop);
}

/* ─── Queue operations ────────────────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueSet(
    JNIEnv *env, jclass clazz, jlong ptr, jobjectArray itemIds, jobjectArray uris, jintArray mediaTypes,
    jobjectArray titles, jobjectArray artists, jobjectArray albums, jobjectArray artworkUris, jlongArray durationHints,
    jint count) {
    (void)clazz;

    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord || count <= 0)
        return;

    int n = (int)count;
    if (n > AVIATION_MAX_QUEUE_SIZE)
        n = AVIATION_MAX_QUEUE_SIZE;

    AviationMediaItem *items = (AviationMediaItem *)calloc(n, sizeof(AviationMediaItem));
    if (!items)
        return;

    jint *mTypes = (*env)->GetIntArrayElements(env, mediaTypes, NULL);
    jlong *durHints = (*env)->GetLongArrayElements(env, durationHints, NULL);

    for (int i = 0; i < n; i++) {
        jstring jId = (jstring)(*env)->GetObjectArrayElement(env, itemIds, i);
        jstring jUri = (jstring)(*env)->GetObjectArrayElement(env, uris, i);
        jstring jTitle = (jstring)(*env)->GetObjectArrayElement(env, titles, i);
        jstring jArtist = (jstring)(*env)->GetObjectArrayElement(env, artists, i);
        jstring jAlbum = (jstring)(*env)->GetObjectArrayElement(env, albums, i);
        jstring jArtwork = (jstring)(*env)->GetObjectArrayElement(env, artworkUris, i);

        jstring_to_cstr(env, jId, items[i].id, AVIATION_MAX_ID_LEN);
        jstring_to_cstr(env, jUri, items[i].uri, AVIATION_MAX_URI_LEN);
        items[i].mediaType = mTypes[i];
        jstring_to_cstr(env, jTitle, items[i].title, AVIATION_MAX_TITLE_LEN);
        jstring_to_cstr(env, jArtist, items[i].artist, AVIATION_MAX_ARTIST_LEN);
        jstring_to_cstr(env, jAlbum, items[i].album, AVIATION_MAX_ALBUM_LEN);
        jstring_to_cstr(env, jArtwork, items[i].artworkUri, AVIATION_MAX_ARTWORK_LEN);
        items[i].durationHintMs = durHints[i];
        items[i].nativeHandle = NULL;

        (*env)->DeleteLocalRef(env, jId);
        (*env)->DeleteLocalRef(env, jUri);
        (*env)->DeleteLocalRef(env, jTitle);
        (*env)->DeleteLocalRef(env, jArtist);
        (*env)->DeleteLocalRef(env, jAlbum);
        (*env)->DeleteLocalRef(env, jArtwork);
    }

    (*env)->ReleaseIntArrayElements(env, mediaTypes, mTypes, JNI_ABORT);
    (*env)->ReleaseLongArrayElements(env, durationHints, durHints, JNI_ABORT);

    aviation_coordinator_queue_set(coord, items, n);
    free(items);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueAdd(
    JNIEnv *env, jclass clazz, jlong ptr, jstring itemId, jstring uri, jint mediaType, jstring title, jstring artist,
    jstring album, jstring artworkUri, jlong durationHintMs) {
    (void)clazz;

    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationMediaItem item;
    memset(&item, 0, sizeof(item));
    jstring_to_cstr(env, itemId, item.id, AVIATION_MAX_ID_LEN);
    jstring_to_cstr(env, uri, item.uri, AVIATION_MAX_URI_LEN);
    item.mediaType = (int32_t)mediaType;
    jstring_to_cstr(env, title, item.title, AVIATION_MAX_TITLE_LEN);
    jstring_to_cstr(env, artist, item.artist, AVIATION_MAX_ARTIST_LEN);
    jstring_to_cstr(env, album, item.album, AVIATION_MAX_ALBUM_LEN);
    jstring_to_cstr(env, artworkUri, item.artworkUri, AVIATION_MAX_ARTWORK_LEN);
    item.durationHintMs = (int64_t)durationHintMs;

    aviation_coordinator_queue_add(coord, &item);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueInsertAfter(
    JNIEnv *env, jclass clazz, jlong ptr, jstring itemId, jstring uri, jint mediaType, jstring title, jstring artist,
    jstring album, jstring artworkUri, jlong durationHintMs, jint afterIndex) {
    (void)clazz;

    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationMediaItem item;
    memset(&item, 0, sizeof(item));
    jstring_to_cstr(env, itemId, item.id, AVIATION_MAX_ID_LEN);
    jstring_to_cstr(env, uri, item.uri, AVIATION_MAX_URI_LEN);
    item.mediaType = (int32_t)mediaType;
    jstring_to_cstr(env, title, item.title, AVIATION_MAX_TITLE_LEN);
    jstring_to_cstr(env, artist, item.artist, AVIATION_MAX_ARTIST_LEN);
    jstring_to_cstr(env, album, item.album, AVIATION_MAX_ALBUM_LEN);
    jstring_to_cstr(env, artworkUri, item.artworkUri, AVIATION_MAX_ARTWORK_LEN);
    item.durationHintMs = (int64_t)durationHintMs;

    aviation_coordinator_queue_insert_after(coord, &item, (int)afterIndex);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueRemove(JNIEnv *env,
                                                                                                       jclass clazz,
                                                                                                       jlong ptr,
                                                                                                       jint index) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_queue_remove(coord, (int)index);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueMove(
    JNIEnv *env, jclass clazz, jlong ptr, jint fromIndex, jint toIndex) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_queue_move(coord, (int)fromIndex, (int)toIndex);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueClear(JNIEnv *env,
                                                                                                      jclass clazz,
                                                                                                      jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_queue_clear(coord);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSkipNext(JNIEnv *env,
                                                                                                    jclass clazz,
                                                                                                    jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return -1;
    return (jint)aviation_coordinator_skip_next(coord);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSkipPrevious(JNIEnv *env,
                                                                                                        jclass clazz,
                                                                                                        jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return -1;
    return (jint)aviation_coordinator_skip_previous(coord);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSkipToIndex(
    JNIEnv *env, jclass clazz, jlong ptr, jint index, jboolean autoPlay) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return -1;
    return (jint)aviation_coordinator_skip_to_index_ex(coord, (int)index, autoPlay == JNI_TRUE);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueGetIndex(JNIEnv *env,
                                                                                                         jclass clazz,
                                                                                                         jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return -1;
    return (jint)aviation_coordinator_queue_get_index(coord);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueGetCount(JNIEnv *env,
                                                                                                         jclass clazz,
                                                                                                         jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return 0;
    return (jint)aviation_coordinator_queue_get_count(coord);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueSetShuffle(
    JNIEnv *env, jclass clazz, jlong ptr, jboolean enabled) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_queue_set_shuffle(coord, (bool)enabled);
}

JNIEXPORT jboolean JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueGetShuffle(
    JNIEnv *env, jclass clazz, jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return JNI_FALSE;
    return aviation_coordinator_queue_get_shuffle(coord) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueSetRepeat(JNIEnv *env,
                                                                                                          jclass clazz,
                                                                                                          jlong ptr,
                                                                                                          jint mode) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_queue_set_repeat(coord, (AviationRepeatMode)mode);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSetInterruptionMode(
    JNIEnv *env, jclass clazz, jlong ptr, jint mode) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_set_interruption_mode(coord, (AviationInterruptionPolicy)mode);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueGetRepeat(JNIEnv *env,
                                                                                                          jclass clazz,
                                                                                                          jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return 0;
    return (jint)aviation_coordinator_queue_get_repeat(coord);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeQueueAutoAdvance(
    JNIEnv *env, jclass clazz, jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_queue_auto_advance(coord);
}

/* ─── Decoder events (from Kotlin adapter -> C coordinator) ───────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeOnDecoderStateChanged(
    JNIEnv *env, jclass clazz, jlong ptr, jint decoderState) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;
    AviationDecoderEvent event;
    memset(&event, 0, sizeof(event));
    event.type = AVIATION_DECODER_EVT_STATE_CHANGED;
    event.decoderState = (int32_t)decoderState;
    aviation_coordinator_on_decoder_event(coord, &event);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeOnDecoderTimeUpdate(
    JNIEnv *env, jclass clazz, jlong ptr, jlong currentMs, jlong durationMs, jlong seekableStartMs, jlong seekableEndMs,
    jboolean isLive) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationDecoderEvent event;
    memset(&event, 0, sizeof(event));
    event.type = AVIATION_DECODER_EVT_TIME_UPDATE;
    event.position.currentMs = (int64_t)currentMs;
    event.position.durationMs = (int64_t)durationMs;
    event.position.seekableStartMs = (int64_t)seekableStartMs;
    event.position.seekableEndMs = (int64_t)seekableEndMs;
    event.position.isLive = (bool)isLive;

    aviation_coordinator_on_decoder_event(coord, &event);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeOnDecoderError(
    JNIEnv *env, jclass clazz, jlong ptr, jstring message, jstring code) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationDecoderEvent event;
    memset(&event, 0, sizeof(event));
    event.type = AVIATION_DECODER_EVT_ERROR;

    jstring_to_cstr(env, message, event.errorMessage, AVIATION_MAX_ERROR_LEN);
    jstring_to_cstr(env, code, event.errorCode, AVIATION_MAX_ERROR_CODE_LEN);

    aviation_coordinator_on_decoder_event(coord, &event);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeOnDecoderBitrateChanged(
    JNIEnv *env, jclass clazz, jlong ptr, jlong bitrateBps) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;
    AviationDecoderEvent event;
    memset(&event, 0, sizeof(event));
    event.type = AVIATION_DECODER_EVT_BITRATE_CHANGE;
    event.bitrateBps = (int64_t)bitrateBps;
    aviation_coordinator_on_decoder_event(coord, &event);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeOnInterruption(
    JNIEnv *env, jclass clazz, jlong ptr, jboolean began, jboolean shouldResume) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_on_interruption(coord, (bool)began, (bool)shouldResume);
}

/* ─── Ad break coordination ───────────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeContentPauseRequested(
    JNIEnv *env, jclass clazz, jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_content_pause_requested(coord);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeContentResumeRequested(
    JNIEnv *env, jclass clazz, jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (coord)
        aviation_coordinator_content_resume_requested(coord);
}

JNIEXPORT jboolean JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeIsInAdBreak(JNIEnv *env,
                                                                                                           jclass clazz,
                                                                                                           jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    return coord ? (jboolean)aviation_coordinator_is_in_ad_break(coord) : JNI_FALSE;
}

/* ─── State queries ───────────────────────────────────────────────────── */

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeGetCurrentState(JNIEnv *env,
                                                                                                           jclass clazz,
                                                                                                           jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return 0;
    return (jint)aviation_coordinator_get_state(coord);
}

JNIEXPORT jdouble JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeGetRate(JNIEnv *env,
                                                                                                      jclass clazz,
                                                                                                      jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    return coord ? aviation_coordinator_get_rate(coord) : 1.0;
}

JNIEXPORT jdouble JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeGetVolume(JNIEnv *env,
                                                                                                        jclass clazz,
                                                                                                        jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    return coord ? aviation_coordinator_get_volume(coord) : 1.0;
}

JNIEXPORT jboolean JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeGetMuted(JNIEnv *env,
                                                                                                        jclass clazz,
                                                                                                        jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    return coord ? (jboolean)aviation_coordinator_get_muted(coord) : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeGetLoop(JNIEnv *env,
                                                                                                       jclass clazz,
                                                                                                       jlong ptr) {
    (void)env;
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    return coord ? (jboolean)aviation_coordinator_get_loop(coord) : JNI_FALSE;
}

/* ─── EventBus subscriptions ──────────────────────────────────────────── */

/**
 * Command event callback trampoline.
 * Called from the C event bus with the subscription slot index as user_data.
 * Invokes the JNI callback method on the Kotlin side.
 */
static void commandCallbackTrampoline(const AviationCommandEvent *event, void *user_data) {
    int slotIndex = (int)(intptr_t)user_data;
    if (slotIndex < 0 || slotIndex >= MAX_JNI_SUBSCRIPTIONS)
        return;

    JniSubscription *sub = &gSubscriptions[slotIndex];
    if (!sub->active)
        return;

    JNIEnv *env = attachAndGetEnv();
    if (!env)
        return;

    jstring jUri = (*env)->NewStringUTF(env, event->uri);
    (*env)->CallVoidMethod(env, sub->callbackRef, sub->methodId, (jint)event->type, jUri, (jint)event->mediaType,
                           (jlong)event->positionMs, (jdouble)event->rate, (jdouble)event->volume,
                           (jboolean)event->muted, (jlong)(intptr_t)event->nativeHandle);
    (*env)->DeleteLocalRef(env, jUri);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSubscribeCommands(
    JNIEnv *env, jclass clazz, jlong ptr, jobject callback) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return 0;

    /* Create GlobalRef */
    jobject globalCallback = (*env)->NewGlobalRef(env, callback);

    /* Get method ID */
    jclass callbackClass = (*env)->GetObjectClass(env, globalCallback);
    jmethodID methodId = (*env)->GetMethodID(env, callbackClass, "onCommandEvent", "(ILjava/lang/String;IJDDZJ)V");
    (*env)->DeleteLocalRef(env, callbackClass);

    if (!methodId) {
        LOGE("Failed to find onCommandEvent method");
        (*env)->DeleteGlobalRef(env, globalCallback);
        return 0;
    }

    /* Find a free subscription slot */
    pthread_mutex_lock(&gSubMutex);
    int slot = findFreeSlot();
    if (slot < 0) {
        pthread_mutex_unlock(&gSubMutex);
        LOGE("No free subscription slots");
        (*env)->DeleteGlobalRef(env, globalCallback);
        return 0;
    }

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    uint32_t subId = aviation_event_bus_subscribe_commands(bus, commandCallbackTrampoline, (void *)(intptr_t)slot);

    gSubscriptions[slot].callbackRef = globalCallback;
    gSubscriptions[slot].methodId = methodId;
    gSubscriptions[slot].cSubId = subId;
    gSubscriptions[slot].coordPtr = ptr;
    gSubscriptions[slot].active = 1;
    pthread_mutex_unlock(&gSubMutex);

    return (jint)subId;
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeUnsubscribeCommands(
    JNIEnv *env, jclass clazz, jlong ptr, jint subscriptionId) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    void *_unused = aviation_event_bus_unsubscribe_commands(bus, (uint32_t)subscriptionId);
    (void)_unused;

    pthread_mutex_lock(&gSubMutex);
    for (int i = 0; i < MAX_JNI_SUBSCRIPTIONS; i++) {
        if (gSubscriptions[i].active && gSubscriptions[i].coordPtr == ptr &&
            gSubscriptions[i].cSubId == (uint32_t)subscriptionId) {
            (*env)->DeleteGlobalRef(env, gSubscriptions[i].callbackRef);
            gSubscriptions[i].active = 0;
            break;
        }
    }
    pthread_mutex_unlock(&gSubMutex);
}

/**
 * Domain event callback trampoline.
 */
static void domainCallbackTrampoline(const AviationDomainEvent *event, void *user_data) {
    int slotIndex = (int)(intptr_t)user_data;
    if (slotIndex < 0 || slotIndex >= MAX_JNI_SUBSCRIPTIONS)
        return;

    JniSubscription *sub = &gSubscriptions[slotIndex];
    if (!sub->active)
        return;

    JNIEnv *env = attachAndGetEnv();
    if (!env)
        return;

    jstring jErrorMsg = (*env)->NewStringUTF(env, event->errorMessage);
    jstring jErrorCode = (*env)->NewStringUTF(env, event->errorCode);
    jstring jCacheUri = (*env)->NewStringUTF(env, event->cacheUri);
    jstring jPreloadUri = (*env)->NewStringUTF(env, event->preloadUri);
    jstring jPreloadError = (*env)->NewStringUTF(env, event->preloadError);
    jstring jTtffSource = (*env)->NewStringUTF(env, event->ttffSource);
    jstring jTtffUri = (*env)->NewStringUTF(env, event->ttffUri);
    jstring jAdId = (*env)->NewStringUTF(env, event->adInfo.adId);
    jstring jAdTitle = (*env)->NewStringUTF(env, event->adInfo.title);
    jstring jAdErrorMsg = (*env)->NewStringUTF(env, event->adErrorMessage);

    (*env)->CallVoidMethod(
        env, sub->callbackRef, sub->methodId, (jint)event->type, (jint)event->oldState, (jint)event->newState,
        (jlong)event->position.currentMs, (jlong)event->position.durationMs, (jlong)event->position.seekableStartMs,
        (jlong)event->position.seekableEndMs, (jboolean)event->position.isLive, (jint)event->itemSource,
        (jint)event->queueIndex, jErrorMsg, jErrorCode, (jdouble)event->rate, (jdouble)event->volume,
        (jboolean)event->muted, (jlong)event->videoBitrateBps, (jlong)event->audioBitrateBps, jCacheUri,
        (jlong)event->cacheBytes, jPreloadUri, (jint)event->preloadLayer, (jlong)event->preloadDurationMs,
        jPreloadError, (jlong)event->ttffMs, jTtffSource, jTtffUri, (jint)event->adBreakInfo.breakIndex,
        (jdouble)event->adBreakInfo.breakTimeMs, (jint)event->adBreakInfo.totalAdsInBreak, jAdId, jAdTitle,
        (jdouble)event->adInfo.durationMs, (jdouble)event->adInfo.currentMs, (jint)event->adInfo.adIndexInBreak,
        (jint)event->adInfo.totalAdsInBreak, (jboolean)event->adInfo.isSkippable, (jdouble)event->adInfo.skipOffsetMs,
        jAdErrorMsg, (jboolean)event->interruptionBegan, (jboolean)event->interruptionShouldResume,
        (jint)event->interruptionResumePolicy);

    (*env)->DeleteLocalRef(env, jErrorMsg);
    (*env)->DeleteLocalRef(env, jErrorCode);
    (*env)->DeleteLocalRef(env, jCacheUri);
    (*env)->DeleteLocalRef(env, jPreloadUri);
    (*env)->DeleteLocalRef(env, jPreloadError);
    (*env)->DeleteLocalRef(env, jTtffSource);
    (*env)->DeleteLocalRef(env, jTtffUri);
    (*env)->DeleteLocalRef(env, jAdId);
    (*env)->DeleteLocalRef(env, jAdTitle);
    (*env)->DeleteLocalRef(env, jAdErrorMsg);
}

JNIEXPORT jint JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeSubscribeDomain(
    JNIEnv *env, jclass clazz, jlong ptr, jobject callback) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return 0;

    jobject globalCallback = (*env)->NewGlobalRef(env, callback);

    jclass callbackClass = (*env)->GetObjectClass(env, globalCallback);
    jmethodID methodId =
        (*env)->GetMethodID(env, callbackClass, "onDomainEvent",
                            /* 1-17: type, old/new state, position x4+live, item source, queue idx,
                               error msg/code, rate/volume/muted, bitrates */
                            "(IIIJJJJZIILjava/lang/String;Ljava/lang/String;DDZJJ"
                            /* 18-19: cache uri + bytes */
                            "Ljava/lang/String;J"
                            /* 20-23: preload uri, layer, duration, error */
                            "Ljava/lang/String;IJLjava/lang/String;"
                            /* 24-26: ttff ms, source, uri */
                            "JLjava/lang/String;Ljava/lang/String;"
                            /* 27-29: ad break index, time, total ads */
                            "IDI"
                            /* 30-31: ad id, title */
                            "Ljava/lang/String;Ljava/lang/String;"
                            /* 32-37: ad duration/current, index in break, pod total, skippable, offset */
                            "DDIIZD"
                            /* 38: ad error message */
                            "Ljava/lang/String;"
                            /* 39-41: interruption began, OS resume hint, policy in effect */
                            "ZZI"
                            ")V");
    (*env)->DeleteLocalRef(env, callbackClass);

    if (!methodId) {
        LOGE("Failed to find onDomainEvent method");
        (*env)->DeleteGlobalRef(env, globalCallback);
        return 0;
    }

    pthread_mutex_lock(&gSubMutex);
    int slot = findFreeSlot();
    if (slot < 0) {
        pthread_mutex_unlock(&gSubMutex);
        LOGE("No free subscription slots");
        (*env)->DeleteGlobalRef(env, globalCallback);
        return 0;
    }

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    uint32_t subId = aviation_event_bus_subscribe_domain(bus, domainCallbackTrampoline, (void *)(intptr_t)slot);

    gSubscriptions[slot].callbackRef = globalCallback;
    gSubscriptions[slot].methodId = methodId;
    gSubscriptions[slot].cSubId = subId;
    gSubscriptions[slot].coordPtr = ptr;
    gSubscriptions[slot].active = 1;
    pthread_mutex_unlock(&gSubMutex);

    return (jint)subId;
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeUnsubscribeDomain(
    JNIEnv *env, jclass clazz, jlong ptr, jint subscriptionId) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    void *_unused = aviation_event_bus_unsubscribe_domain(bus, (uint32_t)subscriptionId);
    (void)_unused;

    pthread_mutex_lock(&gSubMutex);
    for (int i = 0; i < MAX_JNI_SUBSCRIPTIONS; i++) {
        if (gSubscriptions[i].active && gSubscriptions[i].coordPtr == ptr &&
            gSubscriptions[i].cSubId == (uint32_t)subscriptionId) {
            (*env)->DeleteGlobalRef(env, gSubscriptions[i].callbackRef);
            gSubscriptions[i].active = 0;
            break;
        }
    }
    pthread_mutex_unlock(&gSubMutex);
}

/* ─── Cache event emission ─────────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeEmitDomainCacheEvent(
    JNIEnv *env, jclass clazz, jlong ptr, jint type, jstring uri, jlong bytes) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = (int32_t)type;
    evt.cacheBytes = (int64_t)bytes;

    const char *uriChars = (*env)->GetStringUTFChars(env, uri, NULL);
    if (uriChars) {
        strncpy(evt.cacheUri, uriChars, AVIATION_MAX_URI_LEN - 1);
        (*env)->ReleaseStringUTFChars(env, uri, uriChars);
    }

    aviation_event_bus_emit_domain(bus, &evt);
}

/* ─── Preload event emission ───────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeEmitDomainPreloadEvent(
    JNIEnv *env, jclass clazz, jlong ptr, jint type, jstring uri, jint layer, jlong durationMs, jstring error) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = (int32_t)type;
    evt.preloadLayer = (int32_t)layer;
    evt.preloadDurationMs = (int64_t)durationMs;

    jstring_to_cstr(env, uri, evt.preloadUri, AVIATION_MAX_URI_LEN);

    if (error) {
        jstring_to_cstr(env, error, evt.preloadError, AVIATION_MAX_ERROR_LEN);
    }

    aviation_event_bus_emit_domain(bus, &evt);
}

/* ─── TTFF event emission ──────────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeEmitDomainTtffEvent(
    JNIEnv *env, jclass clazz, jlong ptr, jlong ttffMs, jstring source, jstring uri) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = AVIATION_EVT_TTFF;
    evt.ttffMs = (int64_t)ttffMs;

    jstring_to_cstr(env, source, evt.ttffSource, 32);
    jstring_to_cstr(env, uri, evt.ttffUri, AVIATION_MAX_URI_LEN);

    aviation_event_bus_emit_domain(bus, &evt);
}

/* ─── Ad event emission ────────────────────────────────────────────── */

JNIEXPORT void JNICALL Java_com_margelo_nitro_aviation_bridge_PlaybackCoordinatorJNI_nativeEmitDomainAdEvent(
    JNIEnv *env, jclass clazz, jlong ptr, jint type, jint breakIndex, jdouble breakTimeMs, jint totalAdsInBreak,
    jstring adId, jstring title, jdouble durationMs, jdouble currentMs, jint adIndexInBreak, jint adTotalAdsInBreak,
    jboolean isSkippable, jdouble skipOffsetMs, jstring errorMessage) {
    (void)clazz;
    AviationCoordinator *coord = toCoordinator(ptr);
    if (!coord)
        return;

    AviationEventBus *bus = aviation_coordinator_get_event_bus(coord);
    AviationDomainEvent evt;
    memset(&evt, 0, sizeof(evt));
    evt.type = (int32_t)type;

    evt.adBreakInfo.breakIndex = (int32_t)breakIndex;
    evt.adBreakInfo.breakTimeMs = breakTimeMs;
    evt.adBreakInfo.totalAdsInBreak = (int32_t)totalAdsInBreak;

    if (adId) {
        jstring_to_cstr(env, adId, evt.adInfo.adId, AVIATION_MAX_AD_ID_LEN);
    }
    if (title) {
        jstring_to_cstr(env, title, evt.adInfo.title, AVIATION_MAX_TITLE_LEN);
    }
    evt.adInfo.durationMs = durationMs;
    evt.adInfo.currentMs = currentMs;
    evt.adInfo.adIndexInBreak = (int32_t)adIndexInBreak;
    evt.adInfo.totalAdsInBreak = (int32_t)adTotalAdsInBreak;
    evt.adInfo.isSkippable = (bool)isSkippable;
    evt.adInfo.skipOffsetMs = skipOffsetMs;

    if (errorMessage) {
        jstring_to_cstr(env, errorMessage, evt.adErrorMessage, AVIATION_MAX_ERROR_LEN);
    }

    aviation_event_bus_emit_domain(bus, &evt);
}

#ifdef __cplusplus
} /* extern "C" */
#endif
