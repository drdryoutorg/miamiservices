import { useEffect, useState } from "react";

export const DEMO = import.meta.env.MODE === "demo";

// Production uses real paths (/dispatch, /t/<token>, /track/<token>).
// The demo build runs inside a viewer, so it uses #dispatch, #t-<token>, #track-<token>.
function parse() {
  if (DEMO) {
    const h = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    if (h === "dispatch") return { name: "dispatch" };
    if (h.startsWith("t-")) return { name: "tech", token: h.slice(2) };
    if (h.startsWith("track-")) return { name: "track", token: h.slice(6) };
    if (h === "app") return { name: "techapp" };
    return { name: "request" };
  }
  const p = window.location.pathname.replace(/\/+$/, "");
  let m;
  if ((m = p.match(/^\/t\/([\w-]+)$/))) return { name: "tech", token: m[1] };
  if ((m = p.match(/^\/track\/([\w-]+)$/))) return { name: "track", token: m[1] };
  if (p === "/dispatch") return { name: "dispatch" };
  if (p === "/app") return { name: "techapp" };   // the technician phone app's own entry point
  if (p === "" && window.location.hostname.startsWith("app.")) return { name: "dispatch" };
  return { name: "request" };
}

export function href(name, token) {
  if (DEMO) {
    if (name === "dispatch") return "#dispatch";
    if (name === "tech") return `#t-${token}`;
    if (name === "track") return `#track-${token}`;
    if (name === "techapp") return "#app";
    return "#request";
  }
  if (name === "dispatch") return "/dispatch";
  if (name === "tech") return `/t/${token}`;
  if (name === "track") return `/track/${token}`;
  if (name === "techapp") return "/app";
  return "/";
}

export function navigate(url) {
  if (DEMO) {
    window.location.hash = url.replace(/^#/, "");
  } else {
    window.history.pushState({}, "", url);
    window.dispatchEvent(new Event("routechange"));
  }
  window.scrollTo(0, 0);
}

export function useRoute() {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const update = () => setRoute(parse());
    window.addEventListener("hashchange", update);
    window.addEventListener("popstate", update);
    window.addEventListener("routechange", update);
    return () => {
      window.removeEventListener("hashchange", update);
      window.removeEventListener("popstate", update);
      window.removeEventListener("routechange", update);
    };
  }, []);
  return route;
}
