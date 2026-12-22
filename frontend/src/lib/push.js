// Phone notifications (Web Push) on the browser side.
//
// iPhone *in Safari*: notifications only work when the page was added to the Home Screen and
// opened from there (iOS 16.4 or newer). Android and computers: they work in the browser
// directly. Inside our own iPhone app none of this applies - see the bottom of this file.
import { isIOS } from "./format";

export const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

// iPhone in Safari (not opened from the Home Screen): must be added to the Home Screen first.
//
// Never true inside our own app. The app has no Safari share button and no Home Screen step, so
// showing those instructions there is advice a technician cannot follow - and it is the *normal*
// state in the app, not an edge case, because it shows until Apple has returned a push token.
export const needsHomeScreen = () => isIOS() && !isStandalone() && !inIosApp();

function keyBytes(base64url) {
  const padded = (base64url + "===".slice((base64url.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

// Asks permission (must be called from a tap) and returns the subscription to send to the server.
export async function subscribe(publicKey) {
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    const err = new Error(permission);
    err.code = permission === "denied" ? "blocked" : "dismissed";
    throw err;
  }
  const existing = await reg.pushManager.getSubscription();
  const sub = existing || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  return sub.toJSON();
}

export async function unsubscribe() {
  const sub = await currentSubscription();
  if (!sub) return null;
  const { endpoint } = sub;
  await sub.unsubscribe();
  return endpoint;
}

// Points the page at a web-app manifest (for "Add to Home Screen").
export function setManifest(href) {
  if (!href) return;
  let link = document.querySelector('link[rel="manifest"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "manifest";
    document.head.appendChild(link);
  }
  link.href = href;
}

// --- The iPhone app's job alerts -------------------------------------------------------------
//
// Apple does not deliver Web Push to a WKWebView, so inside the technician app everything above
// this line is dead. The app's native half registers with Apple instead, gets a device token,
// and hands it here — because the native half has a token and no idea whose phone it is on,
// while this page is the thing that knows which technician is signed in.
//
// Doing it this way round is deliberate: the page registering the device with the credential it
// already holds means there is still exactly one credential in the system, so "New private link"
// keeps cutting off a lost phone in one click.

/**
 * True inside our own iPhone app, false in Safari and on Android.
 *
 * Two ways of knowing, on purpose. The user agent is the one that works everywhere: the shell
 * sets `applicationNameForUserAgent`, so every build ever installed already says who it is, from
 * the very first paint. `__mrNative` is the explicit handshake, but it only appears once Apple
 * has handed back a push token - which is after the technician grants permission, and never at
 * all if they decline. Relying on it alone meant the app spent its whole first run believing it
 * was Safari.
 */
export const inIosApp = () => /MiamiRescueiOS\//.test(navigator.userAgent)
  || Boolean(window.__mrNative && window.__mrNative.platform === "ios");

/** True once the shell has actually handed us a push token to register. */
export const nativePushReady = () => Boolean(window.__mrNative && window.__mrNative.pushToken);

/**
 * Hand this phone's APNs token to the server, under this technician's token.
 *
 * Called for whatever the shell has already set, and again if it arrives later: a token can show
 * up before this page finishes loading or well after it, and missing the second case means a
 * technician whose alerts work only after they restart the app.
 */
export function watchForNativePushToken(techToken) {
  if (!techToken) return () => {};

  let last = null;
  const register = async (deviceToken) => {
    if (!deviceToken || deviceToken === last) return;
    last = deviceToken;
    try {
      const r = await fetch(`/api/tech/${encodeURIComponent(techToken)}/apns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_token: deviceToken }),
      });
      // Let it be retried if it failed, rather than remembering a token the server never took.
      if (!r.ok) last = null;
    } catch {
      last = null;
    }
  };

  const onToken = (e) => register(e?.detail?.token);
  window.addEventListener("mr-native-push-token", onToken);
  // Whatever was already there before this page started listening.
  if (window.__mrNative && window.__mrNative.pushToken) register(window.__mrNative.pushToken);

  return () => window.removeEventListener("mr-native-push-token", onToken);
}
