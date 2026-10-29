import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ErrorNote, LinkButton, Modal, Spinner, StatusPill } from "../../components/ui";
import { Chat, Copy, Lock, Phone, Pin, TradeIcon } from "../../components/icons";
import { STATUS, copyText, dateTimeOf, prettyPhone, timeOf, tradeLabel } from "../../lib/format";
import { href, navigate } from "../../lib/router";
import { openWhatsApp, whatsappWebUrl } from "../../lib/whatsapp";
import { JobFields } from "./NewJobModal";

const Section = ({ title, children, aside }) => (
  <section className="border-b border-line px-5 py-5">
    <div className="mb-3 flex items-center justify-between gap-3">
      <h3 className="font-cond text-xl font-bold">{title}</h3>
      {aside}
    </div>
    {children}
  </section>
);

function AddressStatus({ job, busy, onConfirm }) {
  const v = job.address_verified;
  const outside = (job.address_note || "").includes("outside the service area");
  const tone = v === true && !outside ? "text-st-done" : v === false || outside ? "text-danger" : "text-st-arrived";
  const title = v === true ? "Address verified" : v === false ? "Address not found" : "Address not checked";
  return (
    <div className={`rounded-lg border border-line px-3 py-2 text-sm ${v === true && !outside ? "bg-surface" : "bg-st-arrived/10"}`}>
      <p className={`font-semibold ${tone}`}>{outside ? `${title}, outside service area` : title}</p>
      {job.address_note && <p className="mt-0.5 text-muted">{job.address_note}</p>}
      {v !== true && (
        <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={onConfirm}>
          {busy ? <Spinner /> : "I confirmed it with the customer"}
        </Button>
      )}
    </div>
  );
}

const EVENT_STYLE = { blocked: "text-danger", whatsapp_failed: "text-danger", assigned: "text-st-assigned", note: "text-ink" };

export default function JobPanel({ jobId, onClose, onChanged, onAuthError }) {
  const [job, setJob] = useState(null);
  const [services, setServices] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [confirmTech, setConfirmTech] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [notes, setNotes] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState("");
  const [showAll, setShowAll] = useState(false);

  const fresh = useCallback((d) => {
    setJob(d);
    setNotes(d.dispatcher_notes || "");
  }, []);

  useEffect(() => {
    if (!jobId) { setJob(null); return; }
    setError(""); setEditing(false); setConfirmTech(null); setCancelling(false); setShowAll(false);
    api.getJob(jobId).then(fresh).catch((e) => { onAuthError(e); setError(e.message); });
    api.getServices().then(setServices).catch(() => {});
  }, [jobId, fresh, onAuthError]);

  async function act(key, fn) {
    setBusy(key);
    setError("");
    try {
      const d = await fn();
      if (d) fresh(d);
      onChanged();
      return true;
    } catch (e) {
      onAuthError(e);
      setError(e.message);
      // A refused assignment is recorded in the activity log, so reload it.
      api.getJob(jobId).then(fresh).catch(() => {});
      return false;
    } finally {
      setBusy("");
    }
  }

  const assign = (tech, allow = false) => act(`assign-${tech.id}`, () => api.assignJob(job.id, tech.id, allow)).then((ok) => ok && setConfirmTech(null));
  const setStatus = (status, reason) => act(`status-${status}`, () => api.setJobStatus(job.id, status, reason));
  const sendWhatsapp = (w) => {
    act(`wa-${w.target}`, () => api.logWhatsapp(job.id, w.target));
    openWhatsApp(w.to, w.text);
  };
  const copy = async (key, text) => {
    if (await copyText(text)) { setCopied(key); setTimeout(() => setCopied(""), 1800); }
  };

  const startEdit = () => {
    setForm({ name: job.customer_name, phone: job.customer_phone, street: job.street ?? job.address, unit: job.unit ?? "", zip_code: job.zip_code ?? "", service_code: job.service.code, description: job.description, language: job.language });
    setEditing(true);
  };
  const saveEdit = async (e) => {
    e.preventDefault();
    if (await act("edit", () => api.updateJob(job.id, form))) setEditing(false);
  };

  const open = job && !["done", "cancelled"].includes(job.status);
  const assigned = job?.technician && ["assigned", "en_route", "arrived"].includes(job.status);
  const trackingToken = job?.tracking_url.split("/").pop();
  const candidates = job?.candidates ?? [];
  const visible = showAll ? candidates : candidates.slice(0, 6);

  return (
    <Modal open={!!jobId} onClose={onClose} side title={job ? job.code : "Job"}>
      {!job && !error && <div className="p-10 text-center text-muted"><Spinner /></div>}
      {error && <div className="px-5 pt-4"><ErrorNote>{error}</ErrorNote></div>}

      {job && (
        <div>
          {/* Summary */}
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
            <StatusPill status={job.status} />
            <span className="flex items-center gap-1.5 font-semibold text-tide"><TradeIcon trade={job.trade} size={18} /> {job.service.name_en}</span>
            <span className="ml-auto text-sm text-muted">Received {dateTimeOf(job.created_at)} by {job.source === "phone" ? "phone" : "web form"}</span>
          </div>

          {job.notify_problem && (
            <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-line bg-danger/10 px-5 py-3">
              <p className="flex-1 text-[15px] font-semibold text-danger">{job.notify_problem}. Call them, or use the manual WhatsApp button below.</p>
              <Button size="sm" variant="outline" disabled={busy === "handled"} onClick={() => act("handled", () => api.notifyHandled(job.id))}>
                {busy === "handled" ? <Spinner /> : "I've handled it"}
              </Button>
            </div>
          )}

          {/* Customer */}
          <Section title="Customer" aside={!editing && <Button size="sm" variant="ghost" onClick={startEdit}>Edit</Button>}>
            {editing ? (
              <form onSubmit={saveEdit} className="space-y-4">
                <JobFields form={form} setForm={setForm} services={services} hideNotes />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
                  <Button type="submit" variant="dark" disabled={busy === "edit"}>{busy === "edit" ? <Spinner /> : "Save changes"}</Button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <p className="text-lg font-semibold">{job.customer_name} <span className="ml-1 text-sm font-medium text-muted">{job.language === "es" ? "Spanish" : "English"}</span></p>
                <div className="flex flex-wrap gap-2">
                  <LinkButton href={`tel:${job.customer_phone}`} size="sm"><Phone size={16} /> {prettyPhone(job.customer_phone)}</LinkButton>
                  <LinkButton href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.address)}`} target="_blank" rel="noopener" size="sm"><Pin size={16} /> Map</LinkButton>
                </div>
                <p className="text-[15px]">{job.address}</p>
                <AddressStatus job={job} busy={busy === "addr"} onConfirm={() => act("addr", () => api.confirmAddress(job.id))} />
                {job.description && <p className="whitespace-pre-line rounded-lg bg-ink/5 px-3 py-2 text-[15px]">{job.description}</p>}
              </div>
            )}
          </Section>

          {/* Technician */}
          <Section title="Technician">
            {job.technician ? (
              <div className="mb-4 flex items-center gap-3 rounded-xl border border-line bg-surface p-3">
                <Avatar src={job.technician.photo_url} name={job.technician.name} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{job.technician.name}</p>
                  <p className="text-sm text-muted">{prettyPhone(job.technician.phone)}</p>
                </div>
                {assigned && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("unassign", () => api.unassignJob(job.id))}>Unassign</Button>}
              </div>
            ) : (
              <p className="mb-3 text-[15px] text-muted">Not assigned yet.</p>
            )}

            {open && (
              <>
                <p className="mb-2 text-sm font-semibold text-muted">{job.technician ? "Reassign to" : "Assign to"} ({tradeLabel(job.trade)})</p>
                <ul className="space-y-2">
                  {visible.filter((c) => c.id !== job.technician?.id).map((c) => (
                    <li key={c.id} className={`rounded-xl border p-3 ${c.hard_block ? "border-danger/25 bg-danger/5" : "border-line bg-surface"}`}>
                      <div className="flex items-center gap-3">
                        <Avatar src={c.photo_url} name={c.name} size={36} />
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">{c.name} <span className="font-normal text-muted">{c.active_jobs ? `${c.active_jobs} open job${c.active_jobs > 1 ? "s" : ""}` : "free"}</span></p>
                          <p className={`text-sm ${c.hard_block ? "font-medium text-danger" : c.needs_confirm ? "text-st-arrived" : "text-muted"}`}>
                            {c.hard_block && <Lock size={13} className="mr-1 inline -translate-y-px" />}{c.reason}
                          </p>
                        </div>
                        {c.hard_block ? (
                          <span className="shrink-0 text-sm font-semibold text-danger">Blocked</span>
                        ) : (
                          <Button size="sm" variant={c.needs_confirm ? "outline" : "dark"} disabled={!!busy}
                            onClick={() => (c.needs_confirm ? setConfirmTech(c) : assign(c))}>
                            {busy === `assign-${c.id}` ? <Spinner /> : "Assign"}
                          </Button>
                        )}
                      </div>
                      {confirmTech?.id === c.id && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                          <p className="flex-1 text-sm">{tradeLabel(job.trade)} isn't in {c.name}'s trades. Assign anyway?</p>
                          <Button size="sm" variant="outline" onClick={() => setConfirmTech(null)}>No</Button>
                          <Button size="sm" variant="dark" onClick={() => assign(c, true)}>Assign anyway</Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {candidates.length > 6 && (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show all ${candidates.length}`}</Button>
                )}
                {!candidates.length && <p className="text-sm text-muted">No active technicians. Add them in the Technicians tab.</p>}
              </>
            )}
          </Section>

          {/* WhatsApp + tracking */}
          {job.technician && job.status !== "cancelled" && (
            <Section title="Customer updates">
              {job.whatsapp_mode === "twilio" ? (
                <p className="mb-3 text-[15px] text-muted">WhatsApp messages go out automatically when you assign. Use these buttons only if a send failed (see Activity).</p>
              ) : (
                <p className="mb-3 text-[15px] text-muted">Tap to open WhatsApp with the message ready, then press send.</p>
              )}
              <div className="space-y-2">
                {job.whatsapp.map((w) => (
                  <div key={w.target} className="rounded-xl border border-line bg-surface p-3">
                    <Button variant={w.target === "customer" ? "tide" : "outline"} className="w-full" onClick={() => sendWhatsapp(w)}>
                      <Chat size={18} /> {w.label}
                    </Button>
                    <p className="mt-2 text-sm text-muted">{w.text}</p>
                    <a href={whatsappWebUrl(w.to, w.text)} target="_blank" rel="noopener"
                      onClick={() => act(`wa-${w.target}`, () => api.logWhatsapp(job.id, w.target))}
                      className="mt-1 inline-block text-sm text-tide underline">No WhatsApp app on this computer? Use WhatsApp Web</a>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => copy("track", job.tracking_url)}><Copy size={16} /> {copied === "track" ? "Copied" : "Copy tracking link"}</Button>
                <Button size="sm" variant="ghost" onClick={() => { onClose(); navigate(href("track", trackingToken)); }}>Open customer's tracking page</Button>
              </div>
            </Section>
          )}

          {/* Status */}
          <Section title="Status">
            <div className="flex flex-wrap gap-2">
              {open && job.technician && ["en_route", "arrived", "done"].filter((s) => s !== job.status).map((s) => (
                <Button key={s} size="sm" variant="outline" disabled={!!busy} onClick={() => setStatus(s)}>Mark {STATUS[s].label.toLowerCase()}</Button>
              ))}
              {open && !cancelling && <Button size="sm" variant="danger" onClick={() => setCancelling(true)}>Cancel job</Button>}
              {!open && (
                <Button size="sm" variant="outline" disabled={!!busy}
                  onClick={() => setStatus(job.technician ? "assigned" : "new")}>Reopen job</Button>
              )}
            </div>
            {job.cancel_reason && <p className="mt-3 text-[15px] text-muted">Cancelled: {job.cancel_reason}</p>}
            {cancelling && (
              <div className="mt-3 space-y-2">
                <input className="field" placeholder="Reason (optional), e.g. customer fixed it" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setCancelling(false)}>Keep job</Button>
                  <Button size="sm" variant="danger" disabled={!!busy}
                    onClick={async () => { if (await setStatus("cancelled", cancelReason)) { setCancelling(false); setCancelReason(""); } }}>Cancel job</Button>
                </div>
              </div>
            )}
            <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
              {[["Assigned", job.assigned_at], ["On the way", job.en_route_at], ["Arrived", job.arrived_at], ["Done", job.done_at]].map(([k, v]) => (
                <div key={k}><dt className="text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v ? timeOf(v) : "–"}</dd></div>
              ))}
            </dl>
          </Section>

          {/* Notes for technician */}
          <Section title="Notes for the technician">
            <textarea className="field min-h-[80px]" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Gate code, parking, pets…" />
            {notes !== (job.dispatcher_notes || "") && (
              <div className="mt-2 flex justify-end">
                <Button size="sm" variant="dark" disabled={busy === "notes"} onClick={() => act("notes", () => api.updateJob(job.id, { dispatcher_notes: notes }))}>
                  {busy === "notes" ? <Spinner /> : "Save notes"}
                </Button>
              </div>
            )}
          </Section>

          {/* Activity */}
          <Section title="Activity">
            <form className="mb-4 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (note.trim() && await act("note", () => api.addNote(job.id, note))) setNote(""); }}>
              <input className="field !min-h-[2.75rem] !text-[15px]" placeholder="Add an internal note" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" variant="outline" disabled={!note.trim() || busy === "note"}>Add</Button>
            </form>
            <ol className="space-y-3">
              {[...job.events].reverse().map((ev) => (
                <li key={ev.id} className="text-[15px]">
                  <p className={EVENT_STYLE[ev.kind] ?? "text-ink"}>{ev.detail}</p>
                  <p className="text-sm text-muted">{ev.actor}, {dateTimeOf(ev.at)}</p>
                </li>
              ))}
            </ol>
          </Section>
        </div>
      )}
    </Modal>
  );
}
