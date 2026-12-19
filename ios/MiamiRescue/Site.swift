import UIKit

/// Everything about *which* site this app is. Two apps are built from these same sources — the
/// customer page and the technician page — and they differ by the values read here, their bundle
/// identifier, and their icon. Nothing else.
///
/// The values come from Info.plist rather than from this file, so adding a third app is adding a
/// target, not editing shared code that the other two also compile.
enum Site {

    /// The address the app opens. Must match the host the site's Digital Asset Links agree on,
    /// because every page outside it is handed to Safari instead.
    ///
    /// A missing or unparseable value is a broken build, not a runtime condition: it can only
    /// happen if a target's Info.plist is wrong, and the simulator job checks the app is still
    /// alive thirty seconds after launch. Failing here means that job catches it; falling back to
    /// some other site would mean shipping an app quietly pointed at the wrong one.
    static let start: URL = {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "MRSiteURL") as? String,
              let url = URL(string: raw), url.host != nil else {
            preconditionFailure("MRSiteURL is missing or malformed in this target's Info.plist.")
        }
        return url
    }()

    /// Whether this app asks for notifications at all. Only the technician app does: a job alert
    /// is the one thing it has that the customer app does not need.
    static let wantsPush: Bool =
        Bundle.main.object(forInfoDictionaryKey: "MRPushEnabled") as? Bool ?? false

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
