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
        with attachment: AviationVideoViewAttachment,
        container: UIView,
        viewController: UIViewController?
    ) {
        guard let controller else {
            NSLog("[Aviation.IMA] Plugin: no controller, skipping attach")
            return
        }
        if let boundEngineId = controller.boundEngineId,
           boundEngineId != attachment.engineId
        {
            return
        }
        guard let player = attachment.player else {
            NSLog("[Aviation.IMA] Plugin: attachment has no player")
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
            attachment,
            adContainer: adView,
            viewController: viewController
        )

        // FIXME: The 'ready' state transition may have fired before we attached;
        // trigger immediately rather than wait for the next load.
        let tag = attachment.adTagUrl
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

        controller?.detachFromEngine()
        adContainerView?.removeFromSuperview()
        adContainerView = nil
    }
}
