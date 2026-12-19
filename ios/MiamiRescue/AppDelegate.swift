import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions:
                     [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Set for both apps even though only one registers. The delegate has to be in place
        // before the app finishes launching or a notification that arrives in the first moments
        // is handed to nobody, and "notifications work except the one that woke the phone up" is
        // a horrible thing to have to reproduce.
        UNUserNotificationCenter.current().delegate = Push.shared
        return true
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
    }

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Push.shared.received(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // Not fatal and not worth troubling anyone with: the technician still has the page, and
        // without a token the server simply has nothing to send to. Logged because the usual
        // cause is a provisioning profile without the push entitlement, which is invisible
        // otherwise.
        NSLog("remote notification registration failed: \(error.localizedDescription)")
    }
}
