import AVFoundation
import UIKit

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

        controller.attachToEngine(
            player as AnyObject,
            contentPlayer: player,
            contentPauseRequested: { AviationEngineRegistry.contentPauseRequested() },
            contentResumeRequested: { AviationEngineRegistry.contentResumeRequested() },
            adContainer: adView,
            viewController: viewController
        )

        // The 'ready' state transition may have fired before we attached;
        // trigger immediately rather than wait for the next load.
        let tag = AviationEngineRegistry.adTagUrl
        if !tag.isEmpty, player.currentItem != nil {
            #if DEBUG
                NSLog("[Aviation.IMA] Plugin: engine already ready, requesting pre-roll immediately")
            #endif
            controller.triggerAdRequest(tag: tag)
        }
    }

    func onVideoViewDetached() {
        #if DEBUG
            NSLog("[Aviation.IMA] Plugin: detaching from VideoView")
        #endif

        adContainerView?.removeFromSuperview()
        adContainerView = nil
    }
}
