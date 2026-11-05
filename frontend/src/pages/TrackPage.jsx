import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Avatar, Button, LangToggle, LinkButton, Spinner, Wordmark } from "../components/ui";
import { Check, Phone, TradeIcon, X } from "../components/icons";
import { useLang } from "../lib/i18n";
import { prettyPhone, timeOf, tradeLabel } from "../lib/format";
import LiveMap from "../components/LiveMap";
import { loadPayPal, usd } from "../lib/paypal";
import { DEMO } from "../lib/router";

// Paying when the job is done. PayPal's own buttons; our server sets the amount and confirms the
// payment with PayPal before it counts.
function PaySection({ token, payment, paypalId, lang, t, onPaid }) {
  const box = useRef(null);
  const [state, setState] = useState("idle"); // idle | loading | ready | paying | error
  const [err, setErr] = useState("");
  const amount = usd(payment.amount_cents || 0);
  const live = payment.can_pay && paypalId && !DEMO;

  useEffect(() => {
    if (!live) return undefined;
    let gone = false;
    setState("loading");
    loadPayPal(paypalId, lang).then((pp) => {
      if (gone || !box.current) return;
      box.current.innerHTML = "";
      pp.Buttons({
        style: { layout: "vertical", shape: "rect", label: "pay", height: 48 },
        createOrder: async () => {
          setErr("");
          try { return (await api.payOrder(token)).order_id; } catch (e) { setErr(e.message); throw e; }
        },
        onApprove: async (d) => {
          setState("paying");
          try { await api.payCapture(token, d.orderID); onPaid(); } catch (e) { setErr(e.message); setState("ready"); }
        },
        onError: () => setErr(t("pay_error")),
      }).render(box.current).then(() => { if (!gone) setState("ready"); });
    }).catch(() => { if (!gone) setState("error"); });
    return () => { gone = true; };
  }, [live, paypalId, token]); // eslint-disable-line

  if (payment.status === "no_price") return null;
  if (payment.status === "paid") {
    return (
      <section className="mt-6 flex items-center gap-3 rounded-xl border border-st-done/30 bg-st-done/[0.07] p-4" aria-label={t("pay_title")}>
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-st-done/15 text-st-done"><Check size={22} /></span>
        <p className="text-lg font-semibold">{t("paid", { amount })}</p>
      </section>
    );
  }
  if (payment.status === "pending") {
    return <p className="mt-6 rounded-xl border border-line bg-surface p-4 text-[15px]">{t("pay_pending", { amount })}</p>;
  }
  return (
    <section className="mt-6 rounded-xl border border-line bg-surface p-5" aria-label={t("pay_title")}>
      <p className="text-sm font-semibold text-muted">{t("pay_title")}</p>
      <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">{amount}</p>
      {payment.status === "refunded" && <p className="mt-1 text-sm text-muted">{t("pay_refunded")}</p>}
      {payment.can_pay ? (
        <>
          <p className="mt-1 text-sm text-muted">{t("pay_note")}</p>
          {DEMO ? (
            <Button size="lg" className="mt-4 w-full" disabled={state === "paying"} onClick={async () => {
              setState("paying");
              try { const o = await api.payOrder(token); await api.payCapture(token, o.order_id); onPaid(); }
              catch (e) { setErr(e.message); setState("idle"); }
            }}>{t("pay_demo", { amount })}</Button>
          ) : (
            <>
              {(state === "loading" || state === "paying") && <div className="mt-4 text-center text-muted"><Spinner /></div>}
              {state === "error" && <p className="mt-4 text-[15px] font-medium text-danger">{t("pay_unavailable")}</p>}
              <div ref={box} className={`mt-4 ${state === "paying" ? "pointer-events-none opacity-50" : ""}`} />
            </>
          )}
          {err && <p role="alert" className="mt-3 text-sm font-medium text-danger">{err}</p>}
        </>
      ) : (
        <p className="mt-2 text-[15px] text-muted">{t("pay_offline", { amount })}</p>
      )}
    </section>
  );
}

const STEPS = ["new", "assigned", "en_route", "arrived", "done"];

export default function TrackPage({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [mapsKey, setMapsKey] = useState(null);
  const [paypalId, setPaypalId] = useState(null);
  const { lang, setLang, t } = useLang(data?.language);
  useEffect(() => {
    api.getConfig().then((c) => { setMapsKey(c.maps_key || null); setPaypalId(c.paypal_client_id || null); }).catch(() => {});
  }, []);

  const load = useCallback(() => {
    api.getTracking(token)
      .then((d) => { setData(d); setError(""); })
      .catch((e) => setError(e.status === 404 ? "not_found" : "err_generic"));
  }, [token]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  useEffect(() => {
    if (data) document.title = `${t(`status_${data.status}`)} | ${data.code}`;
  }, [data, lang]); // eslint-disable-line

  const tech = data?.technician;
  const reached = data ? STEPS.indexOf(data.status) : -1;
  const stamps = data && { new: data.created_at, assigned: data.assigned_at, en_route: data.en_route_at, arrived: data.arrived_at, done: data.done_at };

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-3 px-5 py-4">
          <Wordmark />
          <LangToggle lang={lang} setLang={setLang} />
        </div>
      </header>

      <main className="mx-auto max-w-lg px-5 pb-12 pt-6" aria-live="polite">
        {!data && !error && <div className="py-16 text-center text-muted"><Spinner /></div>}
        {error && !data && (
          <div className="rounded-xl border border-line bg-surface p-6">
            <p className="text-lg">{t(error)}</p>
            {error !== "not_found" && <Button className="mt-4" variant="outline" onClick={load}>{t("retry")}</Button>}
          </div>
        )}

        {data && (
          <>
            <p className="text-[15px] font-medium text-muted">{t("request_no", { code: data.code })}</p>
            <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight">
              {t(`head_${data.status}`, { name: tech?.name?.split(" ")[0] ?? "" })}
            </h1>
            {data.status === "new" && <p className="mt-3 text-lg text-muted">{t("sub_new")}</p>}
            {data.status === "cancelled" && <p className="mt-3 text-lg text-muted">{t("sub_cancelled")}</p>}

            {data.status === "done" && data.payment && (
              <PaySection token={token} payment={data.payment} paypalId={paypalId} lang={lang} t={t} onPaid={load} />
            )}

            {data.status === "en_route" && data.location && (
              <section className="mt-6" aria-label={t("status_en_route")}>
                {data.eta && (
                  <p className="text-2xl font-bold tracking-tight">
                    {data.eta.minutes <= 1 ? t("eta_now") : t("eta", { n: data.eta.minutes })}
                    {/* On a phone the suffix takes its own line, so "N min" never breaks away from the sentence. */}
                    {data.eta.source === "traffic" && <span className="block whitespace-nowrap text-base font-medium text-muted sm:ml-2 sm:inline">{t("eta_traffic")}</span>}
                  </p>
                )}
                <p className={`mt-1 text-sm ${data.location.fresh ? "text-muted" : "font-medium text-st-arrived"}`}>
                  {t(data.location.fresh ? "loc_fresh" : "loc_stale", {
                    ago: data.location.age_seconds < 60 ? t("just_now") : t("min_ago", { n: Math.round(data.location.age_seconds / 60) }),
                  })}
                </p>
                <LiveMap mapsKey={mapsKey} label={t("status_en_route")} className="mt-4 h-64 sm:h-80"
                  points={[
                    { id: "tech", kind: "tech", lat: data.location.lat, lon: data.location.lon, name: tech?.name },
                    ...(data.destination ? [{ id: "home", kind: "home", lat: data.destination.lat, lon: data.destination.lon, name: "" }] : []),
                  ]} />
              </section>
            )}

            {tech && data.status !== "cancelled" && (
              <section className="mt-6 flex items-center gap-4 rounded-xl border border-line bg-surface p-4" aria-label={t("your_tech")}>
                <Avatar src={tech.photo_url} name={tech.name} size={64} />
                <div className="min-w-0">
                  <p className="text-sm text-muted">{t("your_tech")}</p>
                  <p className="text-xl font-bold">{tech.name}</p>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-[15px] font-medium text-tide">
                    <TradeIcon trade={data.trade} size={18} /> {tradeLabel(data.trade, lang)}
                  </p>
                </div>
              </section>
            )}

            {data.status === "cancelled" ? (
              <div className="mt-6 flex items-center gap-3 rounded-xl border border-line bg-surface p-4 text-muted">
                <X /> {t("status_cancelled")}
              </div>
            ) : (
              <ol className="mt-8">
                {STEPS.map((step, i) => {
                  const isDone = i <= reached;
                  const isCurrent = i === reached;
                  return (
                    <li key={step} className="relative flex gap-4 pb-6 last:pb-0">
                      {i < STEPS.length - 1 && (
                        <span className={`absolute left-[13px] top-7 h-[calc(100%-1.25rem)] w-0.5 ${i < reached ? "bg-tide" : "bg-line"}`} aria-hidden="true" />
                      )}
                      <span className={`relative z-[1] mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 ${
                        isCurrent ? "border-flare bg-flare" : isDone ? "border-tide bg-tide" : "border-line bg-surface"}`} aria-hidden="true">
                        {isDone && <span className={`h-2.5 w-2.5 rounded-full ${isCurrent ? "bg-[#171B21]" : "bg-white"}`} />}
                      </span>
                      <div className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
                        <span className={`text-lg ${isCurrent ? "font-bold" : isDone ? "font-semibold" : "text-muted"}`}>
                          {t(`status_${step}`)}
                          {isCurrent && <span className="sr-only"> (current)</span>}
                        </span>
                        <span className="shrink-0 text-[15px] tabular-nums text-muted">{isDone ? timeOf(stamps[step], lang) : ""}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="mt-8 border-t border-line pt-5">
              <p className="text-[15px] text-muted">{data.service && (lang === "es" ? data.service.name_es : data.service.name_en)}</p>
              {data.company_phone && (
                <LinkButton href={`tel:${data.company_phone}`} variant="outline" size="lg" className="mt-4 w-full">
                  <Phone size={20} /> {t("call_us")} {prettyPhone(data.company_phone)}
                </LinkButton>
              )}
              <p className="mt-4 text-center text-sm text-muted">{t("auto_update")}</p>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
