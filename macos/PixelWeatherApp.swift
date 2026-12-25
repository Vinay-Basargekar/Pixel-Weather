import AppKit
import ServiceManagement
import WebKit

private final class WeatherWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
final class PixelWeatherApp: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate, WKNavigationDelegate {
    private let defaults = UserDefaults.standard
    private var panel: DesktopPanel!
    private var content: WeatherContent!
    private var webView: WKWebView!
    private var placementHandles: [PlacementHandle] = []
    private var page: URL!
    private var statusItem: NSStatusItem!
    private var visibilityItem: NSMenuItem!
    private var loginItem: NSMenuItem!
    private var paletteItems: [NSMenuItem] = []
    private var settingsOpen = false
    private var settingsOriginalFrame: NSRect?
    private let wallpaper = WallpaperTheme()
    private var appearance: WeatherAppearance?
    private var previewingColor = false
    private var wallpaperTimer: Timer?
    private var hoverTimer: Timer?

    private var theme: WeatherTheme {
        defaults.string(forKey: "weatherTheme").flatMap(WeatherTheme.init(rawValue:)) ?? .wallpaper
    }

    private var customHex: String {
        let saved = defaults.string(forKey: "weatherCustomHex") ?? "#59c8a8"
        return WallpaperTheme.validHex(saved) ? saved : "#59c8a8"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let resource = Bundle.main.url(forResource: "index", withExtension: "html") else {
            showError("Pixel Weather’s interface is missing.", "Rebuild the app from the Desktop project folder.")
            NSApp.terminate(nil)
            return
        }
        page = resource
        panel = DesktopPanel()
        panel.delegate = self

        let configuration = WKWebViewConfiguration()
        let bridge = WeatherBridge(page: resource)
        bridge.settingsChanged = { [weak self] in self?.setSettingsOpen($0) }
        bridge.themeChanged = { [weak self] in self?.chooseTheme($0, hex: $1) }
        bridge.themePreview = { [weak self] hex in
            guard let self else { return }
            self.previewingColor = hex != nil
            if let hex {
                let next = self.wallpaper.appearance(for: .custom, on: self.panel.screen ?? NSScreen.main,
                                                     customHex: hex, around: self.panel.frame)
                if let data = try? JSONEncoder().encode(next), let json = String(data: data, encoding: .utf8) {
                    self.webView.evaluateJavaScript("window.pixelWeatherAppearance = \(json); window.dispatchEvent(new Event('pixel-weather-appearance'));")
                }
            } else {
                self.refreshAppearance(force: true)
            }
        }
        bridge.configure(configuration)

        content = WeatherContent(frame: panel.contentView?.bounds ?? .zero)
        content.hoverChanged = { [weak self] in self?.updatePlacementHandles() }
        webView = WeatherWebView(frame: content.bounds, configuration: configuration)
        webView.setValue(false, forKey: "drawsBackground")
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        content.addSubview(webView)
        installPlacementHandles()
        panel.contentView = content
        webView.loadFileURL(resource, allowingReadAccessTo: resource)

        installMenus()
        showWeather()
        startWallpaperWatcher()
        startHoverWatcher()
        configureInitialLogin()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if panel != nil { showWeather() }
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let original = settingsOriginalFrame {
            defaults.set(NSStringFromRect(original), forKey: "desktopWidgetFrame")
        } else {
            panel?.storePlacement()
        }
        wallpaperTimer?.invalidate()
        hoverTimer?.invalidate()
    }

    private func installPlacementHandles() {
        for grip in [PlacementGrip.move, .lowerLeft, .lowerRight] {
            let handle = PlacementHandle(grip: grip, panel: panel)
            handle.dragChanged = { [weak self, weak handle] in
                self?.updatePlacementHandles()
                if handle?.isDragging == false && self?.theme == .wallpaper { self?.refreshAppearance() }
            }
            handle.isHidden = true
            handle.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(handle)
            placementHandles.append(handle)
            NSLayoutConstraint.activate([
                handle.widthAnchor.constraint(equalToConstant: grip == .move ? 46 : 28),
                handle.heightAnchor.constraint(equalToConstant: grip == .move ? 20 : 27),
            ])
            if grip == .move {
                NSLayoutConstraint.activate([
                    handle.centerXAnchor.constraint(equalTo: content.centerXAnchor),
                    handle.topAnchor.constraint(equalTo: content.topAnchor),
                ])
            } else {
                let side = grip == .lowerLeft ? handle.leftAnchor.constraint(equalTo: content.leftAnchor)
                    : handle.rightAnchor.constraint(equalTo: content.rightAnchor)
                NSLayoutConstraint.activate([side, handle.bottomAnchor.constraint(equalTo: content.bottomAnchor)])
            }
        }
    }

    @objc private func toggleWeather() {
        if panel.isVisible {
            webView.evaluateJavaScript("window.pixelWeatherCloseSettings?.()")
            settingsOpen = false
            content.clearHover()
            updateLayer()
            panel.orderOut(nil)
        } else {
            showWeather()
        }
    }

    @objc private func showWeather() {
        updateLayer()
        panel.orderFrontRegardless()
    }

    @objc private func openSettings() {
        showWeather()
        webView.evaluateJavaScript("window.pixelWeatherOpenSettings?.()")
    }

    private func setSettingsOpen(_ open: Bool) {
        settingsOpen = open
        if open && settingsOriginalFrame == nil {
            let original = panel.frame
            settingsOriginalFrame = original
            let screen = panel.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? original
            let extra = min(280, max(0, screen.width - original.width))
            var expanded = original
            expanded.size.width += extra
            expanded.origin.x = min(original.minX, screen.maxX - expanded.width)
            webView.evaluateJavaScript("document.documentElement.style.setProperty('--scene-width', '\(Int(original.width))px'); document.body.classList.add('settings-open');")
            panel.setFrame(expanded, display: true)
        } else if !open, let original = settingsOriginalFrame {
            settingsOriginalFrame = nil
            panel.setFrame(original, display: true)
            webView.evaluateJavaScript("document.body.classList.remove('settings-open'); document.documentElement.style.removeProperty('--scene-width');")
        }
        content.clearHover()
        updateLayer()
        if open && panel.isVisible {
            panel.makeKeyAndOrderFront(nil)
        }
    }

    private func updateLayer() {
        panel.level = DesktopPanel.desktopLevel
        updatePlacementHandles()
    }

    private func updatePlacementHandles() {
        let interacting = placementHandles.contains { $0.isDragging }
        let visible = !settingsOpen && (content.isHovered || interacting)
        for handle in placementHandles {
            handle.isHidden = !visible
            if !visible { handle.clearHover() }
        }
    }

    private func startHoverWatcher() {
        let timer = Timer(timeInterval: 0.15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.clearStaleHover() }
        }
        hoverTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func clearStaleHover() {
        guard content.isHovered, !placementHandles.contains(where: { $0.isDragging }) else { return }
        let point = NSEvent.mouseLocation
        if !panel.isVisible || !panel.frame.contains(point) ||
            NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0) != panel.windowNumber {
            content.clearHover()
        }
    }

    private func startWallpaperWatcher() {
        let timer = Timer(timeInterval: 4, repeats: true) { [weak self] _ in
            Task { @MainActor in
                if self?.theme == .wallpaper && self?.previewingColor == false { self?.refreshAppearance() }
            }
        }
        wallpaperTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func refreshAppearance(force: Bool = false) {
        let next = wallpaper.appearance(for: theme, on: panel.screen ?? NSScreen.main,
                                        customHex: customHex, around: panel.frame)
        guard force || next != appearance else { return }
        appearance = next
        guard let data = try? JSONEncoder().encode(next), let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("""
            window.pixelWeatherAppearance = \(json);
            window.dispatchEvent(new Event('pixel-weather-appearance'));
            """)
    }

    private func chooseTheme(_ next: WeatherTheme, hex: String? = nil) {
        if let hex { defaults.set(hex.lowercased(), forKey: "weatherCustomHex") }
        defaults.set(next.rawValue, forKey: "weatherTheme")
        refreshAppearance()
    }

    @objc private func chooseMenuTheme(_ sender: NSMenuItem) {
        guard let value = sender.representedObject as? String, let next = WeatherTheme(rawValue: value) else { return }
        chooseTheme(next)
    }

    private func configureInitialLogin() {
        let key = "desktopLoginConfigured"
        guard !defaults.bool(forKey: key) else { return }
        let service = SMAppService.mainApp
        do {
            let initial = service.status
            if initial != .enabled && initial != .requiresApproval { try service.register() }
            let result = service.status
            if result == .enabled || result == .requiresApproval {
                defaults.set(true, forKey: key)
            } else {
                NSLog("Pixel Weather login registration returned status %ld.", result.rawValue)
            }
        } catch {
            NSLog("Pixel Weather could not register for login: %@", error.localizedDescription)
        }
    }

    @objc private func toggleLogin() {
        let service = SMAppService.mainApp
        do {
            switch service.status {
            case .enabled: try service.unregister()
            case .requiresApproval: SMAppService.openSystemSettingsLoginItems()
            default:
                try service.register()
                if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
            }
            defaults.set(true, forKey: "desktopLoginConfigured")
        } catch {
            showError("Could not change Open at Login.", error.localizedDescription)
        }
    }

    private func installMenus() {
        let main = NSMenu()
        let appMenu = NSMenu()
        let appEntry = NSMenuItem()
        appEntry.submenu = appMenu
        main.addItem(appEntry)
        appMenu.addItem(withTitle: "Quit Pixel Weather", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let editMenu = NSMenu(title: "Edit")
        let editEntry = NSMenuItem()
        editEntry.submenu = editMenu
        main.addItem(editEntry)
        editMenu.addItem(withTitle: "Undo", action: NSSelectorFromString("undo:"), keyEquivalent: "z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        NSApp.mainMenu = main

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "cloud.sun", accessibilityDescription: "Pixel Weather")
        statusItem.button?.toolTip = "Pixel Weather"
        let menu = NSMenu()
        menu.delegate = self
        visibilityItem = item("Hide Pixel Weather", #selector(toggleWeather))
        loginItem = item("Open at Login", #selector(toggleLogin))
        menu.addItem(visibilityItem)
        menu.addItem(item("Change Location…", #selector(openSettings)))
        let palette = NSMenu(title: "Palette")
        palette.delegate = self
        paletteItems = WeatherTheme.allCases.map { option in
            let entry = item(option.title, #selector(chooseMenuTheme(_:)))
            entry.representedObject = option.rawValue
            palette.addItem(entry)
            return entry
        }
        let paletteEntry = NSMenuItem()
        paletteEntry.submenu = palette
        menu.addItem(paletteEntry)
        menu.addItem(.separator())
        menu.addItem(loginItem)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Pixel Weather", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        statusItem.menu = menu
    }

    private func item(_ title: String, _ action: Selector) -> NSMenuItem {
        let result = NSMenuItem(title: title, action: action, keyEquivalent: "")
        result.target = self
        return result
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        visibilityItem.title = panel.isVisible ? "Hide Pixel Weather" : "Show Pixel Weather"
        for entry in paletteItems { entry.state = entry.representedObject as? String == theme.rawValue ? .on : .off }
        let status = SMAppService.mainApp.status
        loginItem.state = status == .enabled ? .on : status == .requiresApproval ? .mixed : .off
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        panel?.keepOnScreen()
        if webView != nil { refreshAppearance() }
    }

    func windowDidChangeScreen(_ notification: Notification) {
        if webView != nil && theme == .wallpaper { refreshAppearance() }
    }

    func windowDidResignKey(_ notification: Notification) {
        content?.clearHover()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        refreshAppearance(force: true)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.isFileURL && url.standardizedFileURL == page.standardizedFileURL { return .allow }
        if action.navigationType == .linkActivated && url.absoluteString == "https://open-meteo.com/" {
            NSWorkspace.shared.open(url)
        }
        return .cancel
    }

    private func showError(_ message: String, _ detail: String) {
        let alert = NSAlert()
        alert.messageText = message
        alert.informativeText = detail
        alert.runModal()
    }
}

@main
struct AppMain {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = PixelWeatherApp()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(delegate) { app.run() }
    }
}
