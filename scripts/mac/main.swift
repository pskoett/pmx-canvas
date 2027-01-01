import Cocoa
import WebKit

// WebKit gives Roam first refusal on shortcuts, even with a matching File menu item.
final class RoamView: WKWebView {
    var canSearchBoard = false

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.charactersIgnoringModifiers?.lowercased() == "k",
           event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command {
            return NSApp.mainMenu?.performKeyEquivalent(with: event) ?? false
        }
        return super.performKeyEquivalent(with: event)
    }
}

private final class FocusField: NSView {
    private var clock: CADisplayLink?
    private var start = 0.0

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        clock?.invalidate()
        clock = nil
        guard window != nil, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        start = CACurrentMediaTime()
        clock = displayLink(target: self, selector: #selector(tick))
        clock?.add(to: .main, forMode: .common)
    }

    @objc private func tick() { needsDisplay = true }

    override func draw(_ dirtyRect: NSRect) {
        func smooth(_ value: Double) -> Double {
            let x = min(1, max(0, value))
            return x * x * (3 - 2 * x)
        }
        // Work in the brand mark's 64-unit coordinate system.
        func square(_ side: Double, radius: Double) -> NSBezierPath {
            let inset = (64 - side) / 2
            return NSBezierPath(roundedRect: NSRect(x: inset, y: inset, width: side, height: side), xRadius: radius, yRadius: radius)
        }
        NSGraphicsContext.current?.cgContext.scaleBy(x: bounds.width / 64, y: bounds.height / 64)
        let tile = square(64, radius: 14)
        NSColor(srgbRed: 8/255, green: 21/255, blue: 36/255, alpha: 1).setFill()
        tile.fill()
        tile.addClip()
        let blue = NSColor(srgbRed: 75/255, green: 188/255, blue: 1, alpha: 1)
        let phase = (CACurrentMediaTime() - start).truncatingRemainder(dividingBy: 2.56)
        let p = clock == nil ? 1 : smooth((1.28 - abs(phase - 1.28)) / 1.08)
        let core = 6 * (1 + 2 * (1 - p) * (1 - p))
        for index in -3...3 {
            let z = Double(index) + log2(3.0) * 1.55 * (1 - p)
            let width = 16 * (1 + z)
            guard width > core + 2, width < 68 else { continue }
            let alpha: Double
            switch z {
            case ..<0: alpha = smooth((width - 5) / 11)
            case ..<1: alpha = 1 - 0.4 * z
            case ..<2: alpha = 0.6 - 0.25 * (z - 1)
            default: alpha = 0.35 * (1 - smooth((width - 48) / 20))
            }
            blue.withAlphaComponent(alpha * smooth((width - core - 2) / 8)).setStroke()
            let ring = square(width, radius: 1 + width / 8)
            ring.lineWidth = 2.2 + 0.65 * sin(.pi * p)
            ring.stroke()
        }
        blue.setFill()
        square(core, radius: core / 6).fill()
    }
}

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    let server = Process()
    let input = Pipe()
    let hosted = Workspaces()
    private var splash: NSPanel?
    var window: NSWindow!
    var web: WKWebView!
    var home: URL?
    var signingIn = true
    var quitting = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        func submenu(_ name: String) -> NSMenu {
            let child = NSMenu(title: name)
            menu.addItem(withTitle: name, action: nil, keyEquivalent: "").submenu = child
            return child
        }
        let application = submenu("PMX Canvas")
        application.addItem(withTitle: "Settings…", action: #selector(boards), keyEquivalent: ",").target = self
        application.addItem(.separator())
        application.addItem(withTitle: "Quit PMX Canvas", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = submenu("File")
        hosted.boardsButton.target = self
        file.addItem(hosted.boardsButton)
        hosted.chatButton.target = hosted
        file.addItem(hosted.chatButton)
        hosted.sessionButton.target = hosted
        file.addItem(hosted.sessionButton)
        file.addItem(withTitle: "Search & commands", action: #selector(Workspaces.search), keyEquivalent: "k").target = hosted
        file.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = submenu("Edit")
        for (title, key, action) in [("Undo","z","undo:"),("Redo","Z","redo:"),("Cut","x","cut:"),("Copy","c","copy:"),("Paste","v","paste:"),("Select All","a","selectAll:")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "PMXDesktop/1"
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(hosted, contentWorld: .page, name: "pmxWorkspace")
        web = RoamView(frame: .zero, configuration: config)
        hosted.local = web
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 760), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        hosted.window = window
        let account = NSTitlebarAccessoryViewController()
        account.layoutAttribute = .right
        account.view = hosted.accountButton
        window.addTitlebarAccessoryViewController(account)
        window.title = "PMX Canvas"
        window.minSize = NSSize(width: 600, height: 500)
        window.isReleasedWhenClosed = false
        window.contentView = web
        showLaunchView()
        // Start WebKit while the local servers boot, without navigating away from the launch view.
        web.loadHTMLString("", baseURL: nil)
        window.center()
        // WebKit defers compositing in an unordered window, even after takeSnapshot.
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        let resources = Bundle.main.resourceURL!
        let data = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PMX Canvas Prototype")
        do {
            try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            server.executableURL = resources.appendingPathComponent("node")
            server.arguments = [resources.appendingPathComponent("launch.mjs").path]
            server.environment = ["HOME": NSHomeDirectory(), "PATH": resources.path + ":/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8"]
            if let path = try? hosted.startInspection() {
                server.environment?["PMX_VIEWPORT_SOCKET"] = path
                server.environment?["PMX_VIEWPORT_KEY"] = hosted.inspectionKey
            }
            server.currentDirectoryURL = data
            let output = Pipe()
            server.standardInput = input
            server.standardOutput = output
            server.terminationHandler = { _ in DispatchQueue.main.async {
                if self.quitting { NSApp.reply(toApplicationShouldTerminate: true) }
                else { self.failed() }
            } }
            try server.run()
            DispatchQueue.global().async {
                let line = output.fileHandleForReading.availableData
                let parts = String(decoding: line, as: UTF8.self).split(whereSeparator: \.isWhitespace)
                guard parts.count == 2, let canvas = Int(parts[0]), let url = URL(string: String(parts[1])), url.host == "127.0.0.1", let port = url.port else { return }
                DispatchQueue.main.async {
                    self.hosted.canvasPort = canvas
                    self.hosted.prepareLocalBoard()
                    self.home = URL(string: "http://127.0.0.1:\(port)/?app=pskoett.pmx.canvas")
                    self.hosted.localPort = port
                    self.web.load(URLRequest(url: url))
                }
            }
        } catch { failed() }
    }

    private func showLaunchView() {
        // WebKit has not loaded the board stylesheet yet. Use its last resolved colors.
        let palette = UserDefaults.standard.dictionary(forKey: "launchPalette") as? [String:String]
        let rgb = palette?["bg"].flatMap { Int($0.dropFirst(), radix: 16) } ?? 0xf6f7f9
        let background = NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                                 blue: CGFloat(rgb & 255) / 255, alpha: 1)
        window.backgroundColor = background
        web.underPageBackgroundColor = background
        let display = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        let frame = display?.frame ?? window.frame
        let rect = NSRect(x: frame.midX - 48, y: frame.midY - 48, width: 96, height: 96)
        let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.contentView = FocusField(frame: NSRect(origin: .zero, size: rect.size))
        splash = panel
        panel.orderFrontRegardless()
        hosted.onLaunchReady = { [weak self] in
            guard let self, !self.quitting else { return }
            self.window.ignoresMouseEvents = false
            self.window.alphaValue = 1
            self.window.makeKeyAndOrderFront(nil)
            self.dismissSplash()
        }
        perform(#selector(checkLaunch), with: nil, afterDelay: 60)
    }

    private func dismissSplash() {
        NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(checkLaunch), object: nil)
        hosted.onLaunchReady = nil
        splash?.orderOut(nil)
        splash?.contentView = nil
        splash = nil
    }

    @objc private func checkLaunch() {
        if splash != nil && !quitting { failed() }
    }

    @objc func boards() {
        if !signingIn && splash == nil { hosted.boards() }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let picker = NSOpenPanel()
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        picker.beginSheetModal(for: window) { result in completionHandler(result == .OK ? picker.urls : nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame != false, let url = action.request.url, let home else { decisionHandler(.allow); return }
        if url.scheme == home.scheme && url.host == home.host && url.port == home.port {
            if signingIn && url.path == "/" {
                signingIn = false
                decisionHandler(.cancel)
                web.load(URLRequest(url: home))
                return
            }
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if url.scheme == "https" && action.sourceFrame.isMainFrame { NSWorkspace.shared.open(url) }
        }
    }

    func failed() {
        dismissSplash()
        let alert = NSAlert()
        alert.messageText = "PMX Canvas couldn’t keep the local workspace running."
        alert.informativeText = "Quit and reopen the app. Your boards are saved in Application Support."
        alert.runModal()
        NSApp.terminate(nil)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        dismissSplash()
        guard server.isRunning else { return .terminateNow }
        quitting = true
        window.orderOut(nil)
        try? input.fileHandleForWriting.close()
        checkShutdown()
        return .terminateLater
    }
    func checkShutdown() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            guard self.server.isRunning else { return }
            let alert = NSAlert()
            alert.messageText = "PMX Canvas hasn’t finished saving and closing."
            alert.informativeText = "Check free disk space and write access to Application Support, then retry."
            alert.addButton(withTitle: "Retry")
            alert.runModal()
            if self.server.isRunning { self.server.terminate(); self.checkShutdown() }
        }
    }
}

let delegate = App()
let app = NSApplication.shared
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
