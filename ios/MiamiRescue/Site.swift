import UIKit

/// Everything about *which* site this app is. Point these somewhere else and rebuild, and the
/// same shell becomes a different app: the customer page and the technician page differ by this
/// file and the bundle identifier, nothing more.
enum Site {

    /// The address the app opens. Must match the host the App Store listing and the web app
    /// agree on, because every page outside it is handed to Safari instead.
    static let start = URL(string: "https://request.miamiservices.duckdns.org/")!

    /// Pages that belong to the app. A tap on anything else opens in a Safari sheet with a Done
    /// button, so nobody can end up stranded in a window that has no way back.
    static func isOurs(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased(), let ours = start.host?.lowercased() else { return false }
        return host == ours
    }

    /// Shown at the end of the User-Agent, so the server can tell app traffic from the plain
    /// site without the app having to impersonate a whole browser.
    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
    }

    // The two colours the native parts need. Both follow light and dark the way the site does,
    // so the frame around the page is never a different colour from the page.
    static let paper = UIColor(named: "Paper") ?? .systemBackground
    static let flare = UIColor(named: "Flare") ?? .systemRed
}

/// Short helper so the strings files stay the single place the wording lives.
func say(_ key: String) -> String {
    NSLocalizedString(key, comment: "")
}
