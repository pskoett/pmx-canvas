// swiftc scripts/mac/LocalDisplayName.swift tests/mac/LocalDisplayNameTests.swift -o name-tests && ./name-tests
import Foundation

@main struct LocalDisplayNameTests {
    static func main() {
        let suite = "pmx.names.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("Unknown previous owner", forKey: "canvasDisplayName")
        var board = LocalDisplayName(defaults: defaults, login: "alex")
        precondition(board.label == "You" && !board.saveFallback("No owner"))
        precondition(board.update(owner: "a", profile: "Alex"))
        precondition(board.label == "You" && board.saveFallback("  North  "))
        precondition(board.update(owner: "b", profile: "Alex"))
        precondition(board.label == "You" && board.saveFallback("South"))
        precondition(board.update(owner: "a", profile: "Alex"))
        precondition(board.label == "North")
        for saved in ["Alex Jensen", "alex", "Owner", "Alex"] {
            precondition(board.update(owner: "a", profile: saved))
            precondition(board.label == saved && !board.saveFallback("Override"))
            board = LocalDisplayName(defaults: UserDefaults(suiteName: suite)!, login: "alex")
            precondition(board.update(owner: "a", profile: saved) && board.label == saved)
            precondition(!board.update(owner: "a", profile: saved))
        }
        precondition(board.update(owner: "", profile: "Alex") && board.label == "You")
        precondition(board.update(owner: "b", profile: "Alex") && board.label == "South")
        print("Local names: default, saved profile, restart and owner isolation passed")
    }
}
