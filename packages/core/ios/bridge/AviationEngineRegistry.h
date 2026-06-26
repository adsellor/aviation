#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^AviationVoidBlock)(void);
typedef BOOL (^AviationCommandGuardBlock)(uint32_t commandType);
typedef uint32_t (^AviationDomainEventSubscribeBlock)(void (^callback)(int32_t type, int32_t queueIndex));
typedef void (^AviationDomainEventUnsubscribeBlock)(uint32_t subscriptionId);
typedef void (^AviationStateChangeUnsubscribeBlock)(void);
typedef AviationStateChangeUnsubscribeBlock _Nullable (^AviationStateChangeSubscribeBlock)(void (^callback)(int32_t state));
typedef void (^AviationSetAdModeBlock)(NSString *title, double durationSeconds);
typedef void (^AviationEmitAdDomainEventBlock)(int32_t type,
    int32_t breakIndex, double breakTimeMs, int32_t totalAdsInBreak,
    NSString *_Nullable adId, NSString *_Nullable title,
    double durationMs, double currentMs,
    int32_t adIndexInBreak, int32_t adTotalAdsInBreak,
    BOOL isSkippable, double skipOffsetMs,
    NSString *_Nullable errorMessage);
typedef void (^AviationInstallCommandGuardBlock)(NSObject *owner, AviationCommandGuardBlock block);
typedef void (^AviationClearCommandGuardBlock)(NSObject *owner);

// ---------------------------------------------------------------------------
// VideoView attachment
// ---------------------------------------------------------------------------

/**
 * Per-engine attachment passed to optional VideoView sidecars such as IMA.
 *
 * This object deliberately carries the concrete engine identity and callbacks
 * instead of exposing process-global "current engine" state.
 */
@interface AviationVideoViewAttachment : NSObject

@property (nonatomic, weak, nullable) AVPlayer *player;
@property (nonatomic, copy) NSString *engineId;
@property (nonatomic, copy) NSString *adTagUrl;

@property (nonatomic, copy, nullable) AviationVoidBlock contentPauseBlock;
@property (nonatomic, copy, nullable) AviationVoidBlock contentResumeBlock;
@property (nonatomic, copy, nullable) AviationSetAdModeBlock setAdModeBlock;
@property (nonatomic, copy, nullable) AviationVoidBlock clearAdModeBlock;
@property (nonatomic, copy, nullable) AviationInstallCommandGuardBlock installCommandGuardBlock;
@property (nonatomic, copy, nullable) AviationClearCommandGuardBlock clearCommandGuardBlock;
@property (nonatomic, copy, nullable) AviationDomainEventSubscribeBlock domainEventSubscribeBlock;
@property (nonatomic, copy, nullable) AviationDomainEventUnsubscribeBlock domainEventUnsubscribeBlock;
@property (nonatomic, copy, nullable) AviationEmitAdDomainEventBlock emitAdDomainEventBlock;
@property (nonatomic, copy, nullable) AviationStateChangeSubscribeBlock stateChangeSubscribeBlock;

- (instancetype)initWithPlayer:(AVPlayer *)player
                       engineId:(NSString *)engineId
                       adTagUrl:(NSString *)adTagUrl;

- (void)contentPauseRequested;
- (void)contentResumeRequested;
- (void)setNowPlayingAdModeWithTitle:(NSString *)title durationSeconds:(double)durationSeconds NS_SWIFT_NAME(setNowPlayingAdMode(withTitle:durationSeconds:));
- (void)clearNowPlayingAdMode;
- (void)installCommandGuardWithOwner:(NSObject *)owner block:(AviationCommandGuardBlock)block;
- (void)clearCommandGuardWithOwner:(NSObject *)owner;
- (uint32_t)subscribeToDomainEvents:(void (^)(int32_t type, int32_t queueIndex))callback NS_SWIFT_NAME(subscribe(toDomainEvents:));
- (void)unsubscribeDomainEvent:(uint32_t)subscriptionId;
- (void)emitAdDomainEventWithType:(int32_t)type
                       breakIndex:(int32_t)breakIndex
                       breakTimeMs:(double)breakTimeMs
                   totalAdsInBreak:(int32_t)totalAdsInBreak
                              adId:(nullable NSString *)adId
                             title:(nullable NSString *)title
                        durationMs:(double)durationMs
                         currentMs:(double)currentMs
                    adIndexInBreak:(int32_t)adIndexInBreak
               adTotalAdsInBreak:(int32_t)adTotalAdsInBreak
                       isSkippable:(BOOL)isSkippable
                      skipOffsetMs:(double)skipOffsetMs
                      errorMessage:(nullable NSString *)errorMessage NS_SWIFT_NAME(emitAdDomainEvent(withType:breakIndex:breakTimeMs:totalAdsInBreak:adId:title:durationMs:currentMs:adIndexInBreak:adTotalAdsInBreak:isSkippable:skipOffsetMs:errorMessage:));
- (nullable AviationStateChangeUnsubscribeBlock)subscribeToStateChanges:(void (^)(int32_t state))callback NS_SWIFT_NAME(subscribe(toStateChanges:));

@end

// ---------------------------------------------------------------------------
// VideoView plugin registry
// ---------------------------------------------------------------------------

@protocol AviationVideoViewPlugin <NSObject>

- (void)onVideoViewAttachedWithAttachment:(AviationVideoViewAttachment *)attachment
                                container:(UIView *)container
                           viewController:(nullable UIViewController *)viewController;

- (void)onVideoViewDetached;

@end

/**
 * Pure ObjC plugin registry for optional native VideoView sidecars.
 *
 * Plugin packages import this ObjC header directly because importing the
 * Aviation Swift module from plugin pods is not reliable with C++ headers.
 */
@interface AviationEngineRegistry : NSObject

+ (void)registerVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin;
+ (void)unregisterVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin;
+ (void)notifyVideoViewAttachedWithAttachment:(AviationVideoViewAttachment *)attachment
                                    container:(UIView *)container
                               viewController:(nullable UIViewController *)viewController;
+ (void)notifyVideoViewDetached;

@end

NS_ASSUME_NONNULL_END
