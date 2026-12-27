import Foundation

private struct DiscoveredDevice: Codable, Sendable {
    let id, name, platform, model, osVersion, transport: String
    let paired: Bool
}
private struct SigningIdentity: Codable, Sendable { let id, label, teamId: String }
private struct ScanPayload: Codable, Sendable {
    let devices: [DiscoveredDevice]
    let identities: [SigningIdentity]
    let hasDevicectl, hasAdb: Bool
    let provisioningCount: Int
}
private struct ActionResult: Codable, Sendable { let ok: Bool; let step, message: String }
private final class DataBox: @unchecked Sendable { var data = Data() }

private var fm: FileManager { .default }
private func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
private func utf8(_ data: Data) -> String { String(data: data, encoding: .utf8) ?? "" }
private func isSafeArg(_ v: String) -> Bool { let t = trim(v); return !t.isEmpty && !t.hasPrefix("-") && !t.contains("\0") }
private func encodeJSON<T: Encodable>(_ value: T) -> String {
    (try? JSONEncoder().encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
}
private func actionJSON(_ ok: Bool, _ step: String, _ message: String) -> String {
    encodeJSON(ActionResult(ok: ok, step: step, message: message))
}

/// Runs a subprocess safely without pipe-buffer deadlocks (draining stdout/stderr concurrently)
/// and escalates SIGTERM -> SIGKILL if timeoutSec is exceeded.
private func runTool(_ executable: String, _ args: [String], timeoutSec: TimeInterval = 25) -> (Int32, Data, String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = args
    var env = ProcessInfo.processInfo.environment
    let home = fm.homeDirectoryForCurrentUser.path
    env["PATH"] = (["/opt/homebrew/bin", "/usr/local/bin", "\(home)/Library/Android/sdk/platform-tools", "/usr/bin", "/bin", env["PATH"] ?? ""]).joined(separator: ":")
    process.environment = env

    let outPipe = Pipe(), errPipe = Pipe(), outBox = DataBox(), errBox = DataBox()
    let readGroup = DispatchGroup(), exitSem = DispatchSemaphore(value: 0)
    process.standardOutput = outPipe
    process.standardError = errPipe
    process.terminationHandler = { _ in exitSem.signal() }

    do { try process.run() } catch { return (-1, Data(), error.localizedDescription) }
    for (handle, box) in [(outPipe.fileHandleForReading, outBox), (errPipe.fileHandleForReading, errBox)] {
        readGroup.enter()
        DispatchQueue.global(qos: .userInitiated).async { box.data = handle.readDataToEndOfFile(); readGroup.leave() }
    }
    if exitSem.wait(timeout: .now() + timeoutSec) == .timedOut {
        process.terminate()
        if exitSem.wait(timeout: .now() + 1.5) == .timedOut {
            kill(process.processIdentifier, SIGKILL)
            _ = exitSem.wait(timeout: .now() + 1.5)
        }
        _ = readGroup.wait(timeout: .now() + 1.0)
        return (-2, Data(), "Command timed out")
    }
    _ = readGroup.wait(timeout: .now() + 3.0)
    return (process.terminationStatus, outBox.data, trim(utf8(errBox.data)))
}

private func findAdbPath() -> String? {
    let home = fm.homeDirectoryForCurrentUser.path
    for p in ["\(home)/Library/Android/sdk/platform-tools/adb", "/opt/homebrew/bin/adb", "/usr/local/bin/adb"] where fm.isExecutableFile(atPath: p) { return p }
    let (status, out, _) = runTool("/usr/bin/which", ["adb"], timeoutSec: 5)
    let found = trim(utf8(out))
    return status == 0 && !found.isEmpty && fm.isExecutableFile(atPath: found) ? found : nil
}

private func discoverIosDevices() -> ([DiscoveredDevice], Bool) {
    guard runTool("/usr/bin/xcrun", ["--find", "devicectl"], timeoutSec: 5).0 == 0 else { return ([], false) }
    let tmp = fm.temporaryDirectory.appendingPathComponent("disposabl-devicectl-\(UUID().uuidString).json")
    defer { try? fm.removeItem(at: tmp) }
    let (status, _, _) = runTool("/usr/bin/xcrun", ["devicectl", "list", "devices", "--json-output", tmp.path], timeoutSec: 12)
    guard status == 0, let data = try? Data(contentsOf: tmp),
          let rawDevices = ((try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["result"] as? [String: Any])?["devices"] as? [[String: Any]]
    else { return ([], true) }

    return (rawDevices.compactMap { item in
        let hw = item["hardwareProperties"] as? [String: Any] ?? [:]
        let dp = item["deviceProperties"] as? [String: Any] ?? [:]
        let cp = item["connectionProperties"] as? [String: Any] ?? [:]
        let plat = (hw["platform"] as? String ?? "").lowercased()
        let id = (item["identifier"] as? String) ?? (hw["udid"] as? String) ?? ""
        guard ["ios", "ipados", "visionos"].contains(plat), !id.isEmpty else { return nil }
        let tRaw = (cp["transportType"] as? String ?? "").lowercased(), tunnel = (cp["tunnelState"] as? String ?? "").lowercased()
        let transport = (tRaw.contains("wired") || tRaw.contains("usb")) ? "usb" : (tRaw.contains("network") || tRaw.contains("wifi") || tunnel == "connected" ? "wifi" : "usb")
        let paired = (cp["pairingState"] as? String ?? "").lowercased() == "paired" || tunnel == "connected"
        return DiscoveredDevice(
            id: id,
            name: (dp["name"] as? String) ?? (hw["marketingName"] as? String) ?? "iPhone",
            platform: "ios",
            model: (hw["marketingName"] as? String) ?? (hw["productType"] as? String) ?? "iPhone",
            osVersion: (dp["osVersionNumber"] as? String) ?? "",
            transport: transport,
            paired: paired
        )
    }, true)
}

private func discoverAndroidDevices() -> ([DiscoveredDevice], Bool) {
    guard let adb = findAdbPath() else { return ([], false) }
    let (status, out, _) = runTool(adb, ["devices", "-l"], timeoutSec: 8)
    guard status == 0 else { return ([], true) }
    let found: [DiscoveredDevice] = utf8(out).split(separator: "\n").compactMap { rawLine in
        let line = rawLine.trimmingCharacters(in: .whitespaces)
        if line.isEmpty || line.hasPrefix("List of devices") || line.hasPrefix("*") { return nil }
        let parts = line.split(whereSeparator: \.isWhitespace)
        guard parts.count >= 2 else { return nil }
        let serial = String(parts[0]), state = String(parts[1])
        guard state == "device" || state == "unauthorized" else { return nil }
        let model = parts.dropFirst(2).first { $0.hasPrefix("model:") }
            .map { String($0.dropFirst(6)).replacingOccurrences(of: "_", with: " ") } ?? serial
        var osVersion = "Android"
        if state == "device", isSafeArg(serial) {
            let (vs, vOut, _) = runTool(adb, ["-s", serial, "shell", "getprop", "ro.build.version.release"], timeoutSec: 3)
            let rel = trim(utf8(vOut))
            if vs == 0, !rel.isEmpty { osVersion = "Android \(rel)" }
        }
        let isWifi = serial.contains(":") || serial.contains("_adb-tls-connect")
        return DiscoveredDevice(id: serial, name: model, platform: "android", model: model, osVersion: osVersion, transport: isWifi ? "wifi" : "usb", paired: state == "device")
    }
    return (found, true)
}

private func discoverSigningIdentities() -> [SigningIdentity] {
    let (status, out, _) = runTool("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], timeoutSec: 8)
    guard status == 0 else { return [] }
    return utf8(out).split(separator: "\n").compactMap { rawLine in
        let line = String(rawLine)
        guard let q1 = line.firstIndex(of: "\""), let q2 = line.lastIndex(of: "\""), q1 < q2 else { return nil }
        let label = String(line[line.index(after: q1)..<q2])
        guard label.contains("Apple Development") || label.contains("iPhone Developer") || label.contains("Apple Distribution") else { return nil }
        let hash = line[..<q1].trimmingCharacters(in: .whitespaces).split(separator: " ").last.map(String.init) ?? label
        let teamId = (label.lastIndex(of: "(").flatMap { o in label.lastIndex(of: ")").flatMap { c in o < c ? String(label[label.index(after: o)..<c]) : nil } }) ?? ""
        return SigningIdentity(id: hash, label: label, teamId: teamId)
    }
}

private func listProvisioningProfiles() -> [URL] {
    let home = fm.homeDirectoryForCurrentUser
    return ["Library/Developer/Xcode/UserData/Provisioning Profiles", "Library/MobileDevice/Provisioning Profiles"].flatMap { rel in
        (try? fm.contentsOfDirectory(at: home.appendingPathComponent(rel), includingPropertiesForKeys: [.contentModificationDateKey]))?.filter { $0.pathExtension == "mobileprovision" } ?? []
    }
}

/// Decodes a .mobileprovision CMS envelope and scores it against bundleId, teamId, deviceId, and expiry.
private func findBestProvisioningProfile(bundleId: String, teamId: String, deviceId: String) -> URL? {
    let now = Date()
    var best: (url: URL, score: Int, expiry: Date)?
    for url in listProvisioningProfiles() {
        let (status, out, _) = runTool("/usr/bin/security", ["cms", "-D", "-i", url.path], timeoutSec: 5)
        guard status == 0,
              let plist = try? PropertyListSerialization.propertyList(from: out, format: nil) as? [String: Any],
              let expiry = plist["ExpirationDate"] as? Date, expiry > now else { continue }
        let teams = plist["TeamIdentifier"] as? [String] ?? []
        if !teamId.isEmpty && !teams.isEmpty && !teams.contains(teamId) { continue }
        let appIdRaw = (plist["Entitlements"] as? [String: Any])?["application-identifier"] as? String ?? ""
        let prefix = (teams.first ?? "") + "."
        let pattern = appIdRaw.hasPrefix(prefix) ? String(appIdRaw.dropFirst(prefix.count)) : appIdRaw
        var score = 0
        if !bundleId.isEmpty {
            if pattern == bundleId { score += 100 }
            else if pattern == "*" { score += 40 }
            else if pattern.hasSuffix("*"), bundleId.hasPrefix(String(pattern.dropLast())) { score += 65 }
            else if !pattern.isEmpty { continue }
        }
        if !deviceId.isEmpty && (plist["ProvisionedDevices"] as? [String] ?? []).contains(deviceId) { score += 50 }
        else if (plist["ProvisionsAllDevices"] as? Bool) == true { score += 20 }
        if best.map({ score > $0.score || (score == $0.score && expiry > $0.expiry) }) ?? true { best = (url, score, expiry) }
    }
    return best?.url
}

private func bundleIdForApp(_ appBundle: URL) -> String {
    guard let data = try? Data(contentsOf: appBundle.appendingPathComponent("Info.plist")),
          let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let id = plist["CFBundleIdentifier"] as? String else { return "" }
    return id
}

private func signItem(_ path: String, identity: String) -> (Int32, String) {
    let (s, _, err) = runTool("/usr/bin/codesign", ["--force", "--sign", identity, "--preserve-metadata=entitlements", path], timeoutSec: 45)
    if s == 0 { return (0, "") }
    let (rs, _, rErr) = runTool("/usr/bin/codesign", ["--force", "--sign", identity, path], timeoutSec: 45)
    return (rs, rErr.isEmpty ? err : rErr)
}

@MainActor final class NearbyInstaller: PeachModule {
    init() {}

    func scanDevices() async -> String {
        await Task.detached(priority: .userInitiated) {
            let (ios, hasDevicectl) = discoverIosDevices()
            let (android, hasAdb) = discoverAndroidDevices()
            return encodeJSON(ScanPayload(
                devices: ios + android,
                identities: discoverSigningIdentities(),
                hasDevicectl: hasDevicectl,
                hasAdb: hasAdb,
                provisioningCount: listProvisioningProfiles().count
            ))
        }.value
    }

    func pairAndroidWifi(_ address: String, _ code: String) async -> String {
        await Task.detached(priority: .userInitiated) {
            guard let adb = findAdbPath() else { return actionJSON(false, "adb", "Install Android Platform Tools (adb) to pair over WiFi.") }
            let cleanAddr = trim(address), cleanCode = trim(code)
            guard isSafeArg(cleanAddr), isSafeArg(cleanCode) else { return actionJSON(false, "pair", "Enter a valid host:port and 6-digit pairing code.") }
            let (status, out, err) = runTool(adb, ["pair", cleanAddr, cleanCode], timeoutSec: 20)
            let combined = trim(utf8(out) + " " + err)
            let ok = status == 0 && combined.lowercased().contains("successfully paired")
            return actionJSON(ok, "pair", ok ? "Paired over WiFi." : combined)
        }.value
    }

    func installToDevice(_ platform: String, _ deviceId: String, _ artifactUrl: String, _ signingIdentity: String) async -> String {
        await Task.detached(priority: .userInitiated) {
            let cleanDeviceId = trim(deviceId)
            guard isSafeArg(cleanDeviceId) else { return actionJSON(false, "device", "Select a valid nearby device.") }
            guard let scheme = URL(string: artifactUrl)?.scheme?.lowercased(), scheme == "https" || scheme == "http" else {
                return actionJSON(false, "download", "Valid build artifact URL required.")
            }

            let workDir = fm.temporaryDirectory.appendingPathComponent("disposabl-install-\(UUID().uuidString)")
            do { try fm.createDirectory(at: workDir, withIntermediateDirectories: true) }
            catch { return actionJSON(false, "download", error.localizedDescription) }
            defer { try? fm.removeItem(at: workDir) }

            let downloadDest = workDir.appendingPathComponent("build.\(platform == "android" ? "apk" : "ipa")")
            let (dlStatus, _, dlErr) = runTool("/usr/bin/curl", ["-fsSL", "--max-time", "120", "-o", downloadDest.path, "--", artifactUrl], timeoutSec: 125)
            guard dlStatus == 0 else { return actionJSON(false, "download", dlErr.isEmpty ? "Couldn't download the build package." : dlErr) }

            if platform == "android" {
                guard let adb = findAdbPath() else { return actionJSON(false, "install", "Android platform-tools (adb) not found.") }
                let (s, out, err) = runTool(adb, ["-s", cleanDeviceId, "install", "-r", downloadDest.path], timeoutSec: 90)
                let msg = trim(utf8(out) + "\n" + err)
                return actionJSON(s == 0, "install", s == 0 ? "Installed on Android device." : (msg.isEmpty ? "ADB install failed." : msg))
            }

            let unpackDir = workDir.appendingPathComponent("unpacked")
            let (uzStatus, _, uzErr) = runTool("/usr/bin/unzip", ["-q", downloadDest.path, "-d", unpackDir.path], timeoutSec: 30)
            guard uzStatus == 0 else { return actionJSON(false, "sign", uzErr.isEmpty ? "Invalid IPA archive." : uzErr) }
            guard let appBundle = (try? fm.contentsOfDirectory(at: unpackDir.appendingPathComponent("Payload"), includingPropertiesForKeys: nil))?.first(where: { $0.pathExtension == "app" }) else {
                return actionJSON(false, "sign", "No .app bundle found inside IPA.")
            }

            let identity = trim(signingIdentity)
            if isSafeArg(identity) {
                let teamId = discoverSigningIdentities().first { $0.id == identity || $0.label == identity }?.teamId ?? ""
                if let profile = findBestProvisioningProfile(bundleId: bundleIdForApp(appBundle), teamId: teamId, deviceId: cleanDeviceId) {
                    let embedded = appBundle.appendingPathComponent("embedded.mobileprovision")
                    try? fm.removeItem(at: embedded)
                    try? fm.copyItem(at: profile, to: embedded)
                }
                for sub in ["Frameworks", "PlugIns"] {
                    for entry in (try? fm.contentsOfDirectory(at: appBundle.appendingPathComponent(sub), includingPropertiesForKeys: nil)) ?? [] {
                        let (s, err) = signItem(entry.path, identity: identity)
                        if s != 0 { return actionJSON(false, "sign", err.isEmpty ? "Failed signing \(entry.lastPathComponent)." : err) }
                    }
                }
                let (s, err) = signItem(appBundle.path, identity: identity)
                if s != 0 { return actionJSON(false, "sign", err.isEmpty ? "Local code signing failed." : err) }
            }

            let (instStatus, out, err) = runTool("/usr/bin/xcrun", ["devicectl", "device", "install", "app", "--device", cleanDeviceId, appBundle.path], timeoutSec: 90)
            let msg = trim(utf8(out) + "\n" + err)
            return actionJSON(instStatus == 0, "install", instStatus == 0 ? "Signed and installed on nearby iOS device." : (msg.isEmpty ? "Install failed. Unlock device and enable Developer Mode." : msg))
        }.value
    }
}
