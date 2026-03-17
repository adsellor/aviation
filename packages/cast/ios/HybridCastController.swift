import NitroModules
import UIKit

// TODO: Import GoogleCast when SDK is installed via CocoaPods
// import GoogleCast

/**
 * HybridCastController — Nitro HybridObject implementing the CastController spec
 * for Google Cast on iOS.
 *
 * This bridge connects the TypeScript CastController interface to the native
 * Google Cast SDK (GCKCastContext, GCKSessionManager, GCKRemoteMediaClient).
 *
 * NOTE: This is a stub implementation. All methods are no-ops or return defaults.
 * Once the google-cast-sdk pod is installed:
 * - Import GoogleCast
 * - Implement GCKSessionManagerListener for session callbacks
 * - Wire startDiscovery() to GCKCastContext.sharedInstance().discoveryManager
 * - Wire loadMedia() to GCKRemoteMediaClient
 * - Wire play/pause/seek/stop to GCKRemoteMediaClient
 * - Wire disconnect to GCKSessionManager.endSessionAndStopCasting()
 */
class HybridCastController: HybridCastControllerSpec {

    // MARK: - HybridObject

    var memorySize: Int { MemoryLayout<HybridCastController>.size + 256 }

    // MARK: - State

    var isConnected: Bool {
        // TODO: Return GCKCastContext.sharedInstance().sessionManager.hasConnectedCastSession()
        return false
    }

    var deviceName: String {
        // TODO: Return GCKCastContext.sharedInstance().sessionManager.currentCastSession?.device.friendlyName ?? ""
        return ""
    }

    // MARK: - Callbacks

    private var _onSessionStarted: (() -> Void)?
    private var _onSessionEnded: (() -> Void)?
    private var _onDisconnected: (() -> Void)?

    // MARK: - Discovery

    func startDiscovery() throws {
        // TODO: GCKCastContext.sharedInstance().discoveryManager.startDiscovery()
        #if DEBUG
            NSLog("[Aviation.Cast] startDiscovery (stub)")
        #endif
    }

    func stopDiscovery() throws {
        // TODO: GCKCastContext.sharedInstance().discoveryManager.stopDiscovery()
        #if DEBUG
            NSLog("[Aviation.Cast] stopDiscovery (stub)")
        #endif
    }

    // MARK: - Media Control

    func loadMedia(uri: String, title: String?, imageUrl: String?, contentType: String?) throws -> Promise<Void> {
        // TODO: Build GCKMediaInformation and load via GCKRemoteMediaClient
        // let metadata = GCKMediaMetadata(metadataType: .movie)
        // if let title { metadata.setString(title, forKey: kGCKMetadataKeyTitle) }
        // if let imageUrl, let url = URL(string: imageUrl) {
        //     metadata.addImage(GCKImage(url: url, width: 480, height: 270))
        // }
        // let builder = GCKMediaInformationBuilder(contentURL: URL(string: uri)!)
        // builder.contentType = contentType ?? "video/mp4"
        // builder.metadata = metadata
        // let mediaInfo = builder.build()
        // let request = remoteMediaClient.loadMedia(mediaInfo)
        return Promise.resolved(())
    }

    func pause() throws {
        // TODO: GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.pause()
        #if DEBUG
            NSLog("[Aviation.Cast] pause (stub)")
        #endif
    }

    func play() throws {
        // TODO: GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient?.play()
        #if DEBUG
            NSLog("[Aviation.Cast] play (stub)")
        #endif
    }

    func seekTo(positionMs: Double) throws {
        // TODO: let options = GCKMediaSeekOptions()
        //       options.interval = positionMs / 1000.0
        //       remoteMediaClient?.seek(with: options)
        #if DEBUG
            NSLog("[Aviation.Cast] seekTo \(positionMs)ms (stub)")
        #endif
    }

    func stop() throws {
        // TODO: remoteMediaClient?.stop()
        #if DEBUG
            NSLog("[Aviation.Cast] stop (stub)")
        #endif
    }

    func disconnect() throws {
        // TODO: GCKCastContext.sharedInstance().sessionManager.endSessionAndStopCasting(true)
        #if DEBUG
            NSLog("[Aviation.Cast] disconnect (stub)")
        #endif
    }

    func release() throws {
        // TODO: Stop discovery, disconnect, remove GCKSessionManagerListener
        _onSessionStarted = nil
        _onSessionEnded = nil
        _onDisconnected = nil
        #if DEBUG
            NSLog("[Aviation.Cast] release (stub)")
        #endif
    }

    // MARK: - Session Callbacks

    func onSessionStarted(callback: @escaping () -> Void) throws {
        _onSessionStarted = callback
    }

    func onSessionEnded(callback: @escaping () -> Void) throws {
        _onSessionEnded = callback
    }

    func onDisconnected(callback: @escaping () -> Void) throws {
        _onDisconnected = callback
    }
}

// TODO: Implement GCKSessionManagerListener to fire session callbacks
// extension HybridCastController: GCKSessionManagerListener {
//     func sessionManager(_ sessionManager: GCKSessionManager,
//                         didStart session: GCKCastSession) {
//         _onSessionStarted?()
//     }
//
//     func sessionManager(_ sessionManager: GCKSessionManager,
//                         didEnd session: GCKCastSession, withError error: Error?) {
//         _onSessionEnded?()
//     }
//
//     func sessionManager(_ sessionManager: GCKSessionManager,
//                         didFailToStart session: GCKCastSession, withError error: Error) {
//         _onDisconnected?()
//     }
// }
