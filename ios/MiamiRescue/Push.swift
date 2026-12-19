import UIKit
import UserNotifications

/// Apple Push Notifications, for the technician app.
///
/// **Why this is not simply "register the device with the server".** A technician has no account.
/// Their private link is their credential, and after pairing it lives in the web page's own
/// storage — not here. The native side has an APNs token and no idea whose phone it is on.
///
/// Inventing a second credential so native code could identify the technician would quietly
/// break the thing Ernesto asked us to keep: pressing "New private link" cuts off a lost phone in
/// one click, and it can only do that if there is exactly one credential to cut off.
///
/// So this class does not talk to the server at all. It gets a token from Apple and hands it to
/// the page, which is already signed in and already knows how to call the API. One credential,
/// still exactly one way to revoke it.
final class Push: NSObject {

    static let shared = Push()

    /// Posted when Apple hands back a token, so a web view that has already finished loading can
    /// pick it up. A web view that loads later reads `token` directly instead.
    static let tokenChanged = Notification.Name("MRPushTokenChanged")

    /// Hex, lowercase, as APNs expects it to be sent to Apple's servers later.
    private(set) var token: String?

    /// Set once the permission prompt has been answered, so a technician who says no is not
    /// asked again on every launch. iOS would not show it twice anyway; this keeps us from
    /// pointlessly asking.
    private var asked = false

    /// Ask, then register. Called after the page has loaded rather than at launch: a permission
    /// prompt that appears before anything is on screen is asking about a thing the person
    /// cannot see yet, and gets declined more often for it.
    func startIfWanted() {
        guard Site.wantsPush, !asked else { return }
        asked = true

        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            if let error {
                NSLog("notification permission failed: \(error.localizedDescription)")
            }
            guard granted else { return }
            // Must be on the main thread, and must happen after the grant: registering without
            // permission returns a token the system will never deliver anything to.
            DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func received(deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard hex != token else { return }
        token = hex
        NotificationCenter.default.post(name: Push.tokenChanged, object: nil)
    }

    /// The JavaScript that hands the token to the page.
    ///
    /// The page may load before the token arrives or after it, so this does both halves: it sets
    /// the value and then fires the event. A page that was already listening hears the event; a
    /// page that starts later reads the value that is already sitting there.
    func injectionScript() -> String? {
        guard let token else { return nil }
        return """
        (function () {
          window.__mrNative = window.__mrNative || {};
          window.__mrNative.platform = 'ios';
          window.__mrNative.pushToken = '\(token)';
          window.dispatchEvent(new CustomEvent('mr-native-push-token', {
            detail: { platform: 'ios', token: '\(token)' }
          }));
        })();
        """
    }
}

extension Push: UNUserNotificationCenterDelegate {

    /// A notification that lands while the technician is already looking at the app. Showing it
    /// anyway is right here: the alert says which job, and the page they are on is very likely a
    /// different one.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler:
                                @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }

    /// A tap on the notification. If the payload names a path on our own site, go there; the
    /// point of a job alert is to open that job, not the app in general.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        defer { completionHandler() }

        guard let path = response.notification.request.content.userInfo["path"] as? String,
              let url = URL(string: path, relativeTo: Site.start)?.absoluteURL,
              Site.isOurs(url) else { return }

        NotificationCenter.default.post(name: Push.openPath, object: nil, userInfo: ["url": url])
    }

    /// Posted when a tapped notification names somewhere to go.
    static let openPath = Notification.Name("MRPushOpenPath")
}
