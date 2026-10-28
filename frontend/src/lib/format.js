export const TZ = "America/New_York";

export const TRADES = {
  hvac: { en: "HVAC / AC", es: "Aire acondicionado" },
  electrical: { en: "Electrical", es: "Electricidad" },
  plumbing: { en: "Plumbing", es: "Plomería" },
  water: { en: "Water mitigation", es: "Mitigación de agua" },
  mold: { en: "Mold mitigation", es: "Mitigación de moho" },
};
export const LICENSED_TRADES = ["hvac", "electrical", "plumbing"];
export const tradeLabel = (code, lang = "en") => TRADES[code]?.[lang] ?? code;

export const STATUS = {
  new: { label: "New" },
  assigned: { label: "Assigned" },
  en_route: { label: "On the way" },
  arrived: { label: "Arrived" },
  done: { label: "Done" },
  cancelled: { label: "Cancelled" },
};
export const STATUS_ORDER = ["new", "assigned", "en_route", "arrived", "done", "cancelled"];

export function timeOf(iso, lang = "en") {
  if (!iso) return "";
  return new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", {
    timeZone: TZ, hour: "numeric", minute: "2-digit",
  }).format(new Date(iso));
}

export function dateTimeOf(iso, lang = "en") {
  if (!iso) return "";
  return new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", {
    timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(iso));
}

export function minutesSince(iso, now = Date.now()) {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
}

export function ago(iso, now = Date.now()) {
  const m = minutesSince(iso, now);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min ago`;
  return dateTimeOf(iso);
}

export function prettyPhone(e164 = "") {
  const d = e164.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  return e164;
}

export function todayMiami() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()); // YYYY-MM-DD
}

export function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}
