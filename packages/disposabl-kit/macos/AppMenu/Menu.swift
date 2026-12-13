import AppKit
#if canImport(Sparkle)
import Sparkle
#endif

@MainActor final class AppMenu: PeachModule {
    init() {}

    #if canImport(Sparkle)
    // NSMenuItem holds its target weakly. Keep one updater for the whole app.
    private static let updater = SPUStandardUpdaterController(
        startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil
    )
    #endif

    // One can replace the application menu after the first window opens.
    private static var observing = false

    func install() {
        guard !Self.observing else { return }
        Self.observing = true
        Self.configureMenu()
        _ = NotificationCenter.default.addObserver(forName: NSApplication.didUpdateNotification,
                                               object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { AppMenu.configureMenu() }
        }
    }

    private static func configureMenu() {
        let title = "Check for Updates…"
        guard let menu = NSApp.mainMenu?.items.first?.submenu,
              menu.item(withTitle: title) == nil else { return }
        let action = #selector(NSApplication.orderFrontStandardAboutPanel(_:))
        let about = menu.items.first { $0.action == action }
            ?? menu.insertItem(withTitle: "", action: action, keyEquivalent: "", at: 0)
        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String
        about.title = "About \(name ?? ProcessInfo.processInfo.processName)"
        about.target = NSApp

        let item = menu.insertItem(withTitle: title, action: nil, keyEquivalent: "",
                                   at: menu.index(of: about) + 1)
        #if canImport(Sparkle)
        item.target = Self.updater
        item.action = #selector(SPUStandardUpdaterController.checkForUpdates(_:))
        #else
        item.isEnabled = false
        #endif
    }
}
