import NitroModules
import UIKit
import GoogleCast

/**
 * HybridCastButton — Nitro HybridView for the Google Cast device picker button.
 *
 * Wraps GCKUICastButton which automatically shows/hides based on device
 * availability and opens the native Cast device picker when tapped.
 */
class HybridCastButton: HybridCastButtonSpec {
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

    override init() {
        let button = GCKUICastButton(frame: .zero)
        castButton = button
        view = button
        super.init()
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
