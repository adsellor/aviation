import NitroModules
import UIKit
import GoogleCast

/**
 * HybridCastButton — Nitro HybridView for the Google Cast device picker button.
 *
 * Wraps GCKUICastButton which automatically shows/hides based on device
 * availability and opens the native Cast device picker when tapped.
 */
class HybridCastButton: HybridCastButtonSpec, RecyclableView {
    let view: UIView
    private let castButton: GCKUICastButton

    var tintColor: String = "" {
        didSet {
            let color = UIColor(hexString: tintColor) ?? .white
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.castButton.tintColor = color
            }
        }
    }

    var alwaysVisible: Bool = true {
        didSet {
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                // GCKUICastButton hides itself when no Cast devices are discovered.
                // Setting triggersDefaultCastDialog = false and managing visibility
                // manually is one approach, but the simplest override is to set
                // the button's hidden state based on alwaysVisible — we observe
                // GCKCastContext.sharedInstance().discoveryManager to know device
                // availability, and only auto-hide when alwaysVisible is false.
                self.updateVisibility()
            }
        }
    }

    private func updateVisibility() {
        if alwaysVisible {
            // Override GCKUICastButton's auto-hide behavior: always show the button.
            // GCKUICastButton sets its own alpha/hidden in response to cast state
            // changes. We force it visible by overriding at the UIView level.
            castButton.isHidden = false
        }
        // When alwaysVisible = false, let GCKUICastButton manage its own visibility.
    }

    override init() {
        let button = GCKUICastButton(frame: .zero)
        castButton = button
        view = button
        super.init()

        // Observe cast state changes so we can re-enforce visibility when
        // GCKUICastButton tries to hide itself.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(castStateDidChange),
            name: NSNotification.Name.gckCastStateDidChange,
            object: nil
        )
    }

    @objc private func castStateDidChange() {
        if alwaysVisible {
            DispatchQueue.main.async { [weak self] in
                self?.castButton.isHidden = false
            }
        }
    }

    // MARK: - RecyclableView

    /// Reset button state so Fabric can hand this instance to a new logical
    /// button without stale tint / visibility bleeding across cells.
    func prepareForRecycle() {
        tintColor = ""
        alwaysVisible = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.castButton.tintColor = .white
            self.castButton.isHidden = false
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }
}

// MARK: - UIColor hex parsing

private extension UIColor {
    /// Initializes a UIColor from a hex string (e.g. "#FF5500" or "FF5500").
    /// Returns nil if parsing fails.
    convenience init?(hexString: String) {
        var hex = hexString.trimmingCharacters(in: .whitespacesAndNewlines)
        if hex.hasPrefix("#") {
            hex = String(hex.dropFirst())
        }
        guard hex.count == 6 || hex.count == 8 else { return nil }

        var rgbaValue: UInt64 = 0
        guard Scanner(string: hex).scanHexInt64(&rgbaValue) else { return nil }

        let r, g, b, a: CGFloat
        if hex.count == 8 {
            r = CGFloat((rgbaValue & 0xFF000000) >> 24) / 255.0
            g = CGFloat((rgbaValue & 0x00FF0000) >> 16) / 255.0
            b = CGFloat((rgbaValue & 0x0000FF00) >> 8) / 255.0
            a = CGFloat(rgbaValue & 0x000000FF) / 255.0
        } else {
            r = CGFloat((rgbaValue & 0xFF0000) >> 16) / 255.0
            g = CGFloat((rgbaValue & 0x00FF00) >> 8) / 255.0
            b = CGFloat(rgbaValue & 0x0000FF) / 255.0
            a = 1.0
        }
        self.init(red: r, green: g, blue: b, alpha: a)
    }
}
