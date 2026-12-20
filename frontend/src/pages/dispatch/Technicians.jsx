import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Avatar, Button, ConfirmWithPassword, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Tabs } from "../../components/ui";
import { Camera, ChevronDown, ChevronRight, Copy, Lock, Plus, Refresh, TradeIcon } from "../../components/icons";
import { CARD_TRADES, LICENSED_TRADES, TRADES, cleanLicenseNumber, copyText, licenseExample, licenseNumberOk, dateTimeOf, prettyPhone, todayMiami, tradeLabel } from "../../lib/format";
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
  const all = [...t.licenses, ...(t.company_licenses ?? [])];
  const ok = (tr) => all.some((l) => l.trade === tr && l.expires_on >= today && l.verified);
  const pending = (tr) => all.some((l) => l.trade === tr && l.expires_on >= today && !l.verified);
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

function AreaPicker({ value, onChange, areas }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Counties">
      {areas.map((a) => {
        const on = value.includes(a);
        return (
          <button key={a} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((v) => v !== a) : [...value, a])}
            className={`inline-flex h-9 items-center rounded-full border px-3 text-sm font-medium transition-colors duration-150 ${
              on ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink hover:border-ink/40"}`}>
            {a}
          </button>
        );
      })}
    </div>
  );
}

function LicenseForm({ initial, licenseTypes, onSave, onCancel, busy, company = false }) {
  const firstCode = (trade) => Object.keys(licenseTypes[trade] ?? {})[0] ?? "";
  const [f, setF] = useState(initial
    ? { company_name: initial.company_name ?? "", trade: initial.trade, license_type: initial.license_type, number: initial.number, expires_on: initial.expires_on }
    : { company_name: "", trade: company ? "plumbing" : "electrical", license_type: firstCode(company ? "plumbing" : "electrical"), number: "", expires_on: "" });
  const [error, setError] = useState("");
  const set = (k) => (e) => { setF((x) => ({ ...x, [k]: e.target.value })); setError(""); };
  const code = f.license_type;
  function submit(e) {
    e.preventDefault();
    const number = cleanLicenseNumber(code, f.number);
    if (!licenseNumberOk(code, number)) {
      setError(`Class ${code} license numbers look like ${licenseExample(code)}. Copy it exactly from DBPR.`);
      return;
    }
    if (!f.expires_on || f.expires_on > maxExpiry()) { setError("Use the exact expiry date shown on DBPR."); return; }
    if (company && f.company_name.trim().length < 2) { setError("Enter the company's name."); return; }
    const { company_name, ...lic } = f;
    onSave(company ? { ...lic, number, company_name: company_name.trim() } : { ...lic, number });
  }
  return (
    <form noValidate onSubmit={submit} className="grid gap-4 rounded-xl border border-line bg-paper p-4 sm:grid-cols-2">
      {company && (
        <Field label="Company name" className="sm:col-span-2" hint="As it appears on the license, e.g. Shama Construction.">
          {(p) => <Input {...p} value={f.company_name} onChange={set("company_name")} />}
        </Field>
      )}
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
      <Field label="License number">{(p) => <Input {...p} className="uppercase" value={f.number} onChange={set("number")} placeholder={licenseExample(code)} />}</Field>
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
    return <span className="block font-medium text-st-arrived sm:ml-2 sm:inline">Automatic DBPR check is off. Licenses are checked by hand only.</span>;
  }
  const when = dbpr.checked_at ? new Date(dbpr.checked_at).toLocaleDateString("en-US",
    { timeZone: "America/New_York", month: "short", day: "numeric" }) : null;
  return <span className="block sm:ml-2 sm:inline">Checked against {dbpr.licenses.toLocaleString()} Florida licenses{when ? ` on ${when}` : ""}.</span>;
}

function VerifyPanel({ lic, holder, dbprUrl, busy, onCancel, onConfirm }) {
  const [checked, setChecked] = useState(false);
  return (
    <div className="mt-3 space-y-3 rounded-lg bg-paper p-4 text-[15px]">
      <p>Search <b>{lic.number}</b> on <a href={dbprUrl} target="_blank" rel="noopener" className="font-semibold text-tide underline">myfloridalicense.com</a> (Verify a License).
        It should show <b>Current, Active</b>, belong to <b>{holder}</b>, and expire on <b>{lic.expires_on}</b>.</p>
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

// What Florida's own record says, so the owner can compare names when verifying.
function StateLine({ state }) {
  if (!state) return null;
  return (
    <p className="mt-1 text-sm text-muted">
      On DBPR: <span className="font-medium text-ink">{state.name}</span>{state.dba ? `, doing business as ${state.dba}` : ""}. {state.status}.
    </p>
  );
}

function StatusLine({ item }) {
  return (
    <p className={`mt-1 text-sm font-medium ${item.verified && !item.expired ? "text-st-done" : item.expired ? "text-danger" : "text-st-arrived"}`}>
      {item.expired ? "Expired" : item.verified ? `Verified by ${item.verified_by}` : "Not verified yet"}{item.expires_soon && !item.expired ? ", renew soon" : ""}
    </p>
  );
}

function CardForm({ onSave, onCancel, busy }) {
  const [f, setF] = useState({ trade: "electrical", number: "", county: "Miami-Dade", expires_on: "" });
  const [error, setError] = useState("");
  const set = (k) => (e) => { setF((x) => ({ ...x, [k]: e.target.value })); setError(""); };
  return (
    <form noValidate className="grid gap-4 rounded-xl border border-line bg-paper p-4 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      if (f.number.trim().length < 3) { setError("Enter the card number."); return; }
      if (!f.expires_on) { setError("Enter the expiry date printed on the card."); return; }
      onSave(f);
    }}>
      <Field label="Trade">{(p) => <Select {...p} value={f.trade} onChange={set("trade")}>{CARD_TRADES.map((t) => <option key={t} value={t}>{tradeLabel(t)}</option>)}</Select>}</Field>
      <Field label="County">{(p) => <Input {...p} value={f.county} onChange={set("county")} />}</Field>
      <Field label="Card number">{(p) => <Input {...p} className="uppercase" value={f.number} onChange={set("number")} />}</Field>
      <Field label="Expires on">{(p) => <Input {...p} type="date" value={f.expires_on} onChange={set("expires_on")} />}</Field>
      {error && <div className="sm:col-span-2"><ErrorNote>{error}</ErrorNote></div>}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy}>{busy ? <Spinner /> : "Save card"}</Button>
      </div>
    </form>
  );
}

const ACTION_LABEL = {
  coverage_added: "Covered by a company", coverage_removed: "Company coverage removed",
  card_added: "Journeyman card added", card_removed: "Journeyman card removed", license_unverified: "License unverified",
  tech_added: "Added", tech_changed: "Changed", photo: "Photo", link: "Link", pairing: "App setup code",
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

function TipsBlock({ techId, isOwner }) {
  const [tips, setTips] = useState(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const money = (c) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  useEffect(() => { api.technicianTips(techId).then(setTips).catch(() => {}); }, [techId]);
  if (!tips) return null;
  return (
    <Block title="Tips (100% theirs)">
      <p className="text-[15px]">
        <span className="font-semibold">{money(tips.earned_cents)}</span> earned, {money(tips.paid_out_cents)} paid out,{" "}
        <span className={tips.owed_cents ? "font-semibold text-st-arrived" : ""}>{money(tips.owed_cents)} owed</span>
      </p>
      {!!tips.jobs.length && <p className="mt-1 text-sm text-muted">{tips.jobs.slice(0, 6).map((j) => `${j.code} ${money(j.tip_cents)}`).join(", ")}</p>}
      {isOwner && tips.owed_cents > 0 && (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr("");
          try { setTips(await api.recordTipPayout(techId, amount || (tips.owed_cents / 100).toFixed(2), note)); setAmount(""); setNote(""); }
          catch (ex) { setErr(ex.message); } finally { setBusy(false); }
        }}>
          <Field label="Pay out ($)">{(p) => <Input {...p} size="sm" className="w-28" inputMode="decimal" placeholder={(tips.owed_cents / 100).toFixed(2)} value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
          <Field label="How (optional)" className="min-w-[10rem] flex-1">{(p) => <Input {...p} size="sm" placeholder="Zelle, cash, payroll" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />}</Field>
          <Button size="sm" type="submit" className="h-10" disabled={busy}>{busy ? <Spinner /> : "Record payout"}</Button>
        </form>
      )}
      {err && <div className="mt-2"><ErrorNote>{err}</ErrorNote></div>}
      {!!tips.payouts?.length && (
        <ul className="mt-3 space-y-1 text-sm text-muted">
          {tips.payouts.slice(0, 5).map((p, i) => <li key={i}>{money(p.amount_cents)} paid out by {p.recorded_by}, {dateTimeOf(p.paid_at)}{p.note ? ` (${p.note})` : ""}</li>)}
        </ul>
      )}
    </Block>
  );
}

function TechEditor({ tech, licenseTypes, canVerify, isOwner, dbprUrl, onClose, onSaved, onDeleted, areas = [] }) {
  const [t, setT] = useState(tech);
  const [form, setForm] = useState({ name: tech.name, phone: tech.phone, trades: tech.trades, areas: tech.areas ?? [], available: tech.available ?? true });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [licEdit, setLicEdit] = useState(null);
  const [verifying, setVerifying] = useState(null);
  const [history, setHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [copied, setCopied] = useState(false);
  const [setupCode, setSetupCode] = useState(null);   // { code, minutes } while it's on screen
  const [deleting, setDeleting] = useState(false);
  const [coverMode, setCoverMode] = useState(null); // null | "pick" | "new"
  const [pick, setPick] = useState("");
  const [companies, setCompanies] = useState([]);
  const [addingCard, setAddingCard] = useState(false);
  const fileRef = useRef(null);
  const loadCompanies = useCallback(() => { api.listCompanyLicenses().then((d) => setCompanies(d.company_licenses)).catch(() => {}); }, []);
  useEffect(loadCompanies, [loadCompanies]);

  const loadHistory = useCallback(() => { api.techHistory(tech.id).then(setHistory).catch(() => {}); }, [tech.id]);
  useEffect(loadHistory, [loadHistory]);

  async function act(key, fn) {
    setBusy(key);
    setError("");
    try {
      const out = await fn();
      setT(out);
      setForm({ name: out.name, phone: out.phone, trades: out.trades, areas: out.areas ?? [], available: out.available ?? true });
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

  async function newSetupCode() {
    setBusy("pairing");
    setError("");
    try {
      setSetupCode(await api.techPairingCode(t.id));
      loadHistory();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  const same = (a, b) => a.slice().sort().join() === b.slice().sort().join();
  const dirty = form.name !== t.name || form.phone !== t.phone || !same(form.trades, t.trades) || !same(form.areas, t.areas ?? [])
    || form.available !== (t.available ?? true);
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
              <div>
                <p className="mb-1.5 text-sm font-semibold">Counties they cover</p>
                <AreaPicker areas={areas} value={form.areas} onChange={(a) => setForm({ ...form, areas: a })} />
                {!form.areas.length && <p className="mt-1.5 text-sm text-st-arrived">Auto-assign skips them until at least one county is set.</p>}
              </div>
              <label className="flex items-center gap-3 text-[15px] font-medium">
                <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--tide))]" checked={form.available}
                  onChange={(e) => setForm({ ...form, available: e.target.checked })} />
                Available for new jobs
                <span className="text-sm font-normal text-muted">(they can switch this on their jobs page)</span>
              </label>
              {dirty && <div className="flex justify-end"><Button type="submit" disabled={busy === "save" || !form.trades.length}>{busy === "save" ? <Spinner /> : "Save changes"}</Button></div>}
            </form>
          </Block>

          <TipsBlock techId={t.id} isOwner={isOwner} />

          <Block title="How they're licensed">
            <p className="-mt-1 mb-5 text-sm text-muted">
              Electrical, plumbing, AC and mold jobs need a valid license {canVerify ? "you've" : "the owner has"} verified: their own, or a company's they work under.
            </p>

            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-[15px] font-semibold">Their own licenses</h4>
              {licEdit !== "new" && <Button size="sm" variant="secondary" onClick={() => setLicEdit("new")}><Plus size={16} /> Add</Button>}
            </div>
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
                      <StatusLine item={l} />
                      <StateLine state={l.state} />
                    </div>
                    <div className="ml-auto flex gap-1">
                      {canVerify && !l.verified && !l.expired && verifying !== l.id && <Button size="sm" onClick={() => setVerifying(l.id)}>Verify</Button>}
                      <Button size="sm" variant="ghost" onClick={() => setLicEdit(l.id)}>Edit</Button>
                      <Button size="sm" variant="ghost" className="text-danger" disabled={busy === `del-${l.id}`}
                        onClick={() => act(`del-${l.id}`, () => api.deleteLicense(t.id, l.id))}>Remove</Button>
                    </div>
                  </div>
                  {verifying === l.id && (
                    <VerifyPanel lic={l} holder={t.name} dbprUrl={dbprUrl} busy={busy === `ver-${l.id}`} onCancel={() => setVerifying(null)}
                      onConfirm={async () => { if (await act(`ver-${l.id}`, () => api.verifyLicense(t.id, l.id))) setVerifying(null); }} />
                  )}
                </li>
              ))}
              {!t.licenses.length && licEdit !== "new" && <li className="text-sm text-muted">None.</li>}
            </ul>

            <div className="mb-2 mt-6 flex items-center justify-between">
              <h4 className="text-[15px] font-semibold">Covered by a company</h4>
              {!coverMode && <Button size="sm" variant="secondary" onClick={() => { setCoverMode(companies.length ? "pick" : "new"); setPick(""); }}><Plus size={16} /> Add</Button>}
            </div>
            {coverMode === "pick" && (
              <div className="mb-3 space-y-3 rounded-xl border border-line bg-paper p-4">
                <Field label="Company license">
                  {(p) => (
                    <Select {...p} value={pick} onChange={(e) => setPick(e.target.value)}>
                      <option value="">Choose…</option>
                      {companies.filter((c) => !t.company_licenses.some((x) => x.id === c.id)).map((c) => (
                        <option key={c.id} value={c.id}>{c.company_name}: {tradeLabel(c.trade)} {c.number}{c.verified ? "" : " (not verified)"}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button type="button" className="text-sm font-semibold text-tide" onClick={() => setCoverMode("new")}>The company isn't listed? Add its license</button>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setCoverMode(null)}>Cancel</Button>
                    <Button size="sm" disabled={!pick || busy === "cover"} onClick={async () => { if (await act("cover", () => api.addCoverage(t.id, Number(pick)))) setCoverMode(null); }}>
                      {busy === "cover" ? <Spinner /> : "Add coverage"}
                    </Button>
                  </div>
                </div>
              </div>
            )}
            {coverMode === "new" && (
              <div className="mb-3">
                <LicenseForm company licenseTypes={licenseTypes} busy={busy === "cover"} onCancel={() => setCoverMode(null)}
                  onSave={async (f) => {
                    const ok = await act("cover", async () => { const cl = await api.addCompanyLicense(f); return api.addCoverage(t.id, cl.id); });
                    if (ok) { setCoverMode(null); loadCompanies(); }
                  }} />
              </div>
            )}
            <ul className="space-y-3">
              {t.company_licenses.map((c) => (
                <li key={c.id} className="rounded-xl border border-line p-4">
                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                    <div className="min-w-[12rem] flex-1">
                      <p className="font-semibold">{c.company_name}</p>
                      <p className="text-sm tabular-nums text-muted">{tradeLabel(c.trade)} license {c.number}, {c.expired ? "expired" : "expires"} {c.expires_on}</p>
                      <StatusLine item={c} />
                      <StateLine state={c.state} />
                    </div>
                    <div className="ml-auto flex gap-1">
                      {canVerify && !c.verified && !c.expired && verifying !== `c${c.id}` && <Button size="sm" onClick={() => setVerifying(`c${c.id}`)}>Verify</Button>}
                      <Button size="sm" variant="ghost" className="text-danger" disabled={busy === `uncover-${c.id}`}
                        onClick={() => act(`uncover-${c.id}`, () => api.removeCoverage(t.id, c.id))}>Remove</Button>
                    </div>
                  </div>
                  {verifying === `c${c.id}` && (
                    <VerifyPanel lic={c} holder={c.company_name} dbprUrl={dbprUrl} busy={busy === `ver-c${c.id}`} onCancel={() => setVerifying(null)}
                      onConfirm={async () => {
                        // Verifying applies to the company license (and so to everyone it covers);
                        // adding coverage again is a no-op that returns this technician refreshed.
                        const ok = await act(`ver-c${c.id}`, async () => { await api.verifyCompanyLicense(c.id); return api.addCoverage(t.id, c.id); });
                        if (ok) { setVerifying(null); loadCompanies(); }
                      }} />
                  )}
                </li>
              ))}
              {!t.company_licenses.length && !coverMode && <li className="text-sm text-muted">None.</li>}
            </ul>

            <div className="mb-2 mt-6 flex items-center justify-between">
              <h4 className="text-[15px] font-semibold">Journeyman cards</h4>
              {!addingCard && <Button size="sm" variant="secondary" onClick={() => setAddingCard(true)}><Plus size={16} /> Add</Button>}
            </div>
            <p className="mb-3 text-sm text-muted">Kept on file and watched for expiry. A card doesn't unlock jobs on its own.</p>
            {addingCard && (
              <div className="mb-3">
                <CardForm busy={busy === "card"} onCancel={() => setAddingCard(false)}
                  onSave={async (f) => { if (await act("card", () => api.addCard(t.id, f))) setAddingCard(false); }} />
              </div>
            )}
            <ul className="space-y-3">
              {t.cards.map((card) => (
                <li key={card.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 rounded-xl border border-line p-4">
                  <div className="min-w-[12rem] flex-1">
                    <p className="font-semibold">{tradeLabel(card.trade)} <span className="font-normal text-muted">{card.county}</span></p>
                    <p className="text-sm tabular-nums text-muted">{card.number}, {card.expired ? "expired" : "expires"} {card.expires_on}</p>
                    {(card.expired || card.expires_soon) && <p className={`mt-1 text-sm font-medium ${card.expired ? "text-danger" : "text-st-arrived"}`}>{card.expired ? "Expired" : "Renew soon"}</p>}
                  </div>
                  <Button size="sm" variant="ghost" className="ml-auto text-danger" disabled={busy === `card-${card.id}`}
                    onClick={() => act(`card-${card.id}`, () => api.deleteCard(t.id, card.id))}>Remove</Button>
                </li>
              ))}
              {!t.cards.length && !addingCard && <li className="text-sm text-muted">None.</li>}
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
              <div className="mt-4 rounded-xl border border-line p-4">
                <p className="text-[15px] font-semibold">Phone app</p>
                <p className="mt-1 text-sm text-muted">
                  {setupCode
                    ? `Read this to ${t.name.split(" ")[0]}. They type it into the app once, and it remembers them.`
                    : "A one-time code to set the app up. The link above is for the browser."}
                </p>
                {setupCode ? (
                  <div className="mt-3">
                    <p className="font-mono text-2xl font-bold tracking-[0.2em] tabular-nums">{setupCode.code}</p>
                    <p className="mt-1 text-sm text-muted">Good for {setupCode.minutes} minutes, and works once.</p>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      <button className="text-muted underline hover:text-ink" onClick={() => setSetupCode(null)}>Hide</button>
                      <button className="text-muted underline hover:text-ink" disabled={busy === "pairing"} onClick={newSetupCode}>New code</button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="secondary" className="mt-3" disabled={busy === "pairing"} onClick={newSetupCode}>Get a setup code</Button>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <button className="inline-flex items-center gap-1.5 text-muted hover:text-ink" disabled={busy === "link"}
                  onClick={() => act("link", () => api.regenerateTechLink(t.id)).then((ok) => { if (ok) setSetupCode(null); })}>
                  <Refresh size={14} /> Replace the link (stops the old link and the app)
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

// ---------- Company licenses: entered and verified once, shared by everyone they cover ----------
function CompanyEditor({ initial, licenseTypes, canVerify, dbprUrl, onClose, onChanged }) {
  const [c, setC] = useState(initial);
  const [editing, setEditing] = useState(!initial);
  const [verifying, setVerifying] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function act(key, fn, after) {
    setBusy(key); setError("");
    try { const out = await fn(); if (out?.id) setC(out); onChanged(); after?.(out); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(""); }
  }
  return (
    <Modal open side onClose={onClose} title={c ? c.company_name : "Add company license"}
      subtitle={c ? `${tradeLabel(c.trade)} license ${c.number}` : "A Florida license technicians work under"}
      footer={c && (
        <Button variant="danger" disabled={busy === "del"}
          onClick={() => act("del", () => api.deleteCompanyLicense(c.id), () => onClose())}>Remove this license</Button>
      )}>
      {error && <div className="px-5 pt-5 sm:px-6"><ErrorNote>{error}</ErrorNote></div>}
      <div className="divide-y divide-line">
        <Block title="License">
          {editing ? (
            <LicenseForm company initial={c} licenseTypes={licenseTypes} busy={busy === "save"} onCancel={() => (c ? setEditing(false) : onClose())}
              onSave={(f) => act("save", () => (c ? api.updateCompanyLicense(c.id, f) : api.addCompanyLicense(f)), () => setEditing(false))} />
          ) : (
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
              <div className="min-w-[12rem] flex-1">
                <p className="text-sm tabular-nums text-muted">{c.number}, {c.expired ? "expired" : "expires"} {c.expires_on}</p>
                <StatusLine item={c} />
                <StateLine state={c.state} />
              </div>
              <div className="ml-auto flex gap-1">
                {canVerify && !c.verified && !c.expired && !verifying && <Button size="sm" onClick={() => setVerifying(true)}>Verify</Button>}
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
              </div>
            </div>
          )}
          {verifying && c && (
            <VerifyPanel lic={c} holder={c.company_name} dbprUrl={dbprUrl} busy={busy === "ver"} onCancel={() => setVerifying(false)}
              onConfirm={() => act("ver", () => api.verifyCompanyLicense(c.id), () => setVerifying(false))} />
          )}
        </Block>
        {c && (
          <Block title={`Covers ${c.technicians?.length ?? 0} technician${c.technicians?.length === 1 ? "" : "s"}`}>
            {c.technicians?.length ? (
              <ul className="space-y-1.5 text-[15px]">
                {c.technicians.map((t) => <li key={t.id}>{t.name}{!t.active && <span className="text-muted"> (deactivated)</span>}</li>)}
              </ul>
            ) : <p className="text-sm text-muted">Nobody yet. Add coverage from a technician's page.</p>}
          </Block>
        )}
      </div>
    </Modal>
  );
}

function CompanyLicenses({ data, onChanged, onAdd }) {
  const today = todayMiami();
  if (!data) return <div className="py-10 text-center text-muted"><Spinner /></div>;
  if (!data.company_licenses.length) {
    return <Empty title="No company licenses yet">Add one when technicians work under a company's license, for example Shama Construction's.</Empty>;
  }
  return (
    <ul className="overflow-hidden rounded-xl border border-line bg-surface">
      {data.company_licenses.map((c) => {
        const tone = c.expired ? "bad" : c.verified ? (c.expires_soon ? "warn" : "ok") : "warn";
        const label = c.expired ? "Expired" : c.verified ? (c.expires_soon ? "Renew soon" : "Verified") : "Needs verifying";
        return (
          <li key={c.id} className="border-b border-line last:border-0">
            <button onClick={() => onAdd(c)}
              className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-5 py-4 text-left transition-colors duration-150 hover:bg-ink/[0.025] md:grid-cols-[minmax(0,1fr)_12rem_9rem_10rem_auto]">
              <div className="min-w-0">
                <p className="truncate font-semibold">{c.company_name}</p>
                <p className="truncate text-sm text-muted">{tradeLabel(c.trade)}</p>
              </div>
              <div className="hidden text-sm tabular-nums text-muted md:block">{c.number}</div>
              <div className="hidden text-sm text-muted md:block">Covers {c.technicians.length}</div>
              <div className="hidden md:block"><span className={`inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold ${TONE[tone]}`}>{label}</span></div>
              <ChevronRight size={18} className="shrink-0 text-muted" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NewTech({ onClose, onCreated, areas = [] }) {
  const [f, setF] = useState({ name: "", phone: "", trades: [], areas: [] });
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
        <div><p className="mb-1.5 text-sm font-semibold">Counties they cover</p><AreaPicker areas={areas} value={f.areas} onChange={(a) => setF({ ...f, areas: a })} /></div>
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
  const [areas, setAreas] = useState([]);
  useEffect(() => { api.getConfig().then((c) => setAreas(c.areas || [])).catch(() => {}); }, []);
  const [companies, setCompanies] = useState(null);
  const [companyOpen, setCompanyOpen] = useState(undefined); // undefined closed, null new, object existing
  const loadCompanies = useCallback(() => { api.listCompanyLicenses().then(setCompanies).catch((e) => setError(e.message)); }, []);
  useEffect(loadCompanies, [loadCompanies]);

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
        {tab === "company"
          ? <Button onClick={() => setCompanyOpen(null)}><Plus size={18} /> Add company license</Button>
          : <Button onClick={() => setAdding(true)}><Plus size={18} /> Add technician</Button>}
      </div>
      <div className="mt-6">
        <Tabs label="Technicians" value={tab} onChange={setTab} tabs={[
          { id: "active", label: "Active", count: all.filter((t) => t.active).length },
          { id: "inactive", label: "Deactivated", count: all.filter((t) => !t.active).length },
          { id: "company", label: "Company licenses", count: companies?.company_licenses.length },
        ]} />
      </div>
      {tab === "company" ? (
        <div className="mt-5">
          <ErrorNote>{error}</ErrorNote>
          <CompanyLicenses data={companies} onAdd={(c) => setCompanyOpen(c)} />
        </div>
      ) : (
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
                      <p className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-semibold">{t.name}</span>
                        {t.demo && <span className="shrink-0 rounded-md bg-st-arrived/10 px-1.5 py-0.5 text-xs font-semibold text-st-arrived">App Review demo</span>}
                        {/* Off duty and no county are deliberate on the demo technician -- they are
                            two of the locks keeping real work away from it. Showing them as warnings
                            would read as a colleague to go and fix. */}
                        {!t.demo && t.active && t.available === false && <span className="shrink-0 rounded-md bg-ink/[0.06] px-1.5 py-0.5 text-xs font-semibold text-muted">Off duty</span>}
                        {!t.demo && t.active && !t.areas?.length && <span className="shrink-0 rounded-md bg-st-arrived/10 px-1.5 py-0.5 text-xs font-semibold text-st-arrived">No county</span>}
                      </p>
                      <p className="truncate text-sm text-muted">{t.trades.map((tr) => tradeLabel(tr)).join(", ")}{t.areas?.length ? ` in ${t.areas.join(", ")}` : ""}{t.favorites ? `, ♥ ${t.favorites}` : ""}</p>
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
      )}

      {editing && (
        <TechEditor key={editing.id} tech={editing} areas={areas} licenseTypes={data?.license_types ?? {}} canVerify={!!data?.can_verify}
          isOwner={user?.role === "owner"} dbprUrl={data?.dbpr_url ?? "https://www.myfloridalicense.com/"}
          onClose={() => setEditing(null)} onSaved={() => { load(); loadCompanies(); }} onDeleted={() => { setEditing(null); load(); }} />
      )}
      {companyOpen !== undefined && (
        <CompanyEditor key={companyOpen?.id ?? "new"} initial={companyOpen} licenseTypes={companies?.license_types ?? data?.license_types ?? {}}
          canVerify={!!companies?.can_verify} dbprUrl={companies?.dbpr_url ?? "https://www.myfloridalicense.com/"}
          onClose={() => setCompanyOpen(undefined)} onChanged={() => { loadCompanies(); load(); }} />
      )}
      {adding && <NewTech areas={areas} onClose={() => setAdding(false)} onCreated={(t) => { setAdding(false); load(); setEditing(t); }} />}
    </div>
  );
}
