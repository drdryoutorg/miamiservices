import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { Avatar, Empty, ErrorNote, Spinner } from "../../components/ui";
import LiveMap from "../../components/LiveMap";

function ago(seconds) {
  if (seconds == null) return "";
  return seconds < 60 ? "just now" : `${Math.round(seconds / 60)} min ago`;
}

// Everyone on the way right now, on one map, with their arrival times.
// Stands in for the map so the two-column layout keeps its shape when there is no map to draw.
function MapNote({ children }) {
  return (
    <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-line px-6 text-center text-sm text-muted lg:h-auto">
      {children}
    </div>
  );
}

export default function LiveMapPage({ onAuthError }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api.getLocations().then((d) => { setData(d); setError(""); }).catch((e) => { onAuthError(e); setError(e.message); });
  }, [onAuthError]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  const rows = data?.on_the_way ?? [];
  const points = useMemo(() => rows.flatMap((r) => [
    ...(r.location ? [{ id: r.job.id, kind: "tech", lat: r.location.lat, lon: r.location.lon, name: r.technician?.name }] : []),
    ...(r.destination ? [{ id: r.job.id, kind: "home", lat: r.destination.lat, lon: r.destination.lon, name: `${r.job.code}, ${r.job.customer_name}` }] : []),
  ]), [rows]);

  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight">Map</h1>
      <p className="mt-0.5 text-[15px] text-muted">
        {data == null ? "Loading…" : rows.length ? `${rows.length} technician${rows.length > 1 ? "s" : ""} on the way` : "Nobody is on the way right now"}
      </p>
      <div className="mt-6">
        <ErrorNote>{error}</ErrorNote>
        {!data && !error && <div className="py-10 text-center text-muted"><Spinner /></div>}
        {data && !rows.length && <Empty title="Nobody is on the way">Technicians appear here when they tap On my way, while their jobs page is open.</Empty>}
        {!!rows.length && (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
            {data.maps_key ? (
              <LiveMap mapsKey={data.maps_key} points={points} label="Technicians on the way" className="h-[55vh] min-h-[320px]"
                fallback={<MapNote>Google refused to draw the map. Check billing and the key's website
                  restrictions in the Google Cloud console. Arrival times work without it.</MapNote>} />
            ) : (
              <MapNote>The map appears once GOOGLE_MAPS_BROWSER_KEY is set on the server. Arrival times work without it.</MapNote>
            )}
            <ul className="space-y-3">
              {rows.map((r) => (
                <li key={r.job.id} className="rounded-xl border border-line bg-surface p-4">
                  <div className="flex items-center gap-3">
                    <Avatar src={r.technician?.photo_url} name={r.technician?.name ?? ""} size={36} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{r.technician?.name}</p>
                      <p className="truncate text-sm text-muted">{r.job.code}, {r.job.customer_name}{r.job.area ? `, ${r.job.area}` : ""}</p>
                    </div>
                  </div>
                  <p className="mt-3 text-[15px] font-semibold">
                    {r.eta ? (r.eta.minutes <= 1 ? "Arriving now" : `About ${r.eta.minutes} min away`) : r.location ? "Arrival time unknown (address not on the map)" : "Waiting for their location"}
                    {r.eta?.source === "traffic" && <span className="ml-1.5 whitespace-nowrap text-sm font-normal text-muted">with traffic</span>}
                  </p>
                  {r.location && (
                    <p className={`text-sm ${r.location.fresh ? "text-muted" : "font-medium text-st-arrived"}`}>
                      {r.location.fresh ? `Updated ${ago(r.location.age_seconds)}` : `Last location ${ago(r.location.age_seconds)}: their page may be closed`}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
