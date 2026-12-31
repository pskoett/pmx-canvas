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

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    let server = Process()
    let input = Pipe()
    let hosted = Workspaces()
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
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        let resources = Bundle.main.resourceURL!
        let data = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PMX Canvas Prototype")
        do {
            try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            server.executableURL = resources.appendingPathComponent("node")
            server.arguments = [resources.appendingPathComponent("launch.mjs").path]
            server.environment = ["HOME": NSHomeDirectory(), "PATH": resources.path + ":/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8"]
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
        let cover = NSView(frame: web.bounds)
        cover.autoresizingMask = [.width, .height]
        cover.wantsLayer = true
        cover.layer?.backgroundColor = NSColor(srgbRed: 246/255, green: 247/255, blue: 249/255, alpha: 1).cgColor
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        let title = NSTextField(labelWithString: "PMX Canvas")
        title.font = .systemFont(ofSize: 26, weight: .semibold)
        title.textColor = NSColor(srgbRed: 8/255, green: 21/255, blue: 36/255, alpha: 1)
        let status = NSTextField(labelWithString: "Opening your boards…")
        status.font = .systemFont(ofSize: 14)
        status.textColor = NSColor(srgbRed: 82/255, green: 100/255, blue: 119/255, alpha: 1)
        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.startAnimation(nil)
        let row = NSStackView(views: [spinner, status])
        let stack = NSStackView(views: [icon, title, row])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(stack)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 72), icon.heightAnchor.constraint(equalToConstant: 72),
            stack.centerXAnchor.constraint(equalTo: cover.centerXAnchor), stack.centerYAnchor.constraint(equalTo: cover.centerYAnchor)
        ])
        web.addSubview(cover)
        hosted.launchCover = cover
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak status] in
            status?.stringValue = "Still opening your boards…"
        }
        perform(#selector(checkLaunch), with: nil, afterDelay: 60)
    }

    @objc private func checkLaunch() {
        if hosted.launchCover?.superview != nil && !quitting { failed() }
    }

    @objc func boards() {
        if !signingIn { hosted.boards() }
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
        NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(checkLaunch), object: nil)
        let alert = NSAlert()
        alert.messageText = "PMX Canvas couldn’t keep the local workspace running."
        alert.informativeText = "Quit and reopen the app. Your boards are saved in Application Support."
        alert.runModal()
        NSApp.terminate(nil)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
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
