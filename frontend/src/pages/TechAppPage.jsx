import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Button, ErrorNote, Field, Input, LangToggle, Wordmark } from "../components/ui";
import { useLang } from "../lib/i18n";
import { store } from "../lib/storage";
import { setManifest } from "../lib/push";
import { DEMO } from "../lib/router";
import TechPage from "./TechPage";

// Where the phone app keeps the token it was given. The same token the private link carries, so
// dispatch replacing the link cuts this phone off exactly as it cuts off the browser.
const KEY = "mr-tech-token";

/** The phone app's own screen: either the jobs page, or a prompt to set the phone up. */
export default function TechAppPage() {
  const [token, setToken] = useState(() => store.get(KEY));
  const [revoked, setRevoked] = useState(false);

  // The app's own identity, so adding it to a home screen starts here and not on someone's
  // private link. iPhones need it on the Home Screen before they'll deliver job alerts at all.
  useEffect(() => { if (!DEMO) setManifest("/manifest-app.webmanifest"); }, []);

  const forget = useCallback((wasRevoked) => {
    store.remove(KEY);
    setRevoked(Boolean(wasRevoked));
    setToken(null);
  }, []);

  const keep = (fresh) => {
    store.set(KEY, fresh);
    setRevoked(false);
    setToken(fresh);
  };

  // Dispatch pressed "Replace the link" while the app was open. Send them back to the setup
  // screen with an explanation, rather than leaving a dead page they have to work out.
  const onInactive = useCallback(() => forget(true), [forget]);

  if (token) return <TechPage key={token} token={token} inApp onInactive={onInactive} onSignOut={() => forget(false)} />;
  return <PairScreen onPaired={keep} revoked={revoked} />;
}

function PairScreen({ onPaired, revoked }) {
  const { lang, setLang, t } = useLang();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { document.title = `Miami Rescue 24/7 | ${t("pair_title")}`; }, [lang]); // eslint-disable-line

  async function submit(e) {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError("");
    try {
      onPaired((await api.pairTech(code)).token);
    } catch {
      // Every failure reads the same, because the server tells them apart to nobody.
      setError(t("pair_bad_code"));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col px-5 py-8">
      <div className="mb-8 flex items-center justify-between gap-4">
        <Wordmark />
        <LangToggle lang={lang} setLang={setLang} />
      </div>
      <h1 className="text-2xl font-bold">{t("pair_title")}</h1>
      {revoked && <div className="mt-4"><ErrorNote>{t("pair_revoked")}</ErrorNote></div>}
      <p className="mt-2 text-[15px] text-muted">{t("pair_intro")}</p>
      <form onSubmit={submit} className="mt-6">
        <Field label={t("pair_label")} error={error}>
          <Input
            value={code}
            onChange={(e) => { setCode(e.target.value); if (error) setError(""); }}
            // Dispatch reads it out, so a keyboard of letters and digits, no autocorrect, and
            // nothing that would quietly change what they typed.
            autoFocus
            autoCapitalize="characters"
            autoComplete="one-time-code"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            maxLength={20}
            placeholder="ABCD-EFGH"
            aria-invalid={Boolean(error)}
            className="text-center font-mono text-xl tracking-[0.2em]"
          />
        </Field>
        <Button type="submit" className="mt-5 w-full" disabled={busy || !code.trim()}>
          {busy ? t("pair_working") : t("pair_button")}
        </Button>
      </form>
    </div>
  );
}
