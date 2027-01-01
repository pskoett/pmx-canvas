import Foundation

struct LocalDisplayName {
    private let defaults: UserDefaults
    private let seed: String
    private var owner = ""
    private var chosen: String?

    init(defaults: UserDefaults = .standard, login: String = NSUserName()) {
        self.defaults = defaults
        // Pi Roam 1.12 PeopleWrites.ensureOwner seeds only the capitalized short login.
        seed = login.isEmpty ? "Owner" : login.prefix(1).uppercased() + login.dropFirst()
    }

    private var fallbackKey: String { "canvasDisplayName.\(owner)" }
    var canRename: Bool { !owner.isEmpty && chosen == nil }
    var label: String { chosen ?? (canRename ? defaults.string(forKey: fallbackKey) : nil) ?? "You" }

    mutating func update(owner: String, profile: String) -> Bool {
        let previousOwner = self.owner
        let previousName = chosen
        self.owner = owner
        let name = profile.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = "piProfileRenamed.\(owner)"
        // Once a different name was saved, even a rename back to the seed is explicit.
        // Remember only that fact. Always take the actual name from the current Pi owner.
        if owner.isEmpty || name.isEmpty {
            chosen = nil
        } else if name != seed {
            defaults.set(true, forKey: key)
            chosen = name
        } else {
            chosen = defaults.bool(forKey: key) ? name : nil
        }
        return previousOwner != owner || previousName != chosen
    }

    func saveFallback(_ raw: String) -> Bool {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canRename, !name.isEmpty, name.utf16.count <= 40, name != label else { return false }
        defaults.set(name, forKey: fallbackKey)
        return true
    }
}
