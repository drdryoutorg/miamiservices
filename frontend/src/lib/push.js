// Phone notifications (Web Push) on the browser side.
//
// iPhone: notifications only work when the page was added to the Home Screen and opened from
// there (iOS 16.4 or newer). Android and computers: they work in the browser directly.
import { isIOS } from "./format";

export const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

// iPhone in Safari (not opened from the Home Screen): must be added to the Home Screen first.
export const needsHomeScreen = () => isIOS() && !isStandalone();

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
