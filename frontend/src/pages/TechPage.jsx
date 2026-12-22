import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { usd } from "../lib/paypal";
import { Avatar, Button, ErrorNote, LangToggle, LinkButton, Modal, Spinner, StatusPill } from "../components/ui";
import { Phone, Pin, TradeIcon } from "../components/icons";
import { useLang } from "../lib/i18n";
import { isIOS, prettyPhone, timeOf } from "../lib/format";
import { store } from "../lib/storage";
import { DEMO } from "../lib/router";
import { currentSubscription, inIosApp, nativePushReady, needsHomeScreen, pushSupported, subscribe, unsubscribe, setManifest, watchForNativePushToken } from "../lib/push";

// Amber always means "press this to act"; the label says which step it is.
const NEXT_STYLE = { en_route: "primary", arrived: "primary", done: "primary" };

export default function TechPage({ token, inApp = false, onInactive, onSignOut }) {
  const { lang, setLang, t } = useLang();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const [confirmJob, setConfirmJob] = useState(null);
  const [actionError, setActionError] = useState("");
  const seen = useRef(new Set());
  const [fresh, setFresh] = useState(new Set());
  const [alertsOn, setAlertsOn] = useState(store.get("mr-tech-alerts") === "on");
  const [arrived, setArrived] = useState([]); // new jobs not yet acknowledged
  const audio = useRef(null);
  const [pushKey, setPushKey] = useState(null);
  const [push, setPush] = useState("checking"); // checking | off | on | home | native | native_setup | unsupported
  const [pushMsg, setPushMsg] = useState("");
  const canPush = !!pushKey && pushSupported();
  const [sharing, setSharing] = useState(""); // "" | on | denied | off
  const onTheWay = !!data?.jobs.some((j) => j.status === "en_route");

  // Live location: only while a job is On the way, and only while this page is open.
  // Sends when they've moved ~50 m (at most every 10 s), plus a heartbeat every 30 s.
  useEffect(() => {
    if (!onTheWay || !("geolocation" in navigator)) { setSharing(""); return undefined; }
    let last = null;
    let lastSent = 0;
    const send = (pos) => api.sendTechLocation(token, pos)
      .then(() => setSharing("on"))
      .catch((e) => { if (e.status !== 409) setSharing("off"); });
    const watch = navigator.geolocation.watchPosition((p) => {
      const { latitude: lat, longitude: lon, accuracy } = p.coords;
      const heading = Number.isFinite(p.coords.heading) && p.coords.heading >= 0 ? p.coords.heading : null;
      const moved = last ? Math.hypot((lat - last.lat) * 111, (lon - last.lon) * 100) : Infinity; // km, Florida
      const now = Date.now();
      last = { lat, lon, accuracy: Number.isFinite(accuracy) ? Math.min(accuracy, 100000) : null, heading };
      if (moved < 0.05 && now - lastSent < 30000) return;
      if (now - lastSent < 10000) return;
      lastSent = now;
      send(last);
    }, (err) => setSharing(err.code === 1 ? "denied" : "off"), { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
    const heartbeat = setInterval(() => {
      if (last && Date.now() - lastSent >= 30000) { lastSent = Date.now(); send(last); }
    }, 10000);
    return () => { navigator.geolocation.clearWatch(watch); clearInterval(heartbeat); };
  }, [onTheWay, token]);

  useEffect(() => {
    // The per-technician manifest is for "Add to Home Screen" from the browser. Inside the app
    // the shell already is the installed thing, and its start URL must not become someone's link.
    if (!DEMO && !inApp) setManifest(`/api/tech/${token}/manifest.webmanifest`);
    api.getConfig().then((c) => setPushKey(c.push_key || null)).catch(() => {});
  }, [token]);
  // Inside the iPhone app, job alerts come from Apple rather than from Web Push, because Apple
  // does not deliver Web Push to a web view at all. The shell hands this page the device token
  // and the page registers it, so the technician's own link stays the only credential involved.
  useEffect(() => watchForNativePushToken(token), [token]);
  // The token can arrive minutes later - the moment the technician accepts iOS's prompt - so the
  // page must stop saying alerts are off without needing a reload.
  useEffect(() => {
    if (!inIosApp()) return undefined;
    const onToken = () => setPush("native");
    window.addEventListener("mr-native-push-token", onToken);
    return () => window.removeEventListener("mr-native-push-token", onToken);
  }, []);

  useEffect(() => {
    if (!pushKey) { setPush("unsupported"); return; }
    // Inside the iPhone app the shell handles alerts through Apple, and iOS asks for permission
    // in its own words. Without this the next line would tell a technician to add the page to
    // their Home Screen -- from inside the app they installed to avoid exactly that.
    //
    // "native_setup" is the state before Apple has returned a token: either the technician has
    // not answered the permission prompt yet, or they said no. Saying alerts are on there would
    // be a lie, and it is the state the app starts in every time it is first installed.
    if (inIosApp()) { setPush(nativePushReady() ? "native" : "native_setup"); return; }
    if (needsHomeScreen()) { setPush("home"); return; }
    if (!pushSupported()) { setPush("unsupported"); return; }
    currentSubscription().then(async (sub) => {
      if (sub) {
        await api.techPushSubscribe(token, sub.toJSON()).catch(() => {}); // make sure the server has it
        setPush("on");
      } else setPush("off");
    }).catch(() => setPush("off"));
  }, [pushKey, token]);
  const alertsRef = useRef(alertsOn);
  alertsRef.current = alertsOn;

  // Browsers only allow sound after a tap, so the first tap on the page unlocks it.
  const unlockSound = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!audio.current && Ctx) audio.current = new Ctx();
      audio.current?.resume?.();
    } catch { /* no sound available */ }
  };
  const chime = () => {
    const ctx = audio.current;
    if (!ctx) return;
    [0, 0.25, 0.5].forEach((offset, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = [880, 1175, 1568][i];
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.24);
    });
  };
  const enableAlerts = async () => {
    unlockSound();
    store.set("mr-tech-alerts", "on");
    setAlertsOn(true);
    chime();
    navigator.vibrate?.(200);
    if (!canPush || push === "home") return;
    setPushMsg("");
    try {
      const sub = await subscribe(pushKey);
      await api.techPushSubscribe(token, sub);
      setPush("on");
    } catch (e) {
      setPushMsg(t(e.code === "blocked" ? "push_blocked" : e.code === "dismissed" ? "push_dismissed" : "push_failed"));
    }
  };
  const disablePush = async () => {
    const endpoint = await unsubscribe().catch(() => null);
    if (endpoint) await api.techPushUnsubscribe(token, endpoint).catch(() => {});
    setPush("off");
  };
  const testPush = async () => {
    setPushMsg("");
    await api.techPushTest(token).then(() => setPushMsg(t("push_test_sent"))).catch(() => setPushMsg(t("push_failed")));
  };
  useEffect(() => {
    if (!alertsOn) return undefined;
    const onTap = () => unlockSound();
    window.addEventListener("pointerdown", onTap, { once: true });
    return () => window.removeEventListener("pointerdown", onTap);
  }, [alertsOn]);

  const load = useCallback(() => {
    api.getTechJobs(token)
      .then((d) => {
        const ids = d.jobs.map((j) => j.id);
        if (seen.current.size) {
          const newOnes = d.jobs.filter((j) => !seen.current.has(j.id) && j.status !== "done");
          setFresh(new Set(newOnes.map((j) => j.id)));
          if (newOnes.length) {
            setArrived((prev) => [...prev, ...newOnes.map((j) => j.code)]);
            if (alertsRef.current) chime();
            navigator.vibrate?.([300, 150, 300, 150, 300]);
          }
        }
        ids.forEach((id) => seen.current.add(id));
        if (!seen.current.size) seen.current.add(-1);
        setData(d);
        setError("");
      })
      .catch((e) => {
        // In the phone app a dead token isn't an error page: the shell sends them back to the
        // setup screen, which can actually tell them what to do about it.
        if (e.status === 404 && onInactive) return onInactive();
        setError(e.status === 404 ? "link_inactive" : "err_generic");
      });
  }, [token]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  useEffect(() => {
    document.title = arrived.length ? `(${arrived.length}) ${t("your_jobs")}` : `${t("your_jobs")} | Miami Rescue 24/7`;
  }, [lang, arrived]); // eslint-disable-line

  async function advance(job) {
    setBusy(job.id);
    setActionError("");
    try {
      await api.setTechJobStatus(token, job.id, job.next_status);
      setConfirmJob(null);
      load();
    } catch (e) {
      setActionError(e.message);
      load();
    } finally {
      setBusy(null);
    }
  }

  const ios = isIOS();
  const open = data?.jobs.filter((j) => j.status !== "done") ?? [];
  const closed = data?.jobs.filter((j) => j.status === "done") ?? [];
  const label = (s) => t(`tech_status_${s}`);

  // Inside the iPhone app, alerts are Apple's business: no Web Push buttons, no Home Screen steps.
  const nativeAlerts = push === "native" || push === "native_setup";

  return (
    <div className="min-h-screen pb-10">
      <header className="sticky top-0 z-20 border-b border-line bg-paper/95 backdrop-blur" style={{ top: "env(safe-area-inset-top, 0px)" }}>
        <div className="mx-auto flex max-w-lg items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {data && <Avatar src={data.technician.photo_url} name={data.technician.name} size={40} />}
            <div className="min-w-0">
              <p className="truncate text-lg font-bold leading-tight">{data?.technician.name ?? "Miami Rescue 24/7"}</p>
              <p className="text-sm text-muted">{t("your_jobs")}</p>
            </div>
          </div>
          <LangToggle lang={lang} setLang={setLang} />
        </div>
      </header>

      <main className="mx-auto max-w-lg space-y-4 px-4 pt-4">
        {!data && !error && <div className="py-16 text-center text-muted"><Spinner /></div>}
        {error && (
          <div className="rounded-xl border border-line bg-surface p-5">
            <p className="text-lg">{t(error)}</p>
            {error !== "link_inactive" && <Button className="mt-4" variant="outline" onClick={load}>{t("retry")}</Button>}
          </div>
        )}
        {!!arrived.length && (
          <div role="alert" className="flex items-center gap-3 rounded-xl bg-flare px-4 py-3 text-white">
            <p className="flex-1 text-lg font-bold">
              {arrived.length === 1 ? t("new_job", { code: arrived[0] }) : t("new_jobs", { n: arrived.length })}
            </p>
            <button onClick={() => setArrived([])} className="h-11 rounded-lg bg-white/20 px-4 font-semibold">{t("got_it")}</button>
          </div>
        )}
        {data && push === "home" && (
          <div className="rounded-xl border border-line bg-surface p-4">
            <p className="text-lg font-bold">{t("push_home_title")}</p>
            <ol className="mt-3 space-y-1.5 text-[15px]">
              {["push_home_1", "push_home_2", "push_home_3"].map((k, i) => (
                <li key={k} className="flex gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-sm font-bold text-paper">{i + 1}</span>
                  <span>{t(k)}</span>
                </li>
              ))}
            </ol>
            {!alertsOn && <Button size="md" variant="outline" className="mt-4 w-full" onClick={enableAlerts}>{t("alerts_off")}</Button>}
          </div>
        )}
        {data && nativeAlerts && (
          <p className="text-center text-sm text-muted">{t(push === "native" ? "push_native" : "push_native_setup")}</p>
        )}
        {data && !nativeAlerts && push !== "home" && push !== "checking" && (push === "on" ? (
          <div className="rounded-xl border border-line bg-surface p-4">
            <p className="text-[15px] font-semibold">{t("push_on")}</p>
            <div className="mt-3 flex gap-2">
              <Button size="sm" variant="outline" onClick={testPush}>{t("push_test")}</Button>
              <Button size="sm" variant="ghost" onClick={disablePush}>{t("push_stop")}</Button>
            </div>
          </div>
        ) : !alertsOn || (canPush && push === "off") ? (
          <div className="rounded-xl border border-line bg-surface p-4">
            <Button size="lg" variant="dark" className="w-full" onClick={enableAlerts}>{canPush ? t("push_off_btn") : t("alerts_off")}</Button>
            <p className="mt-2 text-sm text-muted">{canPush ? t("push_hint") : t("alerts_hint")}</p>
          </div>
        ) : (
          <p className="text-center text-sm text-muted">{t("alerts_on")}</p>
        ))}
        {pushMsg && <p className="text-center text-sm font-semibold text-muted" role="status">{pushMsg}</p>}
        <ErrorNote>{actionError}</ErrorNote>

        {data && (
          <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-surface px-4 py-3">
            <div className="min-w-0">
              <p className="text-[15px] font-semibold">{t("avail_label")}</p>
              <p className="text-sm text-muted">{t(data.technician.available ? "avail_on" : "avail_off")}</p>
            </div>
            <button type="button" role="switch" aria-checked={!!data.technician.available} aria-label={t("avail_label")}
              disabled={busy === "avail"}
              onClick={async () => {
                setBusy("avail");
                try {
                  const r = await api.setTechAvailability(token, !data.technician.available);
                  setData((d) => ({ ...d, technician: { ...d.technician, available: r.available } }));
                } catch (e) { setActionError(e.message); } finally { setBusy(null); }
              }}
              className={`relative inline-flex h-8 w-14 shrink-0 rounded-full transition-colors duration-200 ${data.technician.available ? "bg-tide" : "bg-ink/20"}`}>
              <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-transform duration-200 ${data.technician.available ? "translate-x-7" : "translate-x-1"}`} />
            </button>
          </div>
        )}
        {data?.tips && (
          <section className="rounded-xl border border-line bg-surface p-4" aria-label={t("tips_title")}>
            <p className="text-sm font-semibold text-muted">{t("tips_title")}</p>
            {data.tips.earned_cents ? (
              <>
                <p className="mt-1 text-2xl font-bold tabular-nums">{usd(data.tips.earned_cents)}</p>
                <p className="text-sm text-muted">{t("tips_summary", { earned: usd(data.tips.earned_cents), paid: usd(data.tips.paid_out_cents), owed: usd(data.tips.owed_cents) })}</p>
                <ul className="mt-2 space-y-1 text-[15px]">
                  {data.tips.jobs.slice(0, 10).map((j) => (
                    <li key={j.code} className="flex justify-between"><span className="text-muted">{j.code}</span><span className="font-semibold tabular-nums">{usd(j.tip_cents)}</span></li>
                  ))}
                </ul>
              </>
            ) : <p className="mt-1 text-[15px] text-muted">{t("tips_none")}</p>}
          </section>
        )}
        {data?.reputation && (
          <section className="rounded-xl border border-line bg-surface p-4" aria-label={t("rep_title")}>
            <p className="text-sm font-semibold text-muted">{t("rep_title")}</p>
            {data.reputation.rating ? (
              <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-[15px]">
                <span className="text-2xl font-bold tabular-nums">{data.reputation.rating.average.toFixed(1)}</span>
                <span className="text-[#F5A623]" aria-hidden="true">★</span>
                <span className="text-muted">{data.reputation.rating.count === 1 ? t("reviews_one") : t("reviews_count", { n: data.reputation.rating.count })}</span>
                <span className="text-muted">{data.reputation.jobs_completed === 1 ? t("jobs_done_one") : t("jobs_done", { n: data.reputation.jobs_completed })}</span>
              </p>
            ) : <p className="mt-1 text-[15px] text-muted">{t("rep_later", { n: data.reputation.min_reviews })}</p>}
            {!!Object.keys(data.reputation.tag_counts || {}).length && (
              <ul className="mt-3 flex flex-wrap gap-2 text-sm">
                {Object.entries(data.reputation.tag_counts).sort((a, b) => b[1] - a[1]).map(([tag, n]) => (
                  <li key={tag} className={`rounded-full px-2.5 py-1 font-medium ${["late", "unprofessional", "poor_quality", "messy", "unclear"].includes(tag) ? "bg-st-arrived/10 text-st-arrived" : "bg-ink/[0.05]"}`}>
                    {t(`tag_${tag}`)} ×{n}
                  </li>
                ))}
              </ul>
            )}
            {!!data.reputation.comments.length && (
              <div className="mt-3">
                <p className="text-sm font-semibold text-muted">{t("rep_comments")}</p>
                <ul className="mt-1 space-y-1.5 text-[15px]">
                  {data.reputation.comments.map((c, i) => <li key={i}><span className="text-[#F5A623]">{"★".repeat(c.stars)}</span> “{c.comment}”</li>)}
                </ul>
              </div>
            )}
            <p className="mt-2 text-xs text-muted">{t("jobs_done", { n: data.reputation.jobs_completed })}</p>
            {data.favorites > 0 && <p className="mt-2 text-[15px] font-medium"><span className="text-flare">♥</span> {data.favorites === 1 ? t("favs_one") : t("favs_n", { n: data.favorites })}</p>}
            <p className="mt-2 text-xs text-muted">{t("rep_private")}</p>
          </section>
        )}
        {onTheWay && sharing && (
          <p role="status" className={`rounded-xl px-4 py-3 text-[15px] ${sharing === "on" ? "bg-tide/10 text-ink" : "bg-st-arrived/10 font-medium text-ink"}`}>
            {t(sharing === "on" ? "share_on" : sharing === "denied" ? "share_denied" : "share_off")}
          </p>
        )}
        {data && !open.length && (
          <div className="rounded-xl border border-dashed border-line px-5 py-10 text-center text-lg text-muted">{t("no_jobs")}</div>
        )}

        {open.map((job) => (
          <article key={job.id} className={`overflow-hidden rounded-xl border border-line bg-surface ${fresh.has(job.id) ? "animate-arrive motion-reduce:animate-none" : ""}`}>
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
              <span translate="no" className="notranslate text-lg font-bold tabular-nums">{job.code}</span>
              <StatusPill status={job.status} label={label(job.status)} />
            </div>
            <div className="space-y-4 p-4">
              <div>
                <p className="flex items-center gap-2 text-[15px] font-semibold text-tide">
                  <TradeIcon trade={job.trade} size={18} /> {lang === "es" ? job.service.name_es : job.service.name_en}
                </p>
                {/* Never translated. A street name run through Chrome's auto-translate is a
                    technician sent to the wrong place, and a person's name is not a phrase. */}
                <p translate="no" className="notranslate mt-2 text-xl font-semibold leading-snug">{job.address}</p>
                <p translate="no" className="notranslate mt-1 text-[17px] text-muted">{job.customer_name}</p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <LinkButton href={`tel:${job.customer_phone}`} size="lg" className="!px-2">
                  <Phone size={20} /> {t("call_customer")}
                </LinkButton>
                <LinkButton href={ios ? job.apple_maps_url : job.google_maps_url} target="_blank" rel="noopener" size="lg" className="!px-2">
                  <Pin size={20} /> {t("open_maps")}
                </LinkButton>
              </div>
              {ios && (
                <a href={job.google_maps_url} target="_blank" rel="noopener" className="-mt-1 block text-center text-sm text-muted underline">{t("google_maps")}</a>
              )}

              {job.dispatcher_notes && (
                <div className="rounded-lg bg-ink/[0.05] px-4 py-3">
                  <p className="text-sm font-semibold text-muted">{t("dispatch_notes")}</p>
                  <p className="mt-0.5 whitespace-pre-line text-[17px]">{job.dispatcher_notes}</p>
                </div>
              )}
              {job.description && (
                <div>
                  <p className="text-sm font-semibold text-muted">{t("customer_says")}</p>
                  <p className="mt-0.5 whitespace-pre-line text-[17px]">{job.description}</p>
                </div>
              )}

              {job.next_status && (
                <Button size="xl" variant={NEXT_STYLE[job.next_status]} className="w-full" disabled={busy === job.id}
                  onClick={() => (job.next_status === "done" ? setConfirmJob(job) : advance(job))}>
                  {busy === job.id ? <Spinner /> : t(`btn_${job.next_status}`)}
                </Button>
              )}
            </div>
          </article>
        ))}

        {!!closed.length && (
          <section>
            <h2 className="mb-2 mt-6 text-sm font-semibold text-muted">{t("completed_today")}</h2>
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
              {closed.map((j) => (
                <li key={j.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <span translate="no" className="notranslate min-w-0"><span className="font-semibold">{j.code}</span> <span className="text-muted">{j.address}</span></span>
                  <span className="shrink-0 text-sm text-muted">{timeOf(j.done_at, lang)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {data?.company_phone && (
          <LinkButton href={`tel:${data.company_phone}`} variant="ghost" className="mt-4 w-full">
            <Phone size={18} /> {t("call_dispatch")} {prettyPhone(data.company_phone)}
          </LinkButton>
        )}

        {inApp && onSignOut && (
          <div className="mt-8 border-t border-line pt-4">
            <button className="text-sm text-muted underline hover:text-ink"
              onClick={() => { if (window.confirm(t("pair_sign_out_sure"))) onSignOut(); }}>
              {t("pair_sign_out")}
            </button>
          </div>
        )}
      </main>

      <Modal open={!!confirmJob} onClose={() => setConfirmJob(null)} title={confirmJob ? t("confirm_done", { code: confirmJob.code }) : ""}>
        <div className="space-y-3 p-5">
          <p className="text-lg text-muted">{t("confirm_done_body")}</p>
          <Button size="xl" className="w-full" disabled={busy === confirmJob?.id} onClick={() => advance(confirmJob)}>
            {busy === confirmJob?.id ? <Spinner /> : t("yes_done")}
          </Button>
          <Button size="lg" variant="outline" className="w-full" onClick={() => setConfirmJob(null)}>{t("cancel")}</Button>
        </div>
      </Modal>
    </div>
  );
}
