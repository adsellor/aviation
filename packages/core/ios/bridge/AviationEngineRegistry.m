#import "AviationEngineRegistry.h"

static NSHashTable<id<AviationVideoViewPlugin>> *_videoViewPlugins = nil;

@implementation AviationVideoViewAttachment

- (instancetype)initWithPlayer:(AVPlayer *)player
                       engineId:(NSString *)engineId
                       adTagUrl:(NSString *)adTagUrl {
    self = [super init];
    if (self) {
        _player = player;
        _engineId = [engineId copy] ?: @"";
        _adTagUrl = [adTagUrl copy] ?: @"";
    }
    return self;
}

- (void)contentPauseRequested {
    if (_contentPauseBlock) _contentPauseBlock();
}

- (void)contentResumeRequested {
    if (_contentResumeBlock) _contentResumeBlock();
}

- (void)setNowPlayingAdModeWithTitle:(NSString *)title durationSeconds:(double)durationSeconds {
    if (_setAdModeBlock) _setAdModeBlock(title, durationSeconds);
}

- (void)clearNowPlayingAdMode {
    if (_clearAdModeBlock) _clearAdModeBlock();
}

- (void)installCommandGuardWithOwner:(NSObject *)owner block:(AviationCommandGuardBlock)block {
    if (_installCommandGuardBlock) _installCommandGuardBlock(owner, block);
}

- (void)clearCommandGuardWithOwner:(NSObject *)owner {
    if (_clearCommandGuardBlock) _clearCommandGuardBlock(owner);
}

- (uint32_t)subscribeToDomainEvents:(void (^)(int32_t type, int32_t queueIndex))callback {
    if (!_domainEventSubscribeBlock) return 0;
    return _domainEventSubscribeBlock(callback);
}

- (void)unsubscribeDomainEvent:(uint32_t)subscriptionId {
    if (_domainEventUnsubscribeBlock) _domainEventUnsubscribeBlock(subscriptionId);
}

- (void)emitAdDomainEventWithType:(int32_t)type
                       breakIndex:(int32_t)breakIndex
                       breakTimeMs:(double)breakTimeMs
                   totalAdsInBreak:(int32_t)totalAdsInBreak
                              adId:(NSString *)adId
                             title:(NSString *)title
                        durationMs:(double)durationMs
                         currentMs:(double)currentMs
                    adIndexInBreak:(int32_t)adIndexInBreak
                 adTotalAdsInBreak:(int32_t)adTotalAdsInBreak
                       isSkippable:(BOOL)isSkippable
                      skipOffsetMs:(double)skipOffsetMs
                      errorMessage:(NSString *)errorMessage {
    if (!_emitAdDomainEventBlock) return;
    _emitAdDomainEventBlock(
        type,
        breakIndex,
        breakTimeMs,
        totalAdsInBreak,
        adId,
        title,
        durationMs,
        currentMs,
        adIndexInBreak,
        adTotalAdsInBreak,
        isSkippable,
        skipOffsetMs,
        errorMessage
    );
}

- (AviationStateChangeUnsubscribeBlock)subscribeToStateChanges:(void (^)(int32_t state))callback {
    if (!_stateChangeSubscribeBlock) return nil;
    return _stateChangeSubscribeBlock(callback);
}

@end

@implementation AviationEngineRegistry

+ (void)registerVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin {
    @synchronized(self) {
        if (!_videoViewPlugins) {
            _videoViewPlugins = [NSHashTable weakObjectsHashTable];
        }
        [_videoViewPlugins addObject:plugin];
    }
}

+ (void)unregisterVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin {
    @synchronized(self) {
        [_videoViewPlugins removeObject:plugin];
    }
}

+ (void)notifyVideoViewAttachedWithAttachment:(AviationVideoViewAttachment *)attachment
                                    container:(UIView *)container
                               viewController:(UIViewController *)viewController {
    NSArray<id<AviationVideoViewPlugin>> *plugins = nil;
    @synchronized(self) {
        plugins = [_videoViewPlugins allObjects];
    }
    for (id<AviationVideoViewPlugin> plugin in plugins) {
        [plugin onVideoViewAttachedWithAttachment:attachment container:container viewController:viewController];
    }
}

+ (void)notifyVideoViewDetached {
    NSArray<id<AviationVideoViewPlugin>> *plugins = nil;
    @synchronized(self) {
        plugins = [_videoViewPlugins allObjects];
    }
    for (id<AviationVideoViewPlugin> plugin in plugins) {
        [plugin onVideoViewDetached];
    }
}

@end
