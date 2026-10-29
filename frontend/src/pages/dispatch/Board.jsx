import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ErrorNote, STATUS_CLASSES, Input } from "../../components/ui";
import { Bell, BellOff, Plus, Search, Smartphone, TradeIcon } from "../../components/icons";
import { DEMO } from "../../lib/router";
import { currentSubscription, needsHomeScreen, pushSupported, setManifest, subscribe, unsubscribe } from "../../lib/push";
import { STATUS, STATUS_ORDER, ago, minutesSince, tradeLabel } from "../../lib/format";
import { store } from "../../lib/storage";
import JobPanel from "./JobPanel";
import NewJobModal from "./NewJobModal";

const WAIT_WARN_MIN = 10; // a New request waiting this long gets flagged

function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    [0, 0.22].forEach((offset, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = i ? 1046 : 784;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.22);
    });
    setTimeout(() => ctx.close(), 800);
  } catch { /* sound not available */ }
}

function JobCard({ job, now, onOpen, isNew }) {
  const waiting = job.status === "new" ? minutesSince(job.created_at, now) : 0;
  const late = job.status === "new" && waiting >= WAIT_WARN_MIN;
  return (
    <button onClick={() => onOpen(job.id)}
      style={{ "--edge": `var(--st-${job.status})` }}
      className={`block w-full rounded-md border-[1.5px] bg-surface py-3 pl-5 pr-3 text-left shadow-[inset_6px_0_0_rgb(var(--edge))] transition-[box-shadow,border-color,background-color] duration-200 ease-snap hover:shadow-[inset_11px_0_0_rgb(var(--edge))] active:bg-ink/[0.03] motion-reduce:transition-none ${late ? "border-flare" : "border-line hover:border-ink/35"} ${isNew ? "animate-arrive motion-reduce:animate-none" : ""}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="font-cond text-[26px] font-extrabold leading-none tabular-nums tracking-[0.01em]">{job.code}</span>
        <span className={`text-sm tabular-nums ${late ? "font-semibold text-flare" : "text-muted"}`}>
          {job.status === "new" ? (late ? `Waiting ${waiting} min` : ago(job.created_at, now)) : ago(job.updated_at, now)}
        </span>
      </div>
      <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-tide">
        <TradeIcon trade={job.trade} size={16} /> {tradeLabel(job.trade)}
        {job.source === "phone" && <span className="ml-1 rounded bg-ink/5 px-1.5 text-xs font-medium text-muted">phone</span>}
        {job.language === "es" && <span className="rounded bg-ink/5 px-1.5 text-xs font-medium text-muted">ES</span>}
      </p>
      <p className="mt-1.5 font-semibold leading-snug">{job.customer_name}</p>
      <p className="line-clamp-2 text-sm text-muted">{job.address}</p>
      {job.notify_problem && (
        <p className="mt-1.5 rounded-md bg-danger/10 px-2 py-1 text-xs font-semibold text-danger">{job.notify_problem}</p>
      )}
      {job.address_verified !== true && (
        <p className={`mt-1 text-xs font-semibold ${job.address_verified === false ? "text-danger" : "text-st-arrived"}`}>
          {job.address_verified === false ? "Address not found: confirm by phone" : "Address not checked"}
        </p>
      )}
      {(job.address_note || "").includes("outside the service area") && (
        <p className="mt-1 text-xs font-semibold text-danger">Outside service area</p>
      )}
      {job.technician && (
        <p className="mt-2 flex items-center gap-2 border-t border-line pt-2 text-sm font-medium">
          <Avatar src={job.technician.photo_url} name={job.technician.name} size={24} /> {job.technician.name}
        </p>
      )}
    </button>
  );
}

// True on phone-width screens; follows rotation and window resizing.
function useIsPhone() {
  const query = "(max-width: 767px)";
  const [isPhone, setIsPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setIsPhone(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return isPhone;
}

export default function Board({ onAuthError }) {
  const isPhone = useIsPhone();
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [sound, setSound] = useState(store.get("mr-sound") !== "off");
  const [unseen, setUnseen] = useState(0);
  const [freshIds, setFreshIds] = useState(new Set());
  const [now, setNow] = useState(Date.now());
  const [phoneTab, setPhoneTab] = useState("new"); // which status the phone layout shows
  const [pushKey, setPushKey] = useState(null);
  const [pushOn, setPushOn] = useState(false);
  const [pushNote, setPushNote] = useState("");

  useEffect(() => {
    if (!DEMO) setManifest("/manifest-dispatch.webmanifest");
    api.getConfig().then((c) => setPushKey(c.push_key || null)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!pushKey || !pushSupported() || needsHomeScreen()) return;
    currentSubscription().then((sub) => {
      if (sub) {
        api.pushSubscribe(sub.toJSON()).catch(() => {});
        setPushOn(true);
      }
    }).catch(() => {});
  }, [pushKey]);

  async function togglePush() {
    setPushNote("");
    if (needsHomeScreen()) {
      setPushNote("On iPhone: tap Share, then Add to Home Screen, and open Dispatch from your Home Screen to turn on phone alerts.");
      return;
    }
    try {
      if (pushOn) {
        const endpoint = await unsubscribe();
        if (endpoint) await api.pushUnsubscribe(endpoint);
        setPushOn(false);
        setPushNote("Phone alerts are off on this device.");
      } else {
        await api.pushSubscribe(await subscribe(pushKey));
        setPushOn(true);
        setPushNote("Phone alerts are on: a notification for every new request, even with the board closed.");
      }
    } catch (e) {
      setPushNote(e.code === "blocked"
        ? "Notifications are blocked for this site. Allow them in the browser or phone settings, then try again."
        : e.code === "dismissed" ? "Notifications weren't allowed. Click again and choose Allow." : "Couldn't change phone alerts. Try again.");
    }
  }
  const known = useRef(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;

  const load = useCallback(async () => {
    try {
      const rows = await api.listJobs(query.trim() ? { q: query.trim() } : { days: 2 });
      if (!query.trim()) {
        const ids = new Set(rows.map((j) => j.id));
        if (known.current) {
          const arrivals = rows.filter((j) => j.status === "new" && !known.current.has(j.id));
          if (arrivals.length) {
            setUnseen((n) => n + arrivals.length);
            setFreshIds(new Set(arrivals.map((j) => j.id)));
            if (soundRef.current) beep();
          }
        }
        known.current = new Set([...(known.current ?? []), ...ids]);
      }
      setJobs(rows);
      setError("");
      setNow(Date.now());
    } catch (e) {
      onAuthError(e);
      setError(e.message);
    }
  }, [query, onAuthError]);

  useEffect(() => {
    const id = setTimeout(load, query ? 250 : 0);
    return () => clearTimeout(id);
  }, [load, query]);
  useEffect(() => {
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    document.title = unseen ? `(${unseen}) New request | Dispatch` : "Dispatch | Miami Rescue 24/7";
  }, [unseen]);
  useEffect(() => {
    const clear = () => setUnseen(0);
    window.addEventListener("focus", clear);
    window.addEventListener("pointerdown", clear);
    return () => { window.removeEventListener("focus", clear); window.removeEventListener("pointerdown", clear); };
  }, []);

  const columns = useMemo(() => {
    const by = Object.fromEntries(STATUS_ORDER.map((s) => [s, []]));
    (jobs ?? []).forEach((j) => by[j.status]?.push(j));
    by.new.sort((a, b) => (a.created_at > b.created_at ? 1 : -1)); // oldest waiting first
    return by;
  }, [jobs]);

  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    store.set("mr-sound", next ? "on" : "off");
    if (next) beep();
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
        <label className="relative min-w-[200px] flex-1 sm:max-w-sm">
          <span className="sr-only">Search jobs</span>
          <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <Input size="sm" className="pl-10" placeholder="Search name, phone, address or MR-number"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" onClick={toggleSound} aria-pressed={sound} title="Sound for new requests">
            {sound ? <Bell size={18} /> : <BellOff size={18} />}
            <span className="hidden sm:inline">{sound ? "Sound on" : "Sound off"}</span>
          </Button>
          {pushKey && pushSupported() && (
            <Button variant="outline" onClick={togglePush} aria-pressed={pushOn} title="Notifications for new requests on this device">
              <Smartphone size={18} />
              <span className="hidden sm:inline">{pushOn ? "Phone alerts on" : "Phone alerts"}</span>
            </Button>
          )}
          {pushOn && <Button variant="ghost" size="sm" onClick={() => api.pushTest().then(() => setPushNote("Test sent. It should arrive in a few seconds."))}>Test</Button>}
          <Button onClick={() => setCreating(true)}><Plus size={18} /> New phone job</Button>
        </div>
        {pushNote && <p role="status" className="w-full text-sm font-semibold text-muted">{pushNote}</p>}
      </div>

      {error && <div className="px-4 pt-4 sm:px-6"><ErrorNote>{error}</ErrorNote></div>}
      {query.trim() && jobs && (
        <p className="px-4 pt-3 text-sm text-muted sm:px-6">{jobs.length} result{jobs.length === 1 ? "" : "s"} for “{query.trim()}”, including older jobs.</p>
      )}

      {/* Phones: one status at a time, picked from the tabs */}
      {isPhone ? (
      <div>
        <div className="flex gap-2 overflow-x-auto px-4 pb-2 pt-3" role="tablist" aria-label="Job status">
          {STATUS_ORDER.map((status) => {
            const c = STATUS_CLASSES[status];
            const active = phoneTab === status;
            return (
              <button key={status} role="tab" aria-selected={active} onClick={() => setPhoneTab(status)}
                className={`flex h-10 shrink-0 items-center gap-2 rounded-full border px-3 text-[15px] font-bold transition-colors duration-200 ${active ? "border-ink bg-ink text-paper" : "border-line bg-surface"}`}>
                {STATUS[status].label}
                <span className={`rounded-full px-1.5 text-sm ${active ? "bg-paper/20" : `${c.soft} ${c.text}`}`}>{columns[status].length}</span>
              </button>
            );
          })}
        </div>
        <div className="space-y-2 px-4 pb-24 pt-1" role="tabpanel">
          {columns[phoneTab].map((j) => <JobCard key={j.id} job={j} now={now} onOpen={setOpenId} isNew={freshIds.has(j.id)} />)}
          {jobs && !columns[phoneTab].length && (
            <p className="rounded-xl border border-dashed border-line px-3 py-8 text-center text-muted">
              {phoneTab === "new" ? "No requests waiting." : phoneTab === "done" || phoneTab === "cancelled" ? "None in the last 2 days" : "None"}
            </p>
          )}
        </div>
      </div>

      ) : (
      /* Tablets and computers: all statuses side by side */
      <div>
        <div className="grid grid-cols-3 gap-x-4 gap-y-6 px-4 py-5 sm:px-6 min-[1500px]:grid-cols-6">
          {STATUS_ORDER.map((status) => {
            const list = columns[status];
            const c = STATUS_CLASSES[status];
            return (
              <section key={status} className="min-w-0" aria-label={STATUS[status].label}>
                <h2 className="mb-2 flex items-center justify-between">
                  <span className="flex items-center gap-2 font-cond text-[26px] font-extrabold leading-none">
                    <span className={`h-3 w-3 rounded-sm ${c.bg}`} aria-hidden="true" />{STATUS[status].label}
                  </span>
                  <span className={`rounded-full px-2 text-sm font-semibold ${c.soft} ${c.text}`}>{list.length}</span>
                </h2>
                <div className="space-y-2">
                  {list.map((j) => <JobCard key={j.id} job={j} now={now} onOpen={setOpenId} isNew={freshIds.has(j.id)} />)}
                  {jobs && !list.length && (
                    <p className="rounded-xl border border-dashed border-line px-3 py-5 text-center text-sm text-muted">
                      {status === "new" ? "No requests waiting." : status === "done" || status === "cancelled" ? "None in the last 2 days" : "None"}
                    </p>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
      )}

      <JobPanel jobId={openId} onClose={() => setOpenId(null)} onChanged={load} onAuthError={onAuthError} />
      <NewJobModal open={creating} onClose={() => setCreating(false)} onCreated={(job) => { setCreating(false); load(); setOpenId(job.id); }} />
    </div>
  );
}
