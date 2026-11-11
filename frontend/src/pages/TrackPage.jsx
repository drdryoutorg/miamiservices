import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Avatar, Button, LangToggle, LinkButton, Spinner, Wordmark } from "../components/ui";
import { Check, Phone, TradeIcon, X } from "../components/icons";
import { useLang } from "../lib/i18n";
import { store } from "../lib/storage";
import { prettyPhone, timeOf, tradeLabel } from "../lib/format";
import LiveMap from "../components/LiveMap";
import { loadPayPal, usd } from "../lib/paypal";
import { DEMO } from "../lib/router";

function Stars({ value, size = 18 }) {
  return (
    <span className="inline-flex" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((i) => (
        <svg key={i} width={size} height={size} viewBox="0 0 24 24" className={i <= Math.round(value) ? "text-[#F5A623]" : "text-line"}>
          <path fill="currentColor" d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" />
        </svg>
      ))}
    </span>
  );
}

// Feature 1: who is coming. First name, photo, role, verified license, Rescue jobs, stars and
// reviews. Never a phone, WhatsApp or any way to reach the technician outside Miami Rescue.
function TechCard({ tech, data, t, lang }) {
  const jobs = tech.jobs_completed;
  const rating = tech.rating;
  const amount = data.payment?.amount_cents ? usd(data.payment.amount_cents) : null;
  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-line bg-surface" aria-label={t("your_tech")}>
      <div className="flex gap-4 p-4">
        <Avatar src={tech.photo_url} name={tech.name} size={72} />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted">{t("your_tech")}</p>
          <p className="text-xl font-bold leading-tight">{tech.name}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            {rating?.count ? (
              <>
                <Stars value={rating.average} size={16} />
                <span className="font-semibold tabular-nums">{rating.average.toFixed(1)}</span>
                <span className="text-muted">({rating.count === 1 ? t("reviews_one") : t("reviews_count", { n: rating.count })})</span>
              </>
            ) : <span className="text-muted">{t("no_reviews")}</span>}
          </p>
          {data.status === "en_route" && data.eta && (
            <p className="mt-2 text-lg font-bold leading-snug text-tide">
              {data.eta.minutes <= 1 ? t("eta_now") : t("eta", { n: data.eta.minutes })}
              {data.eta.source === "traffic" && <span className="block text-sm font-medium text-muted">{t("eta_traffic")}</span>}
            </p>
          )}
        </div>
      </div>
      <ul className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <li className="inline-flex items-center gap-1.5 rounded-full bg-tide/10 px-2.5 py-1 font-medium text-tide">
          <TradeIcon trade={tech.trade} size={15} /> {t(`role_${tech.trade}`)}
        </li>
        {tech.license_verified && (
          <li className="inline-flex items-center gap-1.5 rounded-full bg-st-done/10 px-2.5 py-1 font-medium text-st-done">
            <Check size={15} /> {t("license_verified")}
          </li>
        )}
        {jobs != null && (
          <li className="rounded-full bg-ink/[0.05] px-2.5 py-1 font-medium">
            {jobs === 0 ? t("new_to_rescue") : jobs === 1 ? t("jobs_done_one") : t("jobs_done", { n: jobs })}
          </li>
        )}
      </ul>
      {!!tech.reviews?.length && (
        <div className="border-t border-line px-4 py-3">
          <p className="text-sm font-semibold text-muted">{t("recent_reviews")}</p>
          <ul className="mt-2 space-y-2">
            {tech.reviews.slice(0, 3).map((r, i) => (
              <li key={i} className="text-[15px]">
                <Stars value={r.stars} size={14} />
                {!!r.tags?.length && <p className="text-sm text-muted">{r.tags.map((tag) => t(`tag_${tag}`)).join(", ")}</p>}
                {r.comment && <p className="mt-0.5">“{r.comment}”</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="space-y-1 border-t border-line bg-ink/[0.02] px-4 py-3 text-sm text-muted">
        {data.company_phone && <p>{t("card_contact")} <span className="whitespace-nowrap">{prettyPhone(data.company_phone)}</span></p>}
        {amount && <p>{t("card_price", { amount })}</p>}
        <p>{t("card_warranty")}</p>
      </div>
    </section>
  );
}

// Feature 2: the rating card appears by itself when the job is done, and waits there until it's sent.
// Stars, then quick tags (good ones for 4-5 stars, problem ones for 1-3), an optional comment, one Submit.
function RatingCard({ token, review, tech, t, onDone, noTip = false }) {
  const [stars, setStars] = useState(0);
  const [tags, setTags] = useState([]);
  const [comment, setComment] = useState("");
  const [tip, setTip] = useState(0);          // cents; -1 = "Other"
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const name = tech?.name || "";
  const tipCents = tip === -1 ? Math.round(parseFloat(other || "0") * 100) : tip;
  if (review.submitted) {
    return (
      <section className="mt-6 rounded-xl border border-line bg-surface p-4" aria-label={t("rate_title")}>
        <p className="text-sm text-muted">{t("rate_sent", { name })}</p>
        <div className="mt-1 flex items-center gap-2"><Stars value={review.submitted.stars} size={20} /><span className="font-semibold">{t("rate_thanks")}</span></div>
      </section>
    );
  }
  if (!review.can_rate) return null;
  const choices = stars >= 4 ? review.tags.good : stars ? review.tags.bad : [];
  return (
    <section className="mt-6 rounded-xl border-2 border-tide/40 bg-surface p-5" aria-label={t("rate_title")}>
      <p className="text-lg font-bold leading-snug">{t("rate_title")}</p>
      <div className="mt-3 flex items-center gap-3">
        <Avatar src={tech?.photo_url} name={name} size={40} />
        <p className="text-[15px] font-semibold">{t("rate_stars", { name })}</p>
      </div>
      <div className="mt-3 flex gap-1" role="radiogroup" aria-label={t("rate_stars", { name })}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={n === 1 ? t("rate_star_1") : t("rate_star_n", { n })}
            onClick={() => { setStars(n); setTags([]); }} className="rounded-lg p-1 transition-transform duration-150 active:scale-90">
            <svg width="40" height="40" viewBox="0 0 24 24" className={n <= stars ? "text-[#F5A623]" : "text-line"}>
              <path fill="currentColor" d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" />
            </svg>
          </button>
        ))}
      </div>
      {!!choices.length && (
        <div className="mt-3 flex flex-wrap gap-2" role="group">
          {choices.map((tag) => {
            const on = tags.includes(tag);
            return (
              <button key={tag} type="button" aria-pressed={on} onClick={() => setTags(on ? tags.filter((x) => x !== tag) : [...tags, tag])}
                className={`h-9 rounded-full border px-3 text-sm font-medium transition-colors duration-150 ${on ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink"}`}>
                {t(`tag_${tag}`)}
              </button>
            );
          })}
        </div>
      )}
      {stars > 0 && (
        <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} rows={2}
          placeholder={t("rate_comment")} aria-label={t("rate_comment")}
          className="mt-3 w-full rounded-lg border border-line bg-surface px-3.5 py-2.5 text-base focus:border-tide focus:outline-none focus:ring-[3px] focus:ring-tide/20" />
      )}
      {stars > 0 && !noTip && (
        <div className="mt-4 border-t border-line pt-4">
          <p className="text-[15px] font-semibold">{t("tip_title", { name })}</p>
          <p className="text-sm text-muted">{t("tip_note", { name })}</p>
          <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={t("tip_title", { name })}>
            {[[0, t("tip_none")], [1000, "$10"], [2000, "$20"], [3000, "$30"], [-1, t("tip_other")]].map(([v, label]) => (
              <button key={v} type="button" role="radio" aria-checked={tip === v} onClick={() => setTip(v)}
                className={`h-10 min-w-[3.5rem] rounded-lg border px-3 text-[15px] font-semibold transition-colors duration-150 ${tip === v ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink"}`}>
                {label}
              </button>
            ))}
          </div>
          {tip === -1 && (
            <div className="mt-2 flex items-center gap-2">
              <span className="text-lg font-semibold">$</span>
              <input inputMode="decimal" value={other} onChange={(e) => setOther(e.target.value)} aria-label={t("tip_other_label")}
                className="h-11 w-28 rounded-lg border border-line bg-surface px-3 text-base focus:border-tide focus:outline-none focus:ring-[3px] focus:ring-tide/20" />
            </div>
          )}
        </div>
      )}
      {err && <p role="alert" className="mt-2 text-sm font-medium text-danger">{err}</p>}
      <Button size="lg" className="mt-4 w-full" disabled={!stars || busy} onClick={async () => {
        if (tip === -1 && !(tipCents >= 100 && tipCents <= 50000)) { setErr(t("tip_invalid")); return; }
        setBusy(true); setErr("");
        try { await api.rateJob(token, { stars, tags, comment, tip_cents: tipCents }); onDone(); } catch (e) { setErr(e.message); setBusy(false); }
      }}>{busy ? <Spinner /> : t("rate_submit")}</Button>
    </section>
  );
}

// Feature 4: save the technician as a favorite after the job, and say how a favorite request went.
// Only a preference inside dispatch: it never shows any way to contact the technician.
function FavoriteBlock({ token, fav, tech, status, t, onChange }) {
  const [busy, setBusy] = useState(false);
  const name = tech?.name || "";
  const act = async (fn) => {
    setBusy(true);
    try {
      const out = await fn();
      if (out.is_favorite) store.set("mr-favorite", JSON.stringify({ name }));
      else if (store.get("mr-favorite")) store.set("mr-favorite", "");
      onChange();
    } finally { setBusy(false); }
  };
  const outcome = fav.requested && fav.outcome && (
    <p className={`mt-6 rounded-xl px-4 py-3 text-[15px] font-medium ${fav.outcome === "other" ? "bg-st-arrived/10" : "bg-tide/10"}`}>
      {fav.outcome === "assigned" ? t("fav_assigned", { name: fav.requested })
        : fav.outcome === "other" ? t("fav_other", { name: fav.requested }) : t("fav_waiting", { name: fav.requested })}
    </p>
  );
  if (status !== "done" || !fav.can_save) return outcome || null;
  return (
    <>
      {outcome}
      <section className="mt-6 rounded-xl border border-line bg-surface p-4" aria-label={t("fav_save", { name })}>
        {fav.is_favorite ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 font-semibold"><span className="text-flare" aria-hidden="true">♥</span>{t("fav_saved", { name })}</p>
              <p className="text-sm text-muted">{t("fav_next")}</p>
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => api.removeFavorite(token))}>{t("fav_remove")}</Button>
          </div>
        ) : (
          <Button variant="secondary" className="w-full" disabled={busy} onClick={() => act(() => api.saveFavorite(token))}>
            <span className="text-flare" aria-hidden="true">♥</span> {t("fav_save", { name })}
          </Button>
        )}
      </section>
    </>
  );
}

// Paying when the job is done. PayPal's own buttons; our server sets the amount and confirms the
// payment with PayPal before it counts.
function PaySection({ token, payment, paypalId, lang, t, onPaid, techName }) {
  const box = useRef(null);
  const [state, setState] = useState("idle"); // idle | loading | ready | paying | error
  const [err, setErr] = useState("");
  const amount = usd(payment.amount_cents || 0);
  const live = payment.can_pay && paypalId && !DEMO;
  const dueKey = payment.due ? `${payment.due.kind}-${payment.due.total}` : "";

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
  }, [live, paypalId, token, dueKey]); // eslint-disable-line

  const due = payment.due;
  const tipName = techName || "";
  const receipt = payment.status === "paid" && (
    <section className="mt-6 flex items-center gap-3 rounded-xl border border-st-done/30 bg-st-done/[0.07] p-4" aria-label={t("pay_title")}>
      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-st-done/15 text-st-done"><Check size={22} /></span>
      <div>
        <p className="text-[17px] font-semibold">
          {payment.tip_cents && !payment.refunded_cents
            ? t("receipt", { total: usd(payment.paid_total_cents), service: usd(payment.amount_cents), tip: usd(payment.tip_paid_cents) })
            : t("paid", { amount })}
        </p>
        {payment.refunded_cents > 0 && (
          <p className="text-[15px] text-muted">{t("refunded_note", { amount: usd(payment.refunded_cents), left: usd(payment.paid_total_cents) })}</p>
        )}
      </div>
    </section>
  );
  if (payment.status === "no_price" && !due) return null;
  if (payment.status === "pending") {
    return <p className="mt-6 rounded-xl border border-line bg-surface p-4 text-[15px]">{t("pay_pending", { amount })}</p>;
  }
  if (payment.closed) {
    return (
      <section className="mt-6 rounded-xl border border-line bg-surface p-4" aria-label={t("pay_title")}>
        <p className="text-[17px] font-semibold">{t("pay_closed", { amount: usd(payment.refunded_cents) })}</p>
        <p className="mt-1 text-[15px] text-muted">{t("pay_closed_note")}</p>
      </section>
    );
  }
  if (!due) return receipt || null;
  const tipOnly = due.kind === "tip";
  return (
    <>
      {receipt}
      <section className="mt-6 rounded-xl border border-line bg-surface p-5" aria-label={tipOnly ? t("pay_tip_title", { name: tipName }) : t("pay_title")}>
        <p className="text-sm font-semibold text-muted">{tipOnly ? t("pay_tip_title", { name: tipName }) : t("pay_title")}</p>
        <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">{usd(due.total)}</p>
        {due.service > 0 && due.tip > 0 && (
          <dl className="mt-2 space-y-0.5 text-[15px]">
            <div className="flex justify-between"><dt className="text-muted">{t("pay_service")}</dt><dd className="tabular-nums">{usd(due.service)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">{t("pay_tip", { name: tipName })}</dt><dd className="tabular-nums">{usd(due.tip)}</dd></div>
            <div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>{t("pay_total")}</dt><dd className="tabular-nums">{usd(due.total)}</dd></div>
          </dl>
        )}
        {tipOnly && <p className="mt-1 text-sm text-muted">{t("tip_note", { name: tipName })}</p>}
        {payment.status === "refunded" && <p className="mt-1 text-sm text-muted">{t("pay_refunded")}</p>}
        {payment.can_pay ? (
          <>
            {!tipOnly && <p className="mt-2 text-sm text-muted">{t("pay_note")}</p>}
            {DEMO ? (
              <Button size="lg" className="mt-4 w-full" disabled={state === "paying"} onClick={async () => {
                setState("paying");
                try { const o = await api.payOrder(token); await api.payCapture(token, o.order_id); onPaid(); }
                catch (e) { setErr(e.message); setState("idle"); }
              }}>{t("pay_demo", { amount: usd(due.total) })}</Button>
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
          <p className="mt-2 text-[15px] text-muted">{t("pay_offline", { amount: usd(due.total) })}</p>
        )}
      </section>
    </>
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

            {data.status === "done" && data.review && (
              <RatingCard token={token} review={data.review} tech={tech} t={t} onDone={load} noTip={!!data.payment?.closed} />
            )}

            {data.status === "done" && data.payment && (
              <PaySection token={token} payment={data.payment} paypalId={paypalId} lang={lang} t={t} onPaid={load} techName={tech?.name} />
            )}

            {tech && data.status !== "cancelled" && <TechCard tech={tech} data={data} t={t} lang={lang} />}
            {data.favorite && <FavoriteBlock token={token} fav={data.favorite} tech={tech} status={data.status} t={t} onChange={load} />}

            {data.status === "en_route" && data.location && (
              <section className="mt-6" aria-label={t("status_en_route")}>
                <p className={`text-sm ${data.location.fresh ? "text-muted" : "font-medium text-st-arrived"}`}>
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
