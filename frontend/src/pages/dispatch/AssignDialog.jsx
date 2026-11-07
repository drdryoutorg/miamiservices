import { useEffect, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ErrorNote, Modal, Spinner } from "../../components/ui";
import { ChevronDown, Lock } from "../../components/icons";
import { tradeLabel } from "../../lib/format";
import { openWhatsApp, whatsappWebUrl } from "../../lib/whatsapp";

function Row({ c, action }) {
  return (
    <li className="flex items-center gap-3 py-3">
      <Avatar src={c.photo_url} name={c.name} size={40} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-semibold">{c.name}
          {c.favorite && <span className="rounded-md bg-flare/10 px-1.5 py-0.5 text-xs font-semibold text-flare">♥ Customer's favorite</span>}
        </p>
        <p className="text-sm text-muted">{c.active_jobs ? `${c.active_jobs} open job${c.active_jobs > 1 ? "s" : ""}` : "Free now"}</p>
      </div>
      {action}
    </li>
  );
}

// Assigning in two steps: pick a technician, then send the WhatsApp messages.
export default function AssignDialog({ job, onClose, onAssigned }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const [done, setDone] = useState(null);
  const [showBlocked, setShowBlocked] = useState(false);
  const [sent, setSent] = useState({});

  useEffect(() => {
    if (!job) return;
    setDetail(null); setError(""); setDone(null); setShowBlocked(false); setSent({});
    api.getJob(job.id).then(setDetail).catch((e) => setError(e.message));
  }, [job]);

  async function assign(c, allow = false) {
    setBusy(c.id);
    setError("");
    try {
      const d = await api.assignJob(job.id, c.id, allow);
      setDone(d);
      onAssigned?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  function send(w) {
    api.logWhatsapp(job.id, w.target).catch(() => {});
    setSent((s) => ({ ...s, [w.target]: true }));
    openWhatsApp(w.to, w.text);
  }

  const candidates = detail?.candidates ?? [];
  const ready = candidates.filter((c) => c.ok);
  const confirm = candidates.filter((c) => c.needs_confirm);
  const blocked = candidates.filter((c) => c.hard_block);
  const tech = done?.technician;

  return (
    <Modal open={!!job} onClose={onClose}
      title={done ? `${job?.code} assigned to ${tech?.name}` : `Assign ${job?.code ?? ""}`}
      subtitle={job ? `${tradeLabel(job.trade)}, ${job.customer_name}${job.area ? `, ${job.area}` : ""}` : ""}>
      <div className="px-5 py-5 sm:px-6">
        <ErrorNote>{error}</ErrorNote>
        {!detail && !error && <div className="py-10 text-center text-muted"><Spinner /></div>}

        {detail && !done && (
          <>
            {ready.length ? (
              <ul className="-my-1 divide-y divide-line">
                {ready.map((c) => (
                  <Row key={c.id} c={c} action={
                    <Button size="sm" disabled={!!busy} onClick={() => assign(c)}>{busy === c.id ? <Spinner /> : "Assign"}</Button>} />
                ))}
              </ul>
            ) : (
              <p className="rounded-lg bg-ink/[0.04] px-4 py-3 text-[15px]">
                Nobody can take this {tradeLabel(job.trade).toLowerCase()} job right now. Add a technician, or verify a license in Technicians.
              </p>
            )}

            {!!confirm.length && (
              <div className="mt-5">
                <p className="text-sm font-semibold">Not listed for {tradeLabel(job.trade).toLowerCase()}</p>
                <ul className="divide-y divide-line">
                  {confirm.map((c) => (
                    <Row key={c.id} c={c} action={
                      <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => assign(c, true)}>{busy === c.id ? <Spinner /> : "Assign anyway"}</Button>} />
                  ))}
                </ul>
              </div>
            )}

            {!!blocked.length && (
              <div className="mt-5 border-t border-line pt-4">
                <button onClick={() => setShowBlocked(!showBlocked)} aria-expanded={showBlocked}
                  className="flex w-full items-center justify-between text-sm font-semibold text-muted hover:text-ink">
                  Can't take this job ({blocked.length})
                  <ChevronDown size={18} className={`transition-transform duration-200 ${showBlocked ? "rotate-180" : ""}`} />
                </button>
                {showBlocked && (
                  <ul className="mt-2 space-y-2">
                    {blocked.map((c) => (
                      <li key={c.id} className="flex gap-2 text-sm">
                        <Lock size={15} className="mt-0.5 shrink-0 text-muted" />
                        <span><span className="font-semibold">{c.name}:</span> <span className="text-muted">{c.reason.replace(/^Blocked: /, "")}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}

        {done && (
          <div>
            {done.whatsapp_mode === "twilio" ? (
              <p className="text-[15px]">The customer and {tech?.name} were sent WhatsApp messages automatically.</p>
            ) : (
              <>
                <p className="text-[15px]">Now let them know. Each button opens WhatsApp with the message ready to send.</p>
                <div className="mt-4 grid gap-2">
                  {done.whatsapp.map((w) => (
                    <div key={w.target}>
                      <Button variant={sent[w.target] ? "secondary" : "tide"} className="w-full" onClick={() => send(w)}>
                        {sent[w.target] ? "Opened" : w.target === "customer" ? "Send tracking link to the customer" : `Send the job to ${tech?.name}`}
                      </Button>
                      <a href={whatsappWebUrl(w.to, w.text)} target="_blank" rel="noopener"
                        onClick={() => { api.logWhatsapp(job.id, w.target).catch(() => {}); setSent((s) => ({ ...s, [w.target]: true })); }}
                        className="mt-1 inline-block text-xs text-muted underline hover:text-ink">Use WhatsApp Web instead</a>
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className="mt-6 flex justify-end"><Button variant="secondary" onClick={onClose}>Done</Button></div>
          </div>
        )}
      </div>
    </Modal>
  );
}
