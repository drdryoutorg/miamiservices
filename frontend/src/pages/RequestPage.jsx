import { useEffect, useState } from "react";
import { api } from "../api";
import { Button, ErrorNote, Field, LangToggle, LinkButton, Spinner, Wordmark, Input, Textarea } from "../components/ui";
import { Check, Phone, TradeIcon } from "../components/icons";
import { useLang } from "../lib/i18n";
import { href, navigate } from "../lib/router";
import { prettyPhone } from "../lib/format";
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
      const out = await api.createRequest({ ...form, language: lang });
      setDone(out);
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
    <div className="min-h-screen lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      {/* Brand panel */}
      <section className="relative bg-night px-5 pb-10 pt-5 text-white sm:px-8 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:px-12 lg:py-10 lg:pr-16">
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-2 origin-left animate-draw-x bg-livery motion-reduce:animate-none lg:inset-y-0 lg:left-auto lg:right-0 lg:h-auto lg:w-3 lg:origin-top lg:animate-draw-y" />
        <div className="flex items-center justify-between gap-3">
          <Wordmark light />
          <div className="lg:hidden"><LangToggle lang={lang} setLang={setLang} dark /></div>
        </div>
        <div className="mt-8 max-w-md animate-settle motion-reduce:animate-none lg:mt-auto">
          <p className="flex items-center gap-2.5 text-[15px] font-semibold text-white/85">
            <span className="h-2.5 w-2.5 animate-live rounded-full bg-flare motion-reduce:animate-none" aria-hidden="true" />
            {t("open_now")}
          </p>
          <h1 className="mt-4 font-cond text-[56px] font-extrabold leading-[0.88] sm:text-[72px] xl:text-[88px]">{t("req_title")}</h1>
          <p className="mt-5 max-w-[34ch] text-lg leading-relaxed text-white/80">{t("req_lead")}</p>
        </div>
        {phone && (
          <div className="mt-8 max-w-md border-t border-white/15 pt-5 lg:mb-2 lg:mt-12">
            <p className="text-[15px] text-white/75">{t("emergency")}</p>
            <a href={`tel:${phone}`} className="mt-2 inline-flex items-center gap-3 font-cond text-[40px] font-extrabold leading-none hover:text-signal">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-flare"><Phone size={20} /></span>
              {prettyPhone(phone)}
            </a>
          </div>
        )}
      </section>

      {/* Form or confirmation */}
      <main className="px-5 py-8 sm:px-8 lg:px-14 lg:py-10">
        <div className="mx-auto max-w-xl">
          <div className="mb-6 hidden justify-end lg:flex"><LangToggle lang={lang} setLang={setLang} /></div>

          {done ? (
            <div className="rounded-xl border-[1.5px] border-line bg-surface p-6 sm:p-8" aria-live="polite">
              <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-st-done/15 text-st-done"><Check size={30} /></span>
              <h2 className="mt-4 font-cond text-5xl font-extrabold leading-none">{t("received")}</h2>
              <p className="mt-4 inline-block rounded-md bg-ink px-3 py-1 font-cond text-5xl font-extrabold tabular-nums tracking-[0.01em] text-paper">{done.code}</p>
              <p className="mt-3 text-lg leading-relaxed text-muted">{t("received_body", { code: done.code })}</p>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                <Button size="lg" variant="primary" onClick={() => navigate(href("track", done.tracking_token))}>{t("follow")}</Button>
                <Button size="lg" variant="outline" onClick={() => { setDone(null); setForm(EMPTY); }}>{t("new_request")}</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-8">
              <fieldset>
                <legend className="font-cond text-[40px] font-extrabold leading-none">{t("what_service")}</legend>
                {!services.length && !failure && <div className="mt-4 text-muted"><Spinner /></div>}
                <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="radiogroup" aria-describedby="service-error">
                  {services.map((s) => {
                    const selected = form.service_code === s.code;
                    return (
                      <label key={s.code}
                        data-selected={selected}
                        className="flex min-h-[64px] cursor-pointer items-center gap-3 rounded-lg border-[1.5px] border-line bg-surface py-3 pl-5 pr-4 shadow-[inset_0_0_0_rgb(var(--signal))] transition-[box-shadow,border-color,background-color] duration-200 ease-snap hover:border-ink/45 hover:shadow-[inset_4px_0_0_rgb(var(--signal))] motion-reduce:transition-none data-[selected=true]:border-ink data-[selected=true]:bg-signal/15 data-[selected=true]:shadow-[inset_6px_0_0_rgb(var(--signal))]">
                        <input type="radio" name="service" value={s.code} checked={selected} onChange={set("service_code")}
                          className="sr-only" data-invalid={errors.service_code ? "true" : undefined} />
                        <span className={`shrink-0 ${selected ? "text-ink" : "text-ink/70"}`}><TradeIcon trade={s.trade} size={26} /></span>
                        <span className="text-[17px] font-bold leading-snug">{lang === "es" ? s.name_es : s.name_en}</span>
                      </label>
                    );
                  })}
                </div>
                {errors.service_code && <p id="service-error" className="mt-2 text-sm font-medium text-danger">{errors.service_code}</p>}
              </fieldset>

              <fieldset className="space-y-5">
                <legend className="mb-4 font-cond text-[40px] font-extrabold leading-none">{t("your_details")}</legend>
                <Field label={t("name")} error={errors.name}>
                  {(p) => <Input {...p} autoComplete="name" value={form.name} onChange={set("name")} maxLength={120} />}
                </Field>
                <Field label={t("phone")} hint={t("phone_hint")} error={errors.phone}>
                  {(p) => <Input {...p} type="tel" inputMode="tel" autoComplete="tel" placeholder="305 234 5678" value={form.phone} onChange={set("phone")} maxLength={30} />}
                </Field>
                <Field label={t("street")} error={errors.street}>
                  {(p) => <Input {...p} autoComplete="address-line1" placeholder={t("street_ph")} value={form.street} onChange={set("street")} maxLength={200} />}
                </Field>
                <div className="grid gap-5 sm:grid-cols-[1fr_8.5rem] sm:items-start sm:gap-3">
                  <Field label={t("unit")}>
                    {(p) => <Input {...p} autoComplete="address-line2" placeholder={t("unit_ph")} value={form.unit} onChange={set("unit")} maxLength={60} />}
                  </Field>
                  <Field label={t("zip")} error={errors.zip_code}>
                    {(p) => <Input {...p} autoComplete="postal-code" inputMode="numeric" placeholder="33130" value={form.zip_code} onChange={set("zip_code")} maxLength={10} />}
                  </Field>
                </div>
                {addrIssue && (
                  <div id="address-issue" tabIndex={-1} role="alert"
                    className={`rounded-xl border-2 p-4 outline-none ${addrIssue.kind === "out_of_area" ? "border-danger/40 bg-danger/5" : "border-st-arrived/50 bg-st-arrived/10"}`}>
                    <p className="text-lg font-bold">{t(`${addrIssue.kind}_title`, { zip: addrIssue.zip })}</p>
                    <p className="mt-1 text-[15px] leading-relaxed">{t(`${addrIssue.kind}_body`)}</p>
                    {addrIssue.kind !== "not_found" && phone && (
                      <LinkButton href={`tel:${phone}`} variant="primary" className="mt-3"><Phone size={18} /> {t("call_us")} {prettyPhone(phone)}</LinkButton>
                    )}
                    {addrIssue.kind === "not_found" && (
                      <Button type="button" variant="dark" className="mt-3"
                        onClick={() => { setAcceptedKey(addrIssue.key); setAddrIssue(null); setTimeout(() => document.getElementById("request-submit")?.click(), 0); }}>
                        {t("send_anyway")}
                      </Button>
                    )}
                  </div>
                )}
                <Field label={t("description")} error={errors.description}>
                  {(p) => <Textarea {...p} className="min-h-[120px]" placeholder={t("description_ph")} value={form.description} onChange={set("description")} maxLength={2000} />}
                </Field>
                {/* Honeypot: hidden from people, bots fill it in */}
                <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                  <label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} /></label>
                </div>
              </fieldset>

              <ErrorNote>{failure}</ErrorNote>

              <Button id="request-submit" type="submit" size="xl" className="w-full" disabled={sending || checking}>
                {checking ? <><Spinner /> {t("checking")}</> : sending ? <><Spinner /> {t("sending")}</> : t("submit")}
              </Button>
              {phone && (
                <p className="text-center text-[15px] text-muted lg:hidden">
                  {t("emergency")} <LinkButton variant="ghost" size="sm" href={`tel:${phone}`} className="!px-1 underline">{prettyPhone(phone)}</LinkButton>
                </p>
              )}
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
