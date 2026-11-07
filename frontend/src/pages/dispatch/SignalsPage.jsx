import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { Button, Empty, ErrorNote, Field, Input, Modal, Spinner } from "../../components/ui";
import { dateTimeOf, prettyPhone } from "../../lib/format";

// Leakage signals (brief rule 7). Owner only. Signals, not accusations: each shows its evidence,
// and the owner marks it reviewed with what they found.
function Reviewed({ r }) {
  return r ? <p className="mt-2 text-sm text-st-done">Reviewed by {r.by}, {dateTimeOf(r.at)}{r.note ? `: ${r.note}` : ""}</p> : null;
}

export default function SignalsPage({ onAuthError, onCountChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [reviewing, setReviewing] = useState(null);   // { kind, key, title }
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.getSignals().then((d) => { setData(d); setError(""); onCountChange?.(d.open); }).catch((e) => { onAuthError(e); setError(e.message); });
  }, [onAuthError, onCountChange]);
  useEffect(() => { load(); }, [load]);

  const card = (open) => `rounded-xl border bg-surface p-4 ${open ? "border-st-arrived/50" : "border-line"}`;
  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight">Signals</h1>
      <p className="mt-0.5 max-w-3xl text-[15px] text-muted">
        Simple flags that a customer and a technician may be doing business outside Miami Rescue. They're signals, not proof:
        look into each one, then mark it reviewed. Only you (the owner) see this page.
      </p>
      <div className="mt-6">
        <ErrorNote>{error}</ErrorNote>
        {!data && !error && <div className="py-10 text-center text-muted"><Spinner /></div>}
        {data && (
          <div className="space-y-8">
            <section>
              <h2 className="text-lg font-bold">Repeat client went quiet</h2>
              <p className="text-sm text-muted">
                {data.min_jobs}+ finished jobs with the same technician, the last one with him, and no request for {data.quiet_days}+ days.
              </p>
              <ul className="mt-3 space-y-3">
                {data.repeat_quiet.map((r) => (
                  <li key={r.key} className={card(!r.reviewed)}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{r.customer_name} <span className="font-normal text-muted">{prettyPhone(r.customer_phone)}</span></p>
                        <p className="text-[15px]">{r.jobs_together} jobs with <span className="font-semibold">{r.technician_name}</span> ({r.jobs.join(", ")}), then nothing for {r.days_quiet} days</p>
                        <p className="text-sm text-muted">Last job {r.last_job_code}, {dateTimeOf(r.last_job_at)}</p>
                      </div>
                      {!r.reviewed && <Button size="sm" onClick={() => { setReviewing({ kind: "repeat_quiet", key: r.key, title: `${r.customer_name} and ${r.technician_name}` }); setNote(""); }}>Mark reviewed</Button>}
                    </div>
                    <Reviewed r={r.reviewed} />
                  </li>
                ))}
                {!data.repeat_quiet.length && <Empty title="No repeat clients have gone quiet" />}
              </ul>
            </section>
            <section>
              <h2 className="text-lg font-bold">Cancelled, but looks completed</h2>
              <p className="text-sm text-muted">Jobs cancelled after the technician arrived, or after they were marked done.</p>
              <ul className="mt-3 space-y-3">
                {data.cancelled_after_arrival.map((r) => (
                  <li key={r.key} className={card(!r.reviewed)}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{r.code}: {r.customer_name} <span className="font-normal text-muted">{prettyPhone(r.customer_phone)}</span></p>
                        <p className="text-[15px]">
                          <span className="font-semibold">{r.technician_name}</span> arrived {dateTimeOf(r.arrived_at)}
                          {r.minutes_on_site != null && `, cancelled ${r.minutes_on_site} min later`}{r.was_marked_done && " (it had been marked done)"}
                        </p>
                        <p className="text-sm text-muted">Cancelled by {r.cancelled_by || "someone"}{r.reason ? `: "${r.reason}"` : ", no reason given"}</p>
                      </div>
                      {!r.reviewed && <Button size="sm" onClick={() => { setReviewing({ kind: "cancelled_after_arrival", key: r.key, title: r.code }); setNote(""); }}>Mark reviewed</Button>}
                    </div>
                    <Reviewed r={r.reviewed} />
                  </li>
                ))}
                {!data.cancelled_after_arrival.length && <Empty title="No jobs cancelled after arrival" />}
              </ul>
            </section>
          </div>
        )}
      </div>
      <Modal open={!!reviewing} onClose={() => setReviewing(null)} title="Mark reviewed" subtitle={reviewing?.title}>
        <form className="space-y-4 px-5 py-5 sm:px-6" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try { const d = await api.reviewSignal(reviewing.kind, reviewing.key, note); setData(d); onCountChange?.(d.open); setReviewing(null); }
          catch (err) { setError(err.message); } finally { setBusy(false); }
        }}>
          <Field label="What did you find? (optional)">{(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="For example: called the customer, the AC broke again, all fine" />}</Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReviewing(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? <Spinner /> : "Save"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
