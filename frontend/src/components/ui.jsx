import { useEffect, useId, useRef } from "react";
import { STATUS } from "../lib/format";
import { X } from "./icons";

export function Button({ variant = "primary", size = "md", className = "", children, ...props }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-lg font-bold transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-[cubic-bezier(.2,.8,.2,1)] active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:translate-y-0";
  const sizes = { sm: "h-9 px-3 text-sm", md: "h-11 px-4 text-[15px]", lg: "h-14 px-6 text-lg", xl: "h-16 px-6 text-xl" };
  const variants = {
    // Hi-vis amber with asphalt text: the one color that means "press this to act".
    // A raised bottom edge, like a physical switch; it presses flat when clicked.
    primary: "bg-signal text-[#171B21] shadow-[inset_0_-3px_0_rgb(0_0_0/0.18)] hover:bg-[#F2A900] active:shadow-[inset_0_-1px_0_rgb(0_0_0/0.18)]",
    dark: "bg-ink text-paper shadow-[inset_0_-3px_0_rgb(0_0_0/0.35)] hover:bg-ink/85 active:shadow-none",
    tide: "bg-tide text-white shadow-[inset_0_-3px_0_rgb(0_0_0/0.2)] hover:bg-tide/90 active:shadow-none",
    outline: "border-[1.5px] border-line bg-surface text-ink hover:border-ink hover:bg-ink/[0.03]",
    ghost: "text-ink hover:bg-ink/[0.07]",
    danger: "border-[1.5px] border-danger/40 bg-surface text-danger hover:border-danger hover:bg-danger/[0.06]",
  };
  return (
    <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props}>
      {children}
    </button>
  );
}

export function LinkButton({ variant = "outline", size = "md", className = "", children, ...props }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-lg font-bold transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-[cubic-bezier(.2,.8,.2,1)] active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0";
  const sizes = { sm: "h-9 px-3 text-sm", md: "h-11 px-4 text-[15px]", lg: "h-14 px-6 text-lg" };
  const variants = {
    primary: "bg-signal text-[#171B21] shadow-[inset_0_-3px_0_rgb(0_0_0/0.18)] hover:bg-[#F2A900] active:shadow-[inset_0_-1px_0_rgb(0_0_0/0.18)]",
    tide: "bg-tide text-white shadow-[inset_0_-3px_0_rgb(0_0_0/0.2)] hover:bg-tide/90 active:shadow-none",
    outline: "border-[1.5px] border-line bg-surface text-ink hover:border-ink hover:bg-ink/[0.03]",
    ghost: "text-ink hover:bg-ink/[0.07]",
  };
  return <a className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props}>{children}</a>;
}

// Form fields: one definition, Tailwind classes only. Text size and height come from `size`.
const FIELD = "w-full rounded-lg border-[1.5px] border-line bg-surface px-4 text-ink placeholder:text-muted/70 " +
  "transition-[border-color,box-shadow] duration-150 ease-snap focus:border-ink focus:outline-none focus:ring-[3px] focus:ring-signal/55 " +
  "aria-[invalid=true]:border-danger";
const FIELD_SIZE = { md: "min-h-[3.25rem] text-[17px]", sm: "min-h-[2.75rem] text-[15px]" }; // 17px: no iOS zoom on focus

export function Input({ size = "md", className = "", ...props }) {
  return <input className={`${FIELD} ${FIELD_SIZE[size]} ${className}`} {...props} />;
}
export function Textarea({ className = "", ...props }) {
  return <textarea className={`${FIELD} py-3 text-[17px] ${className}`} {...props} />;
}
export function Select({ className = "", children, ...props }) {
  return <select className={`${FIELD} ${FIELD_SIZE.md} ${className}`} {...props}>{children}</select>;
}

export function Field({ label, hint, error, children, className = "" }) {
  const id = useId();
  const child = typeof children === "function" ? children({ id, "aria-invalid": error ? "true" : undefined, "aria-describedby": `${id}-d` }) : children;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-[15px] font-bold">{label}</label>
      {child}
      <div id={`${id}-d`}>
        {error ? <p className="mt-1.5 text-sm font-medium text-danger">{error}</p>
          : hint ? <p className="mt-1.5 text-sm text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

// Literal class names so Tailwind can see them at build time.
export const STATUS_CLASSES = {
  new: { text: "text-st-new", bg: "bg-st-new", soft: "bg-st-new/10", border: "border-st-new", edge: "border-l-st-new" },
  assigned: { text: "text-st-assigned", bg: "bg-st-assigned", soft: "bg-st-assigned/10", border: "border-st-assigned", edge: "border-l-st-assigned" },
  en_route: { text: "text-st-en_route", bg: "bg-st-en_route", soft: "bg-st-en_route/10", border: "border-st-en_route", edge: "border-l-st-en_route" },
  arrived: { text: "text-st-arrived", bg: "bg-st-arrived", soft: "bg-st-arrived/10", border: "border-st-arrived", edge: "border-l-st-arrived" },
  done: { text: "text-st-done", bg: "bg-st-done", soft: "bg-st-done/10", border: "border-st-done", edge: "border-l-st-done" },
  cancelled: { text: "text-st-cancelled", bg: "bg-st-cancelled", soft: "bg-st-cancelled/10", border: "border-st-cancelled", edge: "border-l-st-cancelled" },
};

export function StatusPill({ status, label, className = "" }) {
  const c = STATUS_CLASSES[status] ?? STATUS_CLASSES.new;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-sm font-bold ${c.text} ${c.soft} ${className}`}>
      <span className={`h-2 w-2 rounded-full ${c.bg}`} />
      {label ?? STATUS[status]?.label ?? status}
    </span>
  );
}

export function Avatar({ src, name = "", size = 40, className = "" }) {
  const initials = name.split(" ").map((p) => p[0]).slice(0, 2).join("");
  return src ? (
    <img src={src} alt="" width={size} height={size} className={`shrink-0 rounded-full object-cover ${className}`} style={{ width: size, height: size }} />
  ) : (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-ink/10 font-semibold text-ink/70 ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.36 }} aria-hidden="true">{initials}</span>
  );
}

export function Spinner({ className = "" }) {
  return <span className={`inline-block h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`} role="status" aria-label="Loading" />;
}

export function Modal({ open, onClose, title, children, wide = false, side = false }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    document.addEventListener("keydown", onKey);
    const prev = document.activeElement;
    ref.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  const panel = side
    ? "ml-auto h-full w-full max-w-xl overflow-y-auto bg-paper sm:border-l sm:border-line"
    : `m-auto max-h-[90vh] w-full ${wide ? "max-w-2xl" : "max-w-md"} overflow-y-auto rounded-t-2xl bg-surface sm:rounded-2xl`;
  return (
    <div className={`fixed inset-0 z-40 animate-fade-in motion-reduce:animate-none flex ${side ? "" : "items-end sm:items-center"} bg-night/55 p-0 ${side ? "" : "sm:p-4"}`}
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className={`${panel} ${side ? "animate-side-in" : "animate-sheet-in"} outline-none motion-reduce:animate-none`} style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
        {title && (
          <div className={`sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line px-5 py-3 ${side ? "bg-paper" : "bg-surface"}`}
            style={side ? { paddingTop: "max(0.75rem, env(safe-area-inset-top, 0px))" } : undefined}>
            <h2 className="font-cond text-[28px] font-extrabold leading-tight">{title}</h2>
            <button onClick={onClose} className="rounded-lg p-2 hover:bg-ink/5" aria-label="Close"><X /></button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function LangToggle({ lang, setLang, dark = false }) {
  const opt = (code, label) => (
    <button type="button" onClick={() => setLang(code)} aria-pressed={lang === code} aria-label={code === "en" ? "English" : "Español"} lang={code}
      className={`h-9 min-w-[2.75rem] rounded-md px-2 text-sm font-bold transition-colors ${
        lang === code ? "bg-signal text-[#171B21]" : dark ? "text-white/80 hover:text-white" : "text-muted hover:text-ink"}`}>
      {label}
    </button>
  );
  return (
    <div className={`inline-flex rounded-lg p-0.5 ${dark ? "bg-white/10" : "bg-ink/5"}`} role="group" aria-label="Language / Idioma">
      {opt("en", "EN")}
      {opt("es", "ES")}
    </div>
  );
}

export function Wordmark({ className = "", light = false }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="6" fill="#D92D20" />
        <path d="M7 17h4.5l2.2-6.5 3.3 12 2.2-5.5H25" stroke="white" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className={`whitespace-nowrap font-cond text-[23px] font-extrabold leading-none min-[400px]:text-[26px] ${light ? "text-white" : "text-ink"}`}>Miami Rescue 24/7</span>
    </span>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return <div role="alert" className="rounded-lg border border-danger/30 bg-danger/5 px-4 py-3 text-[15px] font-medium text-danger">{children}</div>;
}
