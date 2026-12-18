import { useEffect, useState } from "react";
import { api } from "../api";
import { Button, ErrorNote, Field, LangToggle, LinkButton, Spinner, Wordmark, Input, Textarea } from "../components/ui";
import { Check, Phone, TradeIcon } from "../components/icons";
import { useLang } from "../lib/i18n";
import { store } from "../lib/storage";
import { DEMO, href, navigate } from "../lib/router";
import { setManifest } from "../lib/push";
import { prettyPhone } from "../lib/format";
import { usd } from "../lib/paypal";
import { requestErrors } from "../lib/validation";

const EMPTY = { service_code: "", name: "", phone: "", street: "", unit: "", zip_code: "", description: "", website: "" };

const MESSAGE = { service_code: "err_service", name: "err_name", phone: "err_phone", street: "err_street",
  zip_code: "err_zip", description: "err_description" };

function validate(f, t, config) {
  return Object.fromEntries(Object.keys(requestErrors(f, config)).map((k) => [k, t(MESSAGE[k])]));
}

export default function RequestPage() {
  const { lang, setLang, t } = useLang();
  const [services, setServices] = useState([]);
  const [config, setConfig] = useState(null);
  const [form, setForm] = useState(EMPTY);
  // A favorite saved on a past job's tracking page (this browser). The server only applies it if it
  // belongs to the phone number on this request.
  const favorite = (() => { try { return JSON.parse(store.get("mr-favorite") || "null")?.name || null; } catch { return null; } })();
  const [favoriteFirst, setFavoriteFirst] = useState(true);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState("");
  const [done, setDone] = useState(null);
  const [checking, setChecking] = useState(false);
  const [addrIssue, setAddrIssue] = useState(null); // { kind: "out_of_area" | "not_found", zip }
  const [acceptedKey, setAcceptedKey] = useState(""); // customer confirmed an address we couldn't find

  useEffect(() => {
    api.getServices().then(setServices).catch(() => setFailure(t("err_generic")));
    api.getConfig().then(setConfig).catch(() => {});
    // Lets a customer add this page to their phone, and tells the Android app shell what it is.
    if (!DEMO) setManifest("/manifest-request.webmanifest");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { document.title = `Miami Rescue 24/7 | ${t("req_title")}`; }, [lang]); // eslint-disable-line

  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (errors[k]) setErrors((x) => ({ ...x, [k]: undefined }));
    if (k === "street" || k === "zip_code") setAddrIssue(null);
  };

  async function submit(e) {
    e.preventDefault();
    const errs = validate(form, t, config);
    setErrors(errs);
    setFailure("");
    if (Object.keys(errs).length) {
      const first = document.querySelector("[aria-invalid='true'], [data-invalid='true']");
      first?.focus?.();
      return;
    }
    const zip = form.zip_code.trim().slice(0, 5);
    const key = `${form.street.trim().toLowerCase()}|${zip}`;
    if (key !== acceptedKey) {
      setChecking(true);
      let result = null;
      try { result = await api.checkAddress(form.street.trim(), zip); } catch { result = null; } // never block on a failed check
      setChecking(false);
      if (result && !result.in_area && result.zip_valid) {
        setAddrIssue({ kind: "out_of_area", zip: result.zip || zip });
        return;
      }
      if (result && result.verified === false) {
        const strict = result.strict ?? config?.address_strict ?? true;
        setAddrIssue({ kind: strict ? "not_found_strict" : "not_found", zip, key });
        setTimeout(() => document.getElementById("address-issue")?.focus(), 0);
        return;
      }
    }
    setSending(true);
    try {
      const out = await api.createRequest({ ...form, language: lang, favorite_first: !!favorite && favoriteFirst });
      setDone({ ...out, price_cents: services.find((s) => s.code === form.service_code)?.price_cents ?? null });
      window.scrollTo(0, 0);
    } catch (err) {
      if (err.message === "out_of_area") setAddrIssue({ kind: "out_of_area", zip });
      else if (err.message === "address_not_found") setAddrIssue({ kind: "not_found_strict", zip });
      else setFailure(err.status === 429 || err.status === 422 ? err.message : t("err_generic"));
    } finally {
      setSending(false);
    }
  }

  const phone = config?.company_phone;

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Wordmark />
          <div className="ml-auto flex items-center gap-3">
            {phone && (
              <a href={`tel:${phone}`} className="hidden items-center gap-2 text-[15px] font-semibold hover:text-tide sm:inline-flex">
                <Phone size={18} /> {prettyPhone(phone)}
              </a>
            )}
            <LangToggle lang={lang} setLang={setLang} />
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-8 px-4 py-8 sm:px-6 sm:py-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,36rem)] lg:gap-16">
        <section className="lg:sticky lg:top-8 lg:self-start lg:pt-6">
          <p className="inline-flex items-center gap-2 text-sm font-semibold text-muted">
            <span className="h-2 w-2 animate-live rounded-full bg-flare motion-reduce:animate-none" aria-hidden="true" />
            {t("open_now")}
          </p>
          <h1 className="mt-3 max-w-[16ch] text-[34px] font-bold leading-[1.1] tracking-tight sm:text-5xl">{t("req_title")}</h1>
          <p className="mt-4 max-w-[38ch] text-lg leading-relaxed text-muted">{t("req_lead")}</p>
          {phone && (
            <div className="mt-8 max-w-sm rounded-xl border border-line bg-surface p-5">
              <p className="text-[15px] text-muted">{t("emergency")}</p>
              <a href={`tel:${phone}`} className="mt-2 inline-flex items-center gap-3 text-2xl font-bold tracking-tight hover:text-tide">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-flare text-white"><Phone size={18} /></span>
                {prettyPhone(phone)}
              </a>
            </div>
          )}
        </section>

        <div className="rounded-2xl border border-line bg-surface p-5 sm:p-8">
          {done ? (
            <div aria-live="polite">
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-st-done/10 text-st-done"><Check size={26} /></span>
              <h2 className="mt-4 text-2xl font-bold tracking-tight">{t("received")}</h2>
              <p className="mt-3 inline-block rounded-lg bg-ink/[0.05] px-3 py-1.5 text-xl font-bold tabular-nums">{done.code}</p>
              <p className="mt-4 text-[17px] leading-relaxed text-muted">{t("received_body", { code: done.code })}</p>
              {done.price_cents != null && <p className="mt-3 text-[15px] font-semibold">{t("price_confirmed", { amount: usd(done.price_cents) })}</p>}
              <div className="mt-6 flex flex-col gap-2 sm:flex-row">
                <Button size="lg" onClick={() => navigate(href("track", done.tracking_token))}>{t("follow")}</Button>
                <Button size="lg" variant="secondary" onClick={() => { setDone(null); setForm(EMPTY); }}>{t("new_request")}</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-8">
              <fieldset>
                <legend className="text-lg font-bold">{t("what_service")}</legend>
                {!services.length && !failure && <div className="mt-4 text-muted"><Spinner /></div>}
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2" role="radiogroup" aria-describedby="service-error">
                  {services.map((s) => {
                    const selected = form.service_code === s.code;
                    return (
                      <label key={s.code} data-selected={selected}
                        className="flex min-h-[60px] cursor-pointer items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 transition-[border-color,background-color,box-shadow] duration-150 ease-snap hover:border-ink/40 data-[selected=true]:border-ink data-[selected=true]:bg-ink/[0.03] data-[selected=true]:shadow-[inset_0_0_0_1px_rgb(var(--ink))]">
                        <input type="radio" name="service" value={s.code} checked={selected} onChange={set("service_code")}
                          className="sr-only" data-invalid={errors.service_code ? "true" : undefined} />
                        <span className="shrink-0 text-muted"><TradeIcon trade={s.trade} size={22} /></span>
                        <span className="flex-1 text-[15px] font-semibold leading-snug">{lang === "es" ? s.name_es : s.name_en}</span>
                        {s.price_cents != null && <span className="shrink-0 text-[15px] font-bold tabular-nums">{s.price_cents % 100 ? usd(s.price_cents) : `$${(s.price_cents / 100).toLocaleString("en-US")}`}</span>}
                        {selected && <Check size={18} className="shrink-0" />}
                      </label>
                    );
                  })}
                </div>
                {services.some((s) => s.price_cents != null) && <p className="mt-3 text-sm text-muted">{t("price_note")}</p>}
                {errors.service_code && <p id="service-error" className="mt-2 text-sm font-medium text-danger">{errors.service_code}</p>}
              </fieldset>

              <fieldset className="space-y-5">
                <legend className="mb-3 text-lg font-bold">{t("your_details")}</legend>
                <Field label={t("name")} error={errors.name}>
                  {(p) => <Input {...p} autoComplete="name" value={form.name} onChange={set("name")} maxLength={120} />}
                </Field>
                <Field label={t("phone")} hint={t("phone_hint")} error={errors.phone}>
                  {(p) => <Input {...p} type="tel" inputMode="tel" autoComplete="tel" placeholder="305 234 5678" value={form.phone} onChange={set("phone")} maxLength={30} />}
                </Field>
                <Field label={t("street")} error={errors.street}>
                  {(p) => <Input {...p} autoComplete="address-line1" placeholder={t("street_ph")} value={form.street} onChange={set("street")} maxLength={200} />}
                </Field>
                <div className="grid gap-5 sm:grid-cols-[1fr_9rem] sm:items-start sm:gap-4">
                  <Field label={t("unit")}>
                    {(p) => <Input {...p} autoComplete="address-line2" placeholder={t("unit_ph")} value={form.unit} onChange={set("unit")} maxLength={60} />}
                  </Field>
                  <Field label={t("zip")} error={errors.zip_code}>
                    {(p) => <Input {...p} autoComplete="postal-code" inputMode="numeric" placeholder="33130" value={form.zip_code} onChange={set("zip_code")} maxLength={10} />}
                  </Field>
                </div>
                {addrIssue && (
                  <div id="address-issue" tabIndex={-1} role="alert"
                    className={`rounded-xl border p-4 outline-none ${addrIssue.kind === "out_of_area" ? "border-danger/30 bg-danger/[0.05]" : "border-st-arrived/30 bg-st-arrived/[0.07]"}`}>
                    <p className="font-semibold">{t(`${addrIssue.kind}_title`, { zip: addrIssue.zip })}</p>
                    <p className="mt-1 text-[15px] leading-relaxed text-muted">{t(`${addrIssue.kind}_body`)}</p>
                    {addrIssue.kind !== "not_found" && phone && (
                      <LinkButton href={`tel:${phone}`} variant="primary" className="mt-3"><Phone size={18} /> {t("call_us")} {prettyPhone(phone)}</LinkButton>
                    )}
                    {addrIssue.kind === "not_found" && (
                      <Button type="button" variant="secondary" className="mt-3"
                        onClick={() => { setAcceptedKey(addrIssue.key); setAddrIssue(null); setTimeout(() => document.getElementById("request-submit")?.click(), 0); }}>
                        {t("send_anyway")}
                      </Button>
                    )}
                  </div>
                )}
                <Field label={t("description")} error={errors.description}>
                  {(p) => <Textarea {...p} className="min-h-[110px]" placeholder={t("description_ph")} value={form.description} onChange={set("description")} maxLength={2000} />}
                </Field>
                {/* Honeypot: hidden from people, bots fill it in */}
                <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                  <label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} /></label>
                </div>
              </fieldset>

              {favorite && (
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-paper p-4">
                  <input type="checkbox" className="mt-1 h-5 w-5 accent-[rgb(var(--tide))]" checked={favoriteFirst} onChange={(e) => setFavoriteFirst(e.target.checked)} />
                  <span>
                    <span className="block font-semibold"><span className="text-flare" aria-hidden="true">♥</span> {t("fav_request", { name: favorite })}</span>
                    <span className="block text-sm text-muted">{t("fav_request_note", { name: favorite })}</span>
                  </span>
                </label>
              )}

              <ErrorNote>{failure}</ErrorNote>

              <Button id="request-submit" type="submit" size="xl" className="w-full" disabled={sending || checking}>
                {checking ? <><Spinner /> {t("checking")}</> : sending ? <><Spinner /> {t("sending")}</> : t("submit")}
              </Button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
