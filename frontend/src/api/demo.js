/*
 * In-browser stand-in for the FastAPI backend, used only by the demo build.
 * It follows the same rules as backend/app (license hard block, status flow,
 * technician links, WhatsApp manual links) so the screens behave like production.
 * Data lives in this browser only.
 */
import { ApiError } from "./error";
import { store } from "../lib/storage";
import { LICENSED_TRADES, TRADES, cleanLicenseNumber, licenseExample, licenseNumberOk, todayMiami, tradeLabel } from "../lib/format";

const KEY = "mr-demo-v15";
const PUBLIC_BASE = "https://request.miamirescue247.com";
const STAFF_BASE = "https://app.miamirescue247.com";
const CONFIG = { company_name: "Miami Rescue 24/7", company_phone: "+13055550100", whatsapp_mode: "manual", trades: TRADES,
  address_strict: true, international_phones: false, push_key: null, maps_key: null, paypal_client_id: null, paypal_mode: "sandbox", areas: ["Miami-Dade", "Broward", "Lee", "Hillsborough"] }; // no notifications or Google map in the demo

const SERVICES = [
  { code: "ac-repair", trade: "hvac", name_en: "AC not working / heating", name_es: "Aire acondicionado no funciona / calefacción" },
  { code: "electrical", trade: "electrical", name_en: "Electrical problem or new line (e.g. 220V)", name_es: "Problema eléctrico o línea nueva (ej. 220V)" },
  { code: "plumbing", trade: "plumbing", name_en: "Plumbing, leak or burst pipe", name_es: "Plomería, fuga o tubería rota" },
  { code: "water-damage", trade: "water", name_en: "Water damage / flooding", name_es: "Daños por agua / inundación" },
  { code: "mold", trade: "mold", name_en: "Mold", name_es: "Moho" },
];
const LICENSE_TYPES = {
  electrical: { EC: "Certified Electrical Contractor", ER: "Registered Electrical Contractor" },
  plumbing: { CFC: "Certified Plumbing Contractor", RF: "Registered Plumbing Contractor" },
  hvac: { CAC: "Certified Air Conditioning Contractor", CMC: "Certified Mechanical Contractor", RA: "Registered Air Conditioning Contractor", RM: "Registered Mechanical Contractor" },
  mold: { MRSR: "Mold Remediator" },
};
const DBPR_URL = "https://www.myfloridalicense.com/";
const LICENSE_MAX_DAYS_AHEAD = 800;
// Same lists as backend/app/data/service_area.json (the demo can't read backend files;
// backend/tests/test_areas.py fails if they ever differ).
const AREAS = {
  "Miami-Dade": ("33010 33012 33013 33014 33015 33016 33018 33030 33031 33032 33033 33034 33035 33039 33054 33055 " +
    "33056 33109 33122 33125 33126 33127 33128 33129 33130 33131 33132 33133 33134 33135 33136 33137 " +
    "33138 33139 33140 33141 33142 33143 33144 33145 33146 33147 33149 33150 33154 33155 33156 33157 " +
    "33158 33160 33161 33162 33165 33166 33167 33168 33169 33170 33172 33173 33174 33175 33176 33177 " +
    "33178 33179 33180 33181 33182 33183 33184 33185 33186 33187 33189 33190 33193 33194 33195 33196").split(" "),
  "Broward": ("33004 33009 33019 33020 33021 33023 33024 33025 33026 33027 33028 33029 33060 33062 33063 33064 " +
    "33065 33066 33067 33068 33069 33071 33073 33076 33301 33304 33305 33306 33308 33309 33311 33312 " +
    "33313 33314 33315 33316 33317 33319 33321 33322 33323 33324 33325 33326 33327 33328 33330 33331 " +
    "33332 33334 33351 33388 33394 33441 33442").split(" "),
  "Lee": ("33901 33903 33904 33905 33907 33908 33909 33912 33913 33914 33916 33917 33919 33920 33922 33928 " +
    "33931 33936 33956 33957 33966 33967 33971 33972 33973 33974 33976 33990 33991 33993 34134 34135").split(" "),
  "Hillsborough": ("33510 33511 33527 33534 33547 33548 33549 33556 33558 33559 33563 33565 33566 33567 33569 33570 " +
    "33572 33573 33578 33579 33584 33592 33594 33596 33598 33602 33603 33604 33605 33606 33607 33609 " +
    "33610 33611 33612 33613 33614 33615 33616 33617 33618 33619 33621 33624 33625 33626 33629 33634 " +
    "33635 33637 33647").split(" "),
};
const SERVICE_ZIPS = new Set(Object.values(AREAS).flat());
const areaOf = (zip) => Object.keys(AREAS).find((county) => AREAS[county].includes(zip)) ?? null;

const STATUS_LABELS = { new: "New", assigned: "Assigned", en_route: "On the way", arrived: "Arrived", done: "Done", cancelled: "Cancelled" };
const FLOW = ["new", "assigned", "en_route", "arrived", "done"];
const ACTIVE = ["assigned", "en_route", "arrived"];
const TECH_NEXT = { assigned: "en_route", en_route: "arrived", arrived: "done" };

const fail = (status, message) => { throw new ApiError(status, message); };
// Like fail(), but changes made so far (e.g. the "blocked" audit entry) are kept.
const failKeep = (status, message) => { const e = new ApiError(status, message); e.keep = true; throw e; };
const clone = (x) => JSON.parse(JSON.stringify(x));

function newToken() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  const bytes = new Uint8Array(22);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % 64]).join("");
}
const isoAgo = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const now = () => new Date().toISOString();
function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function avatar(name, hue) {
  const initials = name.split(" ").map((p) => p[0]).slice(0, 2).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue} 45% 38%)"/><circle cx="48" cy="38" r="17" fill="hsl(${hue} 40% 82%)"/><path d="M16 96c4-22 18-31 32-31s28 9 32 31z" fill="hsl(${hue} 40% 82%)"/><text x="48" y="44" font-family="Arial" font-weight="700" font-size="15" text-anchor="middle" fill="hsl(${hue} 45% 30%)">${initials}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function seed() {
  const today = todayMiami();
  const ok = { verified_at: isoAgo(60 * 24 * 20), verified_by: "Ernesto Oliva" };
  const techs = [
    { id: 1, name: "Carlos Méndez", phone: "+13055550111", trades: ["electrical"], photo_url: avatar("Carlos Méndez", 205), active: true, access_token: newToken(),
      licenses: [{ id: 1, trade: "electrical", license_type: "EC", number: "EC13008123", expires_on: addDays(today, 400), ...ok }] },
    { id: 2, name: "Yolanda Pérez", phone: "+13055550122", trades: ["hvac"], photo_url: avatar("Yolanda Pérez", 15), active: true, access_token: newToken(),
      licenses: [{ id: 2, trade: "hvac", license_type: "CAC", number: "CAC1819944", expires_on: addDays(today, 210), ...ok }] },
    { id: 3, name: "Rafael Ortiz", phone: "+13055550133", trades: ["hvac", "electrical"], photo_url: avatar("Rafael Ortiz", 150), active: true, access_token: newToken(),
      licenses: [{ id: 3, trade: "hvac", license_type: "RA", number: "RA0067120", expires_on: addDays(today, -9), ...ok }] },
    { id: 4, name: "Luis Herrera", phone: "+13055550144", trades: ["plumbing"], photo_url: avatar("Luis Herrera", 260), active: true, access_token: newToken(),
      licenses: [{ id: 4, trade: "plumbing", license_type: "CFC", number: "CFC1428765", expires_on: addDays(today, 18), ...ok }] },
    { id: 6, name: "Miguel Santos", phone: "+13055550166", trades: ["plumbing"], photo_url: avatar("Miguel Santos", 95), active: true, access_token: newToken(),
      licenses: [{ id: 5, trade: "plumbing", license_type: "CFC", number: "CFC1431122", expires_on: addDays(today, 500), verified_at: null, verified_by: null }] },
    { id: 7, name: "Jorge Pineda", phone: "+13055550177", trades: ["plumbing"], photo_url: avatar("Jorge Pineda", 45), active: true, access_token: newToken(),
      licenses: [], company_license_ids: [1],
      cards: [{ id: 1, county: "Miami-Dade", trade: "plumbing", number: "JP-204518", expires_on: addDays(today, 260) }] },
    { id: 5, name: "Ana Castillo", phone: "+13055550155", trades: ["water", "mold"], photo_url: avatar("Ana Castillo", 330), active: true, access_token: newToken(),
      licenses: [{ id: 6, trade: "mold", license_type: "MRSR", number: "MRSR1342", expires_on: addDays(today, 640), ...ok }] },
  ];
  const svc = (code) => SERVICES.find((s) => s.code === code);
  const job = (id, code, status, techId, minutes, extra) => {
    const s = svc(code);
    const created = isoAgo(minutes);
    const { street, unit = "", zip, verified = true, ...more } = extra;
    extra = {
      ...more, street, unit, zip_code: zip, address: formatAddress(street, unit, zip),
      address_verified: verified, lat: verified ? 25.77 : null, lon: verified ? -80.19 : null,
      address_note: verified ? `Verified: ${street.toUpperCase()}, FL, ${zip}. (Demo: simulated lookup)` : "Address not found in the US Census address database. Call the customer to confirm it.",
    };
    const j = {
      id, code: `MR-${1000 + id}`, tracking_token: newToken(), service_code: code, trade: s.trade,
      status: "new", technician_id: null, dispatcher_notes: "", cancel_reason: null, source: "web", language: "en",
      created_at: created, updated_at: created, assigned_at: null, en_route_at: null, arrived_at: null, done_at: null, cancelled_at: null,
      events: [{ id: id * 10, at: created, actor: "Customer", kind: "created", detail: "Request received (web form)." }],
      ...extra,
    };
    if (techId) {
      j.technician_id = techId;
      j.technician_name = techs.find((t) => t.id === techId).name;
      const steps = FLOW.slice(1, FLOW.indexOf(status) + 1);
      steps.forEach((st, i) => { j[`${st}_at`] = isoAgo(minutes - 4 - i * 9); });
      j.status = status;
      j.updated_at = j[`${status}_at`];
      j.events.push({ id: id * 10 + 1, at: j.assigned_at, actor: "Ernesto Oliva", kind: "assigned", detail: `Assigned to ${techs.find((t) => t.id === techId).name}.` });
    }
    return j;
  };
  const jobs = [
    job(1, "ac-repair", "new", null, 14, { customer_name: "Marisol Gutiérrez", customer_phone: "+13055550178", street: "1450 Brickell Bay Dr", unit: "Apt 2104", zip: "33131", description: "El aire dejó de enfriar y la casa está a 88 grados. Tengo un bebé.", language: "es" }),
    job(2, "electrical", "new", null, 3, { customer_name: "David Klein", customer_phone: "+17865550123", street: "4120 Granda Blvd", zip: "33146", verified: false, description: "Need a 220V line run for a new dryer tonight if possible." }),
    job(3, "plumbing", "assigned", 4, 41, { customer_name: "Patricia Rowe", customer_phone: "+13055550190", street: "880 NE 79th St", zip: "33138", description: "Pipe under kitchen sink burst, water shut off at the main.", dispatcher_notes: "Customer already shut off the water main." }),
    job(4, "water-damage", "en_route", 5, 63, { customer_name: "Jorge Salinas", customer_phone: "+13055550167", street: "2301 SW 27th Ave", zip: "33145", description: "Se inundó el baño y el pasillo por el calentador.", language: "es", dispatcher_notes: "Gate code 4411. Park in visitor spot 3." }),
    job(5, "ac-repair", "done", 2, 260, { customer_name: "Hannah Brooks", customer_phone: "+13055550199", street: "300 Alton Rd", zip: "33139", description: "AC blowing warm air." }),
  ];
  const audit = [{ at: isoAgo(60 * 24 * 3), actor: "Coordinator", action: "license_added", technician_id: 6, detail: "Added Plumbing CFC CFC1431122. Not verified yet." }];
  const companies = [{ id: 1, company_name: "Shama Construction", trade: "plumbing", license_type: "CFC", number: "CFC1437781",
    expires_on: addDays(today, 420), ...ok }];
  techs.forEach((t) => { t.areas = ["Miami-Dade"]; t.available = true; });
  const finished = jobs.find((j) => j.status === "done");
  if (finished) finished.review = { id: 1, technician_id: finished.technician_id, technician_name: finished.technician_name, stars: 5,
    tags: ["on_time", "professional"], comment: "Fixed our AC in under an hour. Very polite.", hidden: false, created_at: finished.done_at || now() };
  return { seq: { job: 5, tech: 7, lic: 6, event: 100, company: 1, card: 1 }, technicians: techs, jobs, audit, companies,
    dispatch: { on: false, max_open_jobs: 1 }, session: null };
}

let db = load();
function load() {
  try {
    const parsed = JSON.parse(store.get(KEY) || "null");
    if (parsed && parsed.jobs && parsed.technicians) return parsed;
  } catch { /* fall through */ }
  const fresh = seed();
  store.set(KEY, JSON.stringify(fresh));
  return fresh;
}
const save = () => store.set(KEY, JSON.stringify(db));
export function resetDemo() { const session = db.session; db = seed(); db.session = session; save(); }
export const demoTechnicians = () => db.technicians.map((t) => ({ id: t.id, name: t.name, token: t.access_token, active: t.active }));
export const demoJobs = () => db.jobs.map((j) => ({ code: j.code, token: j.tracking_token, customer: j.customer_name }));

// ---------- same rules as the backend ----------

function normalizePhone(raw = "") {
  raw = raw.trim();
  const digits = raw.replace(/\D/g, "");
  let n;
  if (raw.startsWith("+")) n = `+${digits}`;
  else if (digits.length === 10) n = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith("1")) n = `+${digits}`;
  else n = `+${digits}`;
  // Real, dialable US numbers only (same rule as backend/app/utils.py)
  const real = /^\+1[2-9](?!11)\d{2}(?!555|[2-9]11)[2-9]\d{6}$/.test(n);
  const fictional = /^\+1[2-9](?!11)\d{2}5550[1]\d{2}$/.test(n); // 555-01xx, tests only
  if (!real && !(allowTestPhones && fictional)) fail(422, "Enter a real US phone number, for example 305 234 5678.");
  return n;
}

const companiesOf = (tech) => (tech.company_license_ids || []).map((id) => (db.companies || []).find((c) => c.id === id)).filter(Boolean);

function check(tech, trade, on = todayMiami()) {
  const label = tradeLabel(trade);
  if (!tech.active) return { ok: false, hard_block: true, needs_confirm: false, reason: `${tech.name} is inactive.` };
  if (LICENSED_TRADES.includes(trade)) {
    // Their own license, or a company license they work under: either counts if current and verified.
    const own = tech.licenses.filter((l) => l.trade === trade && l.number.trim()).map((l) => ({ kind: "own", l }));
    const company = companiesOf(tech).filter((c) => c.trade === trade).map((c) => ({ kind: "company", l: c }));
    const matching = [...own, ...company];
    const latest = (list) => list.sort((a, b) => (a.l.expires_on < b.l.expires_on ? 1 : -1))[0];
    const who = (m) => (m.kind === "company" ? `${m.l.company_name}'s` : `${tech.name}'s`);
    const current = matching.filter((m) => m.l.expires_on >= on);
    const valid = current.filter((m) => m.l.verified_at);
    if (valid.length) {
      const m = latest(valid);
      const via = m.kind === "company" ? `covered by ${m.l.company_name}'s` : "own";
      return { ok: true, hard_block: false, needs_confirm: false, reason: `Florida ${label} license ${m.l.number} (${via}), verified, valid until ${m.l.expires_on}.` };
    }
    if (current.length) {
      const m = latest(current);
      return { ok: false, hard_block: true, needs_confirm: false, reason: `Blocked: ${who(m)} Florida ${label} license ${m.l.number} hasn't been verified on DBPR yet. The owner must verify it first.` };
    }
    if (matching.length) {
      const m = latest(matching);
      return { ok: false, hard_block: true, needs_confirm: false, reason: `Blocked: ${who(m)} Florida ${label} license ${m.l.number} expired on ${m.l.expires_on}.` };
    }
    return { ok: false, hard_block: true, needs_confirm: false, reason: `Blocked: ${tech.name} has no Florida ${label} license on record (their own or a company's).` };
  }
  if (tech.trades.includes(trade)) return { ok: true, hard_block: false, needs_confirm: false, reason: `${label} technician.` };
  return { ok: false, hard_block: false, needs_confirm: true, reason: `${label} is not listed in ${tech.name}'s trades.` };
}

const cleanZip = (raw = "") => (raw.trim().match(/^(\d{5})(-\d{4})?$/) || [])[1] || null;
function formatAddress(street, unit, zip) {
  return [street.trim(), unit.trim(), `FL ${zip}`].filter(Boolean).join(", ");
}
// Simulated Census lookup: the published demo can't reach census.gov. An address "exists" if it
// starts with a house number and doesn't contain "nowhere". The real backend calls the Census API.
function lookup(street, zip) {
  const found = /^\d+\S*\s+\S+/.test(street.trim()) && !/nowhere|fake/i.test(street);
  return found
    ? { verified: true, note: `Verified: ${street.trim().toUpperCase()}, FL, ${zip}. (Demo: simulated lookup)`, lat: 25.77, lon: -80.19 }
    : { verified: false, note: "Address not found in the US Census address database. Call the customer to confirm it.", lat: null, lon: null };
}
function checkStreet(street) {
  if (!/^\d+[A-Za-z]?(-\w+)?\s+\S/.test((street || "").trim())) fail(422, "Start with the house or building number, for example 123 SW 8th St.");
  return street.trim();
}
function setAddress(job, street, unit, zipRaw, customer) {
  street = checkStreet(street);
  const zip = cleanZip(zipRaw);
  if (!zip) fail(422, "Enter a 5-digit ZIP code.");
  const notes = [];
  if (!SERVICE_ZIPS.has(zip)) {
    if (customer) fail(422, "out_of_area");
    notes.push(`ZIP ${zip} is outside the service area.`);
  }
  const r = lookup(street, zip);
  if (customer && r.verified === false && CONFIG.address_strict) fail(422, "address_not_found");
  notes.unshift(r.note);
  Object.assign(job, {
    street: street.trim(), unit: (unit || "").trim(), zip_code: zip, address: formatAddress(street, unit || "", zip),
    address_verified: r.verified, address_note: notes.join(" ").slice(0, 300), lat: r.lat, lon: r.lon,
  });
}

function normalizeLicense(data) {
  const types = LICENSE_TYPES[data.trade] || {};
  const code = (data.license_type || "").trim().toUpperCase().split(" ")[0];
  if (!types[code]) fail(422, `${tradeLabel(data.trade)} licenses must be one of: ${Object.entries(types).map(([c, n]) => `${c} (${n})`).join(", ")}.`);
  const number = cleanLicenseNumber(code, data.number || "");
  if (!licenseNumberOk(code, number)) fail(422, `Class ${code} license numbers look like ${licenseExample(code)}: ${code} followed by its digits. Copy it exactly from DBPR.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.expires_on || "")) fail(422, "Enter the expiry date.");
  if (data.expires_on > addDays(todayMiami(), LICENSE_MAX_DAYS_AHEAD)) fail(422, "Florida contractor licenses are renewed every 2 years, so this expiry date can't be right. Use the exact date shown on DBPR.");
  return { trade: data.trade, license_type: code, number, expires_on: data.expires_on };
}
function uniqueNumber(number, excludeId = 0) {
  for (const t of db.technicians) {
    if (t.licenses.some((l) => l.number === number && l.id !== excludeId)) {
      fail(409, `License ${number} is already on record for ${t.name}. One license belongs to one person.`);
    }
  }
}
const describeLicense = (l) => `${tradeLabel(l.trade)} ${l.license_type} ${l.number}, expires ${l.expires_on}`;
function audit(user, action, tech, detail) {
  db.audit = db.audit || [];
  db.audit.push({ at: now(), actor: user.name, action, technician_id: tech.id, detail });
}

function applyStatus(job, status, reason) {
  const t = now();
  if (status === "cancelled") {
    job.cancelled_at = t;
    job.cancel_reason = (reason || "").trim() || null;
  } else {
    if (status !== "new" && !job.technician_id) fail(409, "Assign a technician first.");
    job.cancelled_at = null;
    job.cancel_reason = null;
    const pos = FLOW.indexOf(status);
    FLOW.slice(1).forEach((step, i) => {
      const idx = i + 1;
      if (idx <= pos && !job[`${step}_at`]) job[`${step}_at`] = t;
      else if (idx > pos) job[`${step}_at`] = null;
    });
  }
  job.status = status;
  job.updated_at = t;
  // Leaving On the way forgets the technician's position (unless another job is still on the way).
  if (status !== "en_route" && job.technician_id && !db.jobs.some((x) => x !== job && x.technician_id === job.technician_id && x.status === "en_route")) {
    if (db.locations) delete db.locations[job.technician_id];
  }
}

// ---------- Auto-dispatch (same rules as backend/app/dispatch.py) ----------
const dispatchCfg = () => db.dispatch || (db.dispatch = { on: false, max_open_jobs: 1 });
function pickTech(j) {
  const area = areaOf(j.zip_code);
  if (!area) return [null, "The address isn't in a county we serve, so it needs a manual decision."];
  const label = tradeLabel(j.trade);
  const covering = db.technicians.filter((t) => t.active && (t.areas || []).includes(area));
  if (!covering.length) return [null, `No technician is set to cover ${area}.`];
  const onDuty = covering.filter((t) => t.available !== false);
  if (!onDuty.length) return [null, `Every technician who covers ${area} is off duty.`];
  const qualified = onDuty.filter((t) => check(t, j.trade).ok);
  if (!qualified.length) return [null, `No available technician in ${area} is licensed and listed for ${label}.`];
  const limit = Math.max(1, dispatchCfg().max_open_jobs || 1);
  const room = qualified.filter((t) => activeCount(t.id) < limit);
  if (!room.length) return [null, `Every ${label} technician in ${area} is busy right now.`];
  const lastAt = (t) => db.jobs.filter((x) => x.technician_id === t.id && x.assigned_at).map((x) => x.assigned_at).sort().pop() || "";
  room.sort((a, b) => (activeCount(a.id) - activeCount(b.id)) || (lastAt(a) < lastAt(b) ? -1 : lastAt(a) > lastAt(b) ? 1 : 0) || a.name.localeCompare(b.name));
  return [room[0], ""];
}
function favoriteProblem(j, t) {
  if (!t || !t.active) return "is no longer with Miami Rescue";
  const area = areaOf(j.zip_code);
  if (!area || !(t.areas || []).includes(area)) return `doesn't cover ${area || "this address"}`;
  if (t.available === false) return "is off duty";
  if (!check(t, j.trade).ok) return `isn't licensed and listed for ${tradeLabel(j.trade)}`;
  if (activeCount(t.id) >= Math.max(1, dispatchCfg().max_open_jobs || 1)) return "is busy on another job";
  return null;
}
function tryAutoAssign(j) {
  if (!dispatchCfg().on || j.status !== "new" || j.technician_id || j.auto_hold) return false;
  const fav = j.favorite_technician_id ? techById(j.favorite_technician_id) : null;
  const favSkip = j.favorite_technician_id ? favoriteProblem(j, fav) : null;
  const [tech, reason] = j.favorite_technician_id && !favSkip ? [fav, ""] : pickTech(j);
  if (!tech) { j.dispatch_note = reason; return false; }
  if (j.favorite_technician_id && tech.id !== j.favorite_technician_id) {
    log(j, "Auto-dispatch", "note", `The customer's favorite, ${j.favorite_name}, ${favSkip}, so another verified technician was assigned.`);
  }
  const open = activeCount(tech.id);
  j.technician_id = tech.id;
  j.technician_name = tech.name;
  j.auto_assigned = true;
  j.dispatch_note = null;
  applyStatus(j, "assigned");
  log(j, "Auto-dispatch", "assigned", tech.id === j.favorite_technician_id
    ? `Auto-assigned to the customer's favorite, ${tech.name}: ${open ? "has other open jobs" : "free now"}. ${check(tech, j.trade).reason}`
    : `Auto-assigned to ${tech.name}: ${open ? `${open} other open job${open > 1 ? "s" : ""}` : "free now"}, covers ${areaOf(j.zip_code)}. ${check(tech, j.trade).reason}`);
  return true;
}
function runWaiting() {
  if (!dispatchCfg().on) return;
  db.jobs.filter((j) => j.status === "new" && !j.technician_id && !j.auto_hold)
    .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)).forEach(tryAutoAssign);
}
function holdJob(j) { j.auto_hold = true; j.auto_assigned = false; j.dispatch_note = null; }
function dispatchView() {
  const active = db.technicians.filter((t) => t.active);
  return { ...dispatchCfg(), technicians_without_area: active.filter((t) => !(t.areas || []).length).map((t) => t.name).sort(),
    technicians_off_duty: active.filter((t) => t.available === false).map((t) => t.name).sort() };
}

// ---------- Live location (same rules as backend/app/location.py) ----------
const FRESH_S = 300;
const SHOW_S = 3600;
function kmBetween(a, b) {
  const r = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dp = rad(b.lat - a.lat);
  const dl = rad(b.lon - a.lon);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}
function estimateEta(here, there) {
  const km = kmBetween(here, there) * 1.35;
  return { minutes: Math.max(1, Math.ceil((km / 45) * 60)), distance_km: Math.round(km * 10) / 10, source: "estimate" };
}
function liveFor(j) {
  if (j.status !== "en_route" || !j.technician_id) return null;
  const there = j.lat != null && j.lon != null ? { lat: j.lat, lon: j.lon } : null;
  let loc = (db.locations || {})[j.technician_id];
  if (!loc && there) {
    // Demo only: with no real phone sending positions, pretend they drive in from ~6 km away over 20 minutes.
    const p = Math.min(1, (Date.now() - new Date(j.en_route_at).getTime()) / (20 * 60000));
    loc = { lat: there.lat + 0.045 * (1 - p), lon: there.lon + 0.03 * (1 - p), updated_at: now() };
  }
  if (!loc) return null;
  const age = Math.max(0, Math.round((Date.now() - new Date(loc.updated_at).getTime()) / 1000));
  if (age > SHOW_S) return null;
  const location = { lat: loc.lat, lon: loc.lon, accuracy_m: loc.accuracy_m ?? null, heading: loc.heading ?? null,
    updated_at: loc.updated_at, age_seconds: age, fresh: age <= FRESH_S };
  return { location, destination: there, eta: there ? estimateEta(location, there) : null };
}

function log(job, actor, kind, detail) {
  db.seq.event += 1;
  job.events.push({ id: db.seq.event, at: now(), actor, kind, detail });
}

const techById = (id) => db.technicians.find((t) => t.id === id);
const serviceOf = (code) => SERVICES.find((s) => s.code === code);

// ---------- Reviews (same rules as backend/app/reviews.py) ----------
const GOOD_TAGS = ["on_time", "professional", "quality", "clean", "explained"];
const BAD_TAGS = ["late", "unprofessional", "poor_quality", "messy", "unclear"];
const TAG_LABELS = { on_time: "On time", professional: "Professional", quality: "Quality work", clean: "Clean",
  explained: "Explained everything", late: "Late", unprofessional: "Unprofessional", poor_quality: "Poor quality",
  messy: "Messy", unclear: "Didn't explain" };
const scrub = (text) => text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[removed]").replace(/(https?:\/\/|www\.)\S+/gi, "[removed]")
  .replace(/\+?\d[\d\s().-]{6,}\d/g, "[removed]");
const allReviews = () => db.jobs.filter((j) => j.review).map((j) => ({ ...j.review, job: j }));
function techStats(techId) {
  const rs = allReviews().filter((r) => r.technician_id === techId);
  return rs.length ? { average: Math.round((rs.reduce((a, r) => a + r.stars, 0) / rs.length) * 10) / 10, count: rs.length } : null;
}
const publicReviews = (techId) => allReviews().filter((r) => r.technician_id === techId && !r.hidden)
  .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 3).map((r) => ({ stars: r.stars, tags: r.tags, comment: scrub(r.comment || "") }));
const reviewCustomer = (j) => ({ can_rate: j.status === "done" && !j.review && !!j.technician_name,
  submitted: j.review ? { stars: j.review.stars, tags: j.review.tags, comment: j.review.comment } : null, tags: { good: GOOD_TAGS, bad: BAD_TAGS } });
const reviewStaff = (r) => r && ({ id: r.id, stars: r.stars, tags: r.tags, comment: r.comment, hidden: !!r.hidden, low: r.stars <= 2,
  created_at: r.created_at, technician_id: r.technician_id, technician_name: r.technician_name,
  followed_up_at: r.followed_up_at ?? null, followed_up_by: r.followed_up_by ?? null, follow_up_note: r.follow_up_note ?? "" });
const reviewRow = (r) => ({ ...reviewStaff(r), job: { id: r.job.id, code: r.job.code, customer_name: r.job.customer_name, customer_phone: r.job.customer_phone, trade: r.job.trade } });
function reputation(techId) {
  // Same rule as the server: only ratings at least a week old, and only once there are 3 or more.
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  const rs = allReviews().filter((r) => r.technician_id === techId && r.created_at <= cutoff);
  const ready = rs.length >= 3;
  const tagCounts = {};
  if (ready) rs.forEach((r) => r.tags.forEach((t) => { tagCounts[t] = (tagCounts[t] || 0) + 1; }));
  const comments = ready ? rs.filter((r) => (r.comment || "").trim()).sort((a, b) => (a.id * 7919) % 101 - (b.id * 7919) % 101)
    .map((r) => ({ stars: r.stars, comment: scrub(r.comment) })) : [];
  return { rating: ready ? { average: Math.round((rs.reduce((a, r) => a + r.stars, 0) / rs.length) * 10) / 10, count: rs.length } : null,
    jobs_completed: db.jobs.filter((x) => x.technician_id === techId && x.status === "done").length,
    tag_counts: tagCounts, comments, min_reviews: 3, delay_days: 7 };
}

// ---------- Leakage signals (same rules as backend/app/signals.py) ----------
const QUIET_DAYS = 60;
function reachedSite(j) {
  const hits = (j.events || []).filter((e) => e.kind === "status" && (/^Technician: (Arrived|Done)/.test(e.detail) || /→ (Arrived|Done)\b/.test(e.detail.split(".")[0])))
    .map((e) => e.at);
  const times = [...hits, j.arrived_at, j.done_at].filter(Boolean).sort();
  return times[0] || null;
}
function signalsOverview() {
  const now = Date.now();
  const reviewed = db.signalReviews || [];
  const rev = (kind, key) => { const r = reviewed.find((x) => x.kind === kind && x.key === key); return r ? { by: r.by, at: r.at, note: r.note } : null; };
  const byPhone = {};
  db.jobs.forEach((j) => { (byPhone[j.customer_phone] = byPhone[j.customer_phone] || []).push(j); });
  const quiet = [];
  Object.entries(byPhone).forEach(([phone, js]) => {
    const latest = js.reduce((a, b) => (a.created_at > b.created_at ? a : b));
    const days = Math.floor((now - new Date(latest.created_at).getTime()) / 86400000);
    if (days < QUIET_DAYS) return;
    const done = js.filter((j) => j.status === "done" && j.technician_name);
    if (!done.length) return;
    const last = done.reduce((a, b) => ((a.done_at || a.created_at) > (b.done_at || b.created_at) ? a : b));
    const together = done.filter((j) => j.technician_id === last.technician_id && j.technician_name === last.technician_name);
    if (together.length < 2) return;
    const key = `${phone}:${last.technician_id || last.technician_name}:${last.id}`;
    quiet.push({ key, customer_name: last.customer_name, customer_phone: phone, technician_id: last.technician_id, technician_name: last.technician_name,
      jobs_together: together.length, jobs: together.map((j) => j.code), last_job_code: last.code, last_job_at: last.done_at || last.created_at,
      days_quiet: days, reviewed: rev("repeat_quiet", key) });
  });
  const cancelled = db.jobs.filter((j) => j.status === "cancelled" && reachedSite(j)).map((j) => {
    const reached = reachedSite(j);
    const by = [...(j.events || [])].reverse().find((e) => e.kind === "status" && /Cancelled/.test(e.detail));
    return { key: String(j.id), job_id: j.id, code: j.code, customer_name: j.customer_name, customer_phone: j.customer_phone,
      technician_name: j.technician_name, arrived_at: reached, was_marked_done: (j.events || []).some((e) => e.kind === "status" && /Done/.test(e.detail)),
      cancelled_at: j.cancelled_at, minutes_on_site: j.cancelled_at ? Math.max(0, Math.floor((new Date(j.cancelled_at) - new Date(reached)) / 60000)) : null,
      reason: j.cancel_reason, cancelled_by: by?.actor ?? null, reviewed: rev("cancelled_after_arrival", String(j.id)) };
  });
  const open = [...quiet, ...cancelled].filter((r) => !r.reviewed).length;
  return { repeat_quiet: quiet, cancelled_after_arrival: cancelled, open, quiet_days: QUIET_DAYS, min_jobs: 2 };
}
function requireOwner() {
  const u = requireSession();
  if (u.role !== "owner") fail(403, "Only the owner account can do this.");
  return u;
}

// ---------- Favorite technician (same rules as backend/app/routers/public.py) ----------
function favoriteView(j) {
  const fav = (db.favorites || []).find((f) => f.customer_phone === j.customer_phone);
  const t = techById(j.technician_id);
  let outcome = null;
  if (j.favorite_name) {
    if (j.status === "new") outcome = "waiting";
    else if (j.technician_id && j.technician_id === j.favorite_technician_id) outcome = "assigned";
    else if (j.technician_name) outcome = "other";
  }
  return { requested: j.favorite_name ? j.favorite_name.split(" ")[0] : null, outcome,
    can_save: j.status === "done" && !!(t && t.active), is_favorite: !!(fav && t && fav.technician_id === t.id) };
}
const favoriteCount = (techId) => (db.favorites || []).filter((f) => f.technician_id === techId).length;

// ---------- Technician card on the tracking page (same as backend/app/routers/public.py) ----------
function techCard(j, t) {
  if (j.status === "new") return null;
  const first = (name) => (name || "").split(" ")[0];
  if (!t) return j.technician_name ? { name: first(j.technician_name), photo_url: null, trade: j.trade, license_verified: null,
    jobs_completed: null, rating: null, reviews: [], area: areaOf(j.zip_code) } : null;
  return {
    name: first(t.name), photo_url: t.photo_url, trade: j.trade,
    license_verified: LICENSED_TRADES.includes(j.trade) ? check(t, j.trade).ok : null,
    jobs_completed: db.jobs.filter((x) => x.technician_id === t.id && x.status === "done").length,
    rating: techStats(t.id), reviews: publicReviews(t.id), area: areaOf(j.zip_code),
  };
}

// ---------- Payments (same rules as backend/app/billing.py; PayPal itself is simulated in the demo) ----------
const PRICES = { "ac-repair": 30000, electrical: 20000, plumbing: 35000, "water-damage": 250000, mold: 240000 };
const amountDue = (j) => j.amount_cents ?? PRICES[j.service_code] ?? null;
const money = (c) => (c / 100).toFixed(2);
// Same rules as backend/app/billing.py: one payment for service + tip, or the tip on its own afterwards.
const COUNTED = ["completed", "pending"];
const servicePaid = (j) => (j.payments || []).find((p) => ["service", "service_tip"].includes(p.kind || "service") && COUNTED.includes(p.status));
const tipPaid = (j) => (j.payments || []).filter((p) => COUNTED.includes(p.status)).reduce((a, p) => a + (p.tip_cents || 0), 0);
const tipDue = (j) => Math.max(0, (j.tip_cents || 0) - tipPaid(j));
function nextCharge(j) {
  const tip = tipDue(j);
  if (!servicePaid(j)) {
    const service = amountDue(j);
    return service ? { kind: tip ? "service_tip" : "service", service, tip, total: service + tip } : null;
  }
  return tip ? { kind: "tip", service: 0, tip, total: tip } : null;
}
function payStatus(j) {
  const ps = (j.payments || []).filter((p) => ["service", "service_tip"].includes(p.kind || "service"));
  if (ps.some((p) => p.status === "completed")) return "paid";
  if (ps.some((p) => p.status === "refunded")) return "refunded";
  return amountDue(j) ? "unpaid" : "no_price";
}
function payView(j) {
  const paid = servicePaid(j);
  const due = j.status === "done" ? nextCharge(j) : null;
  return { amount_cents: paid ? paid.amount_cents - (paid.tip_cents || 0) : amountDue(j), currency: "USD", status: payStatus(j),
    paid_at: paid?.completed_at ?? null, tip_cents: j.tip_cents || 0, tip_paid_cents: tipPaid(j),
    paid_total_cents: (j.payments || []).filter((p) => COUNTED.includes(p.status)).reduce((a, p) => a + p.amount_cents, 0),
    refunded_cents: 0, closed: false,
    due, can_pay: !!due };
}
const payStaff = (j) => ({ ...payView(j), amount_source: j.amount_cents != null ? "job" : "service",
  service_price_cents: PRICES[j.service_code] ?? null, attempts: clone(j.payments || []) });
function tipsFor(techId, withPayouts = false) {
  const jobs = db.jobs.filter((j) => j.technician_id === techId).flatMap((j) => (j.payments || [])
    .filter((p) => p.status === "completed" && p.tip_cents > 0).map((p) => ({ code: j.code, tip_cents: p.tip_cents, paid_at: p.completed_at })));
  const earned = jobs.reduce((a, x) => a + x.tip_cents, 0);
  const payouts = (db.tipPayouts || []).filter((x) => x.technician_id === techId);
  const paidOut = payouts.reduce((a, x) => a + x.amount_cents, 0);
  return { earned_cents: earned, paid_out_cents: paidOut, owed_cents: Math.max(0, earned - paidOut), jobs,
    ...(withPayouts ? { payouts: clone(payouts).reverse() } : {}) };
}
const activeCount = (techId) => db.jobs.filter((j) => j.technician_id === techId && ACTIVE.includes(j.status)).length;
const trackingUrl = (j) => `${PUBLIC_BASE}/track/${j.tracking_token}`;
const techUrl = (token) => `${STAFF_BASE}/t/${token}`;
const firstName = (n) => (n || "").trim().split(" ")[0];
const waLink = (phone, text) => `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;

function licenseOut(l) {
  l = { ...l, verified: !!l.verified_at };
  const days = Math.round((new Date(`${l.expires_on}T12:00:00Z`) - new Date(`${todayMiami()}T12:00:00Z`)) / 86400000);
  return { ...l, expired: days < 0, expires_soon: days >= 0 && days <= 30 };
}
const techSummary = (t) => (t ? { id: t.id, name: t.name, phone: t.phone, trades: t.trades, photo_url: t.photo_url } : null);
function jobTech(j) {
  const t = techById(j.technician_id);
  if (t) return techSummary(t);
  return j.technician_name ? { id: null, name: j.technician_name, phone: null, trades: [], photo_url: null, removed: true } : null;
}
const companyOut = (c, withTechs = false) => ({
  ...licenseOut(c), company_name: c.company_name,
  ...(withTechs ? { technicians: db.technicians.filter((t) => (t.company_license_ids || []).includes(c.id)).map((t) => ({ id: t.id, name: t.name, active: t.active })) } : {}),
});
const cardOut = (c) => {
  const days = Math.round((new Date(`${c.expires_on}T12:00:00Z`) - new Date(`${todayMiami()}T12:00:00Z`)) / 86400000);
  return { ...c, expired: days < 0, expires_soon: days >= 0 && days <= 30 };
};
const techOut = (t) => ({
  ...techSummary(t), active: t.active, licenses: t.licenses.map(licenseOut),
  company_licenses: companiesOf(t).map((c) => companyOut(c)), cards: (t.cards || []).map(cardOut),
  link: techUrl(t.access_token), active_jobs: activeCount(t.id), favorites: favoriteCount(t.id),
});

function jobOut(j) {
  const { events, tracking_token, service_code, technician_id, ...rest } = j;
  return { ...clone(rest), paid: payStatus(j) === "paid", auto_assigned: !!j.auto_assigned, auto_hold: !!j.auto_hold, dispatch_note: j.dispatch_note ?? null,
    service: serviceOf(service_code), technician: jobTech(j), area: areaOf(j.zip_code), tracking_url: trackingUrl(j) };
}

function manualLinks(j) {
  const tech = techById(j.technician_id);
  if (!tech) return [];
  const lang = j.language === "es" ? "es" : "en";
  const name = firstName(j.customer_name);
  const trade = tradeLabel(j.trade, lang);
  const customer = lang === "es"
    ? `${CONFIG.company_name}: Hola ${name}, ${tech.name.split(" ")[0]} (${trade}) fue asignado a su solicitud ${j.code}. Vea el estado aquí: ${trackingUrl(j)} Gracias por confiar en nosotros.`
    : `${CONFIG.company_name}: Hi ${name}, ${tech.name.split(" ")[0]} (${trade}) has been assigned to your request ${j.code}. Follow the status here: ${trackingUrl(j)} Thank you for choosing us.`;
  const techText = `New job ${j.code}: ${serviceOf(j.service_code).name_en} at ${j.address}. Open your jobs: ${techUrl(tech.access_token)} Drive safe.`;
  return [
    { target: "customer", label: "Send tracking link to customer", to: j.customer_phone, text: customer, link: waLink(j.customer_phone, customer) },
    { target: "technician", label: `Send job to ${tech.name}`, to: tech.phone, text: techText, link: waLink(tech.phone, techText) },
  ];
}

function detail(j) {
  const candidates = db.technicians.filter((t) => t.active).map((t) => ({ ...techSummary(t), active_jobs: activeCount(t.id), ...check(t, j.trade),
    favorite: t.id === j.favorite_technician_id }));
  candidates.sort((a, b) => (a.hard_block - b.hard_block) || (a.needs_confirm - b.needs_confirm) || (b.favorite - a.favorite)
    || (a.active_jobs - b.active_jobs) || a.name.localeCompare(b.name));
  const live = liveFor(j);
  return { ...jobOut(j), events: clone(j.events), candidates, whatsapp: manualLinks(j), whatsapp_mode: "manual",
    live: live ? { ...live.location, destination: live.destination, eta: live.eta } : null, payment: payStaff(j),
    review: reviewStaff(j.review), favorite: j.favorite_name ? { name: j.favorite_name, technician_id: j.favorite_technician_id } : null };
}

function ownerWithPassword(password) {
  const u = requireSession();
  if (u.role !== "owner") fail(403, "Only the owner account can do this.");
  if (password !== "pilot2026") fail(403, "That password isn't right.");
  return u;
}
function requireSession() {
  if (!db.session) fail(401, "Log in to continue.");
  return db.session;
}
function getJob(id) {
  const j = db.jobs.find((x) => x.id === Number(id));
  if (!j) fail(404, "Job not found.");
  return j;
}
function getTech(id) {
  const t = techById(Number(id));
  if (!t) fail(404, "Technician not found.");
  return t;
}
function assertActiveJobsCovered(tech) {
  for (const j of db.jobs.filter((x) => x.technician_id === tech.id && ACTIVE.includes(x.status))) {
    if (check(tech, j.trade).hard_block) {
      fail(409, `${tech.name} is assigned to ${j.code} (${tradeLabel(j.trade)}). This change would leave that job without a valid license. Reassign or close ${j.code} first.`);
    }
  }
}
function validate(cond, message) { if (!cond) fail(422, message); }

function createJob(data, source, actor) {
  const s = serviceOf(data.service_code);
  validate(s, "Choose a service from the list.");
  validate((data.name || "").trim().length >= 1, "Enter the customer's name.");
  validate((data.street || "").trim().length >= 3, "Enter the street address.");
  db.seq.job += 1;
  const t = now();
  const j = {
    id: db.seq.job, code: `MR-${1000 + db.seq.job}`, tracking_token: newToken(),
    customer_name: data.name.trim(), customer_phone: normalizePhone(data.phone),
    service_code: s.code, trade: s.trade, description: (data.description || "").trim(), language: data.language || "en", source,
    status: "new", technician_id: null, dispatcher_notes: (data.dispatcher_notes || "").trim(), cancel_reason: null,
    created_at: t, updated_at: t, assigned_at: null, en_route_at: null, arrived_at: null, done_at: null, cancelled_at: null, events: [],
  };
  setAddress(j, data.street, data.unit, data.zip_code, source === "web");
  log(j, actor, "created", `Request received (${source === "web" ? "web form" : "phone"}).`);
  db.jobs.push(j);
  if (data.favorite_first) {
    const fav = (db.favorites || []).find((f) => f.customer_phone === j.customer_phone);
    const ft = fav && techById(fav.technician_id);
    if (ft) {
      j.favorite_technician_id = ft.id;
      j.favorite_name = ft.name;
      log(j, actor, "note", `The customer asked for their favorite technician, ${ft.name}, first.`);
    }
  }
  return j;
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new ApiError(422, "That file isn't a photo we can read. Use JPG or PNG."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new ApiError(422, "That file isn't a photo we can read. Use JPG or PNG."));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const side = Math.min(img.width, img.height);
        canvas.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Each call is a transaction: on error everything rolls back, like the real database.
let allowTestPhones = false; // test runner only (like ALLOW_TEST_PHONES on the server)
export const setDemoTestPhones = (on) => { allowTestPhones = on; };
let delayMs = 120; // feel like a network call
export const setDemoDelay = (ms) => { delayMs = ms; };
const run = async (fn) => {
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  const snapshot = JSON.stringify(db);
  try {
    const out = fn();
    save();
    return clone(out);
  } catch (e) {
    if (e.keep) save();
    else db = JSON.parse(snapshot);
    throw e;
  }
};

export const demoApi = {
  getConfig: () => run(() => CONFIG),
  getServices: () => run(() => SERVICES.map((sv) => ({ ...sv, price_cents: PRICES[sv.code] ?? null }))),
  checkAddress: (street, zipRaw) => run(() => {
    const zip = cleanZip(zipRaw);
    if (!zip) return { zip_valid: false, in_area: false, verified: null, suggestion: null };
    if (!SERVICE_ZIPS.has(zip)) return { zip_valid: true, in_area: false, zip, verified: null, suggestion: null };
    checkStreet(street);
    const r = lookup(street, zip);
    return { zip_valid: true, in_area: true, zip, verified: r.verified, strict: CONFIG.address_strict, suggestion: r.verified ? formatAddress(street, "", zip) : null };
  }),
  createRequest: (data) => run(() => {
    if (data.website) return { code: "MR-0000", tracking_token: "x" };
    validate((data.description || "").trim().length >= 3, "Describe the problem.");
    const j = createJob(data, "web", "Customer");
    tryAutoAssign(j);
    return { code: j.code, tracking_token: j.tracking_token };
  }),
  getTracking: (token) => run(() => {
    const j = db.jobs.find((x) => x.tracking_token === token);
    if (!j) fail(404, "We couldn't find this request.");
    const t = j.status !== "new" ? techById(j.technician_id) : null;
    return {
      code: j.code, status: j.status, language: j.language, service: serviceOf(j.service_code), trade: j.trade,
      customer_first_name: firstName(j.customer_name),
      technician: techCard(j, t),
      created_at: j.created_at, assigned_at: j.assigned_at, en_route_at: j.en_route_at, arrived_at: j.arrived_at, done_at: j.done_at, cancelled_at: j.cancelled_at,
      company_phone: CONFIG.company_phone, company_name: CONFIG.company_name,
      location: liveFor(j)?.location ?? null, destination: liveFor(j)?.destination ?? null, eta: liveFor(j)?.eta ?? null,
      payment: payView(j),
      review: reviewCustomer(j),
      favorite: favoriteView(j),
    };
  }),
  checkPayments: (id) => run(() => {
    requireSession();
    const j = getJob(id);
    (j.payments || []).forEach((p) => { p.checked_at = now(); });   // the demo's simulated PayPal never changes on its own
    return detail(j);
  }),
  getSignals: () => run(() => { requireOwner(); return signalsOverview(); }),
  signalCount: () => run(() => { requireOwner(); return { open: signalsOverview().open }; }),
  reviewSignal: (kind, key, note) => run(() => {
    const u = requireOwner();
    const ov = signalsOverview();
    if (!(ov[kind] || []).some((r) => r.key === key)) fail(404, "That signal isn't open any more.");
    db.signalReviews = db.signalReviews || [];
    if (!db.signalReviews.some((r) => r.kind === kind && r.key === key)) db.signalReviews.push({ kind, key, note: (note || "").trim(), by: u.name, at: now() });
    return signalsOverview();
  }),
  saveFavorite: (token) => run(() => {
    const j = db.jobs.find((x) => x.tracking_token === token);
    if (!j) fail(404, "We couldn't find this request.");
    const t = techById(j.technician_id);
    if (j.status !== "done" || !t || !t.active) fail(409, "You can save a technician as your favorite once your job is done.");
    db.favorites = (db.favorites || []).filter((f) => f.customer_phone !== j.customer_phone);
    db.favorites.push({ customer_phone: j.customer_phone, technician_id: t.id, job_id: j.id });
    log(j, "Customer", "note", `The customer saved ${t.name} as their favorite technician.`);
    return favoriteView(j);
  }),
  removeFavorite: (token) => run(() => {
    const j = db.jobs.find((x) => x.tracking_token === token);
    if (!j) fail(404, "We couldn't find this request.");
    if ((db.favorites || []).some((f) => f.customer_phone === j.customer_phone)) {
      db.favorites = db.favorites.filter((f) => f.customer_phone !== j.customer_phone);
      log(j, "Customer", "note", "The customer removed their favorite technician.");
    }
    return favoriteView(j);
  }),
  favoriteLookup: (phone) => run(() => {
    requireSession();
    let number;
    try { number = normalizePhone(phone); } catch { return { favorite: null }; }
    const f = (db.favorites || []).find((x) => x.customer_phone === number);
    const t = f && techById(f.technician_id);
    return { favorite: t ? { id: t.id, name: t.name, active: t.active } : null };
  }),
  rateJob: (token, data) => run(() => {
    const j = db.jobs.find((x) => x.tracking_token === token);
    if (!j) fail(404, "We couldn't find this request.");
    if (j.status !== "done") fail(409, "You can rate the service once the job is done.");
    if (j.review) fail(409, "You already rated this job. Thank you!");
    if (!(data.stars >= 1 && data.stars <= 5)) fail(422, "Choose 1 to 5 stars.");
    const tags = [...new Set(data.tags || [])];
    if (tags.some((t) => !GOOD_TAGS.includes(t) && !BAD_TAGS.includes(t))) fail(422, "Unknown tag.");
    if ((data.comment || "").length > 500) fail(422, "Keep the comment under 500 characters.");
    const tipCents = Number(data.tip_cents || 0);
    if (tipCents && !(tipCents >= 100 && tipCents <= 50000)) fail(422, "A tip is between $1 and $500.");
    db.seq.review = (db.seq.review || 0) + 1;
    j.review = { id: db.seq.review, technician_id: j.technician_id, technician_name: j.technician_name, stars: data.stars, tags,
      comment: (data.comment || "").trim(), hidden: false, created_at: now() };
    let text = `Customer rated ${data.stars} star${data.stars > 1 ? "s" : ""}`;
    if (tags.length) text += ` (${tags.map((t) => TAG_LABELS[t]).join(", ")})`;
    if (j.review.comment) text += `: "${j.review.comment.slice(0, 200)}"`;
    log(j, "Customer", "review", `${text}.`);
    if (tipCents) {
      j.tip_cents = tipCents;
      log(j, "Customer", "note", `Added a $${money(tipCents)} tip for ${j.technician_name.split(" ")[0]} (100% to the technician), to be paid by PayPal.`);
    }
    return reviewCustomer(j);
  }),
  listReviews: (show = "all") => run(() => {
    requireSession();
    let rs = allReviews().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    if (show === "call") rs = rs.filter((r) => r.stars <= 2 && !r.followed_up_at);
    if (show === "low") rs = rs.filter((r) => r.stars <= 2);
    return { reviews: rs.map(reviewRow), needs_call: allReviews().filter((r) => r.stars <= 2 && !r.followed_up_at).length, tag_labels: TAG_LABELS };
  }),
  reviewsAttention: () => run(() => { requireSession(); return { needs_call: allReviews().filter((r) => r.stars <= 2 && !r.followed_up_at).length }; }),
  reviewsSummary: () => run(() => {
    requireSession();
    const by = {};
    allReviews().forEach((r) => {
      const k = r.technician_id ?? `name:${r.technician_name}`;
      const t = (by[k] = by[k] || { technician_id: r.technician_id, name: r.technician_name, stars: [], tags: {} });
      t.stars.push(r.stars);
      r.tags.forEach((tag) => { t.tags[tag] = (t.tags[tag] || 0) + 1; });
    });
    const rows = Object.values(by).map((t) => ({ technician_id: t.technician_id, name: t.name, count: t.stars.length,
      average: Math.round((t.stars.reduce((a, b) => a + b, 0) / t.stars.length) * 10) / 10, low: t.stars.filter((x) => x <= 2).length, tags: t.tags }));
    rows.sort((a, b) => a.average - b.average || b.count - a.count);
    return { technicians: rows, tag_labels: TAG_LABELS };
  }),
  followUpReview: (id, note) => run(() => {
    const u = requireSession();
    const r = allReviews().find((x) => x.id === Number(id));
    if (!r) fail(404, "Review not found.");
    Object.assign(r.job.review, { followed_up_at: now(), followed_up_by: u.name, follow_up_note: (note || "").trim() });
    log(r.job, u.name, "note", `Called the customer about their rating.${note ? ` ${note.trim()}` : ""}`);
    return reviewRow({ ...r.job.review, job: r.job });
  }),
  setReviewHidden: (id, hidden) => run(() => {
    const u = requireSession();
    if (u.role !== "owner") fail(403, "Only the owner account can do this.");
    const r = allReviews().find((x) => x.id === Number(id));
    if (!r) fail(404, "Review not found.");
    r.job.review.hidden = !!hidden;
    return reviewRow({ ...r.job.review, job: r.job });
  }),
  payOrder: (token) => run(() => {
    const j = db.jobs.find((x) => x.tracking_token === token);
    if (!j) fail(404, "We couldn't find this request.");
    if (j.status !== "done") fail(409, "You can pay once the job is done.");
    const charge = nextCharge(j);
    if (!charge) fail(409, payStatus(j) === "paid" ? "This job has already been paid." : "There's no price for this job yet. Please call us.");
    const order = { order_id: `DEMO-${newToken().slice(0, 10).toUpperCase()}`, capture_id: null, status: "created", mode: "sandbox",
      kind: charge.kind, amount_cents: charge.total, tip_cents: charge.tip, payer_email: null, created_at: now(), completed_at: null };
    (j.payments = j.payments || []).push(order);
    return { order_id: order.order_id };
  }),
  payCapture: (token, orderId) => run(() => {
    const j = db.jobs.find((x) => x.tracking_token === token);
    const p = j && (j.payments || []).find((x) => x.order_id === orderId);
    if (!p) fail(404, "We couldn't find this payment.");
    if (p.status !== "completed") {
      Object.assign(p, { status: "completed", capture_id: `DEMO-CAP-${p.order_id.slice(5)}`, payer_email: "demo-buyer@example.com", completed_at: now() });
      const first = (j.technician_name || "the technician").split(" ")[0];
      const what = p.kind === "tip" ? `Tip of $${money(p.amount_cents)} for ${first}`
        : p.tip_cents ? `$${money(p.amount_cents)} (service $${money(p.amount_cents - p.tip_cents)} + tip $${money(p.tip_cents)} for ${first})` : `$${money(p.amount_cents)}`;
      log(j, "Customer (PayPal)", "payment", `Paid ${what} by PayPal (transaction ${p.capture_id}).`);
    }
    return payView(j);
  }),
  technicianTips: (id) => run(() => { requireSession(); getTech(id); return tipsFor(Number(id), true); }),
  recordTipPayout: (id, amountUsd, note) => run(() => {
    const u = requireSession();
    if (u.role !== "owner") fail(403, "Only the owner account can do this.");
    const t = getTech(id);
    const cents = Math.round(parseFloat(amountUsd) * 100);
    if (!(cents > 0)) fail(422, "Enter an amount greater than $0.");
    const owed = tipsFor(t.id).owed_cents;
    if (cents > owed) fail(409, `Only $${money(owed)} in tips is owed to ${t.name}.`);
    (db.tipPayouts = db.tipPayouts || []).push({ technician_id: t.id, amount_cents: cents, note: (note || "").trim(), paid_at: now(), recorded_by: u.name });
    audit(u, "tip_payout", t, `Paid out $${money(cents)} in tips${note ? ` (${note.trim()})` : ""}.`);
    return tipsFor(t.id, true);
  }),
  setJobAmount: (id, amountUsd) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    if (payStatus(j) === "paid") fail(409, "This job is already paid. Refund it in PayPal to change the amount.");
    let cents = null;
    if (amountUsd != null && amountUsd !== "") {
      cents = Math.round(parseFloat(amountUsd) * 100);
      if (!(cents > 0 && cents <= 10000000)) fail(422, "Enter an amount greater than $0.");
    }
    const before = amountDue(j);
    j.amount_cents = cents;
    const after = amountDue(j);
    if (before !== after) log(j, u.name, "note", `Amount changed from $${money(before)} to $${money(after)}${cents == null ? " (back to the service price)" : ""}.`);
    return detail(j);
  }),
  sendTechLocation: (token, pos) => run(() => {
    const t = db.technicians.find((x) => x.access_token === token && x.active);
    if (!t) fail(404, "This link is no longer active. Ask dispatch for a new one.");
    if (!(pos.lat >= -90 && pos.lat <= 90 && pos.lon >= -180 && pos.lon <= 180)) fail(422, "That isn't a real position.");
    if (!db.jobs.some((j) => j.technician_id === t.id && j.status === "en_route")) fail(409, "Location is shared only while you're on the way to a job.");
    db.locations = db.locations || {};
    db.locations[t.id] = { lat: pos.lat, lon: pos.lon, accuracy_m: pos.accuracy ?? null, heading: pos.heading ?? null, updated_at: now() };
    return { ok: true };
  }),
  getLocations: () => run(() => {
    requireSession();
    const rows = db.jobs.filter((j) => j.status === "en_route").map((j) => {
      const t = techById(j.technician_id);
      const live = liveFor(j);
      return {
        job: { id: j.id, code: j.code, customer_name: j.customer_name, address: j.address, area: areaOf(j.zip_code), en_route_at: j.en_route_at },
        technician: t ? { id: t.id, name: t.name, photo_url: t.photo_url } : null,
        location: live?.location ?? null, destination: live?.destination ?? null, eta: live?.eta ?? null,
      };
    });
    return { on_the_way: rows, maps_key: null };
  }),

  login: (email, password) => run(() => {
    if (email.trim().toLowerCase() !== "ernesto@miamirescue247.com" || password !== "pilot2026") fail(401, "Email or password is incorrect.");
    db.session = { id: 1, name: "Ernesto Oliva", email: "ernesto@miamirescue247.com", role: "owner" };
    return db.session;
  }),
  logout: () => run(() => { db.session = null; return { ok: true }; }),
  me: () => run(() => requireSession()),

  listJobs: (params = {}) => run(() => {
    requireSession();
    const since = Date.now() - (Number(params.days ?? 2)) * 86400000;
    const q = (params.q || "").trim().toLowerCase();
    let rows = db.jobs.filter((j) => !["done", "cancelled"].includes(j.status) || new Date(j.updated_at).getTime() >= since);
    if (q) rows = db.jobs.filter((j) => [j.code, j.customer_name, j.customer_phone, j.address].some((v) => v.toLowerCase().includes(q)));
    return rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).map(jobOut);
  }),
  getJob: (id) => run(() => { requireSession(); return detail(getJob(id)); }),
  createJob: (data) => run(() => { const u = requireSession(); const j = createJob(data, "phone", u.name); tryAutoAssign(j); return detail(j); }),
  updateJob: (id, data) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    const changes = [];
    if (data.service_code && data.service_code !== j.service_code) {
      const s = serviceOf(data.service_code);
      validate(s, "Unknown service.");
      const tech = techById(j.technician_id);
      if (tech && ACTIVE.includes(j.status)) {
        const r = check(tech, s.trade);
        if (r.hard_block) {
          log(j, u.name, "blocked", `Service change to ${s.name_en} refused. ${r.reason}`);
          failKeep(409, `${r.reason} Reassign the job first.`);
        }
      }
      j.service_code = s.code;
      j.trade = s.trade;
      changes.push(`service → ${s.name_en}`);
    }
    if (data.name != null) { validate(data.name.trim(), "Enter the customer's name."); j.customer_name = data.name.trim(); changes.push("name"); }
    if (data.phone != null) { j.customer_phone = normalizePhone(data.phone); changes.push("phone"); }
    if (data.street != null || data.unit != null || data.zip_code != null) {
      setAddress(j, data.street ?? j.street, data.unit ?? j.unit, data.zip_code ?? j.zip_code, false);
      changes.push("address");
    }
    if (data.description != null) { j.description = data.description.trim(); changes.push("description"); }
    if (data.language != null) { j.language = data.language; changes.push("language"); }
    if (data.dispatcher_notes != null) { j.dispatcher_notes = data.dispatcher_notes.trim(); changes.push("notes for technician"); }
    if (changes.length) { j.updated_at = now(); log(j, u.name, "edited", `Updated ${changes.join(", ")}.`); }
    return detail(j);
  }),
  assignJob: (id, technicianId, allowMismatch = false) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    if (["done", "cancelled"].includes(j.status)) fail(409, "This job is closed. Reopen it before assigning.");
    const tech = getTech(technicianId);
    const r = check(tech, j.trade);
    if (r.hard_block) {
      log(j, u.name, "blocked", `Assignment to ${tech.name} refused. ${r.reason}`);
      failKeep(409, r.reason);
    }
    if (r.needs_confirm && !allowMismatch) fail(409, `${r.reason} Confirm to assign anyway.`);
    const prev = techById(j.technician_id);
    j.technician_id = tech.id;
    j.technician_name = tech.name;
    holdJob(j);
    applyStatus(j, "assigned");
    let text = `Assigned to ${tech.name}`;
    if (prev && prev.id !== tech.id) text += ` (reassigned from ${prev.name})`;
    text += r.needs_confirm ? ". Trade not on file, confirmed by dispatcher." : ".";
    log(j, u.name, "assigned", text);
    return detail(j);
  }),
  unassignJob: (id) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    if (!ACTIVE.includes(j.status)) fail(409, "Only open, assigned jobs can be unassigned.");
    const name = techById(j.technician_id)?.name ?? "technician";
    j.technician_id = null;
    j.technician_name = null;
    holdJob(j);
    applyStatus(j, "new");
    log(j, u.name, "unassigned", `Removed ${name}. Job is back to New, held for manual assignment.`);
    return detail(j);
  }),
  setJobStatus: (id, status, reason) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    if (status === "new" && j.technician_id) fail(409, "Unassign the technician to move the job back to New.");
    const tech = techById(j.technician_id);
    if (ACTIVE.includes(status) && tech) {
      const r = check(tech, j.trade);
      if (r.hard_block) fail(409, `${r.reason} Assign a licensed technician.`);
    }
    const old = j.status;
    applyStatus(j, status, reason);
    let text = `Status ${STATUS_LABELS[old]} → ${STATUS_LABELS[status]}`;
    if (status === "cancelled" && reason) text += `. Reason: ${reason.trim()}`;
    log(j, u.name, "status", `${text}.`);
    if (["done", "cancelled", "new"].includes(status)) runWaiting();
    return detail(j);
  }),
  notifyHandled: (id) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    if (j.notify_problem) { log(j, u.name, "note", `Handled: ${j.notify_problem}.`); j.notify_problem = null; }
    return detail(j);
  }),
  confirmAddress: (id) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    j.address_verified = true;
    j.address_note = `Confirmed with the customer by ${u.name}.`;
    log(j, u.name, "address", "Address confirmed with the customer.");
    return detail(j);
  }),
  addNote: (id, text) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    validate(text.trim(), "Write a note first.");
    log(j, u.name, "note", text.trim());
    return detail(j);
  }),
  logWhatsapp: (id, target) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    const who = target === "customer" ? "customer" : techById(j.technician_id)?.name ?? "technician";
    log(j, u.name, "whatsapp_manual", `Opened WhatsApp to send the message to ${who}.`);
    return detail(j);
  }),

  listTechnicians: () => run(() => {
    requireSession();
    const techs = [...db.technicians].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
    return { technicians: techs.map(techOut), license_types: LICENSE_TYPES, dbpr_url: DBPR_URL,
      // The demo has no mirror of Florida's data, so it says so rather than implying a check ran.
      dbpr: { on: false, checked_at: null, licenses: 0 },
      can_verify: db.session.role === "owner" };
  }),
  createTechnician: (data) => run(() => {
    requireSession();
    validate((data.name || "").trim(), "Enter the technician's name.");
    validate(data.trades?.length, "Pick at least one trade.");
    db.seq.tech += 1;
    const t = { id: db.seq.tech, name: data.name.trim(), phone: normalizePhone(data.phone), trades: [...new Set(data.trades)].sort(), photo_url: null, active: true, access_token: newToken(), licenses: [],
      areas: [...new Set(data.areas || [])].sort(), available: true };
    audit(db.session, "tech_added", t, `Added ${t.name} (${t.phone}), trades: ${t.trades.join(", ")}.`);
    db.technicians.push(t);
    return techOut(t);
  }),
  updateTechnician: (id, data) => run(() => {
    requireSession();
    const t = getTech(id);
    if (data.name != null) t.name = data.name.trim();
    if (data.phone != null) t.phone = normalizePhone(data.phone);
    if (data.trades != null) { validate(data.trades.length, "Pick at least one trade."); t.trades = [...new Set(data.trades)].sort(); }
    if (data.active === false && t.active && activeCount(t.id)) fail(409, `${t.name} still has open jobs. Reassign or close them first.`);
    if (data.active != null) t.active = data.active;
    if (data.areas != null) {
      const bad = data.areas.filter((a) => !CONFIG.areas.includes(a));
      if (bad.length) fail(422, `Unknown county: ${bad.join(", ")}.`);
      t.areas = [...new Set(data.areas)].sort();
    }
    if (data.available != null) t.available = data.available;
    runWaiting();
    return techOut(t);
  }),
  uploadTechPhoto: async (id, file) => {
    requireSession();
    const t = getTech(id);
    t.photo_url = await readImage(file);
    return run(() => techOut(t));
  },
  regenerateTechLink: (id) => run(() => { requireSession(); const t = getTech(id); t.access_token = newToken(); t.pairing_code = null; t.pairing_expires_at = null; return techOut(t); }),
  techPairingCode: (id) => run(() => {
    requireSession();
    const t = getTech(id);
    const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    // Replaces any code they were holding, as the server does.
    t.pairing_code = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    t.pairing_expires_at = new Date(Date.now() + 15 * 60000).toISOString();
    return { code: `${t.pairing_code.slice(0, 4)}-${t.pairing_code.slice(4)}`, expires_at: t.pairing_expires_at, minutes: 15 };
  }),
  pairTech: (raw) => run(() => {
    const code = String(raw || "").toUpperCase().replace(/[^2-9A-HJ-NP-Z]/g, "");
    const t = db.technicians.find((x) => x.pairing_code && x.pairing_code === code);
    if (!t || !t.active || !t.pairing_expires_at || new Date(t.pairing_expires_at) <= new Date()) {
      fail(404, "That code is wrong or has expired. Ask dispatch for a new one.");
    }
    t.pairing_code = null;          // single use
    t.pairing_expires_at = null;
    return { token: t.access_token, name: t.name };
  }),
  addLicense: (techId, data) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    const lic = normalizeLicense(data);
    uniqueNumber(lic.number);
    db.seq.lic += 1;
    const l = { id: db.seq.lic, ...lic, verified_at: null, verified_by: null };
    t.licenses.push(l);
    if (!t.trades.includes(data.trade)) t.trades = [...t.trades, data.trade].sort();
    audit(u, "license_added", t, `Added ${describeLicense(l)}. Not verified yet.`);
    return techOut(t);
  }),
  updateLicense: (techId, licId, data) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    const l = t.licenses.find((x) => x.id === Number(licId));
    if (!l) fail(404, "License not found.");
    const lic = normalizeLicense(data);
    uniqueNumber(lic.number, l.id);
    const before = describeLicense(l);
    Object.assign(l, lic);
    if (describeLicense(l) === before) return techOut(t);
    l.verified_at = null; l.verified_by = null;   // any change needs verifying again
    assertActiveJobsCovered(t);
    audit(u, "license_changed", t, `Changed ${before} → ${describeLicense(l)}. Needs verifying again.`);
    return techOut(t);
  }),
  deleteJob: (id, password) => run(() => {
    const u = ownerWithPassword(password);
    const j = getJob(id);
    if (j.status !== "cancelled") fail(409, "Only cancelled jobs can be deleted.");
    if (j.review) fail(409, "This job has a customer rating, so it's kept with the technician's record. It stays in Closed.");
    if ((j.payments || []).length) fail(409, "This job has payment records, so it's kept for the books. It stays in Closed.");
    db.audit = db.audit || [];
    db.audit.push({ at: now(), actor: u.name, action: "job_deleted", technician_id: null, detail: `Deleted cancelled job ${j.code} (${j.customer_name}, ${j.address}).` });
    db.jobs = db.jobs.filter((x) => x.id !== j.id);
    return { ok: true };
  }),
  listCompanyLicenses: () => run(() => {
    const u = requireSession();
    return { company_licenses: (db.companies || []).map((c) => companyOut(c, true)), license_types: LICENSE_TYPES,
      dbpr_url: DBPR_URL, dbpr: { on: false, checked_at: null, licenses: 0 }, can_verify: u.role === "owner" };
  }),
  addCompanyLicense: (data) => run(() => {
    const u = requireSession();
    validate((data.company_name || "").trim().length >= 2, "Enter the company's name.");
    const lic = normalizeLicense(data);
    const other = (db.companies || []).find((c) => c.number === lic.number);
    if (other) fail(409, `${lic.number} is already on file for ${other.company_name}. Add the technician to it instead.`);
    db.companies = db.companies || [];
    db.seq.company = (db.seq.company || 0) + 1;
    const c = { id: db.seq.company, company_name: data.company_name.trim(), ...lic, verified_at: null, verified_by: null };
    db.companies.push(c);
    db.audit.push({ at: now(), actor: u.name, action: "company_license_added", technician_id: null, detail: `Added ${c.company_name}'s ${describeLicense(c)}. Not verified yet.` });
    return companyOut(c, true);
  }),
  updateCompanyLicense: (id, data) => run(() => {
    const u = requireSession();
    const c = (db.companies || []).find((x) => x.id === Number(id));
    if (!c) fail(404, "Company license not found.");
    const lic = normalizeLicense(data);
    const other = db.companies.find((x) => x.number === lic.number && x.id !== c.id);
    if (other) fail(409, `${lic.number} is already on file for ${other.company_name}.`);
    const before = `${c.company_name} ${describeLicense(c)}`;
    Object.assign(c, { company_name: data.company_name.trim(), ...lic });
    if (`${c.company_name} ${describeLicense(c)}` === before) return companyOut(c, true);
    c.verified_at = null; c.verified_by = null;
    db.technicians.filter((t) => (t.company_license_ids || []).includes(c.id)).forEach(assertActiveJobsCovered);
    db.audit.push({ at: now(), actor: u.name, action: "company_license_changed", technician_id: null, detail: `Changed ${before}. Needs verifying again.` });
    return companyOut(c, true);
  }),
  verifyCompanyLicense: (id) => run(() => {
    const u = requireSession();
    if (u.role !== "owner") fail(403, "Only the owner account can do this.");
    const c = (db.companies || []).find((x) => x.id === Number(id));
    if (!c) fail(404, "Company license not found.");
    if (c.expires_on < todayMiami()) fail(409, "This license has expired. Update it with the renewed license from DBPR.");
    c.verified_at = now(); c.verified_by = u.name;
    db.audit.push({ at: now(), actor: u.name, action: "company_license_verified", technician_id: null, detail: `Verified ${c.company_name}'s ${describeLicense(c)} on DBPR.` });
    runWaiting();
    return companyOut(c, true);
  }),
  deleteCompanyLicense: (id) => run(() => {
    const u = requireSession();
    const c = (db.companies || []).find((x) => x.id === Number(id));
    if (!c) fail(404, "Company license not found.");
    const covered = db.technicians.filter((t) => (t.company_license_ids || []).includes(c.id));
    covered.forEach((t) => { t.company_license_ids = t.company_license_ids.filter((x) => x !== c.id); });
    covered.forEach(assertActiveJobsCovered);
    covered.forEach((t) => audit(u, "coverage_removed", t, `No longer covered by ${c.company_name}'s ${c.number} (company license removed).`));
    db.companies = db.companies.filter((x) => x.id !== c.id);
    return { ok: true };
  }),
  addCoverage: (techId, companyLicenseId) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    const c = (db.companies || []).find((x) => x.id === Number(companyLicenseId));
    if (!c) fail(404, "Company license not found.");
    t.company_license_ids = t.company_license_ids || [];
    if (!t.company_license_ids.includes(c.id)) {
      t.company_license_ids.push(c.id);
      if (!t.trades.includes(c.trade)) t.trades = [...t.trades, c.trade].sort();
      audit(u, "coverage_added", t, `Covered by ${c.company_name}'s ${describeLicense(c)}.`);
    }
    runWaiting();
    return techOut(t);
  }),
  removeCoverage: (techId, companyLicenseId) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    const c = (db.companies || []).find((x) => x.id === Number(companyLicenseId));
    if (c && (t.company_license_ids || []).includes(c.id)) {
      t.company_license_ids = t.company_license_ids.filter((x) => x !== c.id);
      assertActiveJobsCovered(t);
      audit(u, "coverage_removed", t, `No longer covered by ${c.company_name}'s ${c.number}.`);
    }
    return techOut(t);
  }),
  addCard: (techId, data) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    validate((data.number || "").trim().length >= 3, "Enter the card number.");
    validate(/^\d{4}-\d{2}-\d{2}$/.test(data.expires_on || ""), "Enter the expiry date printed on the card.");
    if (data.expires_on > addDays(todayMiami(), 1500)) fail(422, "Use the expiry date printed on the card.");
    const number = data.number.trim().toUpperCase();
    t.cards = t.cards || [];
    if (t.cards.some((c) => c.number === number && c.trade === data.trade)) fail(409, "That card is already on file for this technician.");
    db.seq.card = (db.seq.card || 0) + 1;
    t.cards.push({ id: db.seq.card, county: (data.county || "Miami-Dade").trim(), trade: data.trade, number, expires_on: data.expires_on });
    audit(u, "card_added", t, `Added ${data.county || "Miami-Dade"} ${tradeLabel(data.trade)} journeyman card ${number}, expires ${data.expires_on}.`);
    return techOut(t);
  }),
  deleteCard: (techId, cardId) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    const card = (t.cards || []).find((c) => c.id === Number(cardId));
    if (!card) fail(404, "Card not found.");
    t.cards = t.cards.filter((c) => c.id !== card.id);
    audit(u, "card_removed", t, `Removed ${card.county} ${tradeLabel(card.trade)} journeyman card ${card.number}.`);
    return techOut(t);
  }),
  deleteTechnician: (id, password) => run(() => {
    const u = ownerWithPassword(password);
    const t = getTech(id);
    if (t.active) fail(409, "Deactivate the technician first.");
    audit(u, "tech_deleted", t, `Deleted ${t.name} (${t.phone}) with ${t.licenses.length} license(s).`);
    db.jobs.forEach((j) => { if (j.technician_id === t.id) j.technician_id = null; });
    db.technicians = db.technicians.filter((x) => x.id !== t.id);
    return { ok: true };
  }),
  verifyLicense: (techId, licId) => run(() => {
    const u = requireSession();
    if (u.role !== "owner") fail(403, "Only the owner account can do this.");
    const t = getTech(techId);
    const l = t.licenses.find((x) => x.id === Number(licId));
    if (!l) fail(404, "License not found.");
    if (l.expires_on < todayMiami()) fail(409, "This license has expired. Update it with the renewed license from DBPR.");
    l.verified_at = now(); l.verified_by = u.name;
    audit(u, "license_verified", t, `Verified ${describeLicense(l)} on DBPR.`);
    runWaiting();
    return techOut(t);
  }),
  techHistory: (techId) => run(() => {
    requireSession();
    return (db.audit || []).filter((h) => h.technician_id === Number(techId)).slice().reverse();
  }),
  deleteLicense: (techId, licId) => run(() => {
    const u = requireSession();
    const t = getTech(techId);
    const l = t.licenses.find((x) => x.id === Number(licId));
    if (!l) fail(404, "License not found.");
    t.licenses = t.licenses.filter((x) => x.id !== Number(licId));
    assertActiveJobsCovered(t);
    audit(u, "license_removed", t, `Removed ${describeLicense(l)}.`);
    return techOut(t);
  }),

  techPushSubscribe: () => run(() => ({ ok: true })),
  techPushUnsubscribe: () => run(() => ({ ok: true })),
  techPushTest: () => run(() => ({ phones: 0 })),
  pushSubscribe: () => run(() => ({ ok: true })),
  pushUnsubscribe: () => run(() => ({ ok: true })),
  pushTest: () => run(() => ({ phones: 0 })),
  getTechJobs: (token) => run(() => {
    const t = db.technicians.find((x) => x.access_token === token);
    if (!t || !t.active) fail(404, "This link is no longer active. Ask dispatch for a new one.");
    const since = Date.now() - 18 * 3600000;
    const jobs = db.jobs
      .filter((j) => j.technician_id === t.id && (ACTIVE.includes(j.status) || (j.status === "done" && new Date(j.done_at).getTime() >= since)))
      .sort((a, b) => (a.assigned_at > b.assigned_at ? 1 : -1))
      .map(techJob);
    return { reputation: reputation(t.id), tips: tipsFor(t.id), favorites: favoriteCount(t.id), technician: { name: t.name, photo_url: t.photo_url, trades: t.trades, available: t.available !== false, areas: t.areas || [] },
      company_phone: CONFIG.company_phone, jobs };
  }),
  setTechJobStatus: (token, jobId, status) => run(() => {
    const t = db.technicians.find((x) => x.access_token === token);
    if (!t || !t.active) fail(404, "This link is no longer active. Ask dispatch for a new one.");
    const j = db.jobs.find((x) => x.id === Number(jobId));
    if (!j || j.technician_id !== t.id) fail(404, "This job is no longer assigned to you.");
    if (j.status === status) return techJob(j);
    if (TECH_NEXT[j.status] !== status) fail(409, `This job is ${STATUS_LABELS[j.status]}. Refresh to see the latest.`);
    applyStatus(j, status);
    log(j, t.name, "status", `Technician: ${STATUS_LABELS[status]}.`);
    if (status === "done") runWaiting();
    return techJob(j);
  }),
  setTechAvailability: (token, available) => run(() => {
    const t = db.technicians.find((x) => x.access_token === token);
    if (!t || !t.active) fail(404, "This link is no longer active. Ask dispatch for a new one.");
    t.available = !!available;
    if (t.available) runWaiting();
    return { available: t.available };
  }),
  getDispatchSettings: () => run(() => { requireSession(); return dispatchView(); }),
  updateDispatchSettings: (data) => run(() => {
    requireSession();
    if (data.max_open_jobs != null && !(data.max_open_jobs >= 1 && data.max_open_jobs <= 5)) fail(422, "Choose 1 to 5 open jobs.");
    Object.assign(dispatchCfg(), Object.fromEntries(Object.entries(data).filter(([, v]) => v != null)));
    runWaiting();
    return dispatchView();
  }),
  releaseToAuto: (id) => run(() => {
    const u = requireSession();
    const j = getJob(id);
    if (j.status !== "new") fail(409, "Only jobs waiting for a technician can go back to auto-assign.");
    if (!dispatchCfg().on) fail(409, "Auto-dispatch is off. Turn it on first.");
    j.auto_hold = false;
    log(j, u.name, "note", "Released to auto-dispatch.");
    tryAutoAssign(j);
    return detail(j);
  }),
};

function techJob(j) {
  const q = encodeURIComponent(j.address);
  return {
    id: j.id, code: j.code, status: j.status, next_status: TECH_NEXT[j.status] ?? null,
    customer_name: j.customer_name, customer_phone: j.customer_phone, address: j.address,
    apple_maps_url: `https://maps.apple.com/?daddr=${q}`,
    google_maps_url: `https://www.google.com/maps/dir/?api=1&destination=${q}`,
    service: serviceOf(j.service_code), trade: j.trade, description: j.description, dispatcher_notes: j.dispatcher_notes,
    assigned_at: j.assigned_at, done_at: j.done_at,
  };
}
