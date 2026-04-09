#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

// ---------------------------------------------------------------------------
// VideoViewPlugin — protocol for plugins that hook into the VideoView lifecycle
// ---------------------------------------------------------------------------

/**
 * AviationVideoViewPlugin — Implemented by external packages (e.g., IMA ads)
 * to hook into the core VideoView's lifecycle.
 *
 * When a VideoView attaches an AVPlayer, it iterates all registered plugins
 * and calls `onVideoViewAttached:container:viewController:`. The plugin can
 * add its own overlay views (e.g., ad container) to the provided container.
 *
 * When the VideoView detaches, `onVideoViewDetached` is called so plugins
 * can clean up.
 */
@protocol AviationVideoViewPlugin <NSObject>

/// Called when a VideoView attaches an AVPlayer.
/// - Parameters:
///   - player: The AVPlayer being rendered.
///   - container: The VideoView's container UIView. Plugins may add subviews.
///   - viewController: The nearest UIViewController (may be nil during setup).
- (void)onVideoViewAttachedWithPlayer:(AVPlayer *)player
                             container:(UIView *)container
                        viewController:(nullable UIViewController *)viewController;

/// Called when a VideoView detaches its AVPlayer.
- (void)onVideoViewDetached;

@end

// ---------------------------------------------------------------------------
// AviationEngineRegistry
// ---------------------------------------------------------------------------

/**
 * AviationEngineRegistry — Pure ObjC registry for cross-package access
 * to the singleton PlaybackEngine's AVPlayer and coordinator actions.
 *
 * Plugin packages (e.g., @aviation/ima-ads) cannot `import Aviation`
 * because the Aviation module's umbrella header includes C++ (.hpp) files.
 * This ObjC class is imported directly via header search paths.
 *
 * The Aviation module's Swift code sets these values when the engine
 * is created, and plugin Swift code reads them.
 */
@interface AviationEngineRegistry : NSObject

/// The underlying AVPlayer from the singleton PlaybackEngine.
@property (class, nonatomic, weak, nullable) AVPlayer *avPlayer;

/// Block called to pause content (for ad breaks).
@property (class, nonatomic, copy, nullable) void (^contentPauseBlock)(void);

/// Block called to resume content (after ad breaks).
@property (class, nonatomic, copy, nullable) void (^contentResumeBlock)(void);

/// Block called to set now playing ad mode (title, durationSeconds).
@property (class, nonatomic, copy, nullable) void (^setAdModeBlock)(NSString *title, double durationSeconds);

/// Block called to clear now playing ad mode and restore content metadata.
@property (class, nonatomic, copy, nullable) void (^clearAdModeBlock)(void);

// MARK: - Command Guard & Event Bus (Pipeline Integration)

/// Block that returns YES if the given command type should be suppressed.
/// Used by IMA command guard to block play/seek during ad breaks.
@property (class, nonatomic, copy, nullable) BOOL (^commandGuardBlock)(uint32_t commandType);

/// Block to subscribe to domain events. Takes a callback block and returns subscription ID.
/// Wraps aviation_event_bus_subscribe_domain() for cross-module access.
@property (class, nonatomic, copy, nullable) uint32_t (^domainEventSubscribeBlock)(void (^_Nonnull callback)(int32_t type, int32_t queueIndex));

/// Block to unsubscribe from domain events. Takes subscription ID.
@property (class, nonatomic, copy, nullable) void (^domainEventUnsubscribeBlock)(uint32_t subscriptionId);

/// Block to emit an ad domain event through the C event bus.
/// Parameters map to AviationAdBreakInfo + AviationAdInfo + error message fields.
@property (class, nonatomic, copy, nullable) void (^emitAdDomainEventBlock)(int32_t type,
    int32_t breakIndex, double breakTimeMs, int32_t totalAdsInBreak,
    NSString * _Nullable adId, NSString * _Nullable title,
    double durationMs, double currentMs,
    int32_t adIndexInBreak, int32_t adTotalAdsInBreak,
    BOOL isSkippable, double skipOffsetMs,
    NSString * _Nullable errorMessage);

/// Convenience: call contentPauseBlock if set.
+ (void)contentPauseRequested;

/// Convenience: call contentResumeBlock if set.
+ (void)contentResumeRequested;

/// Convenience: call setAdModeBlock if set.
+ (void)setNowPlayingAdModeWithTitle:(NSString *)title durationSeconds:(double)durationSeconds;

/// Convenience: call clearAdModeBlock if set.
+ (void)clearNowPlayingAdMode;

// MARK: - Engine State Change Subscription

/// Block to subscribe to engine playback state changes.
/// Takes a state-change callback (state as int32: 0=idle,1=loading,2=ready,3=playing,4=paused,5=buffering,6=stopped,7=error)
/// and returns an unsubscribe block. Set by core when the engine is wired.
/// IMA uses this to hook into 'ready' state without importing HybridPlaybackEngine.
@property (class, nonatomic, copy, nullable) void (^ _Nullable (^stateChangeSubscribeBlock)(void (^_Nonnull callback)(int32_t state)))(void);

// MARK: - Ad Tag URL

/// The current ad tag URL set via VideoView's adTagUrl prop.
/// IMA plugin reads this during onVideoViewAttached to decide whether to
/// run a pre-roll. Empty string means no ads for the current VideoView.
@property (class, nonatomic, copy) NSString *adTagUrl;

// MARK: - VideoView Plugin Registry

/// Register a plugin to receive VideoView lifecycle callbacks.
+ (void)registerVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin;

/// Unregister a plugin.
+ (void)unregisterVideoViewPlugin:(id<AviationVideoViewPlugin>)plugin;

/// Notify all plugins that a VideoView attached.
+ (void)notifyVideoViewAttachedWithPlayer:(AVPlayer *)player
                                 container:(UIView *)container
                            viewController:(nullable UIViewController *)viewController;

/// Notify all plugins that a VideoView detached.
+ (void)notifyVideoViewDetached;

@end

NS_ASSUME_NONNULL_END
