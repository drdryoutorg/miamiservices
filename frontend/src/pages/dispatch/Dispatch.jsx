import { useEffect, useState } from "react";
import { api } from "../../api";
import { Button, ErrorNote, Field, Spinner, Wordmark } from "../../components/ui";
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
    <div className="flex min-h-screen items-center justify-center bg-night px-5">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-surface p-6 sm:p-8">
        <Wordmark />
        <h1 className="mt-6 font-cond text-3xl font-bold">Dispatch board</h1>
        <p className="mt-1 text-muted">Log in with your company email.</p>
        <div className="mt-6 space-y-4">
          <Field label="Email">{(p) => <input {...p} className="field" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
          <Field label="Password">{(p) => <input {...p} className="field" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" size="lg" variant="dark" className="w-full" disabled={busy}>{busy ? <Spinner /> : "Log in"}</Button>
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
      className={`h-10 rounded-lg px-3 text-[15px] font-semibold ${tab === id ? "bg-white text-night" : "text-white/80 hover:text-white"}`}>
      {label}
    </button>
  );

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 bg-night text-white" style={{ top: "env(safe-area-inset-top, 0px)" }}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 sm:px-6">
          <Wordmark light />
          <nav className="flex gap-1" aria-label="Sections">
            {tabBtn("board", "Board")}
            {tabBtn("techs", "Technicians")}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-[15px]">
            <span className="hidden text-white/75 sm:inline">{user.name}</span>
            <button onClick={logout} className="h-10 rounded-lg px-3 font-semibold text-white/85 hover:bg-white/10 hover:text-white">Log out</button>
          </div>
        </div>
      </header>
      {tab === "board" ? <Board onAuthError={onAuthError} /> : <Technicians onAuthError={onAuthError} user={user} />}
    </div>
  );
}
