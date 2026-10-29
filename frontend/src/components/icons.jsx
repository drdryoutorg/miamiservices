// Simple stroke icons. Decorative unless a title is given.
const Svg = ({ children, size = 22, title, className = "" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>
    {title && <title>{title}</title>}
    {children}
  </svg>
);

export const TradeIcon = ({ trade, ...p }) => {
  switch (trade) {
    case "hvac":
      return <Svg {...p}><path d="M12 2v20M4.9 6.9l14.2 10.2M19.1 6.9 4.9 17.1" /><path d="m9 3 3 2 3-2M9 21l3-2 3 2" /></Svg>;
    case "electrical":
      return <Svg {...p}><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></Svg>;
    case "plumbing":
      return <Svg {...p}><path d="M4 9h6a3 3 0 0 1 3 3v2h7" /><path d="M4 6v6M20 11v6" /><path d="M17 19.5c0 1-.7 1.8-1.5 1.8S14 20.5 14 19.5c0-1 1.5-3 1.5-3s1.5 2 1.5 3Z" /></Svg>;
    case "water":
      return <Svg {...p}><path d="M2 12c2-1.5 3.5-1.5 5 0s3.5 1.5 5 0 3.5-1.5 5 0 3 1.5 5 0" /><path d="M2 17c2-1.5 3.5-1.5 5 0s3.5 1.5 5 0 3.5-1.5 5 0 3 1.5 5 0" /><path d="M12 2.5S9 6 9 8a3 3 0 0 0 6 0c0-2-3-5.5-3-5.5Z" /></Svg>;
    case "mold":
      return <Svg {...p}><circle cx="7" cy="8" r="2" /><circle cx="15" cy="6" r="1.5" /><circle cx="17" cy="13" r="2.5" /><circle cx="9" cy="16" r="3" /><circle cx="5" cy="13" r="1" /><circle cx="14" cy="19" r="1" /></Svg>;
    default:
      return <Svg {...p}><circle cx="12" cy="12" r="9" /></Svg>;
  }
};

export const Phone = (p) => <Svg {...p}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z" /></Svg>;
export const Pin = (p) => <Svg {...p}><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></Svg>;
export const Check = (p) => <Svg {...p}><path d="M20 6 9 17l-5-5" /></Svg>;
export const Lock = (p) => <Svg {...p}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Svg>;
export const X = (p) => <Svg {...p}><path d="M18 6 6 18M6 6l12 12" /></Svg>;
export const Plus = (p) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>;
export const Search = (p) => <Svg {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>;
export const Bell = (p) => <Svg {...p}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></Svg>;
export const BellOff = (p) => <Svg {...p}><path d="M8.7 3A6 6 0 0 1 18 8a21 21 0 0 0 .6 5M17 17H3s3-2 3-9a4.7 4.7 0 0 1 .3-2" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0M2 2l20 20" /></Svg>;
export const Chat = (p) => <Svg {...p}><path d="M3 21l1.7-5A8.5 8.5 0 1 1 8 19.3Z" /></Svg>;
export const Copy = (p) => <Svg {...p}><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></Svg>;
export const Refresh = (p) => <Svg {...p}><path d="M21 12a9 9 0 1 1-2.6-6.4L21 8" /><path d="M21 3v5h-5" /></Svg>;
export const Camera = (p) => <Svg {...p}><path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" /><circle cx="12" cy="13" r="4" /></Svg>;
export const Arrow = (p) => <Svg {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>;
export const Smartphone = (p) => <Svg {...p}><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M11 18h2" /></Svg>;
export const Trash = (p) => <Svg {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></Svg>;
export const ChevronRight = (p) => <Svg {...p}><path d="m9 6 6 6-6 6" /></Svg>;
export const ChevronDown = (p) => <Svg {...p}><path d="m6 9 6 6 6-6" /></Svg>;
