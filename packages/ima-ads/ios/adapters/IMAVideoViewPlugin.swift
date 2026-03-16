import AVFoundation
import UIKit

/**
 * IMAVideoViewPlugin — Hooks into the core VideoView lifecycle to
 * configure IMA ad rendering.
 *
 * When the core VideoView attaches a player, this plugin:
 * 1. Creates an ad overlay container (UIView) and adds it to the VideoView's container
 * 2. Configures the IMA adapter with the AVPlayer, ad container, and view controller
 * 3. Requests initial ads if an ad tag URL is configured
 *
 * When the VideoView detaches, the overlay is removed and IMA is cleaned up.
 *
 * Registered via AviationEngineRegistry.registerVideoViewPlugin() when
 * enableIMAds() is called.
 */
class IMAVideoViewPlugin: NSObject, AviationVideoViewPlugin {
    private weak var controller: HybridIMAdsController?
    private var adContainerView: UIView?

    init(controller: HybridIMAdsController) {
        self.controller = controller
        super.init()
    }

    func onVideoViewAttached(
        with player: AVPlayer,
        container: UIView,
        viewController: UIViewController?
    ) {
        guard let controller else {
            NSLog("[Aviation.IMA] Plugin: no controller, skipping attach")
            return
        }

        // Create ad overlay and add to container
        let adView = UIView()
        adView.backgroundColor = .clear
        adView.isUserInteractionEnabled = true
        adView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(adView)

        NSLayoutConstraint.activate([
            adView.topAnchor.constraint(equalTo: container.topAnchor),
            adView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            adView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            adView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        ])

        adContainerView = adView

        #if DEBUG
            NSLog("[Aviation.IMA] Plugin: attaching to VideoView")
        #endif

        // Configure IMA adapter — sets up event subscription for ad requests (IMA-02)
        // Ad requests are now event-driven via EVT_CURRENT_ITEM_CHANGED domain events
        // instead of manual requestInitialAds() calls.
        controller.attachToEngine(
            player as AnyObject,
            contentPlayer: player,
            contentPauseRequested: { AviationEngineRegistry.contentPauseRequested() },
            contentResumeRequested: { AviationEngineRegistry.contentResumeRequested() },
            adContainer: adView,
            viewController: viewController
        )
    }

    func onVideoViewDetached() {
        #if DEBUG
            NSLog("[Aviation.IMA] Plugin: detaching from VideoView")
        #endif

        // Remove our overlay from the container
        adContainerView?.removeFromSuperview()
        adContainerView = nil
    }
}
