import SafariServices
import UIKit
import WebKit

/// The whole app: one web view showing the site, plus the handful of things a web view will not
/// do on its own — place a phone call, open an outside link somewhere you can get back from,
/// answer a JavaScript dialog, or say anything useful when the phone has no signal.
final class WebViewController: UIViewController {

    private var webView: WKWebView!
    private let spinner = UIActivityIndicatorView(style: .large)
    private let refresher = UIRefreshControl()
    private var offline: OfflineView!

    /// Set once something has actually rendered. Before that a failure means a blank screen and
    /// deserves the offline screen; after it, the page someone was filling in is still there and
    /// throwing it away over one dropped request would be worse than the error.
    private var hasRendered = false

    // MARK: - Setup

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Site.paper

        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "MiamiRescueiOS/\(Site.version)"
        config.allowsInlineMediaPlayback = true

        // Say who we are before the page has run a line of its own code, on every page.
        //
        // The page needs this to know it is not in Safari. It used to learn that only from the
        // push-token injection, which arrives after the technician accepts iOS's permission
        // prompt - and never at all if they decline, or in the customer app, which never asks.
        // Until then the page assumed Safari and told technicians to add it to their Home Screen
        // from a share button this app does not have.
        config.userContentController.addUserScript(WKUserScript(
            source: """
            window.__mrNative = window.__mrNative || {};
            window.__mrNative.platform = 'ios';
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true))

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        // The page pads itself with env(safe-area-inset-*) and asks for viewport-fit=cover, so
        // let it run to the edges and keep its own sticky header under the notch, exactly the
        // way it behaves in Safari. Letting the scroll view add insets as well would double it.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = Site.paper
        webView.scrollView.backgroundColor = Site.paper
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        refresher.addTarget(self, action: #selector(pulledToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refresher

        spinner.hidesWhenStopped = true
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)

        // A token can arrive before this page finishes loading or long after it, so both
        // directions are covered: didFinish injects whatever is already known, and this injects
        // into a page that is already up.
        NotificationCenter.default.addObserver(
            self, selector: #selector(pushTokenChanged), name: Push.tokenChanged, object: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(openPushPath(_:)), name: Push.openPath, object: nil)

        offline = OfflineView { [weak self] in self?.loadStart() }
        offline.isHidden = true
        offline.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(offline)

        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),

            offline.topAnchor.constraint(equalTo: view.topAnchor),
            offline.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            offline.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            offline.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        loadStart()
    }

    // MARK: - Loading

    private func loadStart() {
        offline.isHidden = true
        if !hasRendered { spinner.startAnimating() }
        webView.load(URLRequest(url: Site.start))
    }

    @objc private func pulledToRefresh() {
        // reload() would re-submit the form if one was just sent. Going back to the address the
        // page is on is what pulling down actually means to someone.
        if let url = webView.url {
            webView.load(URLRequest(url: url))
        } else {
            loadStart()
        }
    }

    private func settle() {
        spinner.stopAnimating()
        refresher.endRefreshing()
    }

    // MARK: - Leaving the app

    private func openOutside(_ url: URL) {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }

    /// Somewhere else on the web: show it over the app with a Done button, rather than letting
    /// it replace the page and leave no way back.
    private func openInReader(_ url: URL) {
        let safari = SFSafariViewController(url: url)
        safari.preferredControlTintColor = Site.flare
        presentOnTop(safari)
    }

    /// Present from whatever is frontmost. Presenting from `self` while the Safari sheet is up
    /// silently does nothing, and for a JavaScript dialog that would hang the page forever.
    private func presentOnTop(_ controller: UIViewController) {
        var top: UIViewController = self
        while let next = top.presentedViewController { top = next }
        top.present(controller, animated: true)
    }
}

// MARK: - Where taps go

extension WebViewController: WKNavigationDelegate {

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }

        switch url.scheme?.lowercased() ?? "" {
        case "http", "https":
            if Site.isOurs(url) {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
                openInReader(url)
            }

        case "tel", "mailto", "sms", "facetime", "facetime-audio", "maps":
            // A web view will not dial a number on its own, and the page offers "Call us" as the
            // way through when anything else fails. Hand these straight to the phone.
            decisionHandler(.cancel)
            openOutside(url)

        case "about", "blob", "data", "":
            decisionHandler(.allow)

        default:
            decisionHandler(.cancel)
            openOutside(url)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hasRendered = true
        settle()
        offline.isHidden = true

        injectPushToken()
        // Only now, with something on screen. A permission prompt in front of a blank app is
        // asking about a thing the person cannot see yet.
        Push.shared.startIfWanted()
    }

    // MARK: - Notifications

    /// Hands the APNs token to the page, which is the only part of this app that knows which
    /// technician is holding the phone. See Push.swift for why it is done this way round.
    private func injectPushToken() {
        guard let script = Push.shared.injectionScript() else { return }
        webView.evaluateJavaScript(script) { _, error in
            if let error { NSLog("could not hand the push token to the page: \(error.localizedDescription)") }
        }
    }

    @objc private func pushTokenChanged() {
        guard hasRendered else { return }
        injectPushToken()
    }

    /// A tapped job alert. Loaded rather than pushed as a new page, so the back gesture still
    /// means what it meant before the notification arrived.
    @objc private func openPushPath(_ note: Notification) {
        guard let url = note.userInfo?["url"] as? URL else { return }
        webView.load(URLRequest(url: url))
    }

    func webView(_ webView: WKWebView,
                 didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        report(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        report(error)
    }

    private func report(_ error: Error) {
        settle()
        // -999: a newer tap replaced this load. Normal, and not worth saying anything about.
        guard (error as NSError).code != NSURLErrorCancelled else { return }

        guard hasRendered else {
            offline.isHidden = false
            return
        }
        // Something is already on screen, so keep it and just say the refresh did not work,
        // rather than wiping a half-filled form.
        let alert = UIAlertController(title: nil, message: say("offline.again"), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: say("alert.ok"), style: .default, handler: nil))
        presentOnTop(alert)
    }
}

// MARK: - Dialogs and new windows

extension WebViewController: WKUIDelegate {

    /// target="_blank" has nowhere to open inside an app, and a web view drops it silently.
    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            if Site.isOurs(url) {
                webView.load(navigationAction.request)
            } else {
                openInReader(url)
            }
        }
        return nil
    }

    // Without these three, window.alert, window.confirm and window.prompt do nothing whatsoever
    // in a web view: the page simply waits for an answer that never arrives. The technician
    // pages use confirm() before cutting a phone loose, so this is not hypothetical.

    func webView(_ webView: WKWebView,
                 runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: say("alert.ok"), style: .default) { _ in
            completionHandler()
        })
        presentOnTop(alert)
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: say("alert.cancel"), style: .cancel) { _ in
            completionHandler(false)
        })
        alert.addAction(UIAlertAction(title: say("alert.ok"), style: .default) { _ in
            completionHandler(true)
        })
        presentOnTop(alert)
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: say("alert.cancel"), style: .cancel) { _ in
            completionHandler(nil)
        })
        alert.addAction(UIAlertAction(title: say("alert.ok"), style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text)
        })
        presentOnTop(alert)
    }
}
