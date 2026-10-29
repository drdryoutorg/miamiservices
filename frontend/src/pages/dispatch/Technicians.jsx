import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ConfirmWithPassword, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Tabs } from "../../components/ui";
import { Camera, ChevronDown, ChevronRight, Copy, Lock, Plus, Refresh, TradeIcon } from "../../components/icons";
import { LICENSED_TRADES, TRADES, copyText, dateTimeOf, prettyPhone, todayMiami, tradeLabel } from "../../lib/format";
import { href, navigate } from "../../lib/router";
import { openWhatsApp, whatsappWebUrl } from "../../lib/whatsapp";

const MAX_DAYS_AHEAD = 800; // Florida contractor licenses renew every 2 years (matches the backend)
function maxExpiry() {
  const d = new Date(`${todayMiami()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + MAX_DAYS_AHEAD);
  return d.toISOString().slice(0, 10);
}

// One plain-language license status per technician, for the list.
function licenseStatus(t, today) {
  const licensed = t.trades.filter((tr) => LICENSED_TRADES.includes(tr));
  if (!licensed.length) return { label: "No license needed", tone: "muted" };
  const ok = (tr) => t.licenses.some((l) => l.trade === tr && l.expires_on >= today && l.verified);
  const pending = (tr) => t.licenses.some((l) => l.trade === tr && l.expires_on >= today && !l.verified);
  if (licensed.every(ok)) {
    return t.licenses.some((l) => l.expires_soon && !l.expired) ? { label: "Renew soon", tone: "warn" } : { label: "Licensed", tone: "ok" };
  }
  if (licensed.some(pending)) return { label: "Needs verifying", tone: "warn" };
  return { label: "No valid license", tone: "bad" };
}
const TONE = {
  ok: "bg-st-done/10 text-st-done", warn: "bg-st-arrived/10 text-st-arrived",
  bad: "bg-danger/10 text-danger", muted: "bg-ink/[0.06] text-muted",
};

function TradePicker({ value, onChange }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Trades">
      {Object.keys(TRADES).map((code) => {
        const on = value.includes(code);
        return (
          <button key={code} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((v) => v !== code) : [...value, code])}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors duration-150 ${
              on ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink hover:border-ink/40"}`}>
            <TradeIcon trade={code} size={15} /> {tradeLabel(code)}
          </button>
        );
      })}
    </div>
  );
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
      setError(`Class ${code} license numbers look like ${code}1234567. Copy it exactly from DBPR.`);
      return;
    }
    if (!f.expires_on || f.expires_on > maxExpiry()) { setError("Use the exact expiry date shown on DBPR."); return; }
    onSave({ ...f, number });
  }
  return (
    <form noValidate onSubmit={submit} className="grid gap-4 rounded-xl border border-line bg-paper p-4 sm:grid-cols-2">
      <Field label="Trade">
        {(p) => (
          <Select {...p} value={f.trade} onChange={(e) => { setF({ ...f, trade: e.target.value, license_type: firstCode(e.target.value) }); setError(""); }}>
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
      <Field label="License number">{(p) => <Input {...p} className="uppercase" value={f.number} onChange={set("number")} placeholder={`${code}1234567`} />}</Field>
      <Field label="Expires on">{(p) => <Input {...p} type="date" max={maxExpiry()} value={f.expires_on} onChange={set("expires_on")} />}</Field>
      {error && <div className="sm:col-span-2"><ErrorNote>{error}</ErrorNote></div>}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy}>{busy ? <Spinner /> : "Save license"}</Button>
      </div>
    </form>
  );
}

// Says whether licence numbers are being checked against Florida's own data. When the mirror is
// missing or has gone stale the dispatcher needs to know the net is down, not guess.
function DbprNote({ dbpr }) {
  if (!dbpr.on) {
    return <span className="ml-2 font-medium text-st-arrived">
      · Automatic DBPR check is off — licences are checked by hand only
    </span>;
  }
  const when = dbpr.checked_at ? new Date(dbpr.checked_at).toLocaleDateString("en-US",
    { timeZone: "America/New_York", month: "short", day: "numeric" }) : null;
  return <span className="ml-2">· Checked against {dbpr.licenses.toLocaleString()} Florida licences{when ? `, ${when}` : ""}</span>;
}

function VerifyPanel({ lic, tech, dbprUrl, busy, onCancel, onConfirm }) {
  const [checked, setChecked] = useState(false);
  return (
    <div className="mt-3 space-y-3 rounded-lg bg-paper p-4 text-[15px]">
      <p>Search <b>{lic.number}</b> on <a href={dbprUrl} target="_blank" rel="noopener" className="font-semibold text-tide underline">myfloridalicense.com</a> (Verify a License).
        It should show <b>Current, Active</b>, belong to <b>{tech.name}</b>, and expire on <b>{lic.expires_on}</b>.</p>
      <label className="flex items-start gap-2.5 font-medium">
        <input type="checkbox" className="mt-1 h-4 w-4 accent-[rgb(var(--ink))]" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        I checked it on DBPR and everything matches.
      </label>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button size="sm" disabled={!checked || busy} onClick={onConfirm}>{busy ? <Spinner /> : "Mark verified"}</Button>
      </div>
    </div>
  );
}

const ACTION_LABEL = {
  tech_added: "Added", tech_changed: "Changed", photo: "Photo", link: "Link",
  license_added: "License added", license_changed: "License changed", license_verified: "License verified", license_removed: "License removed",
};

function Block({ title, children, aside }) {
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

function TechEditor({ tech, licenseTypes, canVerify, isOwner, dbprUrl, onClose, onSaved, onDeleted }) {
  const [t, setT] = useState(tech);
  const [form, setForm] = useState({ name: tech.name, phone: tech.phone, trades: tech.trades });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [licEdit, setLicEdit] = useState(null);
  const [verifying, setVerifying] = useState(null);
  const [history, setHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fileRef = useRef(null);

  const loadHistory = useCallback(() => { api.techHistory(tech.id).then(setHistory).catch(() => {}); }, [tech.id]);
  useEffect(loadHistory, [loadHistory]);

  async function act(key, fn) {
    setBusy(key);
    setError("");
    try {
      const out = await fn();
      setT(out);
      setForm({ name: out.name, phone: out.phone, trades: out.trades });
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
    <>
      <Modal open side onClose={onClose} title={t.name} subtitle={t.active ? prettyPhone(t.phone) : "Deactivated"}>
        {error && <div className="px-5 pt-5 sm:px-6"><ErrorNote>{error}</ErrorNote></div>}
        <div className="divide-y divide-line">
          <Block title="Profile">
            <div className="flex items-center gap-4">
              <Avatar src={t.photo_url} name={t.name} size={64} />
              <div>
                <input ref={fileRef} type="file" accept="image/*" className="hidden"
                  onChange={(e) => { const file = e.target.files?.[0]; if (file) act("photo", () => api.uploadTechPhoto(t.id, file)); e.target.value = ""; }} />
                <Button size="sm" variant="secondary" disabled={busy === "photo"} onClick={() => fileRef.current?.click()}>
                  {busy === "photo" ? <Spinner /> : <><Camera size={16} /> {t.photo_url ? "Change photo" : "Add photo"}</>}
                </Button>
                <p className="mt-1.5 text-xs text-muted">Customers see this photo.</p>
              </div>
            </div>
            <form className="mt-5 space-y-4" onSubmit={(e) => { e.preventDefault(); act("save", () => api.updateTechnician(t.id, form)); }}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name">{(p) => <Input {...p} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
                <Field label="Mobile (WhatsApp)">{(p) => <Input {...p} type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />}</Field>
              </div>
              <div>
                <p className="mb-1.5 text-sm font-semibold">Trades</p>
                <TradePicker value={form.trades} onChange={(trades) => setForm({ ...form, trades })} />
              </div>
              {dirty && <div className="flex justify-end"><Button type="submit" disabled={busy === "save" || !form.trades.length}>{busy === "save" ? <Spinner /> : "Save changes"}</Button></div>}
            </form>
          </Block>

          <Block title="Florida licenses" aside={licEdit !== "new" && <Button size="sm" variant="secondary" onClick={() => setLicEdit("new")}><Plus size={16} /> Add</Button>}>
            <p className="mb-3 text-sm text-muted">Needed for electrical, plumbing and AC jobs. {canVerify ? "You verify each one on DBPR." : "The owner verifies each one on DBPR."}</p>
            {licEdit === "new" && (
              <div className="mb-3">
                <LicenseForm licenseTypes={licenseTypes} busy={busy === "lic"} onCancel={() => setLicEdit(null)}
                  onSave={async (f) => { if (await act("lic", () => api.addLicense(t.id, f))) setLicEdit(null); }} />
              </div>
            )}
            <ul className="space-y-3">
              {t.licenses.map((l) => licEdit === l.id ? (
                <li key={l.id}>
                  <LicenseForm initial={l} licenseTypes={licenseTypes} busy={busy === "lic"} onCancel={() => setLicEdit(null)}
                    onSave={async (f) => { if (await act("lic", () => api.updateLicense(t.id, l.id, f))) setLicEdit(null); }} />
                </li>
              ) : (
                <li key={l.id} className="rounded-xl border border-line p-4">
                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                    <div className="min-w-[12rem] flex-1">
                      <p className="font-semibold">{tradeLabel(l.trade)} <span className="font-normal text-muted">{l.license_type}</span></p>
                      <p className="text-sm tabular-nums text-muted">{l.number}, {l.expired ? "expired" : "expires"} {l.expires_on}</p>
                      <p className={`mt-1 text-sm font-medium ${l.verified && !l.expired ? "text-st-done" : l.expired ? "text-danger" : "text-st-arrived"}`}>
                        {l.expired ? "Expired" : l.verified ? `Verified by ${l.verified_by}` : "Not verified yet"}{l.expires_soon && !l.expired ? ", renew soon" : ""}
                      </p>
                    </div>
                    <div className="ml-auto flex gap-1">
                      {canVerify && !l.verified && !l.expired && verifying !== l.id && <Button size="sm" onClick={() => setVerifying(l.id)}>Verify</Button>}
                      <Button size="sm" variant="ghost" onClick={() => setLicEdit(l.id)}>Edit</Button>
                      <Button size="sm" variant="ghost" className="text-danger" disabled={busy === `del-${l.id}`}
                        onClick={() => act(`del-${l.id}`, () => api.deleteLicense(t.id, l.id))}>Remove</Button>
                    </div>
                  </div>
                  {verifying === l.id && (
                    <VerifyPanel lic={l} tech={t} dbprUrl={dbprUrl} busy={busy === `ver-${l.id}`} onCancel={() => setVerifying(null)}
                      onConfirm={async () => { if (await act(`ver-${l.id}`, () => api.verifyLicense(t.id, l.id))) setVerifying(null); }} />
                  )}
                </li>
              ))}
              {!t.licenses.length && licEdit !== "new" && <li className="text-sm text-muted">No licenses on record.</li>}
            </ul>
          </Block>

          {t.active && (
            <Block title="Their jobs page">
              <p className="mb-3 text-sm text-muted">A private link, no password. Send it only to {t.name.split(" ")[0]}.</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="tide" onClick={() => openWhatsApp(t.phone, linkMsg)}>Send link by WhatsApp</Button>
                <Button size="sm" variant="secondary" onClick={async () => { if (await copyText(t.link)) { setCopied(true); setTimeout(() => setCopied(false), 1800); } }}>
                  <Copy size={16} /> {copied ? "Copied" : "Copy link"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { onClose(); navigate(href("tech", token)); }}>Open their page</Button>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <button className="inline-flex items-center gap-1.5 text-muted hover:text-ink" disabled={busy === "link"} onClick={() => act("link", () => api.regenerateTechLink(t.id))}>
                  <Refresh size={14} /> Replace the link (the old one stops working)
                </button>
                <a className="text-muted underline hover:text-ink" href={whatsappWebUrl(t.phone, linkMsg)} target="_blank" rel="noopener">WhatsApp Web</a>
              </div>
            </Block>
          )}

          <section className="px-5 sm:px-6">
            <button onClick={() => setShowHistory(!showHistory)} aria-expanded={showHistory} className="flex w-full items-center justify-between py-4 text-[15px] font-semibold">
              History ({history.length})
              <ChevronDown size={18} className={`text-muted transition-transform duration-200 ${showHistory ? "rotate-180" : ""}`} />
            </button>
            {showHistory && (
              <ol className="space-y-3 pb-5">
                {history.map((h, i) => (
                  <li key={i} className="text-[15px]">
                    <p><span className="font-semibold">{ACTION_LABEL[h.action] ?? h.action}:</span> {h.detail}</p>
                    <p className="text-xs text-muted">{h.actor}, {dateTimeOf(h.at)}</p>
                  </li>
                ))}
                {!history.length && <li className="text-sm text-muted">No changes recorded yet.</li>}
              </ol>
            )}
          </section>

          <Block title={t.active ? "Deactivate" : "Deactivated"}>
            {t.active ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted">They stop appearing for new jobs and their link stops working.</p>
                <Button size="sm" variant="danger" disabled={busy === "active"} onClick={() => act("active", () => api.updateTechnician(t.id, { active: false }))}>Deactivate</Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted">{isOwner ? "Bring them back, or delete them for good. Past jobs keep their name." : "Only the owner can delete technicians."}</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" disabled={busy === "active"} onClick={() => act("active", () => api.updateTechnician(t.id, { active: true }))}>Reactivate</Button>
                  {isOwner && <Button size="sm" variant="danger-solid" onClick={() => setDeleting(true)}>Delete</Button>}
                </div>
              </div>
            )}
          </Block>
        </div>
      </Modal>
      <ConfirmWithPassword open={deleting} title={`Delete ${t.name}?`}
        message={`This permanently removes ${t.name}, their licenses and their link. Jobs they worked keep their name, and a record that you deleted them is kept. Enter your password to confirm.`}
        confirmLabel="Delete technician" onCancel={() => setDeleting(false)}
        onConfirm={async (password) => { await api.deleteTechnician(t.id, password); setDeleting(false); onDeleted(); }} />
    </>
  );
}

function NewTech({ onClose, onCreated }) {
  const [f, setF] = useState({ name: "", phone: "", trades: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title="Add technician">
      <form className="space-y-4 px-5 py-5 sm:px-6" onSubmit={async (e) => {
        e.preventDefault();
        if (!f.name.trim() || !f.phone.trim() || !f.trades.length) { setError("Fill in name, mobile and at least one trade."); return; }
        setBusy(true); setError("");
        try { onCreated(await api.createTechnician(f)); } catch (err) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Field label="Name">{(p) => <Input {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Mobile (WhatsApp)">{(p) => <Input {...p} type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="305 234 5678" />}</Field>
        <div><p className="mb-1.5 text-sm font-semibold">Trades</p><TradePicker value={f.trades} onChange={(trades) => setF({ ...f, trades })} /></div>
        <p className="text-sm text-muted">You can add licenses and a photo next.</p>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? <Spinner /> : "Add technician"}</Button>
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
  const [tab, setTab] = useState("active");

  const load = useCallback(() => {
    api.listTechnicians().then((d) => { setData(d); setError(""); }).catch((e) => { onAuthError(e); setError(e.message); });
  }, [onAuthError]);
  useEffect(load, [load]);

  const today = todayMiami();
  const all = data?.technicians ?? [];
  const list = all.filter((t) => (tab === "active" ? t.active : !t.active));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Technicians</h1>
          <p className="mt-0.5 text-[15px] text-muted">
            {data ? `${all.filter((t) => t.active).length} active` : "Loading…"}
            {data?.dbpr && <DbprNote dbpr={data.dbpr} />}
          </p>
        </div>
        <Button onClick={() => setAdding(true)}><Plus size={18} /> Add technician</Button>
      </div>
      <div className="mt-6">
        <Tabs label="Technicians" value={tab} onChange={setTab} tabs={[
          { id: "active", label: "Active", count: all.filter((t) => t.active).length },
          { id: "inactive", label: "Deactivated", count: all.filter((t) => !t.active).length },
        ]} />
      </div>
      <div className="mt-5">
        <ErrorNote>{error}</ErrorNote>
        {!data && !error && <div className="py-10 text-center text-muted"><Spinner /></div>}
        {data && !list.length && (
          tab === "active" ? <Empty title="No technicians yet">Add your team to start assigning jobs.</Empty>
            : <Empty title="No deactivated technicians" />
        )}
        {!!list.length && (
          <ul className="overflow-hidden rounded-xl border border-line bg-surface">
            {list.map((t) => {
              const st = licenseStatus(t, today);
              return (
                <li key={t.id} className="border-b border-line last:border-0">
                  <button onClick={() => setEditing(t)}
                    className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 px-5 py-4 text-left transition-colors duration-150 hover:bg-ink/[0.025] md:grid-cols-[auto_minmax(0,1fr)_9.5rem_7rem_10rem_auto]">
                    <Avatar src={t.photo_url} name={t.name} size={44} />
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{t.name}</p>
                      <p className="truncate text-sm text-muted">{t.trades.map((tr) => tradeLabel(tr)).join(", ")}</p>
                      <span className={`mt-1.5 inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold md:hidden ${TONE[st.tone]}`}>{st.label}</span>
                    </div>
                    <div className="hidden text-sm tabular-nums text-muted md:block">{prettyPhone(t.phone)}</div>
                    <div className="hidden text-sm text-muted md:block">{t.active_jobs ? `${t.active_jobs} open job${t.active_jobs > 1 ? "s" : ""}` : "Free"}</div>
                    <div className="hidden md:block">
                      <span className={`inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold ${TONE[st.tone]}`}>
                        {st.tone === "bad" && <Lock size={12} className="mr-1" />}{st.label}
                      </span>
                    </div>
                    <ChevronRight size={18} className="shrink-0 text-muted" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {editing && (
        <TechEditor key={editing.id} tech={editing} licenseTypes={data?.license_types ?? {}} canVerify={!!data?.can_verify}
          isOwner={user?.role === "owner"} dbprUrl={data?.dbpr_url ?? "https://www.myfloridalicense.com/"}
          onClose={() => setEditing(null)} onSaved={load} onDeleted={() => { setEditing(null); load(); }} />
      )}
      {adding && <NewTech onClose={() => setAdding(false)} onCreated={(t) => { setAdding(false); load(); setEditing(t); }} />}
    </div>
  );
}
