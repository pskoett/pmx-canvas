import Cocoa
import Network
import UniformTypeIdentifiers
import WebKit

private final class BoardSplit: NSView {
    override func layout() {
        super.layout()
        guard subviews.count == 2 else { return }
        let split = bounds.divided(atDistance: 400, from: .minXEdge)
        subviews[0].frame = bounds.width < 1024 ? bounds : split.remainder
        subviews[1].frame = split.slice
    }
}

// Never follow redirects with a browser session or send it to an identity provider.
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor final class Workspaces: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, NSMenuItemValidation {
    weak var local: WKWebView?
    weak var window: NSWindow?
    var onLaunchReady: (() -> Void)?
    private var preparedBoard: WKWebView?

    func prepareLocalBoard() {
        guard let canvasPort else { return }
        preparedBoard = boardView(WKWebViewConfiguration(), origin: "http://127.0.0.1:\(canvasPort)")
        preparedBoard?.loadHTMLString("", baseURL: nil)
    }

    var localPort: Int?
    var canvasPort: Int?
    let boardsButton = NSMenuItem(title: "Boards & connections", action: #selector(App.boards), keyEquivalent: "b")
    let chatButton = NSMenuItem(title: "Chat", action: #selector(toggleChat), keyEquivalent: "j")
    let sessionButton = NSMenuItem(title: "Pi session", action: #selector(openSession), keyEquivalent: "")
    private struct LocalSession: Equatable {
        let workspace: String
        let url: URL
        let board: String
        let link: String
        let canShare: Bool
    }
    private var audience = UUID().uuidString
    private var session: LocalSession? {
        didSet { if session != oldValue { audience = UUID().uuidString } }
    }
    private let policy = DesktopPolicy()
    private var localSessions: [String: LocalSession] = [:]
    private var localBoard: String?
    private var openPiWorkspace: String?
    private var pendingLinks = Set<String>()
    private var needsChoice = false
    private var choosingBoard: String?
    private var creatingChat: String?
    private var newChat: (workspace: String, link: String, reply: (Any?, String?) -> Void)?
    private var checkingChat = false
    private weak var signingIn: WKWebView?
    private var approval: (page: WKWebView, origin: String, callback: URL, state: String, cookie: String)?

    private var settingsURL: URL?
    private weak var paletteSource: WKWebView?
    private var radiusURL: URL?
    private var localName = LocalDisplayName()

    private func refreshLocalNames() {
        for page in pages where page.url?.port == canvasPort && page.url?.host == "127.0.0.1" {
            page.evaluateJavaScript("window.dispatchEvent(new Event('pmx-name-changed'))")
        }
    }

    lazy var accountButton: NSButton = {
        let button = NSButton(title: "Account ▾", target: self, action: #selector(accountMenu))
        button.isBordered = false
        button.frame.size = NSSize(width: 96, height: 28)
        button.isEnabled = false
        return button
    }()

    @objc private func accountMenu() {
        guard let page = current, let settingsURL, window?.attachedSheet == nil else { return }
        let menu = makeAccountMenu(page, settingsURL)
        let anchor = NSPoint(x: accountButton.bounds.width - menu.size.width, y: accountButton.bounds.maxY)
        menu.popUp(positioning: nil, at: anchor, in: accountButton)
    }

    private func makeAccountMenu(_ page: WKWebView, _ settingsURL: URL) -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        func add(_ title: String, _ action: Selector, _ url: URL? = nil) {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = self
            item.representedObject = url
        }
        add("Settings…", #selector(boards))
        add("Pi profile…", #selector(openSettings), settingsURL.appending(queryItems: [URLQueryItem(name: "modal", value: "pi.chrome.me")]))
        add("Pi settings…", #selector(piSettings))
        if let radiusURL {
            menu.addItem(.separator())
            add("Remote access…", #selector(openSettings), radiusURL)
        }
        if localBoard != nil || destination != nil {
            menu.addItem(.separator())
            menu.addItem(.sectionHeader(title: destination == nil ? "On this Mac" : (page.url?.host ?? "")))
            if destination != nil || localName.canRename {
                add(destination == nil ? "Change display name…" : "Manage account…", #selector(canvasIdentity))
            }
            add("Canvas settings…", #selector(canvasSettings))
        }
        return menu
    }

    private func paletteItems(_ page: WKWebView) -> [NSMenuItem] {
        var items = [boardsButton]
        if destination != nil || needsChoice || (session != nil && !sessionButton.isHidden) { items.append(chatButton) }
        if session != nil && !sessionButton.isHidden { items.append(sessionButton) }
        // Settings already opens Boards & connections. Omit separators and section titles too.
        if let settingsURL {
            items += makeAccountMenu(page, settingsURL).items.filter { $0.action != nil && $0.action != #selector(boards) }
        }
        return items
    }

    @objc private func canvasSettings() {
        current?.evaluateJavaScript("document.querySelector('button[aria-label=Settings]')?.click()", in: nil, in: .defaultClient, completionHandler: nil)
    }

    @objc private func canvasIdentity() {
        current?.evaluateJavaScript("document.querySelector('.human-name-button')?.click()", in: nil, in: .defaultClient, completionHandler: nil)
    }

    @objc func piSettings() {
        if let settingsURL { presentSettings(settingsURL) }
    }

    @objc private func openSettings(_ item: NSMenuItem) {
        if let url = item.representedObject as? URL { presentSettings(url) }
    }

    private func presentSettings(_ url: URL, sharing: LocalSession? = nil) {
        guard let window, let local, window.attachedSheet == nil else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = local.configuration.websiteDataStore
        if let sharing {
            let target = ["workspace": sharing.workspace, "board": sharing.board, "link": sharing.link]
            guard let data = try? JSONEncoder().encode(target) else { return }
            // Pin this sheet to the verified link, including through Roam's initial URL rewrite.
            config.userContentController.addUserScript(WKUserScript(
                source: "window.pmxBoardShare = \(String(decoding: data, as: UTF8.self));",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let width = min(920, window.frame.width - 32)
        let height = min(640, window.frame.height - 108)
        let page = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height), configuration: config)
        page.navigationDelegate = local.navigationDelegate
        page.uiDelegate = local.uiDelegate
        let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height + 44), styleMask: [.titled], backing: .buffered, defer: false)
        let done = NSButton(title: "Done", target: self, action: #selector(closeSettings))
        done.frame = NSRect(x: width - 92, y: height + 6, width: 80, height: 32)
        sheet.contentView?.addSubview(done)
        sheet.contentView?.addSubview(page)
        window.beginSheet(sheet)
        page.load(URLRequest(url: url))
    }

    @objc private func closeSettings(_ button: NSButton) {
        guard let sheet = button.window, let page = sheet.contentView?.subviews.compactMap({ $0 as? WKWebView }).first else { return }
        // Roam saves the profile on blur. A native Done click can destroy the web view before it gets that event.
        button.isEnabled = false
        page.callAsyncJavaScript("""
          const field = document.querySelector('[data-me-name-field]');
          if (!field) return true;
          field.blur();
          const deadline = Date.now() + 5000;
          do { await new Promise(resolve => setTimeout(resolve, 25)); }
          while (field.readOnly && Date.now() < deadline);
          return !field.readOnly && field.getAttribute('aria-invalid') !== 'true';
          """, arguments: [:], in: nil, in: .defaultClient) { [weak self] result in
            button.isEnabled = true
            if case .success(let saved) = result, saved as? Bool == false { return }
            self?.window?.endSheet(sheet)
        }
    }

    // Canvas and Roam never share a script bridge. Boards cannot supply settings URLs.
    private func boardView(_ config: WKWebViewConfiguration, origin: String) -> WKWebView {
        config.applicationNameForUserAgent = "PMXDesktop/1"
        let controller = config.userContentController
        if let canvasPort, origin == "http://127.0.0.1:\(canvasPort)" {
            controller.addScriptMessageHandler(self, contentWorld: .page, name: "pmxLocalName")
            // Opaque viewers can display drafts. Keep their sandbox and observe only
            // the presence of input, never its value, from WebKit's isolated world.
            controller.addUserScript(WKUserScript(source: """
              if (window === top) {
                addEventListener('message', e => {
                  if (e.data === 'pmx-private-frame') document.documentElement.setAttribute('data-private-frame', '');
                  if (e.data === 'pmx-viewer-navigated') {
                    for (const frame of document.querySelectorAll('.html-node-frame')) {
                      if (frame.contentWindow === e.source) frame.setAttribute('data-private-preview', '');
                    }
                  }
                });
              } else {
                if (location.href !== 'about:srcdoc') top.postMessage('pmx-viewer-navigated', '*');
                addEventListener('securitypolicyviolation', () => parent.postMessage('pmx-viewer-resource', '*'), true);
                for (const type of ['input','keydown','paste','drop','change'])
                  addEventListener(type, e => { if (e.isTrusted) top.postMessage('pmx-private-frame', '*'); }, true);
              }
              """, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
        }
        controller.addScriptMessageHandler(self, contentWorld: .defaultClient, name: "navigation")
        let script = """
        if (location.origin === \(String(reflecting: origin)) && location.pathname === '/') {
          const chat = document.createElement('button');
          chat.className = 'rail-btn';
          chat.dataset.railHint = 'Chat';
          chat.setAttribute('aria-label', 'Chat');
          chat.innerHTML = '<svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M5 3h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9l-5 3v-3a3 3 0 0 1-2-3V6a3 3 0 0 1 3-3Z"/></svg>';
          const back = document.createElement('button');
          back.className = 'top-bar-title';
          back.style.cssText = 'background:var(--c-panel-soft);color:var(--c-text);border:1px solid var(--c-line);border-radius:6px;padding:5px 9px;cursor:pointer';
          const place = location.protocol === 'https:' ? location.host : 'On this Mac';
          const param = location.protocol === 'https:' ? 'board' : 'visit';
          let displayed;
          const update = () => {
            const home = document.querySelector('.rail-brand')?.closest('button');
            if (home && home.getAttribute('aria-label') !== 'Boards & connections') {
              home.setAttribute('aria-label', 'Boards & connections');
              home.dataset.railHint = 'Boards & connections';
            }
            const title = document.querySelector('.board-switcher-button');
            const board = title?.dataset.currentBoard || '';
            if (param === 'visit' && displayed !== board) {
              displayed = board;
              window.webkit.messageHandlers.navigation.postMessage({board});
            }
            if (title) {
              const library = !!document.querySelector('.home-shell');
              if (home && location.hash === '#pmx-home') {
                history.replaceState(null,'','/');
                if (!library) home.click();
              }
              const caret = title.querySelector('.board-switcher-caret');
              if (caret && caret.textContent !== '‹') {
                caret.textContent = '‹';
                caret.style.cssText = 'order:-1;font-size:20px;line-height:1';
              }
              if (caret) caret.style.display = library ? 'none' : 'inline-flex';
              title.disabled = library;
              title.style.cursor = library ? 'default' : 'pointer';
              title.setAttribute('aria-label', library ? 'Home' : 'Show Home for ' + place);
              title.removeAttribute('aria-haspopup');
              title.removeAttribute('aria-expanded');
              const previous = sessionStorage.getItem('pmx-return');
              const card = library && previous && document.querySelector('.home-card[data-board-id="' + CSS.escape(previous) + '"]');
              if (card) {
                const label = 'Return to ' + card.querySelector('.home-card-name').textContent;
                if (back.textContent !== label) back.textContent = label;
                if (title.nextElementSibling !== back) title.after(back);
                back.onclick = () => location.assign('/?' + new URLSearchParams({[param]:previous}));
              } else back.remove();
            }
            if (home && window.linked && home.nextElementSibling !== chat) home.after(chat);
            if (!window.linked) chat.remove();
          };
          window.reportBoard = () => { displayed = undefined; update(); };
          window.setLinked = (value, audience, shareBoard, shareLink) => {
            window.linked = value;
            window.audience = audience;
            if (param === 'visit' && value) document.documentElement.dataset.pmxAudience = audience;
            else delete document.documentElement.dataset.pmxAudience;
            if (param === 'visit' && value && displayed) document.documentElement.dataset.pmxChatBoard = displayed;
            else delete document.documentElement.dataset.pmxChatBoard;
            window.shareLink = shareLink;
            if (param === 'visit' && shareBoard && displayed === shareBoard) document.documentElement.dataset.macShare = shareBoard;
            else delete document.documentElement.dataset.macShare;
            update();
          };
          if (param === 'visit') {
            // Only a foreground user gesture in the bundled workbench can dispatch once.
            // Neither SSE updates nor messages from embedded cards count as gestures.
            let gesture = 0, recipient;
            for (const type of ['click','keydown']) document.addEventListener(type, event => {
              if (event.isTrusted && window.linked) {
                gesture = performance.now() + 5000;
                recipient = window.audience;
              }
            }, true);
            window.addEventListener('pmx-agent-request', async event => {
              const item = JSON.parse(event.detail);
              let error = 'Reopen the linked board from Boards & connections and retry.';
              if (window.linked && displayed === item.board && recipient === item.audience && gesture > performance.now()) {
                gesture = 0;
                try { error = await window.webkit.messageHandlers.navigation.postMessage(item); }
                catch { error = 'Check Chat before retrying.'; }
              }
              window.dispatchEvent(new CustomEvent('pmx-agent-reply-' + item.id, {detail:error}));
            });
          }
          window.sendPalette = () => {
            const style = getComputedStyle(document.documentElement);
            const palette = {};
            for (const key of ['bg','panel','panel-soft','line','text','muted','accent','surface-hover']) {
              const value = style.getPropertyValue('--c-' + key).trim();
              if (/^(#[a-f0-9]{3,8}|rgba?\\([0-9., %]+\\))$/i.test(value)) palette[key] = value;
            }
            if (palette.bg && palette.text && palette.muted) window.webkit.messageHandlers.navigation.postMessage({palette});
          };
          new MutationObserver(window.sendPalette).observe(document.documentElement, {attributes:true, attributeFilter:['data-theme']});
          window.sendPalette();
          window.webkit.messageHandlers.navigation.postMessage('ready');
          new MutationObserver(update).observe(document.body, {childList:true, subtree:true, attributeFilter:['data-current-board']});
          update();
          // Keep the bridge isolated. Only real palette clicks and Enter can select a menu item.
          const runCommand = row => {
            if (row?.dataset.macCommand) window.webkit.messageHandlers.navigation.postMessage({command: row.dataset.macCommand});
          };
          document.addEventListener('keydown', event => {
            if (event.isTrusted && event.key === 'Enter' && event.target.matches('.command-palette-input')) {
              runCommand(event.target.closest('.command-palette').querySelector('.command-palette-item.selected'));
            }
          }, true);
          document.addEventListener('click', event => {
            if (!event.isTrusted) return;
            runCommand(event.target.closest('.command-palette-item'));
            const share = event.target.closest('.share-trigger');
            if (param === 'visit' && share && displayed && share.dataset.board === displayed && window.shareLink) {
              window.webkit.messageHandlers.navigation.postMessage({share: displayed, link: window.shareLink});
              return;
            }
            if (event.target.closest('.human-name-button')) {
              event.preventDefault(); event.stopImmediatePropagation();
              window.webkit.messageHandlers.navigation.postMessage('account');
              return;
            }
            const onChat = chat.contains(event.target);
            const home = document.querySelector('.rail-brand')?.closest('button');
            const title = event.target.closest('.board-switcher-button');
            if (!onChat && !home?.contains(event.target) && !title) return;
            event.preventDefault(); event.stopImmediatePropagation();
            if (title) {
              const previous = displayed || new URL(location.href).searchParams.get(param);
              if (previous) sessionStorage.setItem('pmx-return', previous);
              else sessionStorage.removeItem('pmx-return');
              home?.click(); return;
            }
            window.webkit.messageHandlers.navigation.postMessage(onChat ? 'chat' : 'boards');
          }, true);
        }
        """
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        let view = WKWebView(frame: .zero, configuration: config)
        view.underPageBackgroundColor = window?.backgroundColor
        return view
    }

    private func syncRail(_ page: WKWebView) {
        let items = paletteItems(page)
        let share = session?.canShare == true ? session : nil
        page.callAsyncJavaScript("""
            document.documentElement.dataset.macCommands = commands.join('|');
            window.setLinked?.(linked, audience, shareBoard, shareLink);
            """, arguments: ["commands": items.map(\.title), "linked": items.contains(chatButton), "audience": audience,
                             "shareBoard": share?.board ?? "", "shareLink": share?.link ?? ""], in: nil, in: .defaultClient)
    }

    private func revealAfterPaint(_ page: WKWebView) {
        guard onLaunchReady != nil else { return }
        let snapshot = WKSnapshotConfiguration()
        snapshot.rect = CGRect(x: 0, y: 0, width: 1, height: 1)
        snapshot.afterScreenUpdates = true
        page.takeSnapshot(with: snapshot) { [weak self] _, _ in
            guard let self, current === page else { return }
            onLaunchReady?()
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let approval, webView === approval.page, webView.url?.scheme == "http" {
            closeApproval()
            return
        }
        guard webView === current else { return }
        if onLaunchReady != nil, webView.url?.scheme != "about" {
            // Navigation can finish before the first board arrives. Reveal either
            // the mounted workbench or its actionable recovery screen.
            webView.callAsyncJavaScript("""
                const boot = document.getElementById('canvasBootstrap');
                if (!boot) return;
                await new Promise(resolve => {
                    const check = () => {
                        if (!boot.classList.contains('ready') && document.getElementById('canvasBootstrapActions')?.hidden) return;
                        observer.disconnect();
                        resolve();
                    };
                    const observer = new MutationObserver(check);
                    observer.observe(boot, {subtree:true, attributeFilter:['class','hidden']});
                    check();
                });
                """, arguments: [:], in: nil, in: .defaultClient) { [weak self] _ in
                guard let self, current === webView, !webView.isLoading else { return }
                revealAfterPaint(webView)
            }
        }
        syncRail(webView)
        if webView === signingIn, let url = webView.url,
           let origin = saved.keys.first(where: { url.absoluteString.hasPrefix($0 + "/") }),
           url.path == "/" || url.path == "/access" {
            Task {
                guard (try? await catalog(origin, store: webView.configuration.websiteDataStore)) != nil,
                      current === webView, signingIn === webView else { return }
                boards()
            }
        }
    }
    private var current: WKWebView? { window?.contentView as? WKWebView ?? window?.contentView?.subviews.first as? WKWebView }
    private var destination: (origin: String, board: String)?
    private var accounts: [String: String] = [:]
    private var chats = UserDefaults.standard.dictionary(forKey: "hostedChats") as? [String: String] ?? [:]
    private var chatKey: String?
    let inspectionKey = UUID().uuidString
    private var listener: NWListener?
    private var inspecting = false

    func startInspection() throws -> String {
        let path = NSTemporaryDirectory() + "pmx-" + UUID().uuidString.prefix(12)
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .unix(path: path)
        let server = try NWListener(using: parameters)
        server.newConnectionHandler = { connection in
            connection.start(queue: .main)
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) { connection.cancel() }
            func read(_ prefix: Data) {
                connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
                    guard let data, prefix.count + data.count <= 65536 else { connection.cancel(); return }
                    let bytes = prefix + data
                    if bytes.last != 10 { read(bytes); return }
                    Task { @MainActor in
                        guard let request = try? JSONDecoder().decode([String:String].self, from: bytes),
                              request["key"] == self.inspectionKey, let png = try? await self.inspect(request) else {
                            connection.cancel(); return
                        }
                        connection.send(content: png.base64EncodedData(), contentContext: .finalMessage,
                                        completion: .contentProcessed { _ in connection.cancel() })
                    }
                }
            }
            read(Data())
        }
        server.start(queue: .main)
        listener = server
        return path
    }

    private func inspect(_ request: [String:String]) async throws -> Data? {
        guard !inspecting, let window, let page = current, let split = window.contentView as? BoardSplit,
              let local, let session, let opening = chatKey, session.workspace == request["workspace"], session.link == request["link"],
              session.board == request["board"], let conversation = request["conversation"],
              let model = request["model"], let provider = request["provider"], let account = request["account"],
              let expected = request["expected"], let node = request["nodeId"] else { return nil }
        inspecting = true
        defer { inspecting = false }
        func matches() async throws -> Bool {
            let identity = try await local.evaluateJavaScript("JSON.parse(document.querySelector('[data-pmx-inspection]')?.dataset.pmxInspection || '[]')") as? [String]
            return identity == [session.workspace, session.board, conversation, model, account] &&
                self.session == session && chatKey == opening && creatingChat == nil && localBoard == session.board &&
                window.contentView === split && current === page && window.isVisible && !window.isMiniaturized &&
                NSApp.isActive && destination == nil && local.url?.port == localPort && local.url?.host == "127.0.0.1" &&
                page.url?.host == "127.0.0.1" && page.url?.port == canvasPort && page.url?.path == "/" && !page.isLoading
        }
        guard try await matches(), window.attachedSheet == nil else { return nil }
        let script = """
          const area = document.querySelector('.canvas-viewport');
          window.pmxShot = await area?.prepareCapture?.(board, expected, node);
          return window.pmxShot?.rect;
          """
        guard let box = try await page.callAsyncJavaScript(script, arguments: ["board": session.board, "expected": expected, "node": node], in: nil, contentWorld: .page) as? [CGFloat], box.count == 4 else { return nil }
        defer { page.evaluateJavaScript("window.pmxShot?.restore(); delete window.pmxShot", completionHandler: nil) }
        let config = WKSnapshotConfiguration()
        let covered = page.convert(local.bounds, from: local).intersection(page.bounds)
        let visible = page.bounds.divided(atDistance: covered.isNull ? 0 : covered.maxX, from: .minXEdge).remainder
        config.rect = CGRect(x: box[0], y: box[1], width: box[2], height: box[3]).intersection(visible)
        guard !config.rect.isEmpty else { return nil }
        config.snapshotWidth = NSNumber(value: min(config.rect.width, 1440) / (window.backingScaleFactor))
        let image = try await page.takeSnapshot(configuration: config)
        guard try await page.evaluateJavaScript("window.pmxShot?.finish()") as? Bool == true,
              try await matches(), let tiff = image.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]), png.count <= 3_000_000 else { return nil }
        let alert = NSAlert()
        alert.messageText = "Share this board image?"
        alert.informativeText = "\(session.board)\nSend once to \(model) at \(provider) in this chat. Chat readers can see the reply."
        let preview = NSImageView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
        preview.image = image
        preview.imageScaling = .scaleProportionallyUpOrDown
        alert.accessoryView = preview
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Share once")
        let deadline = Date().addingTimeInterval(45)
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) { [weak alert] in
            if let sheet = alert?.window, sheet.sheetParent === window { window.endSheet(sheet, returnCode: .cancel) }
        }
        guard await alert.beginSheetModal(for: window) == .alertSecondButtonReturn, Date() < deadline,
              try await matches(), try await page.evaluateJavaScript("window.pmxShot?.current()") as? Bool == true else { return nil }
        return png
    }
    private var saved = UserDefaults.standard.dictionary(forKey: "workspaces") as? [String: String] ?? [:]
    private var pages: [WKWebView] = []
    private var hostedPages: [String: [WKWebView]] = [:]
    private var sessions: [String: String] = [:]
    private var location: NSKeyValueObservation?
    private var catalogs: [String: [[String: String]]] = [:]
    private let client: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 8
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()

    private func store(_ origin: String) -> WKWebsiteDataStore {
        WKWebsiteDataStore(forIdentifier: UUID(uuidString: saved[origin]!)!)
    }

    private func sessionCookie(_ origin: String, store: WKWebsiteDataStore) async -> HTTPCookie? {
        let url = URL(string: origin)!
        let cookies = await store.httpCookieStore.allCookies()
        return cookies.first(where: { $0.name == "__Host-pmx-session" && $0.domain == url.host && $0.isSecure })
    }

    private func catalog(_ origin: String, store: WKWebsiteDataStore) async throws -> [[String: String]] {
        guard let session = await sessionCookie(origin, store: store) else {
            throw URLError(.userAuthenticationRequired)
        }
        var request = URLRequest(url: URL(string: origin + "/access?format=json")!)
        request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: [session])
        let (data, response) = try await client.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let access = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let boards = access["boards"] as? [[String: Any]] else { throw URLError(.badServerResponse) }
        guard await sessionCookie(origin, store: store)?.value == session.value,
              saved[origin] == store.identifier?.uuidString else { throw URLError(.cancelled) }
        if let previous = sessions[origin], previous != session.value { forget(origin) }
        sessions[origin] = session.value
        accounts[origin] = access["principal"] as? String
        let rows: [[String: String]] = boards.compactMap { board in
            guard let id = board["id"] as? String, let name = board["name"] as? String,
                  let role = board["level"] as? String, ["edit", "read", "comment"].contains(role) else { return nil }
            return ["id": id, "name": name, "role": role]
        }
        let previous = catalogs.updateValue(rows, forKey: origin)
        hostedPages[origin]?.removeAll { page in
            guard let url = page.url, let board = boardID(url, origin: origin),
                  let role = rows.first(where: { $0["id"] == board })?["role"] else { return page !== current }
            return page !== current && previous?.first(where: { $0["id"] == board })?["role"] != role
        }
        return rows
    }

    private func resolveLocal(_ page: WKWebView) {
        guard current === page, destination == nil else { return }
        guard let url = page.url, url.scheme == "http", url.host == "127.0.0.1", url.port == canvasPort, url.path == "/" else {
            if session != nil { closeChat(); session = nil; sessionButton.isHidden = true }
            needsChoice = false
            localBoard = nil
            return
        }
        let visits = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.filter { $0.name == "visit" } ?? []
        let defaults = UserDefaults.standard
        if let request = newChat, let previous = session, localSessions[previous.workspace] == previous,
           previous.board == localBoard, visits.isEmpty || (visits.count == 1 && visits[0].value == previous.board),
           let created = localSessions[request.workspace], created.board == previous.board, created.link == request.link {
            creatingChat = nil
            newChat = nil
            defaults.set([created.workspace, created.link], forKey: "localChat.\(created.board)")
            choosingBoard = created.board
            request.reply(true, nil)
        }
        // Only an explicit choice or New Chat identifies an audience. Never redirect a stale choice.
        let choice = creatingChat != nil ? session.map { [$0.workspace, $0.link] } : localBoard.flatMap { defaults.stringArray(forKey: "localChat.\($0)") }
        let selection = policy.local(board: localBoard ?? "", visits: visits.map { $0.value ?? "" },
            sessions: localSessions.values.map { ["workspace": $0.workspace, "board": $0.board, "link": $0.link] },
            pending: pendingLinks.map { defaults.stringArray(forKey: "localLink.\($0)")?.first ?? "" }, choice: choice)
        let next = selection?["workspace"].flatMap { localSessions[$0] }
        needsChoice = selection?["state"] == "choose"
        if session != next { closeChat() }
        session = next
        sessionButton.isHidden = next == nil
        if let board = localBoard, next != nil || needsChoice {
            defaults.set(["board": board], forKey: "lastCanvas")
        }
        syncRail(page)
        if let next, choosingBoard == next.board {
            choosingBoard = nil
            toggleChat()
        }
    }

    private func showLocal(_ board: String) {
        guard let canvasPort, let local else { return }
        let target = URL(string: "http://127.0.0.1:\(canvasPort)/?visit=\(board)")!
        let match = pages.first { $0.url == target }
        let view = match ?? preparedBoard ?? boardView(WKWebViewConfiguration(), origin: "http://127.0.0.1:\(canvasPort)")
        preparedBoard = nil
        view.navigationDelegate = self
        view.uiDelegate = local.uiDelegate
        show(view, title: "PMX Canvas · On this Mac")
        location = view.observe(\.url, options: [.initial, .new]) { [weak self] page, _ in
            Task { @MainActor in
                guard let self, self.current === page else { return }
                self.resolveLocal(page)
            }
        }
        if match == nil { pages.append(view); view.load(URLRequest(url: target)) }
        else {
            view.evaluateJavaScript("window.reportBoard?.()", in: nil, in: .defaultClient, completionHandler: nil)
        }
    }

    private var started = false
    private func resumeBoard() async {
        defer { if let local, current === local { revealAfterPaint(local) } }
        guard let last = UserDefaults.standard.dictionary(forKey: "lastCanvas") as? [String:String],
              let board = last["board"], let local, let canvasPort else { return }
        if let origin = last["origin"] {
            guard saved[origin] != nil else { return }
            let rows = try? await catalog(origin, store: store(origin))
            guard current === local, onLaunchReady != nil else { return }
            if accounts[origin] == last["account"], rows?.contains(where: { $0["id"] == board }) == true {
                open(origin, board: board)
            } else {
                local.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('pmx-unavailable',{detail:origin}))",arguments:["origin":origin],in:nil,in:.page)
            }
        } else if board.range(of: "^[a-zA-Z0-9_-]+$", options: .regularExpression) != nil {
            guard let (_,response) = try? await client.data(from:URL(string:"http://127.0.0.1:\(canvasPort)/api/canvas/boards/\(board)")!),
                  current === local, onLaunchReady != nil else { return }
            if (response as? HTTPURLResponse)?.statusCode == 200 {
                showLocal(board)
            } else if (response as? HTTPURLResponse)?.statusCode == 404 {
                let view = preparedBoard ?? boardView(WKWebViewConfiguration(),origin:"http://127.0.0.1:\(canvasPort)")
                preparedBoard = nil
                pages.append(view)
                view.navigationDelegate = self
                view.uiDelegate = local.uiDelegate
                show(view,title:"PMX Canvas · On this Mac")
                view.load(URLRequest(url:URL(string:"http://127.0.0.1:\(canvasPort)/#pmx-home")!))
            }
        }
    }

    private func applyPalette(_ palette: [String:String]) {
        local?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('pmx-palette', {detail: palette}))", arguments: ["palette": palette], in: nil, in: .page)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let source = message.frameInfo.securityOrigin
        if message.name == "pmxLocalName", message.frameInfo.isMainFrame,
           source.protocol == "http", source.host == "127.0.0.1", source.port == canvasPort,
           message.frameInfo.request.url?.path == "/", let page = message.webView, pages.contains(page) {
            if page === current, let raw = message.body as? String, localName.saveFallback(raw) {
                refreshLocalNames()
            }
            replyHandler(localName.label, nil); return
        }
        if message.name == "navigation", message.frameInfo.isMainFrame,
           let page = message.webView as? RoamView, let enabled = message.body as? Bool {
            page.canSearchBoard = enabled
            replyHandler(true, nil); return
        }
        // Settings replaces the board in the window. Keep listening only to that board's colors.
        if message.name == "navigation", message.frameInfo.isMainFrame, let page = message.webView,
           let palette = (message.body as? [String:[String:String]])?["palette"] {
            if page === paletteSource {
                UserDefaults.standard.set(palette, forKey: "launchPalette")
                applyPalette(palette)
            }
            replyHandler(true, nil); return
        }
        if message.name == "navigation", let page = message.webView, page === current, message.frameInfo.isMainFrame {
            if let request = message.body as? [String:String], let board = request["share"] {
                guard source.protocol == "http", source.host == "127.0.0.1", source.port == canvasPort,
                      page.url?.path == "/", localBoard == board, let session, session.canShare,
                      session.board == board, session.link == request["link"] else { replyHandler(false, nil); return }
                presentSettings(session.url, sharing: session)
                replyHandler(true, nil); return
            }
            if var item = message.body as? [String:String], let id = item["id"] {
                if creatingChat != nil {
                    replyHandler("Wait for New Chat to finish, then retry.", nil); return
                }
                if needsChoice {
                    replyHandler("Choose a conversation in Chat, then retry.", nil); return
                }
                guard let local, let session, !sessionButton.isHidden,
                      source.protocol == "http", source.host == "127.0.0.1", source.port == canvasPort,
                      page.url?.path == "/", page.url?.query == nil || page.url?.query == "visit=\(session.board)",
                      localBoard == session.board, item["board"] == session.board, item["audience"] == audience,
                      id.count <= 150, let text = item["message"], text.utf8.count <= 64000 else {
                    replyHandler("Open the linked board and retry with a shorter message.", nil); return
                }
                item["workspace"] = session.workspace
                item["link"] = session.link
                if chatKey == nil { toggleChat() }
                local.callAsyncJavaScript("""
                    return await new Promise(resolve => {
                      const controller = new AbortController();
                      const timeout = setTimeout(() => { controller.abort(); resolve('Check Chat before retrying.'); }, 15000);
                      const finish = error => { clearTimeout(timeout); resolve(error); };
                      window.dispatchEvent(new CustomEvent('pmx-send', { detail: {...item, finish, signal:controller.signal} }));
                    });
                    """, arguments: ["item":item], in:nil, in:.page) { result in
                        replyHandler((try? result.get()) as? String ?? "Check Chat before retrying.",nil)
                    }
                return
            }
            if source.protocol == "http", source.host == "127.0.0.1", source.port == canvasPort,
               let board = (message.body as? [String:String])?["board"] {
                localBoard = board.isEmpty ? nil : board
                resolveLocal(page)
            } else if let command = (message.body as? [String:String])?["command"] {
                if let item = paletteItems(page).first(where: { $0.title == command }), let action = item.action {
                    NSApp.sendAction(action, to: item.target, from: item)
                }
            }
            switch message.body as? String {
            case "ready": syncRail(page)
            case "chat": toggleChat()
            case "account": accountMenu()
            case "boards": boards()
            default: break
            }
            replyHandler(true, nil); return
        }
        guard message.name == "pmxWorkspace", message.webView === local, message.frameInfo.isMainFrame, source.protocol == "http",
              source.host == "127.0.0.1", source.port == localPort,
              let body = message.body as? [String: String], let action = body["action"] else {
            replyHandler(nil, "Unavailable outside PMX."); return
        }
        if action == "settingsLinks" {
            if let palette = UserDefaults.standard.dictionary(forKey: "launchPalette") as? [String:String] {
                applyPalette(palette)
            }
            if localName.update(owner: body["profileOwner"] ?? "", profile: body["profile"] ?? "") {
                refreshLocalNames()
                if let current, pages.contains(current) { syncRail(current) }
            }
            func link(_ key: String) -> URL? {
                guard let path = body[key], !path.isEmpty, let url = URL(string: path, relativeTo: local?.url)?.absoluteURL,
                      url.scheme == "http", url.host == "127.0.0.1", url.port == localPort else { return nil }
                return url
            }
            settingsURL = link("settings")
            radiusURL = link("radius")
            accountButton.isEnabled = settingsURL != nil
            if settingsURL != nil && !started {
                started = true
                Task { await resumeBoard() }
            }
            replyHandler(true, nil); return
        }
        if action == "piSettings", current === local { piSettings(); replyHandler(true, nil); return }
        if action == "list" { replyHandler(saved.keys.sorted(), nil); return }
        if action == "chats" { replyHandler(Array(chats.values), nil); return }
        if action == "closeChat" {
            if chatKey != nil { toggleChat() }
            replyHandler(true, nil); return
        }
        if action == "newLocalChat" {
            guard let page = current, let session, let chatKey, body["key"] == chatKey,
                  destination == nil, localBoard == session.board, body["board"] == session.board,
                  body["previous"] == session.workspace, let id = body["request"], newChat == nil else {
                replyHandler(nil, "The conversation changed. Open Chat again."); return
            }
            if body["cancel"] != nil, creatingChat == id {
                creatingChat = nil
                resolveLocal(page)
                replyHandler(true, nil)
            } else if let workspace = body["workspace"], let link = body["link"], creatingChat == id {
                newChat = (workspace, link, replyHandler)
                resolveLocal(page)
                // Only time out discovery once Roam has finished creating the session.
                guard creatingChat == id else { return }
                Task {
                    try? await Task.sleep(for: .seconds(15))
                    guard creatingChat == id else { return }
                    creatingChat = nil
                    newChat?.reply(nil, "Check the new chat in Boards & connections.")
                    newChat = nil
                    resolveLocal(page)
                }
            } else if body["workspace"] == nil, body["cancel"] == nil, creatingChat == nil {
                // After interruption only the original sole link may still open automatically.
                // This never elects it over a second match or replaces an explicit choice.
                let pref = "localChat.\(session.board)"
                if UserDefaults.standard.object(forKey: pref) == nil {
                    UserDefaults.standard.set(["sole", session.workspace, session.link], forKey: pref)
                }
                creatingChat = id
                replyHandler(true, nil)
            } else {
                replyHandler(nil, "Check the new chat in Boards & connections.")
            }
            return
        }
        if action == "saveChat", let key = body["key"], let workspace = body["workspace"] {
            guard !workspace.isEmpty, !chats.values.contains(workspace), localSessions[workspace] == nil,
                  (chats[key] ?? "") == body["previous"],
                  ((destination != nil && chatKey == key) || accounts.keys.contains(where: { hostedSelection($0)?["projectKey"] == key })) else {
                replyHandler(nil, "Reopen chat to continue."); return
            }
            chats[key] = workspace
            UserDefaults.standard.set(chats, forKey: "hostedChats")
            replyHandler(true, nil); return
        }
        if action == "roster", let ids = body["workspaces"] {
            let live = Set(ids.split(separator: ",").map(String.init))
            pendingLinks.formIntersection(live)
            localSessions = localSessions.filter { live.contains($0.key) }
            if let openPiWorkspace, !live.contains(openPiWorkspace) { boards() }
            if let page = current { resolveLocal(page) }
            replyHandler(true, nil); return
        }
        if action == "binding", let workspace = body["workspace"], let board = body["board"], let link = body["link"],
           let href = body["href"], let url = URL(string: href), url.scheme == "http", url.host == "127.0.0.1", url.port == localPort {
            if body["state"] == "ready" { pendingLinks.remove(workspace) } else { pendingLinks.insert(workspace) }
            // A replacement link must not inherit the previous board's transcript.
            let key = "localLink.\(workspace)"
            let defaults = UserDefaults.standard
            let identity = [board, link]
            if !board.isEmpty && defaults.stringArray(forKey: key) == nil {
                // Older installs only recorded the board of the last opened workspace.
                let last = defaults.dictionary(forKey: "lastCanvas") as? [String: String]
                let original = last?["workspace"] == workspace ? last?["board"] : nil
                defaults.set([original ?? board, link], forKey: key)
            }
            if defaults.stringArray(forKey: key) == identity {
                localSessions[workspace] = LocalSession(workspace: workspace, url: url, board: board, link: link,
                                                        canShare: body["share"] == "owner")
            } else {
                localSessions.removeValue(forKey: workspace)
                if openPiWorkspace == workspace { boards() }
            }
            if let page = current { resolveLocal(page) }
            replyHandler(true, nil); return
        }
        if action == "local", let href = body["href"], let url = URL(string: href),
           url.scheme == "http", url.host == "127.0.0.1", url.port == localPort, let local {
            if let board = body["board"], let workspace = body["workspace"],
               board.range(of: "^[a-zA-Z0-9_-]+$", options: .regularExpression) != nil {
                if let link = body["link"] {
                    guard current === local, let match = localSessions[workspace], match.board == board, match.link == link,
                          choosingBoard == nil || choosingBoard == board else {
                        replyHandler(nil, "The board link changed. Choose a conversation again."); return
                    }
                    UserDefaults.standard.set([workspace, link], forKey: "localChat.\(board)")
                }
                showLocal(board)
            } else {
                openPi(url, local: local)
            }
            replyHandler(true, nil); return
        }
        guard let address = body["origin"], let url = URL(string: address, encodingInvalidCharacters: false),
              let host = url.host(percentEncoded: true), !host.isEmpty, !host.contains("%"), url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.path.isEmpty || url.path == "/",
              url.scheme == "https", url.port.map({ (1...65535).contains($0) }) ?? true else {
            replyHandler(nil, "Enter the HTTPS address of your PMX workspace, without a path or query."); return
        }
        let origin = "https://" + host.lowercased() + (url.port.flatMap { $0 == 443 ? nil : ":\($0)" } ?? "")
        if action == "connect" {
            let previous = saved[origin]
            Task {
                do {
                    let (data, response) = try await client.data(from: url.appendingPathComponent("health"))
                    guard saved[origin] == previous else { replyHandler(nil, "Connection changed."); return }
                    guard (response as? HTTPURLResponse)?.statusCode == 200,
                          let health = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                          health["configured"] as? Bool == true, health["ok"] as? Bool == true else { throw URLError(.badServerResponse) }
                    if saved[origin] == nil {
                        saved[origin] = UUID().uuidString
                        UserDefaults.standard.set(saved, forKey: "workspaces")
                    }
                    open(origin, board: nil)
                    replyHandler(origin, nil)
                } catch { replyHandler(nil, "Cannot reach a configured PMX workspace at this address.") }
            }
            return
        }
        guard let id = saved[origin] else { replyHandler(nil, "Workspace disconnected."); return }
        switch action {
        case "authorize":
            guard let cookie = sessions[origin],
                  let project = hostedSelection(origin)?["project"], !project.isEmpty, project == body["project"],
                  let href = body["href"], href.hasPrefix(origin + "/oauth/authorize?"),
                  let url = URL(string: href), let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                  query.first(where: { $0.name == "client_id" })?.value == "https://pi.dev/oauth/client.json",
                  let redirect = query.first(where: { $0.name == "redirect_uri" })?.value,
                  let callback = URL(string: redirect), callback.scheme == "http", callback.host == "127.0.0.1",
                  callback.path == "/callback", let port = callback.port, port > 1023, port != localPort, port != canvasPort,
                  let state = query.first(where: { $0.name == "state" })?.value, !state.isEmpty,
                  let window, window.attachedSheet == nil else { replyHandler(nil, "Reopen the workspace and retry sign-in."); return }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = store(origin)
            let page = WKWebView(frame: NSRect(x: 0, y: 0, width: 560, height: min(580, window.frame.height - 100)), configuration: config)
            page.navigationDelegate = self
            let height = page.frame.height
            let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: height + 44), styleMask: [.titled], backing: .buffered, defer: false)
            let host = NSTextField(labelWithString: url.host ?? origin)
            host.frame = NSRect(x: 16, y: height + 12, width: 430, height: 20)
            let cancel = NSButton(title: "Cancel", target: self, action: #selector(closeApproval))
            cancel.keyEquivalent = "\u{1b}"
            cancel.frame = NSRect(x: 460, y: height + 6, width: 90, height: 32)
            sheet.contentView?.addSubview(host)
            sheet.contentView?.addSubview(cancel)
            sheet.contentView?.addSubview(page)
            approval = (page, origin, callback, state, cookie)
            window.beginSheet(sheet) { _ in replyHandler(true, nil) }
            page.load(URLRequest(url: url))
        case "boards":
            let data = store(origin)
            Task {
                do {
                    let rows = try await catalog(origin, store: data)
                    guard saved[origin] == id, let key = hostedSelection(origin)?["projectKey"] else { throw URLError(.cancelled) }
                    let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                        .appendingPathComponent("PMX Canvas Prototype/Hosted/" + key.replacingOccurrences(of: "/", with: "_"))
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    let skills = folder.appendingPathComponent(".pi/skills/working-on-canvas")
                    try FileManager.default.createDirectory(at: skills, withIntermediateDirectories: true)
                    let guide = Bundle.main.resourceURL!.appendingPathComponent("working-on-canvas/SKILL.md")
                    try Data(contentsOf: guide).write(to: skills.appendingPathComponent("SKILL.md"), options: .atomic)
                    replyHandler(["boards": rows, "key": key, "project": chats[key] ?? "", "folder": folder.path], nil)
                } catch {
                    if saved[origin] == id { catalogs.removeValue(forKey: origin) }
                    replyHandler(nil, "Open workspace to sign in or reconnect.")
                }
            }
        case "open":
            guard let board = body["board"] else { open(origin, board: nil); replyHandler(true, nil); return }
            let data = store(origin)
            Task {
                do {
                    let rows = try await catalog(origin, store: data)
                    guard saved[origin] == id, window?.contentView === local,
                          let key = hostedSelection(origin)?["projectKey"], key == body["key"],
                          rows.contains(where: { $0["id"] == board }) else { throw URLError(.cancelled) }
                    open(origin, board: board)
                    replyHandler(true, nil)
                } catch { replyHandler(nil, "Board unavailable.") }
            }
        case "disconnect":
            let data = store(origin)
            forget(origin)
            saved.removeValue(forKey: origin)
            UserDefaults.standard.set(saved, forKey: "workspaces")
            data.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
                replyHandler(true, nil)
            }
        default: replyHandler(nil, "Unknown workspace action.")
        }
    }

    @objc private func openSession() {
        if let session, let local {
            openPi(session.url, local: local)
            openPiWorkspace = session.workspace
        }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action != #selector(search) { return true }
        guard let current, current !== local, current !== signingIn, window?.attachedSheet == nil else { return false }
        if let page = current as? RoamView { return page.canSearchBoard }
        if let (origin, board) = destination {
            return catalogs[origin]?.first(where: { $0["id"] == board })?["role"] == "edit"
        }
        return true
    }

    @objc func search() {
        guard let page = current else { return }
        // Chat may own keyboard focus in a separate web view or outside the sandboxed board.
        window?.makeFirstResponder(page)
        let script = page is RoamView ? """
            const board = document.querySelector('iframe[title="PMX Canvas"]');
            board?.focus();
            board?.contentWindow.postMessage({pmxSearch: true}, '*');
            """ : "document.dispatchEvent(new KeyboardEvent('keydown', {key:'k', metaKey:true, bubbles:true}));"
        page.callAsyncJavaScript(script, arguments: [:], in: nil, in: .defaultClient)
    }

    @objc private func closeApproval() {
        guard let page = approval?.page, let sheet = page.window else { return }
        approval = nil
        page.stopLoading()
        window?.endSheet(sheet)
    }

    private func openPi(_ url: URL, local: WKWebView) {
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "PMXDesktop/1"
        config.websiteDataStore = local.configuration.websiteDataStore
        // A Pi session has no access to the workspace management bridge.
        config.userContentController.addScriptMessageHandler(self, contentWorld: .defaultClient, name: "navigation")
        config.userContentController.addUserScript(WKUserScript(source: """
        let searchable;
        new MutationObserver(() => {
          const frame = document.querySelector('iframe[title="PMX Canvas"]');
          const enabled = !!frame && frame.src.includes('#edit');
          if (searchable === enabled) return;
          searchable = enabled;
          window.webkit.messageHandlers.navigation.postMessage(enabled);
        }).observe(document, {childList:true, subtree:true, attributeFilter:['src']});
        document.addEventListener('click', event => {
          if (!event.isTrusted || !event.target.closest('[data-account]')) return;
          event.preventDefault(); event.stopImmediatePropagation();
          window.webkit.messageHandlers.navigation.postMessage('account');
        }, true);
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        // Roam resolves /at/w/<session> into /w/<ancestors>/<session> on arrival.
        let match = pages.first { page in
            guard let current = page.url, current.port == localPort else { return false }
            return current == url || (current.path.hasPrefix("/w/") && current.query == url.query &&
                current.lastPathComponent == url.lastPathComponent)
        }
        let view = match ?? RoamView(frame: .zero, configuration: config)
        view.navigationDelegate = local.navigationDelegate
        view.uiDelegate = local.uiDelegate
        show(view, title: "PMX Canvas · On this Mac")
        if match == nil { pages.append(view); view.load(URLRequest(url: url)) }
    }

    private func forget(_ origin: String) {
        sessions.removeValue(forKey: origin)
        accounts.removeValue(forKey: origin)
        catalogs.removeValue(forKey: origin)
        for view in hostedPages.removeValue(forKey: origin) ?? [] {
            if current === view { boards() }
            view.stopLoading()
        }
    }

    private func boardID(_ url: URL, origin: String) -> String? {
        guard url.absoluteString.hasPrefix(origin + "/?") else { return nil }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "board" })?.value
    }

    private func open(_ origin: String, board: String?) {
        var target = URLComponents(string: origin)!
        target.path = "/"
        if let board { target.queryItems = [URLQueryItem(name: "board", value: board)] }
        let url = target.url!
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store(origin)
        // Hosted navigation can change boards inside a page. Reuse only the actual destination.
        let matching = hostedPages[origin]?.first { page in
            guard let current = page.url, let board else { return false }
            return boardID(current, origin: origin) == board
        }
        let view = matching ?? boardView(config, origin: origin)
        view.navigationDelegate = self
        show(view, title: origin)
        if board == nil { signingIn = view }
        location = view.observe(\.url, options: [.initial, .new]) { [weak self] page, _ in
            Task { @MainActor in self?.updateTitle(page, origin: origin) }
        }
        if matching == nil {
            hostedPages[origin, default: []].append(view)
            view.load(URLRequest(url: url))
        }
    }

    private func updateTitle(_ view: WKWebView, origin: String) {
        guard current === view, let url = view.url, let host = url.host else { return }
        let board = boardID(url, origin: origin)
        if destination?.board != board { closeChat() }
        destination = board.map { (origin, $0) }
        syncRail(view)
        let server = host + (url.port.map { ":\($0)" } ?? "")
        window?.title = server
        guard let id = board,
              let row = catalogs[origin]?.first(where: { $0["id"] == id }), let name = row["name"],
              let role = ["read":"View only", "comment":"Can comment", "edit":"Can edit"][row["role"] ?? ""] else { return }
        if let account = accounts[origin] {
            UserDefaults.standard.set(["origin":origin,"account":account,"board":id],forKey:"lastCanvas")
        }
        window?.title = "\(server) · \(role) · \(name)"
    }

    private func hostedSelection(_ origin: String, board: String = "") -> [String:String]? {
        guard let id = saved[origin], let account = accounts[origin] else { return nil }
        return policy.hosted(store: id, account: account, board: board, chats: chats)
    }

    @objc func toggleChat() {
        guard let view = current else { return }
        if chatKey != nil {
            closeChat()
            resolveLocal(view)
            return
        }
        if needsChoice, let board = localBoard {
            boards()
            choosingBoard = board
            local?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('pmx-choose',{detail:board}))", arguments: ["board": board], in: nil, in: .page)
            return
        }
        if let session, !sessionButton.isHidden {
            presentChat(view, key: UUID().uuidString, origin: "", board: session.board, workspace: session.workspace, link: session.link)
            return
        }
        guard let (origin, board) = destination, !checkingChat else { return }
        checkingChat = true
        Task {
            defer { checkingChat = false }
            guard let rows = try? await catalog(origin, store: view.configuration.websiteDataStore),
                  current === view, destination?.board == board, let url = view.url, boardID(url, origin: origin) == board,
                  rows.contains(where: { $0["id"] == board }), let selection = hostedSelection(origin, board: board) else {
                if current === view, destination?.board == board, let window {
                    let alert = NSAlert()
                    alert.messageText = "Couldn’t confirm access to this board."
                    alert.informativeText = "Retry Chat or sign in again from Boards & connections → Connection settings."
                    await alert.beginSheetModal(for: window)
                }
                return
            }
            guard let project = selection["project"], let key = selection["key"], !key.isEmpty else { boards(); return }
            updateTitle(view, origin: origin)
            presentChat(view, key: key, origin: origin, board: board, workspace: selection["workspace"] ?? "", project: project)
        }
    }

    private func presentChat(_ view: WKWebView, key: String, origin: String, board: String, workspace: String, project: String = "", link: String = "") {
        guard let local, let window else { return }
        chatKey = key
        let split = BoardSplit(frame: view.frame)
        window.contentView = split
        split.addSubview(view)
        split.addSubview(local)
        split.needsLayout = true
        let info = ["key": key, "origin": origin, "board": board, "workspace": workspace, "project": project, "link": link]
        local.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('pmx-chat', {detail: info}))", arguments: ["info": info], in: nil, in: .page)
        view.evaluateJavaScript("window.sendPalette?.()", in: nil, in: .defaultClient, completionHandler: nil)
    }

    private func closeChat() {
        guard chatKey != nil, let view = current else { return }
        creatingChat = nil
        newChat?.reply(nil, "Chat closed. Choose the conversation in Boards & connections.")
        newChat = nil
        chatKey = nil
        local?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('pmx-chat'))")
        local?.removeFromSuperview()
        view.removeFromSuperview()
        window?.contentView = view
        window?.makeFirstResponder(view)
    }

    private func show(_ view: WKWebView, title: String) {
        closeChat()
        destination = nil
        session = nil
        needsChoice = false
        localBoard = nil
        openPiWorkspace = nil
        sessionButton.isHidden = true
        signingIn = nil
        location = nil
        window?.title = title
        window?.contentView = view
        window?.makeFirstResponder(view)
        if view !== local {
            paletteSource = view
            if view.url != nil {
                view.evaluateJavaScript("window.sendPalette?.()", in: nil, in: .defaultClient, completionHandler: nil)
            }
        }
    }

    @objc func boards() {
        guard let local, let localPort else { return }
        show(local, title: "PMX Canvas · Boards & connections")
        revealAfterPaint(local)
        let home = URL(string: "http://127.0.0.1:\(localPort)/?app=pskoett.pmx.canvas")!
        if local.url != home { local.load(URLRequest(url: home)); return }
        choosingBoard = nil
        local.evaluateJavaScript("window.dispatchEvent(new Event('pmx-choose')); window.dispatchEvent(new Event('focus'))")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        if webView === approval?.page { closeApproval(); return }
        for origin in hostedPages.keys { hostedPages[origin]?.removeAll { $0 === webView } }
        guard let window = webView.window else { return }
        onLaunchReady?()
        let alert = NSAlert()
        alert.messageText = "Couldn’t open the workspace."
        alert.informativeText = "Check your connection and try again from File → Boards & connections."
        alert.beginSheetModal(for: window) { _ in self.boards() }
    }

    private func saveExport(_ url: URL, in window: NSWindow) async {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.html]
        panel.nameFieldStringValue = url.lastPathComponent
        guard await panel.beginSheetModal(for: window) == .OK, let destination = panel.url else { return }
        do {
            let (data, response) = try await client.data(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200, response.mimeType == "text/html" else {
                throw URLError(.badServerResponse)
            }
            try data.write(to: destination, options: .atomic)
        } catch {
            let alert = NSAlert(error: error)
            alert.messageText = "Couldn’t save the board export."
            await alert.beginSheetModal(for: window)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if let approval, webView === approval.page {
            let callback = url.absoluteString.hasPrefix(approval.callback.absoluteString + "?") &&
                URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "state" })?.value == approval.state
            guard action.targetFrame?.isMainFrame == true,
                  callback || url.absoluteString.hasPrefix(approval.origin + "/oauth/") else {
                decisionHandler(.cancel); return
            }
            Task {
                let cookie = await sessionCookie(approval.origin, store: webView.configuration.websiteDataStore)
                guard self.approval?.page === webView, cookie?.value == approval.cookie else {
                    decisionHandler(.cancel); return
                }
                decisionHandler(.allow)
            }
            return
        }
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        if pages.contains(webView), url.scheme == "http", url.host == "127.0.0.1", url.port == canvasPort {
            if url.path.hasPrefix("/api/canvas/exports/") {
                decisionHandler(.cancel)
                guard let window, current === webView, action.navigationType == .linkActivated,
                      action.sourceFrame.isMainFrame, let source = action.sourceFrame.request.url,
                      source.scheme == url.scheme, source.host == url.host, source.port == url.port, source.path == "/",
                      url.user == nil, url.password == nil, url.fragment == nil,
                      url.path(percentEncoded: true).wholeMatch(of: #/^\/api\/canvas\/exports\/[a-z0-9-]+-\d{8}T\d{9}Z(-\d+)?\.html/#) != nil else { return }
                if url.query == "download=1" { Task { await saveExport(url, in: window) } }
                else if url.query == nil { NSWorkspace.shared.open(url) }
                return
            }
            decisionHandler(.allow); return
        }
        guard url.scheme == "https" else {
            decisionHandler(.cancel); return
        }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
            return
        }
        decisionHandler(.allow)
    }

}
