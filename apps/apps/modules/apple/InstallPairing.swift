import Foundation
#if os(iOS)
import UIKit
#endif
#if os(iOS) && !targetEnvironment(simulator)
import Security
import UserNotifications

@_silgen_name("pp_start")
private func pairingEngineStart(_ directory: UnsafePointer<CChar>) -> Int32
@_silgen_name("pp_snapshot")
private func pairingEngineSnapshot() -> UnsafeMutablePointer<CChar>?
@_silgen_name("pp_free")
private func pairingEngineFree(_ value: UnsafeMutablePointer<CChar>)
@_silgen_name("pp_stop")
private func pairingEngineStop()

private final class PairingAdvertisementDelegate: NSObject, NetServiceDelegate {
    let didPublish: (NetService, Bool) -> Void

    init(didPublish: @escaping (NetService, Bool) -> Void) {
        self.didPublish = didPublish
    }

    func netServiceDidPublish(_ sender: NetService) {
        didPublish(sender, true)
    }

    func netService(_ sender: NetService, didNotPublish errorDict: [String: NSNumber]) {
        didPublish(sender, false)
    }
}
#endif

final class InstallPairing: ExactModule {
    #if os(iOS)
    private var lifecycleObservers: [NSObjectProtocol] = []

    deinit {
        for observer in lifecycleObservers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func observeLifecycle() {
        guard lifecycleObservers.isEmpty else { return }
        let center = NotificationCenter.default
        lifecycleObservers.append(center.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            #if !targetEnvironment(simulator)
            self?.endBackgroundTask()
            self?.pollEngine()
            if let self, self.stage == "paired" { self.signing.checkVPN() }
            #endif
            self?.context.changed("install-pairing")
        })
        #if !targetEnvironment(simulator)
        lifecycleObservers.append(center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.beginBackgroundTask() })
        #endif
    }
    #endif

    override func call(_ request: [String: Any]) throws -> [String: Any] {
        #if os(iOS)
        let check = { [self] in
            observeLifecycle()
            #if targetEnvironment(simulator)
            return Self.unavailableSnapshot(stage: "simulator")
            #else
            return perform(request)
            #endif
        }
        return Thread.isMainThread ? check() : DispatchQueue.main.sync(execute: check)
        #else
        return Self.unavailableSnapshot(stage: "unsupported")
        #endif
    }

    private static func unavailableSnapshot(stage: String) -> [String: Any] {
        [
            "stage": stage,
            "pin": "",
            "signing": "idle",
            "signingAvailable": false,
            "vpnStatus": "not-checked",
            "activeRoute": "",
            "downloadPercent": 0,
            "installPercent": 0,
            "installed": false,
            "installedBuild": 0,
            "updateAvailable": false,
            "activeSlug": "",
            "error": "",
        ]
    }

    #if os(iOS) && !targetEnvironment(simulator)
    private lazy var signing = InstallSigning(
        pairingRecord: { [weak self] in self?.pairedRecord() },
        changes: { [weak self] in self?.context.changed("install-pairing") }
    )
    private var stage = "ready"
    private var pin = ""
    private var pairingTimer: Timer?
    private var advertisement: NetService?
    private var advertisementDelegate: PairingAdvertisementDelegate?
    private var sessionDirectory: URL?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    private var recordQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "dev.disposabl.mobile.pairing",
            kSecAttrAccount as String: "this-iphone",
        ]
    }

    private func perform(_ request: [String: Any]) -> [String: Any] {
        let operation = request["op"] as? String
        let slug = request["slug"] as? String ?? ""
        let latestBuild = (request["buildNumber"] as? NSNumber)?.intValue ?? 0
        if let metadataUrl = request["metadataUrl"] as? String, !metadataUrl.isEmpty {
            signing.setEndpoint(metadataUrl)
        }
        if operation == "pair", pairingTimer == nil, stage != "paired" {
            start()
        } else if operation == "re-pair", pairingTimer == nil {
            SecItemDelete(recordQuery as CFDictionary)
            stage = "ready"
            start()
        } else if operation == "settings" {
            openSystemSettings()
        } else if operation == "open-vpn" {
            openLocalDevVPN()
        } else if operation == "status", stage == "ready",
                  SecItemCopyMatching(recordQuery as CFDictionary, nil) == errSecSuccess {
            stage = signingDeviceID() == nil ? "refresh-pairing" : "paired"
        }

        if stage == "paired" {
            switch operation {
            case "status", "set-endpoint":
                if let id = signingDeviceID(), signing.available {
                    signing.restore(deviceID: id)
                }
                if signing.vpnStatus == "not-checked" {
                    signing.autoStartSavedVPNIfPresent()
                }
            case "enable-vpn":
                signing.enableBuiltInVPN()
            case "authorize":
                if let id = signingDeviceID() {
                    signing.authorize(deviceID: id)
                }
            case "vpn-check":
                signing.checkVPN()
            case "install-remote":
                let urlString = request["url"] as? String ?? ""
                let appName = request["appName"] as? String ?? ""
                if let id = signingDeviceID() {
                    signing.installRemote(
                        slug: slug,
                        appName: appName,
                        urlString: urlString,
                        buildNumber: latestBuild,
                        deviceID: id
                    )
                }
            case "cancel":
                signing.cancelActive()
            default:
                break
            }
        }

        let installedBuild = signing.installedBuild(for: slug)
        let installed = installedBuild > 0
        let updateAvailable = installed && latestBuild > 0 && latestBuild > installedBuild

        return [
            "stage": stage,
            "pin": pin,
            "signing": signing.phase,
            "signingAvailable": signing.available,
            "vpnStatus": signing.vpnStatus,
            "activeRoute": signing.activeRoute,
            "downloadPercent": signing.downloadPercent,
            "installPercent": signing.installPercent,
            "installed": installed,
            "installedBuild": installedBuild,
            "updateAvailable": updateAvailable,
            "activeSlug": signing.activeSlug,
            "error": signing.lastError,
        ]
    }

    private func start() {
        guard #available(iOS 27, *) else { update("old-ios"); return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { _, _ in }
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("pairing-" + UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(
                at: directory,
                withIntermediateDirectories: false,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
        } catch {
            update("error")
            return
        }
        sessionDirectory = directory
        guard directory.path.withCString({ pairingEngineStart($0) }) == 1 else {
            finish("error")
            return
        }
        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.pollEngine() }
        pairingTimer = timer
        RunLoop.main.add(timer, forMode: .common)
        update("publishing")
        pollEngine()
    }

    private func openSystemSettings() {
        guard let settings = URL(string: "App-prefs:") else { return }
        UIApplication.shared.open(settings) { opened in
            if !opened, let fallback = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(fallback)
            }
        }
    }

    private func openLocalDevVPN() {
        let localDev = URL(string: "localdevvpn://")!
        let stos = URL(string: "stosvpn://")!
        let appStore = URL(string: "https://apps.apple.com/us/app/localdevvpn/id6755608044")!
        if UIApplication.shared.canOpenURL(localDev) {
            UIApplication.shared.open(localDev)
        } else if UIApplication.shared.canOpenURL(stos) {
            UIApplication.shared.open(stos)
        } else {
            UIApplication.shared.open(appStore)
        }
    }

    private func beginBackgroundTask() {
        guard pairingTimer != nil, backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Approve Disposabl pairing") { [weak self] in
            self?.finish("timeout")
        }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    private func pollEngine() {
        guard pairingTimer != nil, let pointer = pairingEngineSnapshot() else { return }
        defer { pairingEngineFree(pointer) }
        guard let value = try? JSONSerialization.jsonObject(with: Data(String(cString: pointer).utf8)),
              let snapshot = value as? [String: Any] else { return }
        switch snapshot["phase"] as? String {
        case "listening" where advertisement == nil:
            guard let port = snapshot["port"] as? Int, let identifier = snapshot["identifier"] as? String,
                  let type = snapshot["service_type"] as? String,
                  let fields = snapshot["txt"] as? [String: String] else { finish("error"); return }
            let service = NetService(domain: "local.", type: type, name: identifier, port: Int32(port))
            service.setTXTRecord(NetService.data(fromTXTRecord: fields.mapValues { Data($0.utf8) }))
            let delegate = PairingAdvertisementDelegate { [weak self] sender, published in
                guard let self, self.advertisement === sender else { return }
                if published {
                    if self.stage == "publishing" { self.update("listening") }
                } else {
                    self.finish("local-network")
                }
            }
            advertisementDelegate = delegate
            advertisement = service
            service.delegate = delegate
            service.publish()
        case "pin":
            let code = snapshot["pin"] as? String ?? ""
            if !code.isEmpty, code != pin {
                let content = UNMutableNotificationContent()
                content.title = NSLocalizedString("Disposabl Pairing Code", comment: "Pairing notification title")
                content.body = code
                UNUserNotificationCenter.current().add(
                    UNNotificationRequest(identifier: "disposabl-pairing-pin", content: content, trigger: nil)
                )
            }
            update("pin", code: code)
        case "paired":
            let saved = saveRecord()
            let incomplete = signingDeviceID() == nil
            finish(saved ? (incomplete ? "refresh-pairing" : "paired") : "error")
            if stage == "paired" {
                signing.autoStartSavedVPNIfPresent()
                if let id = signingDeviceID(), signing.available {
                    signing.restore(deviceID: id)
                }
            }
        case "error", "stopped":
            finish("error")
        default:
            break
        }
    }

    private func saveRecord() -> Bool {
        guard let directory = sessionDirectory,
              let bytes = try? Data(contentsOf: directory.appendingPathComponent("pairingFile.plist")),
              !bytes.isEmpty else { return false }
        let fields: [String: Any] = [kSecValueData as String: recordWithDeviceIdentifier(bytes, directory: directory)]
        let updated = SecItemUpdate(recordQuery as CFDictionary, fields as CFDictionary)
        if updated == errSecSuccess { return true }
        guard updated == errSecItemNotFound else { return false }
        var item = recordQuery
        item[kSecValueData as String] = fields[kSecValueData as String]
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    private func pairedRecord() -> Data? {
        var query = recordQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private func signingDeviceID() -> String? {
        pairedDeviceID() ?? signing.profileDeviceID
    }

    private func pairedDeviceID() -> String? {
        guard let data = pairedRecord(),
              let pairing = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else { return nil }
        return pairing["peer_udid"] as? String
    }

    private func recordWithDeviceIdentifier(_ bytes: Data, directory: URL) -> Data {
        guard let identity = try? Data(contentsOf: directory.appendingPathComponent("host-identity.json")),
              let metadata = try? JSONSerialization.jsonObject(with: identity) as? [String: Any],
              let udid = metadata["peer_udid"] as? String,
              udid.range(of: #"^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{16}|[0-9a-fA-F]{40})$"#,
                         options: .regularExpression) != nil,
              var pairing = try? PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any]
        else { return bytes }
        pairing["peer_udid"] = udid
        return (try? PropertyListSerialization.data(fromPropertyList: pairing, format: .binary, options: 0)) ?? bytes
    }

    private func update(_ next: String, code: String = "") {
        guard stage != next || pin != code else { return }
        stage = next
        pin = code
        context.changed("install-pairing")
    }

    private func finish(_ next: String) {
        pairingEngineStop()
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["disposabl-pairing-pin"])
        advertisement?.stop()
        advertisement = nil
        advertisementDelegate = nil
        pairingTimer?.invalidate()
        pairingTimer = nil
        if let sessionDirectory { try? FileManager.default.removeItem(at: sessionDirectory) }
        sessionDirectory = nil
        endBackgroundTask()
        update(next)
    }
    #endif
}

let exactModule: ExactModule.Type = InstallPairing.self
