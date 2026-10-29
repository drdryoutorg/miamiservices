// Customer form rules. Same rules as the server (backend/app/utils.py, address.py);
// used by the request form and by the test runner, so both check the exact same code.

export function usPhoneOk(raw, international = false) {
  const text = (raw || "").trim();
  const d = text.replace(/\D/g, "");
  let n;
  if (text.startsWith("+")) n = d;
  else if (d.length === 10) n = `1${d}`;
  else if (d.length === 11 && d.startsWith("1")) n = d;
  else n = d;
  // Real, dialable US number: no 0/1 at the start of the area code or exchange, no N11 codes,
  // and no 555 exchange (555-0100 to 555-0199 are fictional numbers used in films and examples).
  if (n.startsWith("1")) return /^1[2-9](?!11)\d{2}(?!555|[2-9]11)[2-9]\d{6}$/.test(n);
  return international && n.length >= 10 && n.length <= 15;
}

export const streetOk = (s) => /^\d+[A-Za-z]?(-\w+)?\s+\S/.test((s || "").trim());
export const zipOk = (z) => /^\d{5}(-\d{4})?$/.test((z || "").trim());

// Returns the fields that are wrong: { phone: true, street: true, ... }
export function requestErrors(f, config) {
  const e = {};
  if (!f.service_code) e.service_code = true;
  if (!(f.name || "").trim()) e.name = true;
  if (!usPhoneOk(f.phone, !!config?.international_phones)) e.phone = true;
  if (!streetOk(f.street)) e.street = true;
  if (!zipOk(f.zip_code)) e.zip_code = true;
  if ((f.description || "").trim().length < 3) e.description = true;
  return e;
}
