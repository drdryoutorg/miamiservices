import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ErrorNote, Field, Modal, Spinner, Input, Select } from "../../components/ui";
import { Camera, Chat, Copy, Lock, Plus, Refresh, TradeIcon } from "../../components/icons";
import { LICENSED_TRADES, TRADES, copyText, dateTimeOf, prettyPhone, todayMiami, tradeLabel } from "../../lib/format";
import { href, navigate } from "../../lib/router";
import { openWhatsApp, whatsappWebUrl } from "../../lib/whatsapp";

function TradePicker({ value, onChange }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Trades">
      {Object.keys(TRADES).map((code) => {
        const on = value.includes(code);
        return (
          <button key={code} type="button" aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== code) : [...value, code])}
            className={`inline-flex h-10 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold ${on ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink hover:border-ink/40"}`}>
            <TradeIcon trade={code} size={16} /> {tradeLabel(code)}
          </button>
        );
      })}
    </div>
  );
}

const MAX_DAYS_AHEAD = 800; // Florida contractor licenses renew every 2 years (matches the backend)

function maxExpiry() {
  const d = new Date(`${todayMiami()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + MAX_DAYS_AHEAD);
  return d.toISOString().slice(0, 10);
}

function LicenseForm({ initial, licenseTypes, onSave, onCancel, busy }) {
  const firstCode = (trade) => Object.keys(licenseTypes[trade] ?? {})[0] ?? "";
  const [f, setF] = useState(initial
    ? { trade: initial.trade, license_type: initial.license_type, number: initial.number, expires_on: initial.expires_on }
    : { trade: "electrical", license_type: firstCode("electrical"), number: "", expires_on: "" });
  const [error, setError] = useState("");
  const set = (k) => (e) => { setF((x) => ({ ...x, [k]: e.target.value })); setError(""); };
  const code = f.license_type;

  function submit(e) {
    e.preventDefault();
    const number = f.number.toUpperCase().replace(/[\s-]/g, "");
    if (!new RegExp(`^${code}\\d{5,8}$`).test(number)) {
      setError(`Class ${code} license numbers look like ${code}1234567: ${code} followed by its digits. Copy it exactly from DBPR.`);
      return;
    }
    if (!f.expires_on || f.expires_on > maxExpiry()) {
      setError("Use the exact expiry date shown on DBPR (Florida licenses renew every 2 years).");
      return;
    }
    onSave({ ...f, number });
  }

  return (
    <form noValidate className="grid gap-3 rounded-xl border border-line bg-paper p-3 sm:grid-cols-2" onSubmit={submit}>
      <Field label="Trade">
        {(p) => (
          <Select {...p} value={f.trade}
            onChange={(e) => { setF({ ...f, trade: e.target.value, license_type: firstCode(e.target.value) }); setError(""); }}>
            {LICENSED_TRADES.map((t) => <option key={t} value={t}>{tradeLabel(t)}</option>)}
          </Select>
        )}
      </Field>
      <Field label="License class">
        {(p) => (
          <Select {...p} value={f.license_type} onChange={set("license_type")}>
            {Object.entries(licenseTypes[f.trade] ?? {}).map(([c, name]) => <option key={c} value={c}>{c}: {name}</option>)}
          </Select>
        )}
      </Field>
      <Field label="License number">{(p) => <Input {...p} className="uppercase" value={f.number} onChange={set("number")} placeholder={`${code}1234567`} required />}</Field>
      <Field label="Expires on">{(p) => <Input {...p} type="date" max={maxExpiry()} value={f.expires_on} onChange={set("expires_on")} required />}</Field>
      <p className="text-sm text-muted sm:col-span-2">
        Copy the number and expiry exactly as shown on DBPR. A new or changed license can't be used for jobs until the owner verifies it.
      </p>
      {error && <div className="sm:col-span-2"><ErrorNote>{error}</ErrorNote></div>}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" variant="primary" disabled={busy}>{busy ? <Spinner /> : "Save license"}</Button>
      </div>
    </form>
  );
}

function VerifyPanel({ lic, tech, dbprUrl, busy, onCancel, onConfirm }) {
  const [checked, setChecked] = useState(false);
  return (
    <div className="mt-3 w-full space-y-2 rounded-lg border border-line bg-paper p-3 text-[15px]">
      <p>1. Open <a href={dbprUrl} target="_blank" rel="noopener" className="font-semibold text-tide underline">myfloridalicense.com</a>, choose Verify a License, and search <b>{lic.number}</b>.</p>
      <p>2. Check it shows <b>Current, Active</b>, belongs to <b>{tech.name}</b>, and expires on <b>{lic.expires_on}</b>.</p>
      <label className="flex items-start gap-2 font-semibold">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        I checked it on DBPR and everything matches.
      </label>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={!checked || busy} onClick={onConfirm}>{busy ? <Spinner /> : "Mark verified"}</Button>
      </div>
    </div>
  );
}

const ACTION_LABEL = {
  tech_added: "Added", tech_changed: "Changed", photo: "Photo", link: "Link",
  license_added: "License added", license_changed: "License changed", license_verified: "License verified", license_removed: "License removed",
};

function TechEditor({ tech, licenseTypes, canVerify, dbprUrl, onClose, onSaved }) {
  const [t, setT] = useState(tech);
  const [form, setForm] = useState({ name: tech.name, phone: tech.phone, trades: tech.trades });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [licEdit, setLicEdit] = useState(null); // license id, "new", or null
  const [copied, setCopied] = useState(false);
  const [verifying, setVerifying] = useState(null);
  const [history, setHistory] = useState([]);
  const fileRef = useRef(null);

  const loadHistory = useCallback(() => { api.techHistory(tech.id).then(setHistory).catch(() => {}); }, [tech.id]);
  useEffect(loadHistory, [loadHistory]);

  async function act(key, fn) {
    setBusy(key);
    setError("");
    try {
      const out = await fn();
      setT(out);
      onSaved();
      loadHistory();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  }

  const dirty = form.name !== t.name || form.phone !== t.phone || form.trades.slice().sort().join() !== t.trades.slice().sort().join();
  const token = t.link.split("/").pop();
  const linkMsg = `Hi ${t.name.split(" ")[0]}, this is your Miami Rescue 24/7 jobs page. Keep it on your home screen: ${t.link}`;

  return (
    <Modal open onClose={onClose} title={t.name} wide>
      <div className="space-y-6 p-5">
        <ErrorNote>{error}</ErrorNote>

        <div className="flex items-center gap-4">
          <Avatar src={t.photo_url} name={t.name} size={84} />
          <div>
            <p className="text-sm text-muted">Customers see this photo on the tracking page.</p>
            <input ref={fileRef} type="file" accept="image/*" className="hidden"
              onChange={(e) => { const file = e.target.files?.[0]; if (file) act("photo", () => api.uploadTechPhoto(t.id, file)); e.target.value = ""; }} />
            <Button size="sm" variant="outline" className="mt-2" disabled={busy === "photo"} onClick={() => fileRef.current?.click()}>
              {busy === "photo" ? <Spinner /> : <><Camera size={16} /> {t.photo_url ? "Change photo" : "Add photo"}</>}
            </Button>
          </div>
        </div>

        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); act("save", () => api.updateTechnician(t.id, form)); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name">{(p) => <Input {...p} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
            <Field label="Mobile (WhatsApp)">{(p) => <Input {...p} type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />}</Field>
          </div>
          <div>
            <p className="mb-1.5 text-[15px] font-semibold">Trades</p>
            <TradePicker value={form.trades} onChange={(trades) => setForm({ ...form, trades })} />
          </div>
          {dirty && <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy === "save" || !form.trades.length}>{busy === "save" ? <Spinner /> : "Save changes"}</Button></div>}
        </form>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-cond text-[26px] font-extrabold leading-none">Florida licenses</h3>
            {licEdit !== "new" && <Button size="sm" variant="outline" onClick={() => setLicEdit("new")}><Plus size={16} /> Add license</Button>}
          </div>
          <p className="mb-3 text-sm text-muted">
            Electrical, plumbing and HVAC jobs only go to a technician with a matching license that is verified on DBPR
            and not expired. {canVerify ? "As the owner, you verify licenses." : "Only the owner account can verify a license."}
          </p>
          {licEdit === "new" && (
            <div className="mb-3">
              <LicenseForm licenseTypes={licenseTypes} busy={busy === "lic"} onCancel={() => setLicEdit(null)}
                onSave={async (f) => { if (await act("lic", () => api.addLicense(t.id, f))) setLicEdit(null); }} />
            </div>
          )}
          <ul className="space-y-2">
            {t.licenses.map((l) => licEdit === l.id ? (
              <li key={l.id}>
                <LicenseForm initial={l} licenseTypes={licenseTypes} busy={busy === "lic"} onCancel={() => setLicEdit(null)}
                  onSave={async (f) => { if (await act("lic", () => api.updateLicense(t.id, l.id, f))) setLicEdit(null); }} />
              </li>
            ) : (
              <li key={l.id} className={`flex flex-wrap items-center gap-3 rounded-xl border p-3 ${l.expired || !l.verified ? "border-danger/30 bg-danger/5" : "border-line bg-surface"}`}>
                <TradeIcon trade={l.trade} size={20} className="text-tide" />
                <div className="min-w-[13rem] flex-1">
                  <p className="font-semibold">{tradeLabel(l.trade)} <span className="font-normal text-muted">{l.license_type}: {licenseTypes[l.trade]?.[l.license_type]}</span></p>
                  <p className={`text-sm ${l.expired ? "font-semibold text-danger" : l.expires_soon ? "font-semibold text-st-arrived" : "text-muted"}`}>
                    {l.number}, {l.expired ? "expired" : "expires"} {l.expires_on}{l.expires_soon && !l.expired ? " (renew soon)" : ""}
                  </p>
                  {l.verified ? (
                    <p className="text-sm font-medium text-st-done">Verified on DBPR by {l.verified_by}, {dateTimeOf(l.verified_at)}</p>
                  ) : !l.expired && (
                    <p className="flex items-center gap-1 text-sm font-semibold text-danger">
                      <Lock size={14} /> Not verified, so it can't be used for jobs yet{canVerify ? "." : ". Ask the owner to verify it."}
                    </p>
                  )}
                </div>
                <div className="ml-auto flex shrink-0 gap-1">
                  {canVerify && !l.verified && !l.expired && verifying !== l.id && (
                    <Button size="sm" variant="primary" onClick={() => setVerifying(l.id)}>Verify</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setLicEdit(l.id)}>Edit</Button>
                  <Button size="sm" variant="ghost" className="text-danger" disabled={busy === `del-${l.id}`}
                    onClick={() => act(`del-${l.id}`, () => api.deleteLicense(t.id, l.id))}>Remove</Button>
                </div>
                {verifying === l.id && (
                  <VerifyPanel lic={l} tech={t} dbprUrl={dbprUrl} busy={busy === `ver-${l.id}`} onCancel={() => setVerifying(null)}
                    onConfirm={async () => { if (await act(`ver-${l.id}`, () => api.verifyLicense(t.id, l.id))) setVerifying(null); }} />
                )}
              </li>
            ))}
            {!t.licenses.length && licEdit !== "new" && <li className="rounded-xl border border-dashed border-line p-3 text-sm text-muted">No licenses on record.</li>}
          </ul>
        </div>

        <div>
          <h3 className="mb-2 font-cond text-[26px] font-extrabold leading-none">Technician link</h3>
          <p className="mb-2 text-sm text-muted">Private link to their jobs. No app or password: anyone with the link sees this technician's jobs, so only send it to them.</p>
          <p className="break-all rounded-lg bg-ink/5 px-3 py-2 font-mono text-sm">{t.link}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="tide" onClick={() => openWhatsApp(t.phone, linkMsg)}>
              <Chat size={16} /> Send by WhatsApp
            </Button>
            <Button size="sm" variant="outline" onClick={async () => { if (await copyText(t.link)) { setCopied(true); setTimeout(() => setCopied(false), 1800); } }}>
              <Copy size={16} /> {copied ? "Copied" : "Copy"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { onClose(); navigate(href("tech", token)); }}>Open their view</Button>
            <Button size="sm" variant="ghost" disabled={busy === "link"} onClick={() => act("link", () => api.regenerateTechLink(t.id))}>
              <Refresh size={16} /> New link (old one stops working)
            </Button>
          </div>
          <a href={whatsappWebUrl(t.phone, linkMsg)} target="_blank" rel="noopener" className="mt-1 inline-block text-sm text-tide underline">
            No WhatsApp app on this computer? Use WhatsApp Web
          </a>
        </div>

        <div>
          <h3 className="mb-2 font-cond text-[26px] font-extrabold leading-none">History</h3>
          {history.length ? (
            <ol className="max-h-56 space-y-2 overflow-y-auto">
              {history.map((h, i) => (
                <li key={i} className="text-[15px]">
                  <p><span className="font-semibold">{ACTION_LABEL[h.action] ?? h.action}:</span> {h.detail}</p>
                  <p className="text-sm text-muted">{h.actor}, {dateTimeOf(h.at)}</p>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm text-muted">No changes recorded yet.</p>}
        </div>

        <div className="flex items-center justify-between border-t border-line pt-4">
          <p className="text-sm text-muted">{t.active ? "Inactive technicians can't be assigned." : "This technician is inactive."}</p>
          <Button size="sm" variant={t.active ? "danger" : "outline"} disabled={busy === "active"}
            onClick={() => act("active", () => api.updateTechnician(t.id, { active: !t.active }))}>
            {t.active ? "Deactivate" : "Reactivate"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function NewTech({ onClose, onCreated }) {
  const [f, setF] = useState({ name: "", phone: "", trades: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title="Add technician">
      <form className="space-y-4 p-5" onSubmit={async (e) => {
        e.preventDefault();
        if (!f.name.trim() || !f.phone.trim() || !f.trades.length) { setError("Fill in name, mobile and at least one trade."); return; }
        setBusy(true); setError("");
        try { onCreated(await api.createTechnician(f)); } catch (err) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Field label="Name">{(p) => <Input {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Mobile (WhatsApp)">{(p) => <Input {...p} type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="305 234 5678" />}</Field>
        <div><p className="mb-1.5 text-[15px] font-semibold">Trades</p><TradePicker value={f.trades} onChange={(trades) => setF({ ...f, trades })} /></div>
        <p className="text-sm text-muted">Add licenses and a photo on the next screen.</p>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? <Spinner /> : "Add technician"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function Technicians({ onAuthError, user }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    api.listTechnicians().then((d) => { setData(d); setError(""); }).catch((e) => { onAuthError(e); setError(e.message); });
  }, [onAuthError]);
  useEffect(load, [load]);

  const today = todayMiami();

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="font-cond text-[44px] font-extrabold leading-none">Technicians</h1>
        <Button onClick={() => setAdding(true)} className="shrink-0"><Plus size={18} /> <span className="sm:hidden">Add</span><span className="hidden sm:inline">Add technician</span></Button>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {!data && !error && <div className="py-10 text-center text-muted"><Spinner /></div>}

      <ul className="grid gap-3 md:grid-cols-2">
        {data?.technicians.map((t) => {
          const problems = t.licenses.filter((l) => l.expired || l.expires_soon);
          const usable = (tr) => t.licenses.some((l) => l.trade === tr && l.expires_on >= today && l.verified);
          const missing = t.trades.filter((tr) => LICENSED_TRADES.includes(tr) && !usable(tr));
          const unverified = (tr) => t.licenses.some((l) => l.trade === tr && l.expires_on >= today && !l.verified);
          return (
            <li key={t.id}>
              <button onClick={() => setEditing(t)} className={`flex w-full transition-colors duration-200 ease-snap hover:border-ink/40 items-start gap-3 rounded-xl border-[1.5px] border-line bg-surface p-4 text-left ${t.active ? "" : "opacity-60"}`}>
                <Avatar src={t.photo_url} name={t.name} size={52} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-lg font-semibold">
                    {t.name}
                    {!t.active && <span className="text-sm font-medium text-muted">inactive</span>}
                    {t.active_jobs > 0 && <span className="text-sm font-medium text-st-assigned">{t.active_jobs} open job{t.active_jobs > 1 ? "s" : ""}</span>}
                  </p>
                  <p className="text-sm text-muted">{prettyPhone(t.phone)}</p>
                  <p className="mt-2 flex flex-wrap gap-1.5">
                    {t.trades.map((tr) => (
                      <span key={tr} className="inline-flex items-center gap-1 rounded-md bg-ink/5 px-2 py-0.5 text-sm font-medium">
                        <TradeIcon trade={tr} size={14} /> {tradeLabel(tr)}
                      </span>
                    ))}
                  </p>
                  {missing.map((tr) => (
                    <p key={tr} className="mt-2 flex items-center gap-1.5 text-sm font-semibold text-danger">
                      <Lock size={14} /> {unverified(tr) ? `${tradeLabel(tr)} license not verified yet` : `No valid ${tradeLabel(tr)} license`}, so {t.name.split(" ")[0]} can't take these jobs
                    </p>
                  ))}
                  {problems.filter((l) => !l.expired).map((l) => (
                    <p key={l.id} className="mt-1 text-sm font-semibold text-st-arrived">{tradeLabel(l.trade)} license expires {l.expires_on}</p>
                  ))}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {data && !data.technicians.length && (
        <p className="rounded-xl border border-dashed border-line p-8 text-center text-muted">No technicians yet. Add your team to start assigning jobs.</p>
      )}

      {editing && (
        <TechEditor tech={editing} licenseTypes={data?.license_types ?? {}} canVerify={!!data?.can_verify}
          dbprUrl={data?.dbpr_url ?? "https://www.myfloridalicense.com/"} onClose={() => setEditing(null)} onSaved={load} />
      )}
      {adding && (
        <NewTech onClose={() => setAdding(false)} onCreated={(t) => { setAdding(false); load(); setEditing(t); }} />
      )}
    </div>
  );
}
