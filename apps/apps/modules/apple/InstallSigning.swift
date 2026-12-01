#if os(iOS)
import UIKit
import WebKit

#if !targetEnvironment(simulator)
import Network
import NetworkExtension
import Security

@_silgen_name("il_sign_start")
private func signingStart(_ value: UnsafePointer<CChar>) -> Int32
@_silgen_name("il_sign_reply")
private func signingReply(_ value: UnsafePointer<CChar>) -> Int32
@_silgen_name("il_sign_status")
private func signingStatus() -> UnsafeMutablePointer<CChar>?
@_silgen_name("il_sign_free")
private func signingFree(_ value: UnsafeMutablePointer<CChar>)
@_silgen_name("il_profile_device_id")
private func readProfileDeviceID(_ path: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("il_inspect_ipa")
private func inspectIPA(_ path: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("il_max_ipa_bytes")
private func maxIPABytes() -> UInt64
@_silgen_name("il_has_saved_session")
private func hasSavedSession() -> Int32
@_silgen_name("il_clear_saved_session")
private func clearSavedSession()
@_silgen_name("il_sign_cancel")
private func signingCancel()

final class InstallSigning: NSObject, URLSessionDownloadDelegate {
    private struct AppMetadata: Codable {
        let bundleId: String
        let name: String
        let build: String
    }

    private struct RemoteInstall {
        let slug: String
        let appName: String
        let url: URL
        let buildNumber: Int
        let deviceID: String
        var stagedIPAPath: URL?
    }

    // Built-in DisposablVPN Packet Tunnel extension (10.7.0.1 loopback, zero external apps).
    private static let vpnExtensionBundleID = "dev.disposabl.mobile.vpn"
    private static let vpnDisplayName = "Disposabl Local VPN"
    private static let candidateRoutes = ["10.7.0.1:49152", "192.168.252.33:49152"]
    private static let installedBuildsKey = "disposabl.ios.installed-builds"

    private let pairingRecord: () -> Data?
    private let changes: () -> Void
    private var timer: Timer?
    private var vpnObserver: NSObjectProtocol?
    private var vpnProbes: [String: NWConnection] = [:]
    private var vpnProbeToken = 0
    private var vpnEnabling = false
    private var afterVPNCheck: ((Bool) -> Void)?
    private weak var sheet: InstallSignInSheet?
    private var work: URL?
    private var output: URL?
    private var stagedApp: AppMetadata?
    private var downloadSession: URLSession?
    private var downloadTask: URLSessionDownloadTask?
    private var activeInstall: RemoteInstall?
    private var workerAwaitingSign = false
    private var awaitingSignTransition = false

    private(set) var endpoint: String?
    private(set) var activeRoute = ""
    private(set) var vpnStatus = "not-checked"
    private(set) var phase = "idle"
    private(set) var appleSignedIn = false
    private(set) var downloadPercent = 0
    private(set) var installPercent = 0
    private(set) var activeSlug = ""
    private(set) var lastError = ""

    var available: Bool { endpoint != nil }
    var installAvailable: Bool { vpnStatus == "reachable" && !activeRoute.isEmpty }

    init(pairingRecord: @escaping () -> Data?, changes: @escaping () -> Void) {
        self.pairingRecord = pairingRecord
        self.changes = changes
        super.init()
        self.appleSignedIn = hasSavedSession() == 1
        vpnObserver = NotificationCenter.default.addObserver(
            forName: .NEVPNStatusDidChange,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let self, let session = notification.object as? NETunnelProviderSession else { return }
            switch session.status {
            case .connected:
                self.vpnEnabling = false
                self.checkVPN()
            case .connecting, .reasserting:
                self.setVPNStatus("checking")
            case .disconnected, .invalid:
                self.vpnEnabling = false
                if self.vpnStatus == "reachable" {
                    self.activeRoute = ""
                    self.setVPNStatus("unreachable")
                }
            default:
                break
            }
        }
    }

    deinit {
        if let vpnObserver { NotificationCenter.default.removeObserver(vpnObserver) }
        timer?.invalidate()
        cancelVPNProbes()
        downloadTask?.cancel()
        downloadSession?.invalidateAndCancel()
        signingCancel()
        if let work { try? FileManager.default.removeItem(at: work) }
    }

    func setEndpoint(_ raw: String) {
        guard let url = URL(string: raw),
              url.scheme == "https",
              let host = url.host,
              host.range(of: #"^[a-z0-9-]+\.on\.boat\.dev$"#, options: .regularExpression) != nil
        else { return }
        let normalized = "https://\(host)"
        if endpoint != normalized {
            endpoint = normalized
            changes()
        }
    }

    func installedBuild(for slug: String) -> Int {
        guard !slug.isEmpty else { return 0 }
        let map = UserDefaults.standard.dictionary(forKey: Self.installedBuildsKey) as? [String: Int] ?? [:]
        return map[slug] ?? 0
    }

    private func recordInstalledBuild(slug: String, buildNumber: Int) {
        guard !slug.isEmpty else { return }
        var map = UserDefaults.standard.dictionary(forKey: Self.installedBuildsKey) as? [String: Int] ?? [:]
        let effective = max(buildNumber, (map[slug] ?? 0) + 1)
        map[slug] = buildNumber > 0 ? buildNumber : effective
        UserDefaults.standard.set(map, forKey: Self.installedBuildsKey)
    }

    lazy var profileDeviceID: String? = {
        guard let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let identifier = profile.path.withCString(readProfileDeviceID) else { return nil }
        defer { signingFree(identifier) }
        return String(validatingUTF8: identifier)
    }()

    // MARK: - Built-In Local Loopback VPN (NEPacketTunnelProvider)

    /// Silently starts our saved built-in VPN if the user already granted permission once.
    func autoStartSavedVPNIfPresent() {
        guard !vpnEnabling, vpnStatus != "reachable" else { return }
        NETunnelProviderManager.loadAllFromPreferences { [weak self] managers, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                guard let manager = managers?.first(where: {
                    ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == Self.vpnExtensionBundleID
                }) else {
                    self.checkVPN()
                    return
                }
                if manager.connection.status == .connected {
                    self.checkVPN()
                    return
                }
                if manager.isEnabled, manager.connection.status == .disconnected {
                    self.setVPNStatus("checking")
                    do {
                        try manager.connection.startVPNTunnel()
                    } catch {
                        self.checkVPN()
                    }
                } else {
                    self.checkVPN()
                }
            }
        }
    }

    /// One-tap built-in VPN setup & activation right inside Disposabl (zero external apps).
    func enableBuiltInVPN() {
        guard !vpnEnabling else { return }
        vpnEnabling = true
        lastError = ""
        setVPNStatus("checking")
        NETunnelProviderManager.loadAllFromPreferences { [weak self] managers, loadError in
            DispatchQueue.main.async {
                guard let self else { return }
                if let loadError {
                    self.vpnEnabling = false
                    self.setVPNStatus("unreachable")
                    self.lastError = "Couldn’t read VPN settings: \(loadError.localizedDescription)"
                    self.changes()
                    return
                }
                let manager = managers?.first(where: {
                    ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == Self.vpnExtensionBundleID
                }) ?? NETunnelProviderManager()

                let proto = (manager.protocolConfiguration as? NETunnelProviderProtocol) ?? NETunnelProviderProtocol()
                proto.providerBundleIdentifier = Self.vpnExtensionBundleID
                proto.serverAddress = "10.7.0.1"
                manager.protocolConfiguration = proto
                manager.localizedDescription = Self.vpnDisplayName
                manager.isEnabled = true

                manager.saveToPreferences { [weak self] saveError in
                    DispatchQueue.main.async {
                        guard let self else { return }
                        if let saveError {
                            self.vpnEnabling = false
                            self.setVPNStatus("unreachable")
                            let nsErr = saveError as NSError
                            if nsErr.code == 5 || nsErr.localizedDescription.lowercased().contains("permission") {
                                self.lastError = "Tap Allow when iOS asks to add Disposabl Local VPN."
                            } else {
                                self.lastError = "Couldn’t enable built-in VPN: \(saveError.localizedDescription)"
                            }
                            self.changes()
                            return
                        }
                        manager.loadFromPreferences { [weak self] reloadError in
                            DispatchQueue.main.async {
                                guard let self else { return }
                                if let reloadError {
                                    self.vpnEnabling = false
                                    self.setVPNStatus("unreachable")
                                    self.lastError = "Couldn’t reload VPN configuration: \(reloadError.localizedDescription)"
                                    self.changes()
                                    return
                                }
                                do {
                                    try manager.connection.startVPNTunnel()
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                                        self?.vpnEnabling = false
                                        self?.checkVPN()
                                    }
                                } catch {
                                    self.vpnEnabling = false
                                    self.setVPNStatus("unreachable")
                                    self.lastError = "Couldn’t start built-in VPN: \(error.localizedDescription)"
                                    self.changes()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Local Loopback VPN Detection

    func checkVPN(onResult: ((Bool) -> Void)? = nil) {
        guard phase != "install-connecting", phase != "installing" else { return }
        if let onResult { afterVPNCheck = onResult }
        guard vpnProbes.isEmpty else { return }

        vpnProbeToken += 1
        let token = vpnProbeToken
        setVPNStatus("checking")

        var sawLocalNetworkDenied = false
        var remaining = Self.candidateRoutes.count

        for route in Self.candidateRoutes {
            let parts = route.split(separator: ":")
            guard parts.count == 2,
                  let ip = IPv4Address(String(parts[0])),
                  let port = NWEndpoint.Port(String(parts[1])) else {
                remaining -= 1
                continue
            }
            let connection = NWConnection(host: .ipv4(ip), port: port, using: .tcp)
            vpnProbes[route] = connection
            connection.stateUpdateHandler = { [weak self] state in
                guard let self, self.vpnProbeToken == token, self.vpnProbes[route] === connection else { return }
                switch state {
                case .ready:
                    self.activeRoute = route
                    self.finishVPNProbes(token: token, status: "reachable")
                case .waiting where connection.currentPath?.unsatisfiedReason == .localNetworkDenied:
                    sawLocalNetworkDenied = true
                    self.vpnProbes.removeValue(forKey: route)?.cancel()
                    remaining -= 1
                    if remaining <= 0 {
                        self.finishVPNProbes(token: token, status: "local-network")
                    }
                case .failed:
                    self.vpnProbes.removeValue(forKey: route)?.cancel()
                    remaining -= 1
                    if remaining <= 0 {
                        self.finishVPNProbes(token: token, status: sawLocalNetworkDenied ? "local-network" : "unreachable")
                    }
                default:
                    break
                }
            }
            connection.start(queue: .main)
        }

        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { [weak self] in
            guard let self, self.vpnProbeToken == token, !self.vpnProbes.isEmpty else { return }
            self.finishVPNProbes(token: token, status: sawLocalNetworkDenied ? "local-network" : "unreachable")
        }
    }

    private func cancelVPNProbes() {
        vpnProbeToken += 1
        for (_, connection) in vpnProbes { connection.cancel() }
        vpnProbes.removeAll()
    }

    private func finishVPNProbes(token: Int, status: String) {
        guard vpnProbeToken == token else { return }
        for (_, connection) in vpnProbes { connection.cancel() }
        vpnProbes.removeAll()
        if status != "reachable" { activeRoute = "" }
        let continuation = afterVPNCheck
        afterVPNCheck = nil
        setVPNStatus(status)
        continuation?(status == "reachable")
    }

    private func setVPNStatus(_ value: String) {
        guard vpnStatus != value else { return }
        vpnStatus = value
        changes()
    }

    // MARK: - Apple Account Authorization

    func refreshSavedSession() {
        let saved = hasSavedSession() == 1
        if saved && !appleSignedIn {
            appleSignedIn = true
            changes()
        }
    }

    func authorize(deviceID: String) {
        guard let endpoint, sheet == nil, let presenter else { return }
        stopPolling()
        signingCancel()
        workerAwaitingSign = false
        awaitingSignTransition = false
        lastError = ""
        let browser = InstallSignInSheet()
        browser.onSubmit = { [weak self] fields in
            guard let self else { return }
            switch fields["action"] {
            case "retry":
                self.check(deviceID: deviceID, endpoint: endpoint)
            case "authorize":
                self.startAuthorization(
                    email: fields["email"] ?? "",
                    password: fields["password"] ?? "",
                    deviceID: deviceID,
                    endpoint: endpoint
                )
            case "code":
                guard let code = fields["code"], code.utf8.count == 6,
                      code.utf8.allSatisfy({ (48...57).contains($0) }) else {
                    self.sheet?.show("verification")
                    return
                }
                if !self.send(["action": "code", "code": code], to: signingReply) {
                    self.sheet?.show("verification")
                }
            case "devices":
                if !self.send(["action": "devices"], to: signingReply) {
                    self.sheet?.show("devices")
                }
            default:
                break
            }
        }
        browser.onCancel = { [weak self] in self?.cancelActive() }
        sheet = browser
        let navigation = UINavigationController(rootViewController: browser)
        navigation.isModalInPresentation = true
        presenter.present(navigation, animated: true)
        check(deviceID: deviceID, endpoint: endpoint)
    }

    private func check(deviceID: String, endpoint: String) {
        stopPolling()
        sheet?.show("working", note: "Connecting to signing service…")
        if !begin(["operation": "check", "deviceId": deviceID, "metadataUrl": endpoint], phase: "checking") {
            sheet?.show("retry", note: "Couldn’t reach your signing sandbox. Try again.")
        }
    }

    private func startAuthorization(email: String, password: String, deviceID: String, endpoint: String) {
        stopPolling()
        guard !email.isEmpty, !password.isEmpty else {
            sheet?.show("credentials", note: "Enter your Apple Account email and password.")
            return
        }
        if !begin([
            "operation": "authorize",
            "email": email,
            "password": password,
            "deviceId": deviceID,
            "metadataUrl": endpoint,
        ]) {
            sheet?.show("credentials", note: "Couldn’t start Apple sign-in. Try again.")
        }
    }

    // MARK: - Remote IPA Download -> Sign -> Install

    func installRemote(slug: String, appName: String, urlString: String, buildNumber: Int, deviceID: String) {
        guard let url = URL(string: urlString), url.scheme == "https" else {
            fail("No unsigned iOS build is available for this app yet.")
            return
        }
        guard installAvailable else {
            autoStartSavedVPNIfPresent()
            fail("Enable Disposabl Local VPN so this iPhone can install signed apps.")
            return
        }
        guard appleSignedIn || workerAwaitingSign else {
            fail("Sign in with your Apple Account first.")
            return
        }
        if phase == "downloading" || phase == "signing" || phase == "provisioning-device" ||
            phase == "install-connecting" || phase == "installing" {
            return
        }

        lastError = ""
        activeSlug = slug
        downloadPercent = 0
        installPercent = 0
        let target = RemoteInstall(
            slug: slug,
            appName: appName,
            url: url,
            buildNumber: buildNumber,
            deviceID: deviceID,
            stagedIPAPath: nil
        )
        activeInstall = target
        startDownload(target)
    }

    private func downloadDirectory() throws -> URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let dir = base.appendingPathComponent("disposabl-installer", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try FileManager.default.createDirectory(
                at: dir,
                withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
        }
        return dir
    }

    private func startDownload(_ target: RemoteInstall) {
        downloadTask?.cancel()
        downloadSession?.invalidateAndCancel()
        let config = URLSessionConfiguration.default
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.waitsForConnectivity = true
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 300
        let session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        downloadSession = session
        var request = URLRequest(url: target.url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("Disposabl-iOS/1.0", forHTTPHeaderField: "User-Agent")
        let task = session.downloadTask(with: request)
        downloadTask = task
        downloadPercent = 0
        setPhase("downloading")
        task.resume()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        guard session === downloadSession else { return }
        if totalBytesExpectedToWrite > 0 {
            let pct = min(99, max(1, Int((totalBytesWritten * 100) / totalBytesExpectedToWrite)))
            if pct != downloadPercent {
                downloadPercent = pct
                changes()
            }
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        guard session === downloadSession, var current = activeInstall else { return }
        let limit = maxIPABytes()
        do {
            if let http = downloadTask.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                throw NSError(domain: "Disposabl", code: http.statusCode,
                              userInfo: [NSLocalizedDescriptionKey: "Couldn’t download the app build (HTTP \(http.statusCode))."])
            }
            let values = try location.resourceValues(forKeys: [.fileSizeKey])
            let size = UInt64(max(0, values.fileSize ?? 0))
            guard size > 0, size <= limit else {
                throw NSError(domain: "Disposabl", code: 1,
                              userInfo: [NSLocalizedDescriptionKey: "Downloaded build size is invalid (\(size) bytes)."])
            }
            let dir = try downloadDirectory()
            let dest = dir.appendingPathComponent("downloaded-\(UUID().uuidString).ipa")
            if FileManager.default.fileExists(atPath: dest.path) {
                try FileManager.default.removeItem(at: dest)
            }
            try FileManager.default.moveItem(at: location, to: dest)
            guard let pointer = dest.path.withCString(inspectIPA) else {
                try? FileManager.default.removeItem(at: dest)
                throw NSError(domain: "Disposabl", code: 2,
                              userInfo: [NSLocalizedDescriptionKey: "Downloaded file is not a valid iPhone IPA."])
            }
            defer { signingFree(pointer) }
            let metadata = try JSONDecoder().decode(AppMetadata.self, from: Data(String(cString: pointer).utf8))
            stagedApp = metadata
            current.stagedIPAPath = dest
            activeInstall = current
            downloadPercent = 100
            self.downloadTask = nil
            downloadSession?.finishTasksAndInvalidate()
            downloadSession = nil
            proceedToSignAfterDownload(current, ipaURL: dest)
        } catch {
            self.downloadTask = nil
            downloadSession?.invalidateAndCancel()
            downloadSession = nil
            fail(error.localizedDescription)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard session === downloadSession, let error else { return }
        if (error as NSError).code == NSURLErrorCancelled { return }
        self.downloadTask = nil
        downloadSession?.invalidateAndCancel()
        downloadSession = nil
        fail("Couldn’t download the app build: \(error.localizedDescription)")
    }

    private func proceedToSignAfterDownload(_ target: RemoteInstall, ipaURL: URL) {
        if workerAwaitingSign, work != nil {
            sendSignCommand(ipaURL: ipaURL)
            return
        }
        guard let endpoint else {
            try? FileManager.default.removeItem(at: ipaURL)
            activeInstall?.stagedIPAPath = nil
            fail("Signing service is still waking up. Tap Install again in a moment.")
            return
        }
        stopPolling()
        workerAwaitingSign = false
        awaitingSignTransition = false
        if !begin(["operation": "resume", "deviceId": target.deviceID, "metadataUrl": endpoint], phase: "signing") {
            try? FileManager.default.removeItem(at: ipaURL)
            activeInstall?.stagedIPAPath = nil
            fail("Couldn’t resume your Apple Account session. Tap Install again.")
        }
    }

    private func sendSignCommand(ipaURL: URL) {
        guard let work else {
            try? FileManager.default.removeItem(at: ipaURL)
            activeInstall?.stagedIPAPath = nil
            fail("Signing workspace expired. Tap Install again.")
            return
        }
        workerAwaitingSign = false
        activeInstall?.stagedIPAPath = nil
        let input = work.appendingPathComponent("Unsigned.ipa")
        let output = work.appendingPathComponent("Signed.ipa")
        do {
            if FileManager.default.fileExists(atPath: input.path) {
                try FileManager.default.removeItem(at: input)
            }
            try FileManager.default.moveItem(at: ipaURL, to: input)
        } catch {
            try? FileManager.default.removeItem(at: ipaURL)
            fail("Couldn’t stage downloaded build: \(error.localizedDescription)")
            return
        }
        awaitingSignTransition = true
        guard send(["action": "sign", "input": input.path, "output": output.path], to: signingReply) else {
            awaitingSignTransition = false
            fail("Couldn’t start signing the app. Tap Install again.")
            return
        }
        self.output = output
        setPhase("signing")
        watch()
    }

    private func installSignedIPA() {
        guard let output, !activeRoute.isEmpty else {
            fail("Enable Disposabl Local VPN and tap Install again.")
            return
        }
        guard let pairing = pairingRecord() else {
            fail("Pair this iPhone again to install the app.")
            return
        }
        guard send([
            "operation": "install",
            "route": activeRoute,
            "ipa": output.path,
            "pairing": pairing.base64EncodedString(),
        ], to: signingStart) else {
            fail("Couldn’t connect to this iPhone’s installer.")
            return
        }
        installPercent = 0
        setPhase("install-connecting")
        watch()
    }

    // MARK: - Rust Worker Polling

    private func begin(_ request: [String: String], phase: String = "authorizing") -> Bool {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("signing-" + UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(
                at: directory,
                withIntermediateDirectories: false,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
        } catch {
            return false
        }
        var fields = request
        fields["workDirectory"] = directory.path
        guard send(fields, to: signingStart) else {
            try? FileManager.default.removeItem(at: directory)
            return false
        }
        if let work { try? FileManager.default.removeItem(at: work) }
        work = directory
        output = nil
        stagedApp = nil
        setPhase(phase)
        watch()
        return true
    }

    private func watch() {
        timer?.invalidate()
        let timer = Timer(timeInterval: 0.2, repeats: true) { [weak self] _ in self?.poll() }
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func poll() {
        guard let pointer = signingStatus() else { return }
        defer { signingFree(pointer) }
        guard let data = String(validatingUTF8: pointer)?.data(using: .utf8),
              let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let next = result["phase"] as? String else { return }

        if phase == "install-connecting" || phase == "installing" {
            switch next {
            case "install-connecting":
                break
            case "installing":
                let percent = result["percent"] as? Int ?? 0
                setPhase("installing")
                if installPercent != percent {
                    installPercent = percent
                    changes()
                }
            case "installed":
                stopPolling()
                if let current = activeInstall {
                    recordInstalledBuild(slug: current.slug, buildNumber: current.buildNumber)
                }
                activeInstall = nil
                clearWork()
                lastError = ""
                setPhase("installed")
            default:
                stopPolling()
                activeInstall = nil
                clearWork()
                if next == "install-connect" {
                    setVPNStatus("unreachable")
                    fail("Couldn’t reach this iPhone over Local VPN. Tap Enable VPN and try again.")
                } else {
                    fail(Self.formatError(phase: next, result: result))
                }
            }
            return
        }

        // While downloading in Swift, leave phase as `downloading`.
        if phase == "downloading" {
            return
        }

        // Ignore the brief stale `authorized` snapshot right after sending `Reply::Sign`.
        if awaitingSignTransition {
            if next == "authorized" {
                return
            }
            awaitingSignTransition = false
        }

        let checking = phase == "checking"
        let processingIPA = phase == "signing" || phase == "provisioning-device"
        switch next {
        case "checking":
            setPhase(next)
        case "ready":
            stopPolling()
            clearWork()
            setPhase(next)
            sheet?.show("credentials")
        case "verification":
            setPhase(next)
            let step = result["acceptsCode"] as? Bool == true ? "verification" : "devices"
            let note = result["codeRejected"] as? Bool == true ? "Try a new code." : ""
            sheet?.show(step, note: note)
        case "authorized":
            appleSignedIn = true
            sheet?.dismiss(animated: true)
            sheet = nil
            lastError = ""
            if let staged = activeInstall?.stagedIPAPath {
                sendSignCommand(ipaURL: staged)
            } else {
                workerAwaitingSign = true
                setPhase("authorized")
            }
        case "provisioning-device", "signing":
            workerAwaitingSign = false
            sheet?.dismiss(animated: true)
            sheet = nil
            setPhase(next)
        case "authorizing":
            if activeInstall?.stagedIPAPath != nil {
                // Resuming saved session silently after IPA download; keep UI on signing phase.
                setPhase("signing")
            } else {
                setPhase(next)
                sheet?.show("working")
            }
        case "developer-token":
            setPhase(next)
            sheet?.show("working", note: "Requesting developer signing access…")
        case "signed":
            stopPolling()
            workerAwaitingSign = false
            if let work { try? FileManager.default.removeItem(at: work.appendingPathComponent("Unsigned.ipa")) }
            setPhase("signed")
            checkVPN { [weak self] reachable in
                guard let self else { return }
                if reachable {
                    self.installSignedIPA()
                } else {
                    self.fail("Disposabl Local VPN disconnected. Enable VPN and tap Install again.")
                }
            }
        default:
            stopPolling()
            workerAwaitingSign = false
            awaitingSignTransition = false
            if let staged = activeInstall?.stagedIPAPath {
                try? FileManager.default.removeItem(at: staged)
            }
            if next == "reauthorize" || (next == "idle" && activeInstall?.stagedIPAPath != nil) {
                clearSavedSession()
                appleSignedIn = false
                let hadInstall = activeInstall != nil
                activeInstall = nil
                clearWork()
                setPhase("idle")
                if hadInstall {
                    lastError = "Your Apple Account session expired. Sign in again to continue."
                    changes()
                }
            } else if next == "resume-unavailable" || next == "idle" {
                let hadInstall = activeInstall != nil
                activeInstall = nil
                clearWork()
                if hadInstall {
                    fail("Couldn’t reach your signing service to resume your Apple session. Tap Install to retry.")
                } else {
                    setPhase("idle")
                }
            } else {
                let note = Self.formatError(phase: next, result: result)
                if sheet != nil && !processingIPA {
                    sheet?.show(checking ? "retry" : "credentials", note: note)
                    clearWork()
                    setPhase(next)
                } else {
                    activeInstall = nil
                    clearWork()
                    fail(note)
                }
            }
        }
    }

    func cancelActive() {
        downloadTask?.cancel()
        downloadTask = nil
        downloadSession?.invalidateAndCancel()
        downloadSession = nil
        if let staged = activeInstall?.stagedIPAPath {
            try? FileManager.default.removeItem(at: staged)
        }
        activeInstall = nil
        workerAwaitingSign = false
        awaitingSignTransition = false
        signingCancel()
        stopPolling()
        sheet = nil
        lastError = ""
        setPhase(appleSignedIn ? "authorized" : "idle")
    }

    private func fail(_ message: String) {
        lastError = message
        setPhase("error")
        changes()
    }

    private static func formatError(phase: String, result: [String: Any]) -> String {
        let base = message(for: phase)
        if let code = result["errorCode"] as? Int, let kind = result["errorKind"] as? String {
            return "\(base) (\(kind) \(code))"
        }
        if let detail = result["errorDetail"] as? String, !detail.isEmpty {
            return "\(base) (\(detail))"
        }
        return base
    }

    private static func message(for phase: String) -> String {
        switch phase {
        case "metadata": return "Signing service unavailable. Try again in a moment."
        case "apple-service": return "Couldn’t reach Apple’s signing service."
        case "machine-provisioning": return "Apple couldn’t prepare this signing connection."
        case "metadata-timeout": return "The signing service check timed out."
        case "apple-account": return "Apple Account sign-in failed."
        case "apple-developer-token": return "Apple sign-in succeeded, but requesting the signing token failed."
        case "team-service": return "Apple issued a signing token, but team lookup failed."
        case "team": return "Couldn’t select a developer team for this Apple Account."
        case "invalid-ipa": return "The app build could not be read."
        case "provisioning": return "Apple couldn’t register this iPhone for developer signing."
        case "signing-failed": return "Signing the app failed. Free Apple Accounts allow up to 3 active sideloaded apps and 10 App IDs per week."
        case "signing-timeout": return "Signing the app timed out."
        case "output": return "The app was signed, but packaging the signed IPA failed."
        case "install-pairing": return "This iPhone didn’t accept the saved pairing. Try pairing again."
        case "install-tunnel": return "Pairing was accepted, but the install tunnel couldn’t open."
        case "install-failed": return "iOS couldn’t install the app. Check Developer Mode and your Apple Account’s 3-app limit."
        case "install-timeout": return "Installing the app timed out."
        case "timeout": return "Sign-in timed out."
        default: return "Couldn’t complete signing."
        }
    }

    private func clearWork() {
        if let work { try? FileManager.default.removeItem(at: work) }
        work = nil
        output = nil
        stagedApp = nil
    }

    private func stopPolling() {
        timer?.invalidate()
        timer = nil
    }

    private func setPhase(_ value: String) {
        guard phase != value else { return }
        phase = value
        changes()
    }

    private func send(_ fields: [String: String], to function: (UnsafePointer<CChar>) -> Int32) -> Bool {
        guard let data = try? JSONEncoder().encode(fields), let json = String(data: data, encoding: .utf8) else {
            return false
        }
        return json.withCString(function) == 1
    }

    private var presenter: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard var controller = scenes.first(where: { $0.activationState == .foregroundActive })?
            .windows.first(where: \.isKeyWindow)?.rootViewController else { return nil }
        while let modal = controller.presentedViewController { controller = modal }
        return controller
    }
}
#endif

// Self-contained local WKWebView sheet with no network or persistent data.
// Hands Apple Account form fields directly to the on-device Rust signer.
final class InstallSignInSheet: UIViewController, WKNavigationDelegate {
    private var browser: WKWebView!
    private var shown = ""
    private var ready = false
    private var display: [String]?
    var onSubmit: (([String: String]) -> Void)?
    var onCancel: (() -> Void)?

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Apple Account"
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            systemItem: .cancel, primaryAction: UIAction { [weak self] _ in
                self?.onCancel?()
                self?.dismiss(animated: true)
            }
        )
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(SheetMessages(sheet: self), name: "signing")
        let browser = WKWebView(frame: view.bounds, configuration: configuration)
        browser.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        browser.navigationDelegate = self
        view.addSubview(browser)
        self.browser = browser
        browser.loadHTMLString(Self.html, baseURL: nil)
        if display == nil { show("working", note: "Connecting to signing service…") }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        if let display { render(display) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.absoluteString == "about:blank" && action.targetFrame?.isMainFrame == true
                        ? .allow : .cancel)
    }

    func show(_ step: String, note: String = "") {
        let key = step + ":" + note
        guard shown != key else { return }
        shown = key
        let display = [step, note]
        self.display = display
        if ready { render(display) }
    }

    private func render(_ values: [String]) {
        guard let data = try? JSONEncoder().encode(values), let json = String(data: data, encoding: .utf8) else { return }
        browser.evaluateJavaScript("show(...\(json))", completionHandler: nil)
    }

    private final class SheetMessages: NSObject, WKScriptMessageHandler {
        weak var sheet: InstallSignInSheet?

        init(sheet: InstallSignInSheet) { self.sheet = sheet }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let fields = message.body as? [String: String] else { return }
            sheet?.shown = ""
            sheet?.onSubmit?(fields)
        }
    }

    private static let html = """
        <!doctype html>
        <html lang="en"><head>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <meta name="color-scheme" content="light dark">
        <meta http-equiv="Content-Security-Policy"
              content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
        <style>
          body { font: -apple-system-body; padding: 24px 20px; color: CanvasText; background: Canvas; margin: 0 }
          h2 { font-size: 22px; margin: 0 0 8px }
          p { color: GrayText; margin: 0 0 18px; line-height: 1.4 }
          form { display: grid; gap: 14px }
          label { display: grid; gap: 6px; font-weight: 500; font-size: 14px }
          input { font: inherit; padding: 12px 14px; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); border-radius: 12px; background: transparent; color: CanvasText }
          button { font: inherit; font-weight: 600; padding: 13px; background: #007AFF; color: white; border: 0; border-radius: 12px }
          small { color: GrayText; font-size: 12px; line-height: 1.4 }
          [hidden] { display: none !important }
        </style></head><body>
        <p id="note" role="status"></p>
        <form id="credentials" hidden autocomplete="off">
          <h2>Sign in with Apple</h2>
          <label>Apple Account<input id="email" type="email" placeholder="name@example.com" autocomplete="off" autocapitalize="none" required></label>
          <label>Password<input id="password" type="password" placeholder="Password" autocomplete="off" required></label>
          <button>Continue</button>
          <small>Your Apple password stays on this iPhone and is sent only to Apple to issue a signing certificate.</small>
        </form>
        <form id="verification" hidden autocomplete="off">
          <h2>Two-Factor Verification</h2>
          <label>6-digit code<input id="code" inputmode="numeric" autocomplete="one-time-code"
                                    pattern="[0-9]{6}" maxlength="6" placeholder="000000" required></label>
          <button>Verify</button>
        </form>
        <form id="devices" hidden><button>Send verification code to my Apple devices</button></form>
        <form id="retry" hidden><button>Try again</button></form>
        <p id="working" hidden role="status"></p>
        <script>
        const ids = ['credentials', 'verification', 'devices', 'retry', 'working'];
        const get = id => document.getElementById(id);
        function show(step, note) {
          for (const id of ids) get(id).hidden = id !== step;
          get('note').textContent = note || (step === 'working' ? 'Connecting to Apple…' : '');
        }
        function submit(id, makeFields) {
          get(id).addEventListener('submit', event => {
            event.preventDefault();
            const fields = makeFields();
            get('email').value = '';
            get('password').value = '';
            get('code').value = '';
            get(id).hidden = true;
            get('working').hidden = false;
            window.webkit.messageHandlers.signing.postMessage(fields);
          });
        }
        submit('credentials', () => ({ action: 'authorize', email: get('email').value,
                                       password: get('password').value }));
        submit('verification', () => ({ action: 'code', code: get('code').value }));
        submit('devices', () => ({ action: 'devices' }));
        submit('retry', () => ({ action: 'retry' }));
        </script></body></html>
        """
}
#endif
