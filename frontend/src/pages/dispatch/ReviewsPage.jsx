import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { Button, Empty, ErrorNote, Field, Input, LinkButton, Modal, Spinner, Tabs } from "../../components/ui";
import { Phone } from "../../components/icons";
import { dateTimeOf, prettyPhone, tradeLabel } from "../../lib/format";

const BAD = ["late", "unprofessional", "poor_quality", "messy", "unclear"];

function Stars({ n }) {
  return (
    <span className="whitespace-nowrap text-lg leading-none" aria-label={`${n} star${n > 1 ? "s" : ""}`}>
      <span className="text-[#F5A623]">{"★".repeat(n)}</span><span className="text-line">{"★".repeat(5 - n)}</span>
    </span>
  );
}

function ReviewRow({ r, labels, isOwner, onCall, onHide }) {
  return (
    <li className={`rounded-xl border bg-surface p-4 ${r.low && !r.followed_up_at ? "border-danger/40" : "border-line"}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Stars n={r.stars} />
            {r.low && <span className="rounded-md bg-danger/10 px-1.5 py-0.5 text-xs font-semibold text-danger">Low rating</span>}
            {r.hidden && <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 text-xs font-semibold text-muted">Hidden from public card</span>}
          </div>
          <p className="mt-1 text-[15px]">
            <span className="font-semibold">{r.technician_name}</span>
            {r.job && <span className="text-muted">, {r.job.code} for {r.job.customer_name}, {tradeLabel(r.job.trade)}</span>}
          </p>
          <p className="text-xs text-muted">{dateTimeOf(r.created_at)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {r.low && !r.followed_up_at && r.job && (
            <>
              <LinkButton size="sm" href={`tel:${r.job.customer_phone}`}><Phone size={15} /> {prettyPhone(r.job.customer_phone)}</LinkButton>
              <Button size="sm" onClick={() => onCall(r)}>Mark called</Button>
            </>
          )}
          {isOwner && <Button size="sm" variant="ghost" onClick={() => onHide(r)}>{r.hidden ? "Show on card" : "Hide from card"}</Button>}
        </div>
      </div>
      {!!r.tags.length && (
        <ul className="mt-2 flex flex-wrap gap-1.5 text-sm">
          {r.tags.map((t) => <li key={t} className={`rounded-full px-2 py-0.5 font-medium ${BAD.includes(t) ? "bg-danger/10 text-danger" : "bg-ink/[0.05]"}`}>{labels[t] || t}</li>)}
        </ul>
      )}
      {r.comment && <p className="mt-2 whitespace-pre-line text-[15px]">“{r.comment}”</p>}
      {r.followed_up_at && (
        <p className="mt-2 text-sm text-st-done">Called by {r.followed_up_by}, {dateTimeOf(r.followed_up_at)}{r.follow_up_note ? `: ${r.follow_up_note}` : ""}</p>
      )}
    </li>
  );
}

export default function ReviewsPage({ onAuthError, user, onCountChange }) {
  const [tab, setTab] = useState("call");
  const [data, setData] = useState(null);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState("");
  const [calling, setCalling] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (tab === "techs") {
      api.reviewsSummary().then((d) => { setSummary(d); setError(""); }).catch((e) => { onAuthError(e); setError(e.message); });
    } else {
      api.listReviews(tab === "call" ? "call" : "all").then((d) => { setData(d); setError(""); onCountChange?.(d.needs_call); })
        .catch((e) => { onAuthError(e); setError(e.message); });
    }
  }, [tab, onAuthError, onCountChange]);
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]);

  const labels = data?.tag_labels || summary?.tag_labels || {};
  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight">Reviews</h1>
      <p className="mt-0.5 text-[15px] text-muted">Customers rate every job when it's done. Call every 1 or 2 star rating the same day.</p>
      <div className="mt-6">
        <Tabs label="Reviews" value={tab} onChange={setTab} tabs={[
          { id: "call", label: "Needs a call", count: data?.needs_call ?? null, tone: "alert" },
          { id: "all", label: "All reviews" },
          { id: "techs", label: "By technician" },
        ]} />
      </div>
      <div className="mt-5">
        <ErrorNote>{error}</ErrorNote>
        {tab !== "techs" && !data && !error && <div className="py-10 text-center text-muted"><Spinner /></div>}
        {tab !== "techs" && data && (data.reviews.length ? (
          <ul className="space-y-3">
            {data.reviews.map((r) => (
              <ReviewRow key={r.id} r={r} labels={labels} isOwner={user?.role === "owner"}
                onCall={(row) => { setCalling(row); setNote(""); }}
                onHide={async (row) => { await api.setReviewHidden(row.id, !row.hidden); load(); }} />
            ))}
          </ul>
        ) : tab === "call" ? <Empty title="No low ratings waiting for a call" /> : <Empty title="No reviews yet">They appear here as customers rate finished jobs.</Empty>)}
        {tab === "techs" && summary && (summary.technicians.length ? (
          <ul className="overflow-hidden rounded-xl border border-line bg-surface">
            {summary.technicians.map((s) => (
              <li key={s.technician_id ?? s.name} className="border-b border-line px-5 py-4 last:border-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-semibold">{s.name}{s.technician_id == null && <span className="font-normal text-muted"> (removed)</span>}</p>
                  <p className="text-[15px]"><span className="font-bold tabular-nums">{s.average.toFixed(1)}</span> <span className="text-[#F5A623]">★</span>
                    <span className="text-muted"> from {s.count} review{s.count > 1 ? "s" : ""}{s.low ? `, ${s.low} low` : ""}</span></p>
                </div>
                {!!Object.keys(s.tags).length && (
                  <ul className="mt-2 flex flex-wrap gap-1.5 text-sm">
                    {Object.entries(s.tags).sort((a, b) => b[1] - a[1]).map(([t, n]) => (
                      <li key={t} className={`rounded-full px-2 py-0.5 font-medium ${BAD.includes(t) ? "bg-danger/10 text-danger" : "bg-ink/[0.05]"}`}>{labels[t] || t} ×{n}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : <Empty title="No reviews yet" />)}
      </div>

      <Modal open={!!calling} onClose={() => setCalling(null)} title="Mark as called" subtitle={calling ? `${calling.job?.code}, ${calling.job?.customer_name}` : ""}>
        <form className="space-y-4 px-5 py-5 sm:px-6" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try { await api.followUpReview(calling.id, note); setCalling(null); load(); } catch (err) { setError(err.message); } finally { setBusy(false); }
        }}>
          <Field label="What happened? (optional)">{(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: apologized, sending a supervisor" maxLength={500} />}</Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCalling(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? <Spinner /> : "Save"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
