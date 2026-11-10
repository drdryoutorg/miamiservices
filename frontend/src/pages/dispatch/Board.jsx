import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ConfirmWithPassword, Empty, ErrorNote, Input, StatusPill, Tabs } from "../../components/ui";
import { Bell, BellOff, Plus, Search, Smartphone, Trash, TradeIcon } from "../../components/icons";
import { ago, minutesSince, timeOf, tradeLabel } from "../../lib/format";
import { DEMO } from "../../lib/router";
import { store } from "../../lib/storage";
import { currentSubscription, needsHomeScreen, pushSupported, setManifest, subscribe, unsubscribe } from "../../lib/push";
import AssignDialog from "./AssignDialog";
import JobPanel from "./JobPanel";
import NewJobModal from "./NewJobModal";

const WAIT_WARN_MIN = 10; // a request waiting this long is flagged
const IN_PROGRESS = ["assigned", "en_route", "arrived"];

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

function useIsWide() {
  const query = "(min-width: 900px)";
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setWide(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return wide;
}

// What the right-hand side of a row shows: the next thing to do, or where the job stands.
function RowEnd({ job, now, onAssign, onDelete, canDelete }) {
  if (job.status === "new") {
    return <Button size="sm" onClick={(e) => { e.stopPropagation(); onAssign(job); }}>Assign</Button>;
  }
  if (job.status === "cancelled" && canDelete) {
    return (
      <div className="flex items-center gap-2">
        <StatusPill status="cancelled" />
        <button onClick={(e) => { e.stopPropagation(); onDelete(job); }} aria-label={`Delete ${job.code}`}
          className="rounded-lg p-2 text-muted transition-colors hover:bg-danger/[0.08] hover:text-danger"><Trash size={18} /></button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      {job.paid && !job.refund && <span className="rounded-md bg-st-done/10 px-1.5 py-0.5 text-xs font-semibold text-st-done">Paid</span>}
      {job.refund === "partial" && <span className="rounded-md bg-st-arrived/10 px-1.5 py-0.5 text-xs font-semibold text-st-arrived">Part refunded</span>}
      {job.refund === "full" && <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 text-xs font-semibold text-muted">Refunded</span>}
      <StatusPill status={job.status} />
    </div>
  );
}

function Waiting({ job, now }) {
  const m = minutesSince(job.created_at, now);
  const late = m >= WAIT_WARN_MIN;
  return (
    <span className={`block text-sm ${late ? "font-semibold text-flare" : "text-muted"}`}>
      {late ? `Waiting ${m} min` : ago(job.created_at, now)}
    </span>
  );
}

// The county a job is in (we serve four, up to 200+ miles apart), so the right technician gets it.
function AreaTag({ area }) {
  if (!area) return null;
  return <span className="shrink-0 rounded-md bg-ink/[0.06] px-1.5 py-0.5 text-xs font-semibold text-muted">{area}</span>;
}

const SmallTag = ({ children, tone = "muted" }) => (
  <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-semibold ${tone === "tide" ? "bg-tide/10 text-tide" : "bg-ink/[0.06] text-muted"}`}>{children}</span>
);

function TechCell({ tech, job }) {
  if (!tech) {
    if (job?.dispatch_note) return <span className="line-clamp-2 text-sm text-st-arrived" title={job.dispatch_note}>{job.dispatch_note}</span>;
    return <span className="flex items-center gap-2 text-sm text-muted">Not assigned{job?.auto_hold && <SmallTag>Manual</SmallTag>}</span>;
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar src={tech.photo_url} name={tech.name} size={26} />
      <span className="truncate text-[15px]">{tech.name}</span>
      {job?.auto_assigned && <SmallTag tone="tide">Auto</SmallTag>}
    </span>
  );
}

function JobTable({ jobs, now, onOpen, onAssign, onDelete, canDelete }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="grid grid-cols-[7.5rem_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_9.5rem] gap-5 border-b border-line bg-ink/[0.02] px-5 py-3 text-sm font-medium text-muted">
        <span>Job</span><span>Customer</span><span>Service</span><span>Technician</span><span className="text-right">Status</span>
      </div>
      {jobs.map((j) => (
        <div key={j.id} onClick={() => onOpen(j.id)}
          className="grid cursor-pointer grid-cols-[7.5rem_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_9.5rem] items-center gap-5 border-b border-line px-5 py-4 transition-colors duration-150 last:border-0 hover:bg-ink/[0.025]">
          <div>
            <button className="block font-semibold tabular-nums hover:underline" onClick={(e) => { e.stopPropagation(); onOpen(j.id); }} aria-label={`Open ${j.code}`}>{j.code}</button>
            {j.status === "new" ? <Waiting job={j} now={now} /> : <p className="text-sm text-muted">{timeOf(j.updated_at)}</p>}
          </div>
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-2"><span className="truncate font-medium">{j.customer_name}</span><AreaTag area={j.area} /></p>
            <p className="truncate text-sm text-muted">{j.address}</p>
          </div>
          <p className="flex min-w-0 items-center gap-2 text-[15px]">
            <TradeIcon trade={j.trade} size={18} className="shrink-0 text-muted" />
            <span className="truncate">{tradeLabel(j.trade)}</span>
          </p>
          <TechCell tech={j.technician} job={j} />
          <div className="flex justify-end"><RowEnd job={j} now={now} onAssign={onAssign} onDelete={onDelete} canDelete={canDelete} /></div>
        </div>
      ))}
    </div>
  );
}

function JobCards({ jobs, now, onOpen, onAssign, onDelete, canDelete }) {
  return (
    <ul className="space-y-3">
      {jobs.map((j) => (
        <li key={j.id}>
          <div onClick={() => onOpen(j.id)}
            className="cursor-pointer rounded-xl border border-line bg-surface p-4 transition-colors duration-150 active:bg-ink/[0.03]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <button className="font-semibold tabular-nums" onClick={(e) => { e.stopPropagation(); onOpen(j.id); }} aria-label={`Open ${j.code}`}>{j.code}</button>
                <p className="mt-0.5 flex min-w-0 items-center gap-2"><span className="truncate font-medium">{j.customer_name}</span><AreaTag area={j.area} /></p>
              </div>
              {j.status === "new" ? <Waiting job={j} now={now} /> : <StatusPill status={j.status} />}
            </div>
            <p className="mt-2 text-sm text-muted">{j.address}</p>
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="flex min-w-0 items-center gap-2 text-sm">
                <TradeIcon trade={j.trade} size={16} className="shrink-0 text-muted" />
                <span className="truncate">{tradeLabel(j.trade)}</span>
              </p>
              {j.status === "new" ? null : j.status === "cancelled" && canDelete ? (
                <button onClick={(e) => { e.stopPropagation(); onDelete(j); }} aria-label={`Delete ${j.code}`}
                  className="rounded-lg p-2 text-muted hover:text-danger"><Trash size={18} /></button>
              ) : <TechCell tech={j.technician} job={j} />}
            </div>
            {j.status === "new" && (
              <Button className="mt-4 w-full" onClick={(e) => { e.stopPropagation(); onAssign(j); }}>Assign technician</Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function Board({ onAuthError, user, needsCall = 0, onOpenReviews }) {
  const wide = useIsWide();
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("new");
  const [openId, setOpenId] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [creating, setCreating] = useState(false);
  const [autoCfg, setAutoCfg] = useState(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const [sound, setSound] = useState(store.get("mr-sound") !== "off");
  const [unseen, setUnseen] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [pushKey, setPushKey] = useState(null);
  const [pushOn, setPushOn] = useState(false);
  const [note, setNote] = useState("");
  const known = useRef(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const canDelete = user?.role === "owner";

  const load = useCallback(async () => {
    try {
      const rows = await api.listJobs(query.trim() ? { q: query.trim() } : { days: 2 });
      api.getDispatchSettings().then(setAutoCfg).catch(() => {});
      if (!query.trim()) {
        if (known.current) {
          const arrivals = rows.filter((j) => j.status === "new" && !known.current.has(j.id));
          if (arrivals.length) {
            setUnseen((n) => n + arrivals.length);
            if (soundRef.current) beep();
          }
        }
        known.current = new Set([...(known.current ?? []), ...rows.map((j) => j.id)]);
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

  // Phone alerts for new requests (Web Push)
  useEffect(() => {
    if (!DEMO) setManifest("/manifest-dispatch.webmanifest");
    api.getConfig().then((c) => setPushKey(c.push_key || null)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!pushKey || !pushSupported() || needsHomeScreen()) return;
    currentSubscription().then((sub) => {
      if (sub) { api.pushSubscribe(sub.toJSON()).catch(() => {}); setPushOn(true); }
    }).catch(() => {});
  }, [pushKey]);
  async function togglePush() {
    setNote("");
    if (needsHomeScreen()) {
      setNote("On iPhone: tap Share, then Add to Home Screen, and open Dispatch from your Home Screen to turn on phone alerts.");
      return;
    }
    try {
      if (pushOn) {
        const endpoint = await unsubscribe();
        if (endpoint) await api.pushUnsubscribe(endpoint);
        setPushOn(false);
        setNote("Phone alerts are off on this device.");
      } else {
        await api.pushSubscribe(await subscribe(pushKey));
        setPushOn(true);
        setNote("Phone alerts are on. You'll get a notification for every new request, even with this page closed.");
      }
    } catch (e) {
      setNote(e.code === "blocked" ? "Notifications are blocked for this site. Allow them in your browser or phone settings."
        : e.code === "dismissed" ? "Notifications weren't allowed. Try again and choose Allow." : "Couldn't change phone alerts. Try again.");
    }
  }
  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    store.set("mr-sound", next ? "on" : "off");
    if (next) beep();
  };

  const groups = useMemo(() => {
    const all = jobs ?? [];
    return {
      new: all.filter((j) => j.status === "new").sort((a, b) => (a.created_at > b.created_at ? 1 : -1)),
      progress: all.filter((j) => IN_PROGRESS.includes(j.status)).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)),
      closed: all.filter((j) => ["done", "cancelled"].includes(j.status)).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)),
    };
  }, [jobs]);

  const searching = !!query.trim();
  const shown = searching ? (jobs ?? []) : groups[tab];
  const waiting = groups.new.length;
  const List = wide ? JobTable : JobCards;
  const empty = {
    new: ["Nothing waiting", "New requests from the website and phone jobs appear here."],
    progress: ["No jobs in progress", "Assigned jobs show here until they're done."],
    closed: ["Nothing closed recently", "Completed and cancelled jobs from the last 2 days show here."],
  }[tab];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Jobs</h1>
          <p className="mt-0.5 text-[15px] text-muted">
            {jobs == null ? "Loading…" : waiting ? `${waiting} ${waiting === 1 ? "request needs" : "requests need"} a technician` : "Everything is assigned"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={toggleSound} aria-pressed={sound} title={sound ? "Sound is on for new requests" : "Sound is off"} aria-label={sound ? "Sound on" : "Sound off"} className="w-11 !px-0">
            {sound ? <Bell size={18} /> : <BellOff size={18} />}
          </Button>
          {pushKey && pushSupported() && (
            <Button variant="secondary" onClick={togglePush} aria-pressed={pushOn} title="Notifications for new requests on this device">
              <Smartphone size={18} /><span className="hidden sm:inline">{pushOn ? "Phone alerts on" : "Phone alerts"}</span>
            </Button>
          )}
          <Button onClick={() => setCreating(true)}><Plus size={18} /> <span className="hidden sm:inline">New phone job</span><span className="sm:hidden">New</span></Button>
        </div>
      </div>
      {note && (
        <p role="status" className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
          {note}
          {pushOn && <button className="font-semibold text-tide underline" onClick={() => api.pushTest().then(() => setNote("Test sent. It should arrive in a few seconds."))}>Send a test</button>}
        </p>
      )}

      {needsCall > 0 && (
        <button type="button" onClick={onOpenReviews}
          className="mt-5 flex w-full items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/[0.06] px-4 py-3 text-left">
          <span className="text-[15px] font-semibold text-danger">
            {needsCall === 1 ? "1 low rating needs a call today" : `${needsCall} low ratings need a call today`}
          </span>
          <span className="text-sm font-semibold text-danger underline">Open reviews</span>
        </button>
      )}
      {autoCfg && (
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3">
          <button type="button" role="switch" aria-checked={autoCfg.on} disabled={autoBusy}
            onClick={async () => { setAutoBusy(true); try { setAutoCfg(await api.updateDispatchSettings({ on: !autoCfg.on })); load(); } finally { setAutoBusy(false); } }}
            className="flex items-center gap-3 text-[15px] font-semibold">
            <span className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${autoCfg.on ? "bg-tide" : "bg-ink/20"}`}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${autoCfg.on ? "translate-x-[22px]" : "translate-x-0.5"}`} />
            </span>
            Auto-assign {autoCfg.on ? "on" : "off"}
          </button>
          {autoCfg.on && (
            <label className="flex items-center gap-2 text-sm text-muted">
              <span className="sr-only">Who can get a job</span>
              <select value={autoCfg.max_open_jobs} disabled={autoBusy}
                onChange={async (e) => { setAutoBusy(true); try { setAutoCfg(await api.updateDispatchSettings({ max_open_jobs: Number(e.target.value) })); load(); } finally { setAutoBusy(false); } }}
                className="h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink">
                <option value={1}>Only free technicians</option>
                <option value={2}>Up to 2 open jobs each</option>
                <option value={3}>Up to 3 open jobs each</option>
              </select>
            </label>
          )}
          <p className="text-sm text-muted">
            {autoCfg.on ? "New jobs go to a licensed, available technician in that county. Assigning by hand always wins." : "You assign every job yourself."}
          </p>
          {autoCfg.on && !!autoCfg.technicians_without_area?.length && (
            <p className="w-full text-sm font-medium text-st-arrived">
              Skipped until their counties are set (Technicians page): {autoCfg.technicians_without_area.join(", ")}.
            </p>
          )}
        </div>
      )}

      <div className="mt-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        {searching ? (
          <p className="h-11 border-b border-line text-[15px] font-semibold leading-[2.75rem]">
            {jobs ? `${jobs.length} result${jobs.length === 1 ? "" : "s"}` : "Searching…"}
          </p>
        ) : (
          <Tabs label="Jobs" value={tab} onChange={setTab} tabs={[
            { id: "new", label: "Needs a technician", count: groups.new.length, tone: "alert" },
            { id: "progress", label: "In progress", count: groups.progress.length },
            { id: "closed", label: "Closed", count: groups.closed.length },
          ]} />
        )}
        <label className="relative md:w-80">
          <span className="sr-only">Search jobs</span>
          <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <Input size="sm" className="pl-10" placeholder="Search jobs" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>

      <div className="mt-5">
        {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
        {jobs && (shown.length
          ? <List jobs={shown} now={now} onOpen={setOpenId} onAssign={setAssigning} onDelete={setDeleting} canDelete={canDelete} />
          : searching ? <Empty title="No jobs match your search" /> : <Empty title={empty[0]}>{empty[1]}</Empty>)}
      </div>

      <JobPanel jobId={openId} onClose={() => setOpenId(null)} onChanged={load} onAuthError={onAuthError}
        onAssign={(job) => setAssigning(job)} onDelete={(job) => setDeleting(job)} user={user} autoOn={!!autoCfg?.on} />
      <AssignDialog job={assigning} onClose={() => setAssigning(null)} onAssigned={load} />
      <NewJobModal open={creating} onClose={() => setCreating(false)} onCreated={(job) => { setCreating(false); load(); setOpenId(job.id); }} />
      <ConfirmWithPassword open={!!deleting} title={deleting ? `Delete ${deleting.code}?` : ""}
        message="This permanently removes the cancelled job and its history. A record that you deleted it is kept. Enter your password to confirm."
        confirmLabel="Delete job" onCancel={() => setDeleting(null)}
        onConfirm={async (password) => {
          await api.deleteJob(deleting.id, password);
          if (openId === deleting.id) setOpenId(null);
          setDeleting(null);
          load();
        }} />
    </div>
  );
}
