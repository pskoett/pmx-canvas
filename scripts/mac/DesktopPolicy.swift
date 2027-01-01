import Foundation
import JavaScriptCore

// Only the bundled module runs here. No page scripts, WebKit handlers or host objects.
@MainActor struct DesktopPolicy {
    private let rules: JSValue?

    init() {
        guard let file = Bundle.main.url(forResource: "desktop", withExtension: "js"),
              let source = try? String(contentsOf: file, encoding: .utf8) else { rules = nil; return }
        rules = JSContext()?.evaluateScript("var module = {};\n" + source + "\nmodule.exports;")
    }

    func local(board: String, visits: [String], sessions: [[String:String]], pending: [String], choice: [String]?) -> [String:String]? {
        var args: [Any] = [board, visits, sessions, pending]
        if let choice { args.append(choice) }
        return rules?.invokeMethod("selectLocal", withArguments: args)?.toDictionary() as? [String:String]
    }

    func hosted(store: String, account: String, board: String, chats: [String:String]) -> [String:String]? {
        let args: [Any] = [store, Data(account.utf8).base64EncodedString(), Data(board.utf8).base64EncodedString(), chats]
        return rules?.invokeMethod("selectHosted", withArguments: args)?.toDictionary() as? [String:String]
    }
}
