import React, { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../fonts";
import "../index.css";
import { demoApi, resetDemo, setDemoDelay, setDemoTestPhones } from "../api/demo";
import { Wordmark } from "../components/ui";
import { CASES } from "./cases";
import { runCases } from "./harness";
import server from "./server-results.json";

const DEMO_LOGIN = ["ernesto@miamirescue247.com", "pilot2026"];
const serverById = Object.fromEntries((server.results || []).map((r) => [r.id, r]));
const SECTIONS = [...new Set(CASES.map((c) => c.section))];

const BADGE = {
  pass: "bg-st-done/15 text-st-done",
  fail: "bg-danger/15 text-danger",
  skip: "bg-ink/10 text-muted",
  running: "bg-tide/15 text-tide",
};
const LABEL = { pass: "Pass", fail: "Fail", skip: "Skipped", running: "Running" };

function Result({ r }) {
  if (!r) return <span className="text-sm text-muted">Not run yet</span>;
  return (
    <div>
      <span className={`inline-block rounded-full px-2 py-0.5 font-cond text-[15px] font-bold ${BADGE[r.status]}`}>{LABEL[r.status]}</span>
      <p className={`mt-1 break-words text-sm ${r.status === "fail" ? "font-medium text-danger" : "text-muted"}`}>{r.got}</p>
    </div>
  );
}

function Tally({ title, sub, counts, total }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <p className="text-sm font-semibold text-muted">{title}</p>
      {counts ? (
        <p className="mt-1 font-cond text-4xl font-bold tabular-nums">
          <span className={counts.fail ? "text-danger" : "text-st-done"}>{counts.pass}</span>
          <span className="text-2xl text-muted">/{total}</span>
        </p>
      ) : <p className="mt-1 font-cond text-3xl font-bold text-muted">Not run</p>}
      <p className="mt-1 text-sm text-muted">{sub}</p>
    </div>
  );
}

function App() {
  const [live, setLive] = useState({});
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState("all");

  const liveCounts = useMemo(() => {
    const vals = Object.values(live).filter((r) => r.status !== "running");
    if (!vals.length) return null;
    return vals.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), { pass: 0, fail: 0, skip: 0 });
  }, [live]);

  async function run() {
    setRunning(true);
    setLive({});
    setDemoDelay(0);
    setDemoTestPhones(true); // cases use fictional 555-01xx numbers, like the server's test switch
    resetDemo();
    await demoApi.login(...DEMO_LOGIN);
    const ctx = {
      env: "demo",
      api: demoApi,
      realPhoneRules: async (fn) => {
        setDemoTestPhones(false);
        try { return await fn(); } finally { setDemoTestPhones(true); }
      },
      anonymous: async (fn) => {
        await demoApi.logout();
        try { return await fn(); } finally { await demoApi.login(...DEMO_LOGIN); }
      },
    };
    await runCases(CASES, ctx, (r) => setLive((prev) => ({ ...prev, [r.id]: r })));
    resetDemo();
    setDemoTestPhones(false);
    setDemoDelay(120);
    setRunning(false);
  }

  const differs = (c) => {
    const a = live[c.id]?.status; const b = serverById[c.id]?.status;
    return a && b && a !== "skip" && b !== "skip" && a !== b;
  };
  const shown = CASES.filter((c) => {
    if (filter === "fail") return live[c.id]?.status === "fail" || serverById[c.id]?.status === "fail";
    if (filter === "diff") return differs(c);
    return true;
  });
  const ranAt = server.ran_at ? new Date(server.ran_at).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" }) : null;
  const liveSkips = CASES.filter((c) => c.only && !c.only.includes("demo")).length;

  return (
    <div className="min-h-screen pb-16">
      <header className="sticky top-0 z-20 bg-night text-white" style={{ top: "env(safe-area-inset-top, 0px)" }}>
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3"><Wordmark light /><span className="hidden text-white/70 sm:inline">Test runner</span></div>
          <button onClick={run} disabled={running}
            className="h-11 rounded-lg bg-flare px-5 font-semibold text-white disabled:opacity-60">
            {running ? `Running… ${Object.keys(live).length}/${CASES.length}` : liveCounts ? "Run again" : "Run all tests"}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 sm:px-6">
        <section className="py-6">
          <h1 className="font-cond text-4xl font-bold">Does every rule work as expected?</h1>
          <p className="mt-2 max-w-3xl text-[17px] leading-relaxed text-muted">
            {CASES.length} checks covering the request form, service area, address lookup, tracking page, logins,
            the license rule and its tricks, assignment, the technician view and dispatcher actions. Each one runs
            through the app's own code: the form's rules and the API.
          </p>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <Tally title="This browser (live)" total={CASES.length} counts={liveCounts}
              sub={`Press Run: uses the demo's built-in backend. ${liveSkips} server-only checks are skipped.`} />
            <Tally title="Real server (recorded)" total={CASES.length} counts={server.summary?.pass != null ? server.summary : null}
              sub={ranAt ? `FastAPI + PostgreSQL, ran ${ranAt} (Miami time).` : "No recorded run."} />
            <Tally title="Backend unit tests (recorded)" total={server.pytest?.total ?? 0}
              counts={server.pytest ? { pass: server.pytest.passed, fail: server.pytest.total - server.pytest.passed } : null}
              sub="pytest suite, same run." />
          </div>
          {server.notes && <p className="mt-3 text-sm text-muted">Server run: {server.notes}</p>}
          <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Show">
            {[["all", "All checks"], ["fail", "Failures only"], ["diff", "Live and server disagree"]].map(([k, l]) => (
              <button key={k} onClick={() => setFilter(k)} aria-pressed={filter === k}
                className={`h-10 rounded-lg border px-3 text-sm font-semibold ${filter === k ? "border-ink bg-ink text-paper" : "border-line bg-surface"}`}>{l}</button>
            ))}
          </div>
        </section>

        {SECTIONS.map((section) => {
          const rows = shown.filter((c) => c.section === section);
          if (!rows.length) return null;
          return (
            <section key={section} className="mb-6">
              <h2 className="mb-2 font-cond text-2xl font-bold">{section}</h2>
              <div className="overflow-hidden rounded-2xl border border-line bg-surface">
                <div className="hidden grid-cols-[3.5rem_minmax(0,1.6fr)_minmax(0,1.2fr)_minmax(0,1.2fr)] gap-4 border-b border-line px-4 py-2 text-sm font-semibold text-muted md:grid">
                  <span>#</span><span>Tried / should happen</span><span>This browser</span><span>Real server</span>
                </div>
                {rows.map((c) => (
                  <div key={c.id} className={`grid gap-2 border-b border-line px-4 py-3 last:border-0 md:grid-cols-[3.5rem_minmax(0,1.6fr)_minmax(0,1.2fr)_minmax(0,1.2fr)] md:gap-4 ${differs(c) ? "bg-st-arrived/10" : ""}`}>
                    <span className="font-cond text-lg font-bold text-muted">{c.id}</span>
                    <div>
                      <p className="font-semibold">{c.name}</p>
                      <p className="text-sm text-muted">Should: {c.expect}</p>
                    </div>
                    <div><span className="text-xs font-semibold uppercase text-muted md:hidden">This browser </span><Result r={live[c.id]} /></div>
                    <div><span className="text-xs font-semibold uppercase text-muted md:hidden">Real server </span><Result r={serverById[c.id]} /></div>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
        {!shown.length && <p className="rounded-2xl border border-dashed border-line p-8 text-center text-muted">Nothing to show for this filter.</p>}

        {server.pytest && (
          <details className="mt-8 rounded-2xl border border-line bg-surface p-4">
            <summary className="cursor-pointer font-cond text-xl font-bold">Backend unit tests: {server.pytest.passed}/{server.pytest.total} passed</summary>
            <ul className="mt-3 grid gap-1 text-sm sm:grid-cols-2">
              {server.pytest.tests.map((tc) => (
                <li key={`${tc.file}.${tc.name}`} className="flex gap-2">
                  <span className={tc.status === "pass" ? "text-st-done" : "text-danger"}>{tc.status === "pass" ? "Pass" : "Fail"}</span>
                  <span className="text-muted">{tc.file}:</span> <span className="break-all">{tc.name}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<React.StrictMode><App /></React.StrictMode>);
