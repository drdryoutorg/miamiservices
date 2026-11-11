import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ErrorNote, Field, Input, LinkButton, Modal, Spinner, StatusPill, Textarea } from "../../components/ui";
import { ChevronDown, Copy, Phone, Pin, TradeIcon } from "../../components/icons";
import { STATUS, copyText, dateTimeOf, prettyPhone, timeOf } from "../../lib/format";
import { href, navigate } from "../../lib/router";
import { openWhatsApp, whatsappWebUrl } from "../../lib/whatsapp";
import { usd } from "../../lib/paypal";

const TAG_LABELS = {
  on_time: "On time", professional: "Professional", quality: "Quality work", clean: "Clean", explained: "Explained everything",
  late: "Late", unprofessional: "Unprofessional", poor_quality: "Poor quality", messy: "Messy", unclear: "Didn't explain",
};

function PaymentBlock({ job, busy, act }) {
  const p = job.payment;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  if (!p) return null;
  const done = p.status === "paid" || p.status === "pending";
  const paid = p.attempts.find((a) => a.status === "completed" || a.status === "pending");
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-2xl font-bold tabular-nums">{p.amount_cents ? usd(p.amount_cents) : "No price"}</p>
        {!done && !p.closed && !editing && (
          <button className="text-sm font-semibold text-tide" onClick={() => { setValue(p.amount_cents ? (p.amount_cents / 100).toFixed(2) : ""); setEditing(true); }}>Change amount</button>
        )}
      </div>
      <p className="text-sm text-muted">
        {p.amount_source === "job" ? "Set for this job" : `Fixed price for ${job.service.name_en}`}
        {p.amount_source === "job" && p.service_price_cents ? ` (service price ${usd(p.service_price_cents)})` : ""}
      </p>
      {editing && (
        <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={async (e) => {
          e.preventDefault();
          if (await act("amount", () => api.setJobAmount(job.id, value))) setEditing(false);
        }}>
          <span className="text-lg font-semibold">$</span>
          <Input size="sm" className="w-32" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Amount in dollars" />
          <Button size="sm" type="submit" disabled={busy === "amount"}>{busy === "amount" ? <Spinner /> : "Save"}</Button>
          {p.amount_source === "job" && (
            <Button size="sm" type="button" variant="ghost" onClick={async () => { if (await act("amount", () => api.setJobAmount(job.id, null))) setEditing(false); }}>Use service price</Button>
          )}
          <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
        </form>
      )}
      <div className="mt-3">
        {p.status === "paid" && paid && (
          <p className="text-[15px]"><span className="font-semibold text-st-done">Paid</span>{paid.completed_at ? ` ${dateTimeOf(paid.completed_at)}` : ""} by PayPal
            {paid.mode === "sandbox" && <span className="ml-2 rounded bg-st-arrived/10 px-1.5 py-0.5 text-xs font-semibold text-st-arrived">Test payment</span>}
          </p>
        )}
        {p.status === "pending" && <p className="text-[15px] font-semibold text-st-arrived">PayPal payment pending</p>}
        {p.closed && (
          <p className="text-[15px] font-semibold">Fully refunded: this job is closed. Open a new job if the customer needs the service again.</p>
        )}
        {p.attempts.filter((a) => a.refunded_cents > 0 || a.status === "partially_refunded").map((a) => (
          <div key={a.order_id} className="mt-2 rounded-lg border border-line px-3 py-2">
            {a.status === "refunded" ? (
              <p className="text-[15px] font-semibold text-muted">Refunded in PayPal: {usd(a.refunded_cents)}{a.refunds?.length > 1 ? ` in ${a.refunds.length} refunds` : ""}</p>
            ) : a.refunded_cents > 0 ? (
              <p className="text-[15px] font-semibold text-st-arrived">Partly refunded in PayPal: {usd(a.refunded_cents)} refunded, {usd(a.net_cents)} still paid</p>
            ) : (
              <p className="text-[15px] font-semibold text-st-arrived">Partly refunded in PayPal: PayPal didn't list the amount, check it there</p>
            )}
            {a.tip_refunded_cents > 0 && <p className="text-sm text-muted">{usd(a.tip_refunded_cents)} of it came from the tip.</p>}
            {!!a.refunds?.length && (
              <ul className="mt-1 space-y-0.5 text-xs text-muted">
                {a.refunds.map((r) => (
                  <li key={r.refund_id} className="break-all">
                    {usd(r.amount_cents)} {r.status === "COMPLETED" ? "refunded" : r.status.toLowerCase()}, {dateTimeOf(r.refunded_at)} (refund {r.refund_id})
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {(p.status === "unpaid" || p.status === "no_price") && (
          <p className="text-sm text-muted">{job.status === "done" ? "Not paid yet. The customer can pay on their tracking page." : "The customer can pay on their tracking page once the job is done."}</p>
        )}
        {paid && <p className="mt-1 break-all text-xs text-muted">PayPal transaction {paid.capture_id}{paid.payer_email ? `, ${paid.payer_email}` : ""}</p>}
        {!!p.attempts.length && (() => {
          const last = p.attempts.map((a) => a.checked_at).filter(Boolean).sort().pop();
          return (
            <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted">
              {last ? `Checked with PayPal ${dateTimeOf(last)}` : "Not checked with PayPal yet"}
              <button type="button" className="font-semibold text-tide" disabled={busy === "check"}
                onClick={() => act("check", () => api.checkPayments(job.id))}>{busy === "check" ? "Checking…" : "Check with PayPal now"}</button>
            </p>
          );
        })()}
        {p.tip_cents > 0 && (
          <p className="mt-2 text-[15px]">
            Tip {usd(p.tip_cents)} for {job.technician?.name?.split(" ")[0] || "the technician"} (100% theirs):{" "}
            <span className={p.tip_paid_cents >= p.tip_cents ? "font-semibold text-st-done" : "font-semibold text-st-arrived"}>
              {p.tip_paid_cents >= p.tip_cents ? "paid" : "chosen, not paid yet"}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
import { JobFields } from "./NewJobModal";

const STEPS = [["created_at", "Received"], ["assigned_at", "Assigned"], ["en_route_at", "On the way"], ["arrived_at", "Arrived"], ["done_at", "Done"]];
const NEXT = { assigned: "en_route", en_route: "arrived", arrived: "done" };

function Section({ title, children, aside }) {
  return (
    <section className="px-5 py-5 sm:px-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-muted">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Fold({ title, children, open, onToggle }) {
  return (
    <section className="px-5 sm:px-6">
      <button onClick={onToggle} aria-expanded={open} className="flex w-full items-center justify-between py-4 text-[15px] font-semibold">
        {title}
        <ChevronDown size={18} className={`text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="pb-5">{children}</div>}
    </section>
  );
}

export default function JobPanel({ jobId, onClose, onChanged, onAuthError, onAssign, onDelete, user, autoOn = false }) {
  const [job, setJob] = useState(null);
  const [services, setServices] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState(null);
  const [fold, setFold] = useState("");
  const [notes, setNotes] = useState("");
  const [note, setNote] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [copied, setCopied] = useState(false);

  const fresh = useCallback((d) => { setJob(d); setNotes(d.dispatcher_notes || ""); }, []);
  const reload = useCallback(() => api.getJob(jobId).then(fresh).catch((e) => { onAuthError(e); setError(e.message); }), [jobId, fresh, onAuthError]);

  useEffect(() => {
    if (!jobId) { setJob(null); return; }
    setError(""); setForm(null); setFold(""); setCancelling(false);
    reload();
    api.getServices().then(setServices).catch(() => {});
  }, [jobId, reload]);
  // Refresh after the assign dialog (opened from here) closes.
  useEffect(() => {
    if (!jobId) return undefined;
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [jobId, reload]);

  async function act(key, fn) {
    setBusy(key);
    setError("");
    try {
      const d = await fn();
      if (d && d.id) fresh(d);
      onChanged();
      return true;
    } catch (e) {
      onAuthError(e);
      setError(e.message);
      reload();
      return false;
    } finally {
      setBusy("");
    }
  }

  const open = job && !["done", "cancelled"].includes(job.status);
  const assigned = job?.technician && ["assigned", "en_route", "arrived"].includes(job.status);
  const trackingToken = job?.tracking_url.split("/").pop();
  const canMessage = job?.technician && !job.technician.removed && job.status !== "cancelled";

  const footer = job && (
    open ? (
      <Button variant="danger" onClick={() => setCancelling(true)}>Cancel job</Button>
    ) : (
      <>
        {job.status === "cancelled" && user?.role === "owner" && <Button variant="danger" onClick={() => onDelete(job)}>Delete</Button>}
        <Button variant="secondary" disabled={!!busy} onClick={() => act("reopen", () => api.setJobStatus(job.id, job.technician && !job.technician.removed ? "assigned" : "new"))}>Reopen</Button>
      </>
    )
  );

  return (
    <>
    <Modal open={!!jobId} onClose={onClose} side title={job ? job.code : "Job"}
      subtitle={job && <span className="flex flex-wrap items-center gap-2"><StatusPill status={job.status} /> Received {dateTimeOf(job.created_at)}</span>}
      footer={footer}>
      {!job && !error && <div className="p-10 text-center text-muted"><Spinner /></div>}
      {error && <div className="px-5 pt-5 sm:px-6"><ErrorNote>{error}</ErrorNote></div>}

      {job && (
        <div className="divide-y divide-line">
          {job.notify_problem && (
            <div role="alert" className="flex flex-wrap items-center gap-3 bg-danger/[0.06] px-5 py-4 sm:px-6">
              <p className="flex-1 text-[15px] font-semibold text-danger">{job.notify_problem}</p>
              <Button size="sm" variant="secondary" disabled={busy === "handled"} onClick={() => act("handled", () => api.notifyHandled(job.id))}>Mark handled</Button>
            </div>
          )}

          <Section title="Customer" aside={!form && <Button size="sm" variant="ghost" onClick={() => {
            setForm({ name: job.customer_name, phone: job.customer_phone, street: job.street ?? job.address, unit: job.unit ?? "", zip_code: job.zip_code ?? "", service_code: job.service.code, description: job.description, language: job.language });
          }}>Edit</Button>}>
            {form ? (
              <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await act("edit", () => api.updateJob(job.id, form))) setForm(null); }}>
                <JobFields form={form} setForm={setForm} services={services} hideNotes />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" onClick={() => setForm(null)}>Cancel</Button>
                  <Button type="submit" disabled={busy === "edit"}>{busy === "edit" ? <Spinner /> : "Save"}</Button>
                </div>
              </form>
            ) : (
              <div>
                <p className="text-lg font-semibold">{job.customer_name}</p>
                <p className="mt-1 text-[15px]">{job.address}</p>
                {job.area && <p className="text-sm text-muted">{job.area} County</p>}
                {job.address_verified !== true && (
                  <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="font-semibold text-danger">{job.address_verified === false ? "Address not found" : "Address not checked"}</span>
                    <button className="font-semibold text-tide underline" disabled={busy === "addr"} onClick={() => act("addr", () => api.confirmAddress(job.id))}>I confirmed it with the customer</button>
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <LinkButton size="sm" href={`tel:${job.customer_phone}`}><Phone size={16} /> {prettyPhone(job.customer_phone)}</LinkButton>
                  <LinkButton size="sm" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.address)}`} target="_blank" rel="noopener"><Pin size={16} /> Map</LinkButton>
                </div>
                <div className="mt-4 rounded-lg bg-ink/[0.04] px-4 py-3">
                  <p className="flex items-center gap-2 text-sm font-semibold"><TradeIcon trade={job.trade} size={16} /> {job.service.name_en}</p>
                  {job.description && <p className="mt-1.5 whitespace-pre-line text-[15px] leading-relaxed">{job.description}</p>}
                  <p className="mt-2 text-xs text-muted">{job.source === "phone" ? "Taken by phone" : "Sent from the website"}, {job.language === "es" ? "Spanish" : "English"}</p>
                </div>
              </div>
            )}
          </Section>

          <Section title="Technician" aside={job.favorite && <span className="text-sm font-semibold text-flare">♥ Asked for {job.favorite.name}</span>}>
            {job.technician ? (
              <div className="flex items-center gap-3">
                <Avatar src={job.technician.photo_url} name={job.technician.name} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{job.technician.name}{job.technician.removed && <span className="font-normal text-muted"> (removed)</span>}</p>
                  {job.technician.phone && <p className="text-sm text-muted">{prettyPhone(job.technician.phone)}</p>}
                </div>
                {assigned && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="secondary" onClick={() => onAssign(job)}>Reassign</Button>
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act("unassign", () => api.unassignJob(job.id))}>Unassign</Button>
                  </div>
                )}
              </div>
            ) : open ? (
              <div className="space-y-3">
                {job.dispatch_note && <p className="text-sm text-st-arrived">Auto-assign: {job.dispatch_note}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button className="flex-1" onClick={() => onAssign(job)}>Assign technician</Button>
                  {autoOn && job.auto_hold && (
                    <Button variant="secondary" disabled={!!busy} onClick={() => act("auto", () => api.releaseToAuto(job.id))}>Let auto-assign pick</Button>
                  )}
                </div>
              </div>
            ) : <p className="text-[15px] text-muted">Nobody was assigned.</p>}
            {job.technician && job.auto_assigned && <p className="mt-2 text-sm text-muted">Assigned automatically. Reassign or unassign to take over.</p>}
          </Section>

          {job.status !== "cancelled" ? (
            <Section title="Progress">
              <ol className="grid grid-cols-5 gap-1">
                {STEPS.map(([key, label]) => {
                  const at = job[key];
                  return (
                    <li key={key} className="min-w-0">
                      <div className={`h-1.5 rounded-full ${at ? "bg-tide" : "bg-line"}`} />
                      <p className={`mt-2 truncate text-xs font-semibold ${at ? "text-ink" : "text-muted"}`}>{label}</p>
                      <p className="text-xs tabular-nums text-muted">{at ? timeOf(at) : ""}</p>
                    </li>
                  );
                })}
              </ol>
              {job.live && (
                <p className="mt-3 text-sm">
                  <span className="font-semibold">{job.live.eta ? `About ${job.live.eta.minutes} min away` : "On the way"}</span>
                  <span className={job.live.fresh ? "text-muted" : "font-medium text-st-arrived"}>
                    {", "}{job.live.fresh ? `location updated ${job.live.age_seconds < 60 ? "just now" : `${Math.round(job.live.age_seconds / 60)} min ago`}` : `last location ${Math.round(job.live.age_seconds / 60)} min ago`}
                  </span>
                </p>
              )}
              {assigned && NEXT[job.status] && (
                <div className="mt-4 flex items-center gap-3">
                  <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act("step", () => api.setJobStatus(job.id, NEXT[job.status]))}>
                    Mark {STATUS[NEXT[job.status]].label.toLowerCase()}
                  </Button>
                  <span className="text-xs text-muted">Usually the technician does this from their phone.</span>
                </div>
              )}
            </Section>
          ) : (
            <Section title="Cancelled">
              <p className="text-[15px]">{job.cancel_reason || "No reason given."}</p>
            </Section>
          )}

          {canMessage && (
            <Section title="WhatsApp">
              <div className="grid gap-2 sm:grid-cols-2">
                {job.whatsapp.map((w) => (
                  <Button key={w.target} variant="secondary" size="sm" onClick={() => { act(`wa-${w.target}`, () => api.logWhatsapp(job.id, w.target)); openWhatsApp(w.to, w.text); }}>
                    {w.target === "customer" ? "Message the customer" : `Message ${job.technician.name.split(" ")[0]}`}
                  </Button>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <button className="inline-flex items-center gap-1.5 font-semibold text-tide" onClick={async () => { if (await copyText(job.tracking_url)) { setCopied(true); setTimeout(() => setCopied(false), 1800); } }}>
                  <Copy size={15} /> {copied ? "Copied" : "Copy tracking link"}
                </button>
                <button className="font-semibold text-tide" onClick={() => { onClose(); navigate(href("track", trackingToken)); }}>See what the customer sees</button>
                {job.whatsapp[0] && <a className="text-muted underline" target="_blank" rel="noopener" href={whatsappWebUrl(job.whatsapp[0].to, job.whatsapp[0].text)}>WhatsApp Web</a>}
              </div>
            </Section>
          )}

          {job.review && (
            <Section title="Customer rating">
              <p className="text-lg leading-none" aria-label={`${job.review.stars} stars`}>
                <span className="text-[#F5A623]">{"★".repeat(job.review.stars)}</span><span className="text-line">{"★".repeat(5 - job.review.stars)}</span>
                {job.review.low && <span className="ml-2 rounded-md bg-danger/10 px-1.5 py-0.5 align-middle text-xs font-semibold text-danger">Low rating</span>}
              </p>
              {!!job.review.tags.length && <p className="mt-2 text-sm text-muted">{job.review.tags.map((t) => TAG_LABELS[t] || t).join(", ")}</p>}
              {job.review.comment && <p className="mt-1 text-[15px]">“{job.review.comment}”</p>}
              {job.review.followed_up_at && <p className="mt-1 text-sm text-st-done">Called by {job.review.followed_up_by}</p>}
            </Section>
          )}

          {job.status !== "cancelled" && (
            <Section title="Payment"><PaymentBlock job={job} busy={busy} act={act} /></Section>
          )}

          <Section title="Notes for the technician">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Gate code, parking, pets" className="min-h-[72px]" />
            {notes !== (job.dispatcher_notes || "") && (
              <div className="mt-2 flex justify-end">
                <Button size="sm" disabled={busy === "notes"} onClick={() => act("notes", () => api.updateJob(job.id, { dispatcher_notes: notes }))}>{busy === "notes" ? <Spinner /> : "Save notes"}</Button>
              </div>
            )}
          </Section>

          <Fold title={`Activity (${job.events.length})`} open={fold === "activity"} onToggle={() => setFold(fold === "activity" ? "" : "activity")}>
            <form className="mb-4 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (note.trim() && await act("note", () => api.addNote(job.id, note))) setNote(""); }}>
              <Input size="sm" placeholder="Add an internal note" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" size="sm" variant="secondary" className="h-10" disabled={!note.trim() || busy === "note"}>Add</Button>
            </form>
            <ol className="space-y-3">
              {[...job.events].reverse().map((ev) => (
                <li key={ev.id} className="text-[15px]">
                  <p className={ev.kind === "blocked" || ev.kind === "whatsapp_failed" ? "text-danger" : ""}>{ev.detail}</p>
                  <p className="text-xs text-muted">{ev.actor}, {dateTimeOf(ev.at)}</p>
                </li>
              ))}
            </ol>
          </Fold>
        </div>
      )}

    </Modal>
      <Modal open={cancelling} onClose={() => setCancelling(false)} title={job ? `Cancel ${job.code}?` : ""}>
        <form className="space-y-4 px-5 py-5 sm:px-6" onSubmit={async (e) => {
          e.preventDefault();
          if (await act("cancel", () => api.setJobStatus(job.id, "cancelled", reason))) { setCancelling(false); setReason(""); }
        }}>
          <Field label="Reason (optional)">{(p) => <Input {...p} placeholder="For example: the customer fixed it" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          <p className="text-sm text-muted">The customer's tracking page will show the request as cancelled.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCancelling(false)}>Keep job</Button>
            <Button type="submit" variant="danger-solid" disabled={busy === "cancel"}>{busy === "cancel" ? <Spinner /> : "Cancel job"}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
