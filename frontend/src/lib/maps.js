// Google Maps, loaded only on pages that show a map, with the browser key from /api/config.
// If the key is missing, wrong, or not allowed on this website, maps report "failed" and the
// pages show the arrival time without a map. Nothing else depends on Google loading.
let loading = null;
let failed = false;
const listeners = new Set();

// Google calls this global when the key is refused (wrong key, website not allowed, billing).
if (typeof window !== "undefined") {
  window.gm_authFailure = () => {
    failed = true;
    listeners.forEach((fn) => fn());
  };
}

export function onMapsFailure(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function loadGoogleMaps(key) {
  if (!key || failed) return Promise.reject(new Error("Maps unavailable"));
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const callback = "__mrMapsReady";
      window[callback] = async () => {
        try {
          const { Map } = await window.google.maps.importLibrary("maps");
          const { Marker } = await window.google.maps.importLibrary("marker");
          resolve({ Map, Marker, maps: window.google.maps });
        } catch (e) {
          reject(e);
        }
      };
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=${callback}`;
      s.async = true;
      s.onerror = () => { loading = null; reject(new Error("Maps failed to load")); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

// Marker pictures, drawn as small SVGs so they need no image files.
const svgUrl = (svg) => `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
export const techIcon = (initials = "") => svgUrl(
  `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44">
    <circle cx="22" cy="22" r="19" fill="#0A848A" stroke="white" stroke-width="3"/>
    <text x="22" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-size="14" font-weight="700" fill="white">${initials}</text>
  </svg>`);
export const homeIcon = svgUrl(
  `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="44" viewBox="0 0 36 44">
    <path d="M18 43s15-14.6 15-25.5C33 8.4 26.3 2 18 2S3 8.4 3 17.5C3 28.4 18 43 18 43z" fill="#D92D20" stroke="white" stroke-width="2.5"/>
    <path d="M11 19.5 18 13l7 6.5V26h-4.5v-4.5h-5V26H11z" fill="white"/>
  </svg>`);
export const initialsOf = (name = "") => name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
