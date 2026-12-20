// Shared building blocks. Tailwind classes only; the theme lives in tailwind.config.js.
// Build new screens from these so spacing, type and color stay consistent everywhere.
import { useEffect, useId, useRef, useState } from "react";
import { STATUS } from "../lib/format";
import { X } from "./icons";

const PRESS =
  "transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-snap " +
  "active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0";

const BUTTON_SIZES = { sm: "h-9 px-3 text-sm", md: "h-11 px-4 text-[15px]", lg: "h-12 px-5 text-base", xl: "h-14 px-6 text-lg" };
const BUTTON_VARIANTS = {
  primary: "bg-ink text-paper hover:bg-ink/85",
  secondary: "border border-line bg-surface text-ink hover:border-ink/35 hover:bg-ink/[0.03]",
  ghost: "text-ink hover:bg-ink/[0.06]",
  tide: "bg-tide text-white hover:bg-tide/90",
  danger: "border border-danger/40 bg-surface text-danger hover:border-danger hover:bg-danger/[0.06]",
  "danger-solid": "bg-danger text-white hover:bg-danger/90",
};
// Older names kept so every screen keeps working.
BUTTON_VARIANTS.outline = BUTTON_VARIANTS.secondary;
BUTTON_VARIANTS.dark = BUTTON_VARIANTS.primary;

const buttonClass = (variant, size, className) =>
  `inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-semibold ${PRESS} ` +
  `disabled:cursor-not-allowed disabled:opacity-50 disabled:active:translate-y-0 ` +
  `${BUTTON_SIZES[size] ?? BUTTON_SIZES.md} ${BUTTON_VARIANTS[variant] ?? BUTTON_VARIANTS.primary} ${className}`;

export function Button({ variant = "primary", size = "md", className = "", children, ...props }) {
  return <button className={buttonClass(variant, size, className)} {...props}>{children}</button>;
}

export function LinkButton({ variant = "secondary", size = "md", className = "", children, ...props }) {
  return <a className={buttonClass(variant, size, className)} {...props}>{children}</a>;
}

// ---------- Form fields ----------
const FIELD =
  "w-full rounded-lg border border-line bg-surface px-3.5 text-ink placeholder:text-muted/70 " +
  "transition-[border-color,box-shadow] duration-150 ease-snap focus:border-tide focus:outline-none " +
  "focus:ring-[3px] focus:ring-tide/20 aria-[invalid=true]:border-danger aria-[invalid=true]:ring-danger/15";
// 16px text keeps iPhones from zooming in when a field is tapped.
const FIELD_SIZE = { md: "h-11 text-base", sm: "h-10 text-[15px]" };

export function Input({ size = "md", className = "", ...props }) {
  return <input className={`${FIELD} ${FIELD_SIZE[size]} ${className}`} {...props} />;
}
export function Textarea({ className = "", ...props }) {
  return <textarea className={`${FIELD} min-h-[96px] py-2.5 text-base leading-relaxed ${className}`} {...props} />;
}
export function Select({ className = "", children, ...props }) {
  return <select className={`${FIELD} ${FIELD_SIZE.md} pr-8 ${className}`} {...props}>{children}</select>;
}

export function Field({ label, hint, error, children, className = "" }) {
  const id = useId();
  const child = typeof children === "function"
    ? children({ id, "aria-invalid": error ? "true" : undefined, "aria-describedby": `${id}-d` })
    : children;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">{label}</label>
      {child}
      <div id={`${id}-d`}>
        {error ? <p className="mt-1.5 text-sm font-medium text-danger">{error}</p>
          : hint ? <p className="mt-1.5 text-sm text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

// ---------- Status ----------
// Literal class names so Tailwind can see them at build time.
export const STATUS_CLASSES = {
  new: { text: "text-st-new", bg: "bg-st-new", soft: "bg-st-new/10", border: "border-st-new" },
  assigned: { text: "text-st-assigned", bg: "bg-st-assigned", soft: "bg-st-assigned/10", border: "border-st-assigned" },
  en_route: { text: "text-st-en_route", bg: "bg-st-en_route", soft: "bg-st-en_route/10", border: "border-st-en_route" },
  arrived: { text: "text-st-arrived", bg: "bg-st-arrived", soft: "bg-st-arrived/10", border: "border-st-arrived" },
  done: { text: "text-st-done", bg: "bg-st-done", soft: "bg-st-done/10", border: "border-st-done" },
  cancelled: { text: "text-st-cancelled", bg: "bg-st-cancelled", soft: "bg-st-cancelled/10", border: "border-st-cancelled" },
};

export function StatusPill({ status, label, className = "" }) {
  const c = STATUS_CLASSES[status] ?? STATUS_CLASSES.new;
  return (
    <span className={`inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold ${c.text} ${c.soft} ${className}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${c.bg}`} aria-hidden="true" />
      {label ?? STATUS[status]?.label ?? status}
    </span>
  );
}

export function Avatar({ src, name = "", size = 40, className = "" }) {
  const initials = name.split(" ").map((p) => p[0]).slice(0, 2).join("");
  return src ? (
    <img src={src} alt="" width={size} height={size} className={`shrink-0 rounded-full object-cover ${className}`} style={{ width: size, height: size }} />
  ) : (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-ink/[0.08] font-semibold text-ink/70 ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.36 }} aria-hidden="true">{initials}</span>
  );
}

export function Spinner({ className = "" }) {
  return <span className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`} role="status" aria-label="Loading" />;
}

// ---------- Dialogs ----------
// Open dialogs, newest last: Escape closes only the one on top.
const dialogStack = [];
// Centered dialog (bottom sheet on phones), or a side sheet for detail views.
export function Modal({ open, onClose, title, subtitle, wide = false, side = false, footer, children }) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const me = {};
    dialogStack.push(me);
    const onKey = (e) => {
      if (e.key === "Escape" && dialogStack[dialogStack.length - 1] === me) {
        e.stopPropagation();
        closeRef.current?.();
      }
    };
    document.addEventListener("keydown", onKey);
    const prev = document.activeElement;
    ref.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      dialogStack.splice(dialogStack.indexOf(me), 1);
      if (!dialogStack.length) document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  const panel = side
    ? "ml-auto flex h-full w-full max-w-xl flex-col bg-surface sm:border-l sm:border-line animate-side-in"
    : `mt-auto flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-surface sm:m-auto sm:rounded-2xl ${wide ? "sm:max-w-2xl" : "sm:max-w-md"} animate-sheet-in`;
  return (
    <div className={`fixed inset-0 z-40 flex animate-fade-in bg-night/50 motion-reduce:animate-none ${side ? "" : "sm:p-6"}`}
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className={`${panel} outline-none motion-reduce:animate-none`} style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
        {title && (
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-5 py-4 sm:px-6"
            style={side ? { paddingTop: "max(1rem, env(safe-area-inset-top, 0px))" } : undefined}>
            <div className="min-w-0">
              <h2 className="text-lg font-bold leading-snug">{title}</h2>
              {subtitle && <div className="mt-0.5 text-sm text-muted">{subtitle}</div>}
            </div>
            <button onClick={onClose} className="-mr-2 rounded-lg p-2 text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink" aria-label="Close"><X size={20} /></button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-5 py-4 sm:px-6">{footer}</div>}
      </div>
    </div>
  );
}

// Asks for the person's own login password before something permanent (deleting).
export function ConfirmWithPassword({ open, title, message, confirmLabel = "Delete", onCancel, onConfirm }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setPassword(""); setError(""); setBusy(false); } }, [open]);
  async function submit(e) {
    e.preventDefault();
    if (!password) { setError("Enter your password."); return; }
    setBusy(true);
    setError("");
    try {
      await onConfirm(password);
    } catch (err) {
      setError(err.message || "That didn't work. Try again.");
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onCancel} title={title}>
      <form onSubmit={submit} className="space-y-4 px-5 py-5 sm:px-6">
        <p className="text-[15px] leading-relaxed text-muted">{message}</p>
        <Field label="Your password" error={error}>
          {(p) => <Input {...p} type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onCancel}>Keep it</Button>
          <Button type="submit" variant="danger-solid" disabled={busy}>{busy ? <Spinner /> : confirmLabel}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- Navigation ----------
export function Tabs({ tabs, value, onChange, label }) {
  return (
    <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label={label}>
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button key={t.id} role="tab" aria-selected={active} onClick={() => onChange(t.id)}
            className={`-mb-px flex h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-[15px] font-semibold transition-colors duration-150 ${
              active ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink"}`}>
            {t.label}
            {t.count != null && (
              <span className={`min-w-[1.5rem] rounded-full px-1.5 text-center text-xs font-bold leading-5 ${
                t.tone === "alert" && t.count ? "bg-flare text-white" : "bg-ink/[0.07] text-muted"}`}>{t.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function LangToggle({ lang, setLang, dark = false }) {
  const opt = (code, label) => (
    // translate="no" matters more here than anywhere else on the page. "ES" and "EN" are real
    // Spanish words -- es = "is", en = "in" -- so Chrome's auto-translate rewrites the language
    // switcher into "IS / IN", and the one control a reader uses to escape the wrong language is
    // the one it mangles. The lang attribute stays for screen-reader pronunciation; translate="no"
    // overrides translation without taking that away.
    <button type="button" onClick={() => setLang(code)} aria-pressed={lang === code} aria-label={code === "en" ? "English" : "Español"} lang={code}
      translate="no"
      className={`notranslate h-8 min-w-[2.5rem] rounded-md px-2 text-sm font-semibold transition-colors ${
        lang === code ? (dark ? "bg-white text-night" : "bg-ink text-paper") : dark ? "text-white/75 hover:text-white" : "text-muted hover:text-ink"}`}>
      {label}
    </button>
  );
  return (
    <div className={`inline-flex rounded-lg p-0.5 ${dark ? "bg-white/10" : "bg-ink/[0.05]"}`} role="group" aria-label="Language / Idioma">
      {opt("en", "EN")}
      {opt("es", "ES")}
    </div>
  );
}

export function Wordmark({ className = "", light = false }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill="#D92D20" />
        <path d="M7 17h4.5l2.2-6.5 3.3 12 2.2-5.5H25" stroke="white" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className={`whitespace-nowrap text-[17px] font-bold tracking-tight ${light ? "text-white" : "text-ink"}`}>Miami Rescue 24/7</span>
    </span>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return <div role="alert" className="rounded-lg border border-danger/30 bg-danger/[0.06] px-4 py-3 text-sm font-medium text-danger">{children}</div>;
}

export function Empty({ title, children }) {
  return (
    <div className="rounded-xl border border-dashed border-line px-6 py-12 text-center">
      <p className="font-semibold">{title}</p>
      {children && <p className="mt-1 text-sm text-muted">{children}</p>}
    </div>
  );
}
