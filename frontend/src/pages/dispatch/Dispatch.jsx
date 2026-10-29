import { useEffect, useState } from "react";
import { api } from "../../api";
import { Button, ErrorNote, Field, Spinner, Wordmark, Input } from "../../components/ui";
import { DEMO } from "../../lib/router";
import Board from "./Board";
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
    <div className="relative flex min-h-screen items-center justify-center bg-night px-5 py-12">
      <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1.5 bg-livery" />
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl bg-surface p-6 sm:p-8">
        <Wordmark />
        <h1 className="mt-6 font-cond text-[44px] font-extrabold leading-none">Dispatch board</h1>
        <p className="mt-1 text-muted">Log in with your company email.</p>
        <div className="mt-6 space-y-4">
          <Field label="Email">{(p) => <Input {...p} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
          <Field label="Password">{(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" size="lg" variant="primary" className="w-full" disabled={busy}>{busy ? <Spinner /> : "Log in"}</Button>
          {DEMO && <p className="text-sm text-muted">Demo login is filled in for you.</p>}
        </div>
      </form>
    </div>
  );
}

export default function Dispatch() {
  const [user, setUser] = useState(undefined);
  const [tab, setTab] = useState("board");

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

  const tabBtn = (id, label) => (
    <button onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined}
      className={`h-12 px-2 text-[15px] font-bold transition-[box-shadow,color] duration-200 sm:px-3 ${tab === id ? "text-white shadow-[inset_0_-4px_0_rgb(var(--signal))]" : "text-white/70 hover:text-white"}`}>
      {label}
    </button>
  );

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 bg-night text-white" style={{ top: "env(safe-area-inset-top, 0px)" }}>
        <div className="flex flex-wrap items-center gap-x-6 px-4 sm:px-6">
          <div className="py-2.5">
          <Wordmark light />
          </div>
          <nav className="flex gap-2 self-stretch" aria-label="Sections">
            {tabBtn("board", "Board")}
            {tabBtn("techs", "Technicians")}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-[15px]">
            <span className="hidden text-white/75 sm:inline">{user.name}</span>
            <button onClick={logout} className="h-10 rounded-lg px-3 font-bold text-white/85 hover:bg-white/10 hover:text-white">Log out</button>
          </div>
        </div>
        <div aria-hidden="true" className="h-1.5 bg-livery" />
      </header>
      {tab === "board" ? <Board onAuthError={onAuthError} /> : <Technicians onAuthError={onAuthError} user={user} />}
    </div>
  );
}
