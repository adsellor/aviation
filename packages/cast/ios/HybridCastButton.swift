import NitroModules
import UIKit

// TODO: Import GoogleCast when SDK is installed via CocoaPods
// import GoogleCast

/**
 * HybridCastButton — Nitro HybridView for the Google Cast device picker button.
 *
 * On iOS, this will wrap GCKUICastButton from the Google Cast SDK.
 * Currently a stub using a plain UIButton placeholder until the SDK is installed.
 *
 * NOTE: Replace the placeholder UIButton with GCKUICastButton when the
 * google-cast-sdk pod is available.
 */
class HybridCastButton: HybridCastButtonSpec {
    let view: UIView
    // TODO: Replace with GCKUICastButton
    private let placeholderButton: UIButton

    var tintColor: String = "" {
        didSet {
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                // TODO: Apply tint to GCKUICastButton
                // if let color = UIColor(cssString: tintColor) {
                //     castButton.tintColor = color
                // }
            }
        }
    }

    override init() {
        let button = UIButton(type: .system)
        // Placeholder cast icon using SF Symbol
        if #available(iOS 13.0, *) {
            button.setImage(
                UIImage(systemName: "tv")?.withRenderingMode(.alwaysTemplate),
                for: .normal
            )
        }
        placeholderButton = button
        view = button
        super.init()
    }
}
