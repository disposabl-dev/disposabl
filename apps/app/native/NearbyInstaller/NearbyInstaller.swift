import Foundation

private struct DiscoveredDevice: Codable, Sendable {
    let id: String
    let name: String
    let platform: String
    let model: String
    let osVersion: String
    let transport: String
    let paired: Bool
}

private struct SigningIdentity: Codable, Sendable {
    let id: String
    let label: String
    let teamId: String
}

private struct ScanPayload: Codable, Sendable {
    let devices: [DiscoveredDevice]
    let identities: [SigningIdentity]
    let hasDevicectl: Bool
    let hasAdb: Bool
    let provisioningCount: Int
}

private struct ActionResult: Codable, Sendable {
    let ok: Bool
    let step: String
    let message: String
}

private final class DataBox: @unchecked Sendable {
    var data = Data()
}

/// Runs a subprocess safely without pipe-buffer deadlocks by draining stdout and stderr concurrently
/// before waiting for completion, and escalating SIGTERM -> SIGKILL if the timeout is exceeded.
private func runTool(_ executable: String, _ args: [String], timeoutSec: TimeInterval = 25) -> (Int32, Data, String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = args
    var env = ProcessInfo.processInfo.environment
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let extraPaths = [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "\(home)/Library/Android/sdk/platform-tools",
        "/usr/bin",
        "/bin",
    ]
    env["PATH"] = (extraPaths + [env["PATH"] ?? ""]).joined(separator: ":")
    process.environment = env

    let stdoutPipe = Pipe()
    let stderrPipe = Pipe()
    process.standardOutput = stdoutPipe
    process.standardError = stderrPipe

    let outBox = DataBox()
    let errBox = DataBox()
    let readGroup = DispatchGroup()
    let exitSem = DispatchSemaphore(value: 0)

    process.terminationHandler = { _ in
        exitSem.signal()
    }

    do {
        try process.run()
    } catch {
        return (-1, Data(), error.localizedDescription)
    }

    let outHandle = stdoutPipe.fileHandleForReading
    let errHandle = stderrPipe.fileHandleForReading

    readGroup.enter()
    DispatchQueue.global(qos: .userInitiated).async {
        outBox.data = outHandle.readDataToEndOfFile()
        readGroup.leave()
    }

    readGroup.enter()
    DispatchQueue.global(qos: .userInitiated).async {
        errBox.data = errHandle.readDataToEndOfFile()
        readGroup.leave()
    }

    let waitResult = exitSem.wait(timeout: .now() + timeoutSec)
    if waitResult == .timedOut {
        process.terminate()
        if exitSem.wait(timeout: .now() + 1.5) == .timedOut {
            kill(process.processIdentifier, SIGKILL)
            _ = exitSem.wait(timeout: .now() + 1.5)
        }
        _ = readGroup.wait(timeout: .now() + 1.0)
        return (-2, Data(), "Command timed out")
    }

    _ = readGroup.wait(timeout: .now() + 3.0)
    let errText = String(data: errBox.data, encoding: .utf8) ?? ""
    return (process.terminationStatus, outBox.data, errText.trimmingCharacters(in: .whitespacesAndNewlines))
}

private func isSafeArg(_ value: String) -> Bool {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty && !trimmed.hasPrefix("-") && !trimmed.contains("\0")
}

private func findAdbPath() -> String? {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let candidates = [
        "\(home)/Library/Android/sdk/platform-tools/adb",
        "/opt/homebrew/bin/adb",
        "/usr/local/bin/adb",
    ]
    for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
        return path
    }
    let (status, out, _) = runTool("/usr/bin/which", ["adb"], timeoutSec: 5)
    if status == 0,
       let found = String(data: out, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
       !found.isEmpty,
       FileManager.default.isExecutableFile(atPath: found)
    {
        return found
    }
    return nil
}

private func hasXcodeDevicectl() -> Bool {
    let (status, _, _) = runTool("/usr/bin/xcrun", ["--find", "devicectl"], timeoutSec: 5)
    return status == 0
}

private func discoverIosDevices() -> ([DiscoveredDevice], Bool) {
    let hasTool = hasXcodeDevicectl()
    guard hasTool else { return ([], false) }

    let tmpUrl = FileManager.default.temporaryDirectory
        .appendingPathComponent("disposabl-devicectl-\(UUID().uuidString).json")
    defer { try? FileManager.default.removeItem(at: tmpUrl) }

    let (status, _, _) = runTool(
        "/usr/bin/xcrun",
        ["devicectl", "list", "devices", "--json-output", tmpUrl.path],
        timeoutSec: 12
    )
    guard status == 0, let data = try? Data(contentsOf: tmpUrl),
          let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let result = root["result"] as? [String: Any],
          let rawDevices = result["devices"] as? [[String: Any]]
    else {
        return ([], true)
    }

    var found: [DiscoveredDevice] = []
    for item in rawDevices {
        let hw = item["hardwareProperties"] as? [String: Any] ?? [:]
        let dp = item["deviceProperties"] as? [String: Any] ?? [:]
        let cp = item["connectionProperties"] as? [String: Any] ?? [:]

        let platform = (hw["platform"] as? String ?? "").lowercased()
        guard platform == "ios" || platform == "ipados" || platform == "visionos" else { continue }

        let id = (item["identifier"] as? String)
            ?? (hw["udid"] as? String)
            ?? ""
        guard !id.isEmpty else { continue }

        let name = (dp["name"] as? String) ?? (hw["marketingName"] as? String) ?? "iPhone"
        let model = (hw["marketingName"] as? String) ?? (hw["productType"] as? String) ?? "iPhone"
        let osVersion = (dp["osVersionNumber"] as? String) ?? ""
        let transportRaw = (cp["transportType"] as? String ?? "").lowercased()
        let tunnelState = (cp["tunnelState"] as? String ?? "").lowercased()
        let transport = transportRaw.contains("wired") || transportRaw.contains("usb")
            ? "usb"
            : (transportRaw.contains("network") || transportRaw.contains("wifi") || tunnelState == "connected" ? "wifi" : "usb")
        let pairingState = (cp["pairingState"] as? String ?? "").lowercased()
        let paired = pairingState == "paired" || tunnelState == "connected"

        found.append(DiscoveredDevice(
            id: id,
            name: name,
            platform: "ios",
            model: model,
            osVersion: osVersion,
            transport: transport,
            paired: paired
        ))
    }
    return (found, true)
}

private func discoverAndroidDevices() -> ([DiscoveredDevice], Bool) {
    guard let adb = findAdbPath() else { return ([], false) }
    let (status, out, _) = runTool(adb, ["devices", "-l"], timeoutSec: 8)
    guard status == 0, let text = String(data: out, encoding: .utf8) else { return ([], true) }

    var found: [DiscoveredDevice] = []
    for rawLine in text.split(separator: "\n") {
        let line = rawLine.trimmingCharacters(in: .whitespaces)
        if line.isEmpty || line.hasPrefix("List of devices") || line.hasPrefix("*") { continue }
        let parts = line.split(whereSeparator: { $0.isWhitespace })
        guard parts.count >= 2 else { continue }
        let serial = String(parts[0])
        let state = String(parts[1])
        guard state == "device" || state == "unauthorized" else { continue }

        var model = serial
        for part in parts.dropFirst(2) {
            if part.hasPrefix("model:") {
                model = String(part.dropFirst("model:".count)).replacingOccurrences(of: "_", with: " ")
            }
        }
        var osVersion = "Android"
        if state == "device", isSafeArg(serial) {
            let (vStatus, vOut, _) = runTool(adb, ["-s", serial, "shell", "getprop", "ro.build.version.release"], timeoutSec: 3)
            if vStatus == 0,
               let rel = String(data: vOut, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !rel.isEmpty
            {
                osVersion = "Android \(rel)"
            }
        }
        let isWifi = serial.contains(":") || serial.contains("_adb-tls-connect")
        found.append(DiscoveredDevice(
            id: serial,
            name: model,
            platform: "android",
            model: model,
            osVersion: osVersion,
            transport: isWifi ? "wifi" : "usb",
            paired: state == "device"
        ))
    }
    return (found, true)
}

private func discoverSigningIdentities() -> [SigningIdentity] {
    let (status, out, _) = runTool("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], timeoutSec: 8)
    guard status == 0, let text = String(data: out, encoding: .utf8) else { return [] }

    var list: [SigningIdentity] = []
    for rawLine in text.split(separator: "\n") {
        let line = String(rawLine)
        guard let firstQuote = line.firstIndex(of: "\""),
              let lastQuote = line.lastIndex(of: "\""),
              firstQuote < lastQuote
        else { continue }
        let label = String(line[line.index(after: firstQuote)..<lastQuote])
        guard label.contains("Apple Development") || label.contains("iPhone Developer") || label.contains("Apple Distribution") else { continue }

        let beforeQuote = line[..<firstQuote].trimmingCharacters(in: .whitespaces)
        let hash = beforeQuote.split(separator: " ").last.map(String.init) ?? label
        var teamId = ""
        if let openParen = label.lastIndex(of: "("),
           let closeParen = label.lastIndex(of: ")"),
           openParen < closeParen
        {
            teamId = String(label[label.index(after: openParen)..<closeParen])
        }
        list.append(SigningIdentity(id: hash, label: label, teamId: teamId))
    }
    return list
}

private func listProvisioningProfiles() -> [URL] {
    let home = FileManager.default.homeDirectoryForCurrentUser
    let dirs = [
        home.appendingPathComponent("Library/Developer/Xcode/UserData/Provisioning Profiles"),
        home.appendingPathComponent("Library/MobileDevice/Provisioning Profiles"),
    ]
    var urls: [URL] = []
    for dir in dirs {
        if let items = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) {
            urls.append(contentsOf: items.filter { $0.pathExtension == "mobileprovision" })
        }
    }
    return urls
}

/// Decodes a .mobileprovision CMS envelope and scores it against bundleId, teamId, deviceId, and expiry.
private func findBestProvisioningProfile(bundleId: String, teamId: String, deviceId: String) -> URL? {
    let now = Date()
    var best: (url: URL, score: Int, expiry: Date)?

    for url in listProvisioningProfiles() {
        let (status, out, _) = runTool("/usr/bin/security", ["cms", "-D", "-i", url.path], timeoutSec: 5)
        guard status == 0,
              let plist = try? PropertyListSerialization.propertyList(from: out, format: nil) as? [String: Any]
        else { continue }

        guard let expiry = plist["ExpirationDate"] as? Date, expiry > now else { continue }

        let teams = plist["TeamIdentifier"] as? [String] ?? []
        if !teamId.isEmpty && !teams.isEmpty && !teams.contains(teamId) {
            continue
        }

        let entitlements = plist["Entitlements"] as? [String: Any] ?? [:]
        let appIdRaw = entitlements["application-identifier"] as? String ?? ""
        let prefix = (teams.first ?? "") + "."
        let pattern = appIdRaw.hasPrefix(prefix) ? String(appIdRaw.dropFirst(prefix.count)) : appIdRaw

        var score = 0
        if !bundleId.isEmpty {
            if pattern == bundleId {
                score += 100
            } else if pattern == "*" {
                score += 40
            } else if pattern.hasSuffix("*"),
                      bundleId.hasPrefix(String(pattern.dropLast()))
            {
                score += 65
            } else if !pattern.isEmpty {
                continue
            }
        }

        let provisioned = plist["ProvisionedDevices"] as? [String] ?? []
        if !deviceId.isEmpty && provisioned.contains(deviceId) {
            score += 50
        } else if (plist["ProvisionsAllDevices"] as? Bool) == true {
            score += 20
        }

        if let current = best {
            if score > current.score || (score == current.score && expiry > current.expiry) {
                best = (url, score, expiry)
            }
        } else {
            best = (url, score, expiry)
        }
    }
    return best?.url
}

private func bundleIdForApp(_ appBundle: URL) -> String {
    let infoUrl = appBundle.appendingPathComponent("Info.plist")
    guard let data = try? Data(contentsOf: infoUrl),
          let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let id = plist["CFBundleIdentifier"] as? String
    else { return "" }
    return id
}

private func teamIdForIdentity(_ identityId: String) -> String {
    discoverSigningIdentities().first(where: { $0.id == identityId || $0.label == identityId })?.teamId ?? ""
}

private func signItem(_ path: String, identity: String) -> (Int32, String) {
    let (status, _, err) = runTool(
        "/usr/bin/codesign",
        ["--force", "--sign", identity, "--preserve-metadata=entitlements", path],
        timeoutSec: 45
    )
    if status == 0 { return (0, "") }
    let (retryStatus, _, retryErr) = runTool(
        "/usr/bin/codesign",
        ["--force", "--sign", identity, path],
        timeoutSec: 45
    )
    return (retryStatus, retryErr.isEmpty ? err : retryErr)
}

private func encodeJSON<T: Encodable>(_ value: T) -> String {
    guard let data = try? JSONEncoder().encode(value),
          let text = String(data: data, encoding: .utf8)
    else { return "{}" }
    return text
}

@MainActor final class NearbyInstaller: PeachModule {
    init() {}

    func scanDevices() async -> String {
        await Task.detached(priority: .userInitiated) {
            let (ios, hasDevicectl) = discoverIosDevices()
            let (android, hasAdb) = discoverAndroidDevices()
            let identities = discoverSigningIdentities()
            let profiles = listProvisioningProfiles()
            let payload = ScanPayload(
                devices: ios + android,
                identities: identities,
                hasDevicectl: hasDevicectl,
                hasAdb: hasAdb,
                provisioningCount: profiles.count
            )
            return encodeJSON(payload)
        }.value
    }

    func pairAndroidWifi(_ address: String, _ code: String) async -> String {
        await Task.detached(priority: .userInitiated) {
            guard let adb = findAdbPath() else {
                return encodeJSON(ActionResult(ok: false, step: "adb", message: "Install Android Platform Tools (adb) to pair over WiFi."))
            }
            let cleanAddr = address.trimmingCharacters(in: .whitespacesAndNewlines)
            let cleanCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
            guard isSafeArg(cleanAddr), isSafeArg(cleanCode) else {
                return encodeJSON(ActionResult(ok: false, step: "pair", message: "Enter a valid host:port and 6-digit pairing code."))
            }
            let (status, out, err) = runTool(adb, ["pair", cleanAddr, cleanCode], timeoutSec: 20)
            let combined = (String(data: out, encoding: .utf8) ?? "") + " " + err
            let ok = status == 0 && combined.lowercased().contains("successfully paired")
            return encodeJSON(ActionResult(
                ok: ok,
                step: "pair",
                message: ok ? "Paired over WiFi." : combined.trimmingCharacters(in: .whitespacesAndNewlines)
            ))
        }.value
    }

    func installToDevice(_ platform: String, _ deviceId: String, _ artifactUrl: String, _ signingIdentity: String) async -> String {
        await Task.detached(priority: .userInitiated) {
            let cleanDeviceId = deviceId.trimmingCharacters(in: .whitespacesAndNewlines)
            guard isSafeArg(cleanDeviceId) else {
                return encodeJSON(ActionResult(ok: false, step: "device", message: "Select a valid nearby device."))
            }
            guard let remoteUrl = URL(string: artifactUrl),
                  let scheme = remoteUrl.scheme?.lowercased(),
                  scheme == "https" || scheme == "http"
            else {
                return encodeJSON(ActionResult(ok: false, step: "download", message: "Valid build artifact URL required."))
            }

            let workDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("disposabl-install-\(UUID().uuidString)")
            do {
                try FileManager.default.createDirectory(at: workDir, withIntermediateDirectories: true)
            } catch {
                return encodeJSON(ActionResult(ok: false, step: "download", message: error.localizedDescription))
            }
            defer { try? FileManager.default.removeItem(at: workDir) }

            let ext = platform == "android" ? "apk" : "ipa"
            let downloadDest = workDir.appendingPathComponent("build.\(ext)")

            let (dlStatus, _, dlErr) = runTool(
                "/usr/bin/curl",
                ["-fsSL", "--max-time", "120", "-o", downloadDest.path, "--", artifactUrl],
                timeoutSec: 125
            )
            guard dlStatus == 0 else {
                return encodeJSON(ActionResult(
                    ok: false,
                    step: "download",
                    message: dlErr.isEmpty ? "Couldn't download the build package." : dlErr
                ))
            }

            if platform == "android" {
                guard let adb = findAdbPath() else {
                    return encodeJSON(ActionResult(ok: false, step: "install", message: "Android platform-tools (adb) not found."))
                }
                let (instStatus, out, err) = runTool(adb, ["-s", cleanDeviceId, "install", "-r", downloadDest.path], timeoutSec: 90)
                let msg = ((String(data: out, encoding: .utf8) ?? "") + "\n" + err).trimmingCharacters(in: .whitespacesAndNewlines)
                return encodeJSON(ActionResult(
                    ok: instStatus == 0,
                    step: "install",
                    message: instStatus == 0 ? "Installed on Android device." : (msg.isEmpty ? "ADB install failed." : msg)
                ))
            }

            // iOS: unpack IPA, match best unexpired provisioning profile, sign nested bundles & app, and install over WiFi/USB.
            let unpackDir = workDir.appendingPathComponent("unpacked")
            let (uzStatus, _, uzErr) = runTool("/usr/bin/unzip", ["-q", downloadDest.path, "-d", unpackDir.path], timeoutSec: 30)
            guard uzStatus == 0 else {
                return encodeJSON(ActionResult(ok: false, step: "sign", message: uzErr.isEmpty ? "Invalid IPA archive." : uzErr))
            }

            let payloadDir = unpackDir.appendingPathComponent("Payload")
            guard let appBundle = (try? FileManager.default.contentsOfDirectory(at: payloadDir, includingPropertiesForKeys: nil))?
                .first(where: { $0.pathExtension == "app" })
            else {
                return encodeJSON(ActionResult(ok: false, step: "sign", message: "No .app bundle found inside IPA."))
            }

            let identity = signingIdentity.trimmingCharacters(in: .whitespacesAndNewlines)
            if isSafeArg(identity) {
                let bundleId = bundleIdForApp(appBundle)
                let teamId = teamIdForIdentity(identity)
                if let profile = findBestProvisioningProfile(bundleId: bundleId, teamId: teamId, deviceId: cleanDeviceId) {
                    let embedded = appBundle.appendingPathComponent("embedded.mobileprovision")
                    try? FileManager.default.removeItem(at: embedded)
                    try? FileManager.default.copyItem(at: profile, to: embedded)
                }

                // Sign embedded frameworks and app extensions inside-out before signing the main .app.
                for subDirName in ["Frameworks", "PlugIns"] {
                    let subDir = appBundle.appendingPathComponent(subDirName)
                    if let entries = try? FileManager.default.contentsOfDirectory(at: subDir, includingPropertiesForKeys: nil) {
                        for entry in entries {
                            let (subStatus, subErr) = signItem(entry.path, identity: identity)
                            if subStatus != 0 {
                                return encodeJSON(ActionResult(
                                    ok: false,
                                    step: "sign",
                                    message: subErr.isEmpty ? "Failed signing \(entry.lastPathComponent)." : subErr
                                ))
                            }
                        }
                    }
                }

                let (signStatus, signErr) = signItem(appBundle.path, identity: identity)
                if signStatus != 0 {
                    return encodeJSON(ActionResult(
                        ok: false,
                        step: "sign",
                        message: signErr.isEmpty ? "Local code signing failed." : signErr
                    ))
                }
            }

            let (instStatus, out, err) = runTool(
                "/usr/bin/xcrun",
                ["devicectl", "device", "install", "app", "--device", cleanDeviceId, appBundle.path],
                timeoutSec: 90
            )
            let msg = ((String(data: out, encoding: .utf8) ?? "") + "\n" + err).trimmingCharacters(in: .whitespacesAndNewlines)
            return encodeJSON(ActionResult(
                ok: instStatus == 0,
                step: "install",
                message: instStatus == 0 ? "Signed and installed on nearby iOS device." : (msg.isEmpty ? "Install failed. Unlock device and enable Developer Mode." : msg)
            ))
        }.value
    }
}
