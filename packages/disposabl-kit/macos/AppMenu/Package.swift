// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "AppMenu",
    platforms: [.macOS(.v26)],
    targets: [.target(name: "AppMenu", path: ".")]
)
