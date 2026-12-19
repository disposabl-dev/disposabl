// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "NearbyInstaller",
    platforms: [.macOS(.v26)],
    targets: [.target(name: "NearbyInstaller", path: ".")]
)
