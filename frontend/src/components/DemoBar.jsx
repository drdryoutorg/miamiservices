import { useState } from "react";
import { demoJobs, demoTechnicians, resetDemo } from "../api/demo";
import { href, navigate } from "../lib/router";

// Test harness for the demo build only: jump between the four roles.
export default function DemoBar() {
  const [open, setOpen] = useState(false);
  const go = (url) => { setOpen(false); navigate(url); };
  const item = "block w-full rounded-lg px-3 py-2 text-left text-[15px] hover:bg-ink/5";
  return (
    <div className="fixed right-3 z-50" style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)" }}>
      {open && (
        <div className="mb-2 max-h-[70vh] w-72 overflow-y-auto rounded-2xl border border-line bg-surface p-2 shadow-xl">
          <p className="px-3 pb-1 pt-2 text-sm text-muted">Pilot demo. Data stays in this browser.</p>
          <button className={item} onClick={() => go(href("request"))}>1. Customer request form</button>
          <button className={item} onClick={() => go(href("dispatch"))}>2. Dispatch board</button>
          <p className="px-3 pb-1 pt-3 text-sm font-semibold text-muted">3. Technician view</p>
          {demoTechnicians().filter((t) => t.active).map((t) => (
            <button key={t.token} className={item} onClick={() => go(href("tech", t.token))}>{t.name}</button>
          ))}
          <p className="px-3 pb-1 pt-3 text-sm font-semibold text-muted">4. Customer tracking page</p>
          {demoJobs().slice().reverse().slice(0, 8).map((j) => (
            <button key={j.token} className={item} onClick={() => go(href("track", j.token))}>{j.code} <span className="text-muted">{j.customer}</span></button>
          ))}
          <button className={`${item} mt-2 border-t border-line text-danger`} onClick={() => { resetDemo(); setOpen(false); window.location.reload(); }}>Reset demo data</button>
        </div>
      )}
      <button onClick={() => setOpen(!open)} aria-expanded={open}
        className="ml-auto flex h-12 items-center gap-2 rounded-full bg-ink px-5 font-semibold text-paper shadow-lg">
        {open ? "Close" : "Switch view"}
      </button>
    </div>
  );
}
