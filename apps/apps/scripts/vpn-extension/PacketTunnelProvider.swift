import NetworkExtension

/// On-device local loopback Packet Tunnel for Disposabl iOS app installation.
/// Routes ONLY 10.7.0.1/32 through the virtual utun interface and reflects IPv4
/// packets back by swapping source and destination addresses (preserving both
/// IPv4 header and TCP/UDP pseudo-header checksums). Normal internet traffic
/// bypasses this tunnel completely.
final class PacketTunnelProvider: NEPacketTunnelProvider {
    private let ifaceIP = "10.7.1.1"
    private let peerIP = "10.7.0.1"

    override func startTunnel(options: [String: NSObject]?, completionHandler: @escaping (Error?) -> Void) {
        let ipv4 = NEIPv4Settings(addresses: [ifaceIP], subnetMasks: ["255.255.255.255"])
        ipv4.includedRoutes = [NEIPv4Route(destinationAddress: peerIP, subnetMask: "255.255.255.255")]
        ipv4.excludedRoutes = [.default()]

        let settings = NEPacketTunnelNetworkSettings(tunnelRemoteAddress: peerIP)
        settings.ipv4Settings = ipv4

        setTunnelNetworkSettings(settings) { [weak self] error in
            if let error {
                completionHandler(error)
                return
            }
            self?.pumpPackets()
            completionHandler(nil)
        }
    }

    private func pumpPackets() {
        packetFlow.readPackets { [weak self] packets, protocols in
            guard let self else { return }
            var reflected = packets
            for index in reflected.indices where protocols[index].int32Value == AF_INET && reflected[index].count >= 20 {
                reflected[index].withUnsafeMutableBytes { buffer in
                    guard let words = buffer.baseAddress?.assumingMemoryBound(to: UInt32.self) else { return }
                    let src = words[3]
                    let dst = words[4]
                    words[3] = dst
                    words[4] = src
                }
            }
            self.packetFlow.writePackets(reflected, withProtocols: protocols)
            self.pumpPackets()
        }
    }
}
