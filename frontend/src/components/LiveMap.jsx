import { useEffect, useRef, useState } from "react";
import { homeIcon, initialsOf, loadGoogleMaps, onMapsFailure, techIcon } from "../lib/maps";

// A Google map with technician and home markers. points: [{ id, kind: "tech" | "home", lat, lon, name }].
// Renders `fallback` (nothing, by default) if maps can't load - no key, refused key, billing off
// on the Cloud project, offline. Callers always show the arrival time in text as well, so the
// page still works without the map. Pass a fallback where the gap would leave a hole in a layout.
export default function LiveMap({ mapsKey, points, className = "", label = "Map", fallback = null }) {
  const box = useRef(null);
  const lib = useRef(null);
  const map = useRef(null);
  const markers = useRef(new Map());
  const fittedFor = useRef("");
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(!mapsKey);

  useEffect(() => onMapsFailure(() => setFailed(true)), []);
  useEffect(() => {
    if (!mapsKey) { setFailed(true); return undefined; }
    let gone = false;
    loadGoogleMaps(mapsKey).then((g) => {
      if (gone || !box.current) return;
      lib.current = g;
      map.current = new g.Map(box.current, {
        center: { lat: 25.77, lng: -80.19 }, zoom: 12,
        disableDefaultUI: true, zoomControl: true, clickableIcons: false, gestureHandling: "cooperative",
      });
      setReady(true);
    }).catch(() => setFailed(true));
    return () => { gone = true; };
  }, [mapsKey]);

  useEffect(() => {
    if (!ready) return;
    const g = lib.current;
    const seen = new Set();
    for (const p of points) {
      if (p.lat == null || p.lon == null) continue;
      const key = `${p.kind}-${p.id}`;
      seen.add(key);
      const position = { lat: p.lat, lng: p.lon };
      let m = markers.current.get(key);
      if (!m) {
        const icon = p.kind === "home"
          ? { url: homeIcon, scaledSize: new g.maps.Size(32, 39), anchor: new g.maps.Point(16, 39) }
          : { url: techIcon(initialsOf(p.name)), scaledSize: new g.maps.Size(40, 40), anchor: new g.maps.Point(20, 20) };
        m = new g.Marker({ map: map.current, position, icon, title: p.name || "", zIndex: p.kind === "tech" ? 2 : 1 });
        markers.current.set(key, m);
      } else {
        m.setPosition(position);
      }
    }
    for (const [key, m] of markers.current) {
      if (!seen.has(key)) { m.setMap(null); markers.current.delete(key); }
    }
    // Fit everyone in view when the set of markers changes (not on every move, so the person can pan).
    const signature = [...seen].sort().join("|");
    if (signature && signature !== fittedFor.current) {
      fittedFor.current = signature;
      const shown = points.filter((p) => p.lat != null && p.lon != null);
      if (shown.length === 1) {
        map.current.setCenter({ lat: shown[0].lat, lng: shown[0].lon });
        map.current.setZoom(14);
      } else {
        const b = new g.maps.LatLngBounds();
        shown.forEach((p) => b.extend({ lat: p.lat, lng: p.lon }));
        map.current.fitBounds(b, 56);
      }
    }
  }, [ready, points]);

  if (failed) return fallback;
  return <div ref={box} role="img" aria-label={label} className={`overflow-hidden rounded-xl border border-line bg-ink/[0.04] ${className}`} />;
}
