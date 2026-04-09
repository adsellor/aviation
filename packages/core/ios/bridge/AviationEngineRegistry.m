#import "AviationEngineRegistry.h"

static __weak AVPlayer *_avPlayer = nil;
static void (^_contentPauseBlock)(void) = nil;
static void (^_contentResumeBlock)(void) = nil;
static void (^_setAdModeBlock)(NSString *title, double durationSeconds) = nil;
static void (^_clearAdModeBlock)(void) = nil;
static BOOL (^_commandGuardBlock)(uint32_t commandType) = nil;
static uint32_t (^_domainEventSubscribeBlock)(void (^)(int32_t type, int32_t queueIndex)) = nil;
static void (^_domainEventUnsubscribeBlock)(uint32_t subscriptionId) = nil;
static void (^_emitAdDomainEventBlock)(int32_t type,
    int32_t breakIndex, double breakTimeMs, int32_t totalAdsInBreak,
    NSString * _Nullable adId, NSString * _Nullable title,
    double durationMs, double currentMs,
    int32_t adIndexInBreak, int32_t adTotalAdsInBreak,
    BOOL isSkippable, double skipOffsetMs,
    NSString * _Nullable errorMessage) = nil;
static NSHashTable<id<AviationVideoViewPlugin>> *_videoViewPlugins = nil;
static NSString *_adTagUrl = @"";
static void (^ _Nullable (^_stateChangeSubscribeBlock)(void (^_Nonnull)(int32_t)))(void) = nil;

@implementation AviationEngineRegistry

+ (AVPlayer *)avPlayer {
    return _avPlayer;
}

+ (void)setAvPlayer:(AVPlayer *)avPlayer {
    _avPlayer = avPlayer;
}

+ (void (^)(void))contentPauseBlock {
    return _contentPauseBlock;
}

+ (void)setContentPauseBlock:(void (^)(void))block {
    _contentPauseBlock = [block copy];
}

+ (void (^)(void))contentResumeBlock {
    return _contentResumeBlock;
}

+ (void)setContentResumeBlock:(void (^)(void))block {
    _contentResumeBlock = [block copy];
}

+ (void (^)(NSString *, double))setAdModeBlock {
    return _setAdModeBlock;
}

+ (void)setSetAdModeBlock:(void (^)(NSString *, double))block {
    _setAdModeBlock = [block copy];
}

+ (void (^)(void))clearAdModeBlock {
    return _clearAdModeBlock;
}

+ (void)setClearAdModeBlock:(void (^)(void))block {
    _clearAdModeBlock = [block copy];
}

+ (void)contentPauseRequested {
    if (_contentPauseBlock) _contentPauseBlock();
}

+ (void)contentResumeRequested {
    if (_contentResumeBlock) _contentResumeBlock();
}

+ (void)setNowPlayingAdModeWithTitle:(NSString *)title durationSeconds:(double)durationSeconds {
    if (_setAdModeBlock) _setAdModeBlock(title, durationSeconds);
}

+ (void)clearNowPlayingAdMode {
    if (_clearAdModeBlock) _clearAdModeBlock();
}

// MARK: - Command Guard & Event Bus (Pipeline Integration)

+ (BOOL (^)(uint32_t))commandGuardBlock {
    return _commandGuardBlock;
}

+ (void)setCommandGuardBlock:(BOOL (^)(uint32_t))block {
    _commandGuardBlock = [block copy];
}

+ (uint32_t (^)(void (^)(int32_t, int32_t)))domainEventSubscribeBlock {
    return _domainEventSubscribeBlock;
}

+ (void)setDomainEventSubscribeBlock:(uint32_t (^)(void (^)(int32_t, int32_t)))block {
    _domainEventSubscribeBlock = [block copy];
}

+ (void (^)(uint32_t))domainEventUnsubscribeBlock {
    return _domainEventUnsubscribeBlock;
}

+ (void)setDomainEventUnsubscribeBlock:(void (^)(uint32_t))block {
    _domainEventUnsubscribeBlock = [block copy];
}

+ (void (^)(int32_t, int32_t, double, int32_t, NSString *, NSString *, double, double, int32_t, int32_t, BOOL, double, NSString *))emitAdDomainEventBlock {
    return _emitAdDomainEventBlock;
}

+ (void)setEmitAdDomainEventBlock:(void (^)(int32_t, int32_t, double, int32_t, NSString *, NSString *, double, double, int32_t, int32_t, BOOL, double, NSString *))block {
    _emitAdDomainEventBlock = [block copy];
}

// MARK: - Engine State Change Subscription

+ (void (^ _Nullable (^)(void (^_Nonnull)(int32_t)))(void))stateChangeSubscribeBlock {
    return _stateChangeSubscribeBlock;
}

+ (void)setStateChangeSubscribeBlock:(void (^ _Nullable (^)(void (^_Nonnull)(int32_t)))(void))block {
    _stateChangeSubscribeBlock = [block copy];
}

// MARK: - Ad Tag URL

+ (NSString *)adTagUrl {
    return _adTagUrl ?: @"";
}

+ (void)setAdTagUrl:(NSString *)adTagUrl {
    _adTagUrl = [adTagUrl copy] ?: @"";
}

// MARK: - VideoView Plugin Registry

+ (void)registerVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin {
    if (!_videoViewPlugins) {
        _videoViewPlugins = [NSHashTable weakObjectsHashTable];
    }
    [_videoViewPlugins addObject:plugin];
}

+ (void)unregisterVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin {
    [_videoViewPlugins removeObject:plugin];
}

+ (void)notifyVideoViewAttachedWithPlayer:(AVPlayer *)player
                                 container:(UIView *)container
                            viewController:(UIViewController *)viewController {
    for (id<AviationVideoViewPlugin> plugin in _videoViewPlugins) {
        [plugin onVideoViewAttachedWithPlayer:player container:container viewController:viewController];
    }
}

+ (void)notifyVideoViewDetached {
    for (id<AviationVideoViewPlugin> plugin in _videoViewPlugins) {
        [plugin onVideoViewDetached];
    }
}

@end
