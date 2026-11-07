import { useEffect, useState } from "react";
import { api } from "../../api";
import { Button, ErrorNote, Field, Input, Spinner, Wordmark } from "../../components/ui";
import { DEMO } from "../../lib/router";
import Board from "./Board";
import LiveMapPage from "./LiveMapPage";
import ReviewsPage from "./ReviewsPage";
import SignalsPage from "./SignalsPage";
import Technicians from "./Technicians";

function Login({ onDone }) {
  const [email, setEmail] = useState(DEMO ? "ernesto@miamirescue247.com" : "");
  const [password, setPassword] = useState(DEMO ? "pilot2026" : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      onDone(await api.login(email, password));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-5 py-12">
      <Wordmark />
      <form onSubmit={submit} className="mt-8 w-full max-w-sm rounded-2xl border border-line bg-surface p-6 sm:p-8">
        <h1 className="text-xl font-bold">Sign in to dispatch</h1>
        <p className="mt-1 text-sm text-muted">Use your company email and password.</p>
        <div className="mt-6 space-y-4">
          <Field label="Email">{(p) => <Input {...p} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
          <Field label="Password">{(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? <Spinner /> : "Sign in"}</Button>
          {DEMO && <p className="text-center text-sm text-muted">Demo sign-in is filled in for you.</p>}
        </div>
      </form>
    </div>
  );
}

export default function Dispatch() {
  const [user, setUser] = useState(undefined);
  const [tab, setTab] = useState("jobs");
  const [needsCall, setNeedsCall] = useState(0);
  const [signals, setSignals] = useState(0);
  useEffect(() => {
    if (!user) return undefined;
    const check = () => {
      api.reviewsAttention().then((d) => setNeedsCall(d.needs_call)).catch(() => {});
      if (user.role === "owner") api.signalCount().then((d) => setSignals(d.open)).catch(() => {});
    };
    check();
    const timer = setInterval(check, 20000);
    return () => clearInterval(timer);
  }, [user]);

  useEffect(() => {
    document.title = "Dispatch | Miami Rescue 24/7";
    api.me().then(setUser).catch(() => setUser(null));
  }, []);

  if (user === undefined) return <div className="flex min-h-screen items-center justify-center text-muted"><Spinner /></div>;
  if (!user) return <Login onDone={setUser} />;

  const logout = async () => {
    await api.logout().catch(() => {});
    setUser(null);
  };
  const onAuthError = (e) => { if (e?.status === 401) setUser(null); };

  const navItem = (id, label, count = 0, countLabel = "") => (
    <button onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined}
      className={`-mb-px flex h-16 items-center border-b-2 px-1 text-[15px] font-semibold transition-colors duration-150 ${
        tab === id ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink"}`}>
      {label}
      {count > 0 && <span className="ml-1.5 min-w-[1.25rem] rounded-full bg-flare px-1.5 text-center text-xs font-bold leading-5 text-white" aria-label={`${count} ${countLabel}`}>{count}</span>}
    </button>
  );

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur" style={{ top: "env(safe-area-inset-top, 0px)" }}>
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:gap-10 sm:px-6">
          <Wordmark className="hidden sm:inline-flex" />
          <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true" className="sm:hidden">
            <rect width="32" height="32" rx="7" fill="#D92D20" />
            <path d="M7 17h4.5l2.2-6.5 3.3 12 2.2-5.5H25" stroke="white" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <nav className="flex gap-6" aria-label="Sections">
            {navItem("jobs", "Jobs")}
            {navItem("map", "Map")}
            {navItem("techs", "Technicians")}
            {navItem("reviews", "Reviews", needsCall, "need a call")}
            {user.role === "owner" && navItem("signals", "Signals", signals, "to review")}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden text-right leading-tight md:block">
              <p className="text-sm font-semibold">{user.name}</p>
              <p className="text-xs text-muted">{user.role === "owner" ? "Owner" : "Coordinator"}</p>
            </div>
            <Button variant="secondary" size="sm" onClick={logout}>Sign out</Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
        {tab === "jobs" ? <Board onAuthError={onAuthError} user={user} needsCall={needsCall} onOpenReviews={() => setTab("reviews")} />
          : tab === "map" ? <LiveMapPage onAuthError={onAuthError} />
          : tab === "reviews" ? <ReviewsPage onAuthError={onAuthError} user={user} onCountChange={setNeedsCall} />
          : tab === "signals" ? <SignalsPage onAuthError={onAuthError} onCountChange={setSignals} />
          : <Technicians onAuthError={onAuthError} user={user} />}
      </main>
    </div>
  );
}
