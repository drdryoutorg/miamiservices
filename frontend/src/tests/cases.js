// Every scenario from the manual test tables, as automated checks.
// Each case: id, section, name (what is tried), expect (what should happen), run(t).
// "only" limits a case to one environment when the other can't simulate it.

import { requestErrors, streetOk, usPhoneOk, zipOk } from "../lib/validation";
import { todayMiami } from "../lib/format";

const BASE = {
  service_code: "ac-repair", name: "Maria Lopez", phone: "305 555 0142", street: "111 NW 1st St",
  unit: "", zip_code: "33128", description: "AC not cooling", language: "en", website: "",
};
const req = (over = {}) => ({ ...BASE, ...over });

function days(n) {
  const d = new Date(`${todayMiami()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const digits7 = () => String(1000000 + Math.floor(Math.random() * 8999999));
const tokenOf = (url) => url.split("/").pop();

async function findJob(t, name) {
  const rows = await t.api.listJobs({ q: name });
  const job = rows.find((j) => j.customer_name === name);
  t.ok(job, `Job for "${name}" not found on the board`);
  return job;
}

async function makeTech(t, trades = ["electrical"], name) {
  return t.accepts(t.api.createTechnician({ name: name || t.unique("Tech "), phone: "305 555 0111", trades }));
}

async function addLicense(t, tech, { trade = "electrical", code = "EC", expires = days(365), verify = true, number } = {}) {
  const num = number || `${code}${digits7()}`;
  let out = await t.accepts(t.api.addLicense(tech.id, { trade, license_type: code, number: num, expires_on: expires }));
  const lic = out.licenses.find((l) => l.number === num);
  if (verify) out = await t.accepts(t.api.verifyLicense(tech.id, lic.id));
  return { tech: out, lic: out.licenses.find((l) => l.number === num) };
}

async function phoneJob(t, service = "electrical", over = {}) {
  return t.accepts(t.api.createJob({
    name: t.unique("Customer "), phone: "305 555 0142", street: "123 SW 8th St", unit: "", zip_code: "33130",
    service_code: service, description: "test", language: "en", dispatcher_notes: "", ...over,
  }));
}

// Checks the form's own rule and the server's answer for one bad value.
function formAndServer(field, value, serverMatch, check) {
  return async (t) => {
    t.ok(check(value), `The form would let "${value}" through`);
    return t.rejects(t.api.createRequest(req({ name: t.unique("Form "), [field]: value })), serverMatch);
  };
}

// Auto-dispatch cases work in Lee County (no demo technician covers it) and always switch
// auto-assign off again, so they can't affect any other case.
async function withAuto(t, fn) {
  const made = [];
  try {
    await t.accepts(t.api.updateDispatchSettings({ on: true, max_open_jobs: 1 }));
    return await fn(made);
  } finally {
    await t.api.updateDispatchSettings({ on: false }).catch(() => {});
    for (const id of made) await t.api.updateTechnician(id, { available: false }).catch(() => {});
  }
}
async function leeTech(t, made, trades = ["water"]) {
  const tech = await makeTech(t, trades);
  await t.accepts(t.api.updateTechnician(tech.id, { areas: ["Lee"] }));
  made.push(tech.id);
  return tech;
}
const leeJob = (t, service = "water-damage") => phoneJob(t, service, { zip_code: "33901" });
async function finishJob(t, tech, jobId) {
  for (const st of ["en_route", "arrived", "done"]) await t.accepts(t.api.setTechJobStatus(tokenOf(tech.link), jobId, st));
}

export const CASES = [
  // ---------------------------------------------------------------- Phone
  ...[
    ["+923052544605", "Pakistan number (from your screenshot)"],
    ["+52 55 1234 5678", "Mexico number"],
    ["03052544605", "Local format from abroad"],
    ["911 555 0142", "911 isn't an area code"],
    ["123 555 0142", "Area code starting with 1"],
    ["305 155 0142", "Exchange starting with 1"],
    ["305 555 014", "Only 9 digits"],
    ["abc", "Letters"],
  ].map(([phone, name], i) => ({
    id: `P${i + 1}`, section: "Request form: phone", name: `${name}: ${phone}`,
    expect: "Refused: \u201cEnter a real US phone number\u2026\u201d (form and server)",
    run: formAndServer("phone", phone, /US phone number|^422/, (v) => !usPhoneOk(v)),
  })),
  ...[
    ["305-210-4417", "Dashes"], ["(305) 210-4417", "Brackets"], ["1 305 210 4417", "Leading 1"], ["+1 305 210 4417", "+1"],
  ].map(([phone, name], i) => ({
    id: `P${i + 9}`, section: "Request form: phone", name: `${name}: ${phone}`,
    expect: "Accepted and saved as +13052104417",
    run: async (t) => {
      t.ok(usPhoneOk(phone), "The form refuses it");
      const name2 = t.unique("Phone ");
      await t.accepts(t.api.createRequest(req({ name: name2, phone })));
      const job = await findJob(t, name2);
      t.ok(job.customer_phone === "+13052104417", `Saved as ${job.customer_phone}`);
      return `Saved as ${job.customer_phone}`;
    },
  })),

  ...[
    ["305 555 0100", "Placeholder number (the one in your screenshot)"],
    ["(786) 555-1212", "555 directory number"],
    ["305 911 4567", "911 as the exchange"],
  ].map(([phone, name], i) => ({
    id: `P${i + 13}`, section: "Request form: phone", name: `${name}: ${phone}`,
    expect: "Refused: \u201cEnter a real US phone number\u2026\u201d",
    run: async (t) => {
      t.ok(!usPhoneOk(phone), `The form would let "${phone}" through`);
      const r = await t.realPhoneRules(() => t.rejects(t.api.createRequest(req({ name: t.unique("Fake "), phone })), /real US phone number/));
      return r ?? "Form refuses it. Server refusal: backend test test_placeholder_and_undialable_numbers_refused (this run allows test numbers)";
    },
  })),

  // ---------------------------------------------------------------- Street
  ...[
    ["SW 8th St", "No house number (from your screenshot)"], ["8th St", "Street name only"],
    ["12", "Just a number"], ["Brickell Ave 123", "Number at the end"],
  ].map(([street, name], i) => ({
    id: `S${i + 1}`, section: "Request form: street", name: `${name}: \u201c${street}\u201d`,
    expect: "Refused: \u201cStart with the house or building number\u2026\u201d",
    run: formAndServer("street", street, /house or building number|^422/, (v) => !streetOk(v)),
  })),
  {
    id: "S5", section: "Request form: street", name: "Unit letter: \u201c1450-A Brickell Bay Dr\u201d, ZIP 33131",
    expect: "Accepted",
    run: async (t) => {
      t.ok(streetOk("1450-A Brickell Bay Dr"), "The form refuses it");
      await t.accepts(t.api.createRequest(req({ name: t.unique("Unit "), street: "1450-A Brickell Bay Dr", zip_code: "33131" })));
    },
  },

  // ---------------------------------------------------------------- ZIP & service area
  ...[["", "Empty"], ["3313", "4 digits"], ["33l30", "Letter L instead of 1"]].map(([zip, name], i) => ({
    id: `Z${i + 1}`, section: "Request form: ZIP", name: `${name}: \u201c${zip}\u201d`,
    expect: "Refused (5-digit ZIP needed)",
    run: formAndServer("zip_code", zip, /^422/, (v) => !zipOk(v)),
  })),
  {
    id: "Z4", section: "Request form: ZIP", name: "ZIP+4: 33128-1234", expect: "Accepted, stored as 33128",
    run: async (t) => {
      const name = t.unique("Zip4 ");
      await t.accepts(t.api.createRequest(req({ name, zip_code: "33128-1234" })));
      const job = await findJob(t, name);
      t.ok(job.zip_code === "33128", `Stored as ${job.zip_code}`);
      return "Stored as 33128";
    },
  },
  // We serve Miami-Dade, Broward, Lee and Hillsborough (residential ZIPs only).
  ...[
    ["33401", "West Palm Beach (Palm Beach)"], ["34102", "Naples (Collier)"], ["33701", "St. Petersburg (Pinellas)"],
    ["33544", "Wesley Chapel (Pasco)"], ["33037", "Key Largo (Monroe)"], ["10001", "New York"],
    ["33101", "Miami PO-box-only ZIP"], ["33302", "Fort Lauderdale PO-box-only ZIP"],
  ].map(([zip, name], i) => ({
    id: `A${i + 1}`, section: "Service area", name: `${name}: ${zip}`,
    expect: "\u201cWe don't cover this ZIP\u201d (check and send both refuse)",
    run: async (t) => {
      const check = await t.accepts(t.api.checkAddress("123 Main St", zip));
      t.ok(check.in_area === false, "The address check says it's in the area");
      return t.rejects(t.api.createRequest(req({ name: t.unique("Area "), street: "123 Main St", zip_code: zip })), /out_of_area/);
    },
  })),
  ...[
    ["33130", "Miami"], ["33139", "Miami Beach"], ["33186", "Kendall"], ["33015", "Miami Gardens"], ["33195", "Miami (the ZIP added after the dataset check)"],
    ["33301", "Fort Lauderdale (Broward)"], ["33020", "Hollywood (Broward)"], ["33065", "Coral Springs (Broward)"],
    ["33901", "Fort Myers (Lee)"], ["33904", "Cape Coral (Lee)"],
    ["33602", "Tampa (Hillsborough)"], ["33511", "Brandon (Hillsborough)"],
  ].map(([zip, name], i) => ({
    id: `A${i + 9}`, section: "Service area", name: `${name}: ${zip}`, expect: "In the area, accepted",
    run: async (t) => {
      const check = await t.accepts(t.api.checkAddress("123 Main St", zip));
      t.ok(check.in_area === true, "The address check says it's outside the area");
      await t.accepts(t.api.createRequest(req({ name: t.unique("Area "), street: "123 Main St", zip_code: zip })));
    },
  })),
  {
    id: "A21", section: "Service area", name: "A request in Tampa (33602) on the dispatch board", expect: "The job shows its county: Hillsborough",
    run: async (t) => {
      const name = t.unique("Tampa ");
      await t.accepts(t.api.createRequest(req({ name, street: "123 Main St", zip_code: "33602" })));
      const job = await findJob(t, name);
      t.ok(job.area === "Hillsborough", `Shows ${job.area}`);
      return "Shows Hillsborough";
    },
  },

  // ---------------------------------------------------------------- Address lookup
  {
    id: "L1", section: "Address lookup", name: "Real address: 111 NW 1st St, 33128",
    expect: "Accepted, address verified on the board",
    run: async (t) => {
      const name = t.unique("Real ");
      await t.accepts(t.api.createRequest(req({ name })));
      const job = await findJob(t, name);
      t.ok(job.address_verified === true, `Address status: ${job.address_verified}`);
      return "Verified";
    },
  },
  ...[["9 Nowhere Ln"], ["123 Fakestreet Ave"]].map(([street], i) => ({
    id: `L${i + 2}`, section: "Address lookup", name: `Address that doesn't exist: ${street}, 33130`,
    expect: "Not found: customer refused and asked to call (no send anyway)",
    run: async (t) => {
      const check = await t.accepts(t.api.checkAddress(street, "33130"));
      t.ok(check.verified === false, `The address check says verified=${check.verified}`);
      t.ok(check.strict === true, "Strict mode is off");
      return t.rejects(t.api.createRequest(req({ name: t.unique("Fake "), street, zip_code: "33130" })), /address_not_found/);
    },
  })),
  {
    id: "L4", section: "Address lookup", name: "Real street, wrong ZIP: 1450 Brickell Bay Dr typed as 33130 (really 33131)",
    expect: "Accepted, the board notes the real ZIP",
    only: ["server"], skipWhy: "The demo can't know real ZIPs; checked against the server",
    run: async (t) => {
      const name = t.unique("Brickell ");
      await t.accepts(t.api.createRequest(req({ name, street: "1450 Brickell Bay Dr", zip_code: "33130" })));
      const job = await findJob(t, name);
      t.ok((job.address_note || "").includes("33131"), `Note: ${job.address_note}`);
      return job.address_note;
    },
  },
  {
    id: "L5", section: "Address lookup", name: "Lookup service down while a customer sends a request",
    expect: "Accepted anyway, marked \u201cAddress not checked\u201d",
    only: ["server"], skipWhy: "Outages can only be simulated on the server",
    run: async (t) => {
      const name = t.unique("Outage ");
      await t.accepts(t.api.createRequest(req({ name, street: "12 Outage Rd", zip_code: "33130" })));
      const job = await findJob(t, name);
      t.ok(job.address_verified === null, `Address status: ${job.address_verified}`);
      return "Accepted, not checked";
    },
  },

  // ---------------------------------------------------------------- Other form fields
  {
    id: "F1", section: "Request form: other fields", name: "Everything empty",
    expect: "One error for each of service, name, phone, street, ZIP, description",
    run: async (t) => {
      const errs = Object.keys(requestErrors({ service_code: "", name: "", phone: "", street: "", zip_code: "", description: "" }));
      t.ok(errs.length === 6, `Form flags: ${errs.join(", ")}`);
      return `Form flags: ${errs.join(", ")}`;
    },
  },
  {
    id: "F2", section: "Request form: other fields", name: "Name only spaces", expect: "Refused",
    run: formAndServer("name", "   ", /^422/, (v) => requestErrors(req({ name: v })).name),
  },
  {
    id: "F3", section: "Request form: other fields", name: "Description \u201cok\u201d (too short)", expect: "Refused",
    run: formAndServer("description", "ok", /^422/, (v) => requestErrors(req({ description: v })).description),
  },
  {
    id: "F4", section: "Request form: other fields", name: "No service picked", expect: "Refused",
    run: formAndServer("service_code", "", /^422/, (v) => requestErrors(req({ service_code: v })).service_code),
  },
  {
    id: "F5", section: "Request form: other fields", name: "Spam bot fills the hidden field", expect: "Looks successful to the bot, but no job is created",
    run: async (t) => {
      const name = t.unique("Bot ");
      await t.accepts(t.api.createRequest(req({ name, website: "spam.example" })));
      const rows = await t.api.listJobs({ q: name });
      t.ok(!rows.length, "A job was created");
      return "No job created";
    },
  },
  {
    id: "F6", section: "Request form: other fields", name: "Unit \u201cApt 4B\u201d", expect: "Shown in the address on the board",
    run: async (t) => {
      const name = t.unique("Unit ");
      await t.accepts(t.api.createRequest(req({ name, unit: "Apt 4B" })));
      const job = await findJob(t, name);
      t.ok(job.address.includes("Apt 4B"), `Address: ${job.address}`);
      return job.address;
    },
  },
  {
    id: "F7", section: "Request form: other fields", name: "Seventh request in 10 minutes from one device",
    expect: "Refused: \u201cToo many requests from this device\u201d",
    only: ["server"], skipWhy: "The demo has no rate limit; checked against the server",
    run: async (t) => {
      t.fixedIp("10.77.77.77");
      for (let i = 0; i < 6; i += 1) await t.accepts(t.api.createRequest(req({ name: t.unique("Rate ") })));
      return t.rejects(t.api.createRequest(req({ name: t.unique("Rate ") })), /429|Too many requests/);
    },
  },

  // ---------------------------------------------------------------- Tracking page
  {
    id: "T1", section: "Tracking page", name: "Right after sending", expect: "Status New, no technician yet, customer's language kept",
    run: async (t) => {
      const out = await t.accepts(t.api.createRequest(req({ name: t.unique("Track "), language: "es" })));
      const tr = await t.accepts(t.api.getTracking(out.tracking_token));
      t.ok(tr.status === "new" && !tr.technician && tr.language === "es", `Status ${tr.status}, tech ${!!tr.technician}, ${tr.language}`);
      return `${out.code}: new, Spanish`;
    },
  },
  {
    id: "T2", section: "Tracking page", name: "Tracking link with a changed code", expect: "\u201cWe couldn't find this request\u201d",
    run: (t) => t.rejects(t.api.getTracking("not-a-real-code-123"), /404|couldn't find/),
  },
  {
    id: "T3", section: "Tracking page", name: "What a tracking link reveals", expect: "No phone number, street or full name",
    run: async (t) => {
      const out = await t.accepts(t.api.createRequest(req({ name: "Privacy Check Lopez" })));
      const text = JSON.stringify(await t.api.getTracking(out.tracking_token));
      t.ok(!text.includes("3055550142") && !text.includes("NW 1st") && !text.includes("Check Lopez"), "Private details are in the page data");
      return "Only first name, technician and status";
    },
  },

  // ---------------------------------------------------------------- Login & access
  {
    id: "D1", section: "Login and access", name: "Wrong password", expect: "\u201cEmail or password is incorrect\u201d",
    run: (t) => t.rejects(t.api.login(t.env === "demo" ? "ernesto@miamirescue247.com" : "owner@test.com", "wrong-password"), /401|incorrect/),
  },
  {
    id: "D2", section: "Login and access", name: "Asking for the job list without logging in", expect: "\u201cLog in to continue\u201d, no data",
    run: (t) => t.anonymous(() => t.rejects(t.api.listJobs({}), /401|Log in/)),
  },
  {
    id: "D3", section: "Login and access", name: "Owner logged in", expect: "Role is owner",
    run: async (t) => {
      const me = await t.accepts(t.api.me());
      t.ok(me.role === "owner", `Role: ${me.role}`);
      return `${me.name}: ${me.role}`;
    },
  },
  {
    id: "D4", section: "Login and access", name: "Coordinator tries to verify a license", expect: "\u201cOnly the owner account can do this\u201d",
    only: ["server"], skipWhy: "The demo has only the owner login",
    run: async (t) => {
      const tech = await makeTech(t);
      const { lic } = await addLicense(t, tech, { verify: false });
      return t.asCoordinator(() => t.rejects(t.api.verifyLicense(tech.id, lic.id), /403|Only the owner/));
    },
  },

  // ---------------------------------------------------------------- Licenses
  {
    id: "LC1", section: "Licenses", name: "Made-up number \u201c12345\u201d", expect: "Refused: wrong format",
    run: async (t) => t.rejects(t.api.addLicense((await makeTech(t)).id, { trade: "electrical", license_type: "EC", number: "12345", expires_on: days(300) }), /followed by its digits/),
  },
  {
    id: "LC2", section: "Licenses", name: "Plumbing class (CFC) on the electrical trade", expect: "Refused: class must match the trade",
    run: async (t) => t.rejects(t.api.addLicense((await makeTech(t)).id, { trade: "electrical", license_type: "CFC", number: "CFC1428765", expires_on: days(300) }), /must be one of/),
  },
  {
    id: "LC3", section: "Licenses", name: "Plumbing number under the EC class", expect: "Refused: number doesn't match its class",
    run: async (t) => t.rejects(t.api.addLicense((await makeTech(t)).id, { trade: "electrical", license_type: "EC", number: "CFC1428765", expires_on: days(300) }), /followed by its digits/),
  },
  {
    id: "LC4", section: "Licenses", name: "Expiry in 2035", expect: "Refused: licenses renew every 2 years",
    run: async (t) => t.rejects(t.api.addLicense((await makeTech(t)).id, { trade: "electrical", license_type: "EC", number: `EC${digits7()}`, expires_on: "2035-01-01" }), /every 2 years/),
  },
  {
    id: "LC5", section: "Licenses", name: "Same license number on a second technician", expect: "Refused: \u201calready on record for\u2026\u201d",
    run: async (t) => {
      const number = `EC${digits7()}`;
      await addLicense(t, await makeTech(t), { number });
      return t.rejects(t.api.addLicense((await makeTech(t)).id, { trade: "electrical", license_type: "EC", number, expires_on: days(300) }), /already on record/);
    },
  },
  {
    id: "LC6", section: "Licenses", name: "Lowercase and spaces: \u201cec-130 01234\u201d style", expect: "Accepted, tidied to EC + digits",
    run: async (t) => {
      const d = digits7();
      const out = await t.accepts(t.api.addLicense((await makeTech(t)).id, { trade: "electrical", license_type: "EC", number: `ec-${d.slice(0, 3)} ${d.slice(3)}`, expires_on: days(300) }));
      t.ok(out.licenses.some((l) => l.number === `EC${d}`), `Saved as ${out.licenses.map((l) => l.number)}`);
      return `Saved as EC${d}`;
    },
  },
  {
    id: "LC7", section: "Licenses", name: "Assign to a technician with no electrical license", expect: "Blocked: \u201cno Florida Electrical license on record\u201d",
    run: async (t) => {
      const job = await phoneJob(t);
      return t.rejects(t.api.assignJob(job.id, (await makeTech(t, ["water"])).id, true), /no Florida Electrical license/);
    },
  },
  {
    id: "LC8", section: "Licenses", name: "Assign with a plumbing license to an electrical job", expect: "Blocked: a license only covers its own trade",
    run: async (t) => {
      const tech = await makeTech(t, ["plumbing"]);
      await addLicense(t, tech, { trade: "plumbing", code: "CFC" });
      return t.rejects(t.api.assignJob((await phoneJob(t)).id, tech.id, true), /no Florida Electrical license/);
    },
  },
  {
    id: "LC9", section: "Licenses", name: "Assign with an expired license", expect: "Blocked: \u201cexpired on\u2026\u201d",
    run: async (t) => {
      const tech = await makeTech(t);
      await addLicense(t, tech, { expires: days(-3), verify: false });
      return t.rejects(t.api.assignJob((await phoneJob(t)).id, tech.id), /expired on/);
    },
  },
  {
    id: "LC10", section: "Licenses", name: "Assign with a license that isn't verified yet", expect: "Blocked: \u201chasn't been verified on DBPR\u201d",
    run: async (t) => {
      const tech = await makeTech(t);
      await addLicense(t, tech, { verify: false });
      return t.rejects(t.api.assignJob((await phoneJob(t)).id, tech.id), /hasn't been verified/);
    },
  },
  {
    id: "LC11", section: "Licenses", name: "Owner verifies, then assigns", expect: "Verified by the owner, assignment works",
    run: async (t) => {
      const tech = await makeTech(t);
      const { lic } = await addLicense(t, tech);
      t.ok(lic.verified && lic.verified_by, "Not marked verified");
      const d = await t.accepts(t.api.assignJob((await phoneJob(t)).id, tech.id));
      t.ok(d.status === "assigned", `Status ${d.status}`);
      return `Verified by ${lic.verified_by}; assigned`;
    },
  },
  {
    id: "LC12", section: "Licenses", name: "Expired license: verify it anyway", expect: "Refused: \u201cThis license has expired\u201d",
    run: async (t) => {
      const tech = await makeTech(t);
      const { lic } = await addLicense(t, tech, { expires: days(-3), verify: false });
      return t.rejects(t.api.verifyLicense(tech.id, lic.id), /expired/);
    },
  },
  {
    id: "LC13", section: "Licenses", name: "Push an expired license's date into the future", expect: "Saved, but unverified again, so still blocked",
    run: async (t) => {
      const tech = await makeTech(t);
      const { lic } = await addLicense(t, tech, { expires: days(-3), verify: false });
      const out = await t.accepts(t.api.updateLicense(tech.id, lic.id, { trade: "electrical", license_type: "EC", number: lic.number, expires_on: days(500) }));
      t.ok(out.licenses[0].verified === false, "It became usable");
      await t.rejects(t.api.assignJob((await phoneJob(t)).id, tech.id), /hasn't been verified/);
      return "Unverified, still blocked";
    },
  },
  {
    id: "LC14", section: "Licenses", name: "Change a verified license's expiry", expect: "Becomes unverified",
    run: async (t) => {
      const tech = await makeTech(t);
      const { lic } = await addLicense(t, tech);
      const out = await t.accepts(t.api.updateLicense(tech.id, lic.id, { trade: "electrical", license_type: "EC", number: lic.number, expires_on: days(600) }));
      t.ok(out.licenses[0].verified === false, "Still verified");
    },
  },
  ...[
    ["LC15", "Change the license expiry", (t, tech, lic) => t.api.updateLicense(tech.id, lic.id, { trade: "electrical", license_type: "EC", number: lic.number, expires_on: days(600) }), /Reassign or close/],
    ["LC16", "Remove the license", (t, tech, lic) => t.api.deleteLicense(tech.id, lic.id), /Reassign or close/],
    ["LC17", "Deactivate the technician", (t, tech) => t.api.updateTechnician(tech.id, { active: false }), /still has open jobs/],
    ["LC18", "Change the job's service to plumbing", (t, tech, lic, job) => t.api.updateJob(job.id, { service_code: "plumbing" }), /409|Reassign the job first|no Florida Plumbing/],
  ].map(([id, what, action, match]) => ({
    id, section: "Licenses: tricks while a job is open", name: `${what} while an electrical job is assigned`,
    expect: "Refused, nothing changes",
    run: async (t) => {
      const tech = await makeTech(t);
      const { lic } = await addLicense(t, tech);
      const job = await phoneJob(t);
      await t.accepts(t.api.assignJob(job.id, tech.id));
      return t.rejects(action(t, tech, lic, job), match);
    },
  })),
  {
    id: "LC19", section: "Licenses", name: "Technician history", expect: "Adding and verifying are recorded with who did it",
    run: async (t) => {
      const tech = await makeTech(t);
      await addLicense(t, tech);
      const h = await t.accepts(t.api.techHistory(tech.id));
      const actions = h.map((x) => x.action);
      t.ok(actions.includes("license_added") && actions.includes("license_verified"), `History: ${actions.join(", ")}`);
      return `${h.length} entries, by ${[...new Set(h.map((x) => x.actor))].join(", ")}`;
    },
  },

  // ---------------------------------------------------------------- Assignment
  {
    id: "AS1", section: "Assignment", name: "Water damage job to a technician who doesn't list it", expect: "Asks to confirm; assigns once confirmed",
    run: async (t) => {
      const tech = await makeTech(t, ["hvac"]);
      const job = await phoneJob(t, "water-damage");
      await t.rejects(t.api.assignJob(job.id, tech.id), /Confirm to assign anyway/);
      const d = await t.accepts(t.api.assignJob(job.id, tech.id, true));
      t.ok(d.status === "assigned", `Status ${d.status}`);
    },
  },
  {
    id: "AS2", section: "Assignment", name: "Phone job with a foreign customer number", expect: "Refused: US numbers only",
    run: (t) => t.rejects(t.api.createJob({ name: t.unique("Intl "), phone: "+52 55 1234 5678", street: "123 SW 8th St", zip_code: "33130", service_code: "water-damage", language: "en" }), /US phone number/),
  },
  {
    id: "AS3", section: "Assignment", name: "Technician with a foreign number", expect: "Refused: US numbers only",
    run: (t) => t.rejects(t.api.createTechnician({ name: t.unique("Intl "), phone: "+923052544605", trades: ["water"] }), /US phone number/),
  },
  {
    id: "AS4", section: "Assignment", name: "Phone job with an address the lookup can't find", expect: "Allowed for dispatchers, flagged; \u201cI confirmed it\u201d clears it",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage", { street: "9 Nowhere Ln" });
      t.ok(job.address_verified === false, `Address status ${job.address_verified}`);
      const d = await t.accepts(t.api.confirmAddress(job.id));
      t.ok(d.address_verified === true, "Still flagged");
    },
  },
  {
    id: "AS5", section: "Assignment", name: "Phone job outside the service area (33401, West Palm Beach)", expect: "Allowed for dispatchers, flagged as outside the area",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage", { zip_code: "33401" });
      t.ok((job.address_note || "").includes("outside the service area"), `Note: ${job.address_note}`);
    },
  },

  // ---------------------------------------------------------------- Technician view & tracking together
  {
    id: "TV1", section: "Technician view", name: "Full job: On my way \u2192 Arrived \u2192 Done",
    expect: "Each tap updates the board and the customer's tracking page",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const token = tokenOf(tech.link);
      const tracking = tokenOf(job.tracking_url);
      for (const step of ["en_route", "arrived", "done"]) {
        await t.accepts(t.api.setTechJobStatus(token, job.id, step));
        const tr = await t.api.getTracking(tracking);
        const board = await t.api.getJob(job.id);
        t.ok(tr.status === step && board.status === step, `After ${step}: tracking ${tr.status}, board ${board.status}`);
      }
      return "Tracking and board followed every step";
    },
  },
  {
    id: "TV2", section: "Technician view", name: "Skip a step (Assigned \u2192 Arrived)", expect: "Refused",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      return t.rejects(t.api.setTechJobStatus(tokenOf(tech.link), job.id, "arrived"), /409|Refresh/);
    },
  },
  {
    id: "TV3", section: "Technician view", name: "Another technician's link", expect: "Doesn't see the job and can't change it",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const other = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const seen = await t.accepts(t.api.getTechJobs(tokenOf(other.link)));
      t.ok(!seen.jobs.some((j) => j.id === job.id), "The other technician can see it");
      return t.rejects(t.api.setTechJobStatus(tokenOf(other.link), job.id, "en_route"), /404|no longer assigned/);
    },
  },
  {
    id: "TV4", section: "Technician view", name: "Dispatcher presses New link", expect: "The old link stops working at once",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const fresh = await t.accepts(t.api.regenerateTechLink(tech.id));
      await t.rejects(t.api.getTechJobs(tokenOf(tech.link)), /404|no longer active/);
      await t.accepts(t.api.getTechJobs(tokenOf(fresh.link)));
    },
  },
  {
    id: "TV4b", section: "Technician view", name: "Technician sets the phone app up with a code",
    expect: "The code works once and hands back their own jobs",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const issued = await t.accepts(t.api.techPairingCode(tech.id));
      const paired = await t.accepts(t.api.pairTech(issued.code));
      t.ok(paired.name === tech.name, "Paired as the wrong technician");
      const seen = await t.accepts(t.api.getTechJobs(paired.token));
      t.ok(seen.jobs.some((j) => j.id === job.id), "The app can't see their job");
      return t.rejects(t.api.pairTech(issued.code), /404|wrong or has expired/);
    },
  },
  {
    id: "TV4c", section: "Technician view", name: "Dispatcher presses New link after the app is set up",
    expect: "The phone loses access too, and a code still in the air dies with it",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const paired = await t.accepts(t.api.pairTech((await t.accepts(t.api.techPairingCode(tech.id))).code));
      await t.accepts(t.api.getTechJobs(paired.token));
      const stillOut = await t.accepts(t.api.techPairingCode(tech.id));
      await t.accepts(t.api.regenerateTechLink(tech.id));
      await t.rejects(t.api.getTechJobs(paired.token), /404|no longer active/);
      return t.rejects(t.api.pairTech(stillOut.code), /404|wrong or has expired/);
    },
  },
  {
    id: "TV5", section: "Technician view", name: "Notes for the technician", expect: "Appear on the technician's page",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await t.accepts(t.api.updateJob(job.id, { dispatcher_notes: "Gate 4411" }));
      const view = await t.accepts(t.api.getTechJobs(tokenOf(tech.link)));
      t.ok(view.jobs.find((j) => j.id === job.id)?.dispatcher_notes === "Gate 4411", "Notes missing");
    },
  },

  // ---------------------------------------------------------------- Dispatcher interventions
  {
    id: "DI1", section: "Dispatcher actions", name: "Unassign", expect: "Back to New, technician removed",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const d = await t.accepts(t.api.unassignJob(job.id));
      t.ok(d.status === "new" && !d.technician, `Status ${d.status}`);
    },
  },
  {
    id: "DI2", section: "Dispatcher actions", name: "Cancel with a reason, then reopen", expect: "Customer sees Cancelled; reopen puts it back",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.setJobStatus(job.id, "cancelled", "Customer fixed it"));
      const tr = await t.api.getTracking(tokenOf(job.tracking_url));
      t.ok(tr.status === "cancelled", `Tracking: ${tr.status}`);
      const d = await t.accepts(t.api.setJobStatus(job.id, "new"));
      t.ok(d.status === "new" && !d.cancel_reason, `Status ${d.status}`);
    },
  },
  {
    id: "DI3", section: "Dispatcher actions", name: "Assign a cancelled job", expect: "Refused: reopen it first",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.setJobStatus(job.id, "cancelled", "test"));
      return t.rejects(t.api.assignJob(job.id, tech.id), /closed/);
    },
  },

  // ---------------------------------------------------------------- Deleting
  {
    id: "DEL1", section: "Deleting", name: "Delete a cancelled job: wrong password, then the right one",
    expect: "Wrong password refused; right password deletes it and its tracking link stops working",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.setJobStatus(job.id, "cancelled", "test"));
      await t.rejects(t.api.deleteJob(job.id, "wrong-password"), /403|password isn't right/);
      await t.accepts(t.api.deleteJob(job.id, t.ownerPassword));
      await t.rejects(t.api.getJob(job.id), /404|not found/);
      return t.rejects(t.api.getTracking(tokenOf(job.tracking_url)), /404|couldn't find/);
    },
  },
  {
    id: "DEL2", section: "Deleting", name: "Delete a job that isn't cancelled", expect: "Refused: only cancelled jobs can be deleted",
    run: async (t) => t.rejects(t.api.deleteJob((await phoneJob(t, "water-damage")).id, t.ownerPassword), /Only cancelled/),
  },
  {
    id: "DEL3", section: "Deleting", name: "Delete a technician: active first, then deactivated",
    expect: "Refused while active; deleted once deactivated; their past job keeps their name",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await t.accepts(t.api.setJobStatus(job.id, "done"));
      await t.rejects(t.api.deleteTechnician(tech.id, t.ownerPassword), /Deactivate/);
      await t.accepts(t.api.updateTechnician(tech.id, { active: false }));
      await t.accepts(t.api.deleteTechnician(tech.id, t.ownerPassword));
      const d = await t.accepts(t.api.getJob(job.id));
      t.ok(d.technician?.name === tech.name && d.technician?.removed, `Job shows: ${JSON.stringify(d.technician)}`);
      return `Deleted; ${job.code} still shows ${tech.name}`;
    },
  },
  {
    id: "DEL4", section: "Deleting", name: "Coordinator tries to delete a cancelled job", expect: "Refused: only the owner can delete",
    only: ["server"], skipWhy: "The demo has only the owner login",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.setJobStatus(job.id, "cancelled", "test"));
      return t.asCoordinator(() => t.rejects(t.api.deleteJob(job.id, t.coordinatorPassword), /403|Only the owner/));
    },
  },

  // ---------------------------------------------------------------- Company licenses (hybrid model)
  {
    id: "HY1", section: "Company licenses", name: "Technician covered by a company's license (like Ernesto under Shama Construction)",
    expect: "Blocked until the owner verifies the company license, then assignable",
    run: async (t) => {
      const cl = await t.accepts(t.api.addCompanyLicense({ company_name: "Shama Construction", trade: "plumbing", license_type: "CFC", number: `CFC${digits7()}`, expires_on: days(400) }));
      const tech = await makeTech(t, ["plumbing"]);
      await t.accepts(t.api.addCoverage(tech.id, cl.id));
      const job = await phoneJob(t, "plumbing");
      await t.rejects(t.api.assignJob(job.id, tech.id), /Shama Construction's Florida Plumbing license .* hasn't been verified/);
      await t.accepts(t.api.verifyCompanyLicense(cl.id));
      const d = await t.accepts(t.api.assignJob(job.id, tech.id));
      t.ok(d.status === "assigned", `Status ${d.status}`);
      return "Blocked while unverified; assigned once verified";
    },
  },
  {
    id: "HY2", section: "Company licenses", name: "One company license covering two technicians",
    expect: "Both can take plumbing jobs (no \u201cone license, one person\u201d conflict)",
    run: async (t) => {
      const cl = await t.accepts(t.api.addCompanyLicense({ company_name: "Shama Construction", trade: "plumbing", license_type: "CFC", number: `CFC${digits7()}`, expires_on: days(400) }));
      await t.accepts(t.api.verifyCompanyLicense(cl.id));
      for (const name of ["A", "B"]) {
        const tech = await makeTech(t, ["plumbing"]);
        await t.accepts(t.api.addCoverage(tech.id, cl.id));
        await t.accepts(t.api.assignJob((await phoneJob(t, "plumbing")).id, tech.id));
      }
      return "Both assigned";
    },
  },
  {
    id: "HY3", section: "Company licenses", name: "Same company license number entered twice",
    expect: "Refused: \u201calready on file for\u2026 Add the technician to it instead\u201d",
    run: async (t) => {
      const number = `CFC${digits7()}`;
      await t.accepts(t.api.addCompanyLicense({ company_name: "Shama Construction", trade: "plumbing", license_type: "CFC", number, expires_on: days(400) }));
      return t.rejects(t.api.addCompanyLicense({ company_name: "Other Co", trade: "plumbing", license_type: "CFC", number, expires_on: days(400) }), /already on file/);
    },
  },
  {
    id: "HY4", section: "Company licenses", name: "Change the company license while a covered technician has an open job",
    expect: "Refused, nothing changes",
    run: async (t) => {
      const number = `CFC${digits7()}`;
      const cl = await t.accepts(t.api.addCompanyLicense({ company_name: "Shama Construction", trade: "plumbing", license_type: "CFC", number, expires_on: days(400) }));
      await t.accepts(t.api.verifyCompanyLicense(cl.id));
      const tech = await makeTech(t, ["plumbing"]);
      await t.accepts(t.api.addCoverage(tech.id, cl.id));
      await t.accepts(t.api.assignJob((await phoneJob(t, "plumbing")).id, tech.id));
      await t.rejects(t.api.updateCompanyLicense(cl.id, { company_name: "Shama Construction", trade: "plumbing", license_type: "CFC", number, expires_on: days(700) }), /Reassign or close/);
      return t.rejects(t.api.removeCoverage(tech.id, cl.id), /Reassign or close/);
    },
  },
  {
    id: "HY5", section: "Company licenses", name: "Journeyman card only, no license", expect: "Card saved, but the technician is still blocked",
    run: async (t) => {
      const tech = await makeTech(t, ["plumbing"]);
      const out = await t.accepts(t.api.addCard(tech.id, { county: "Miami-Dade", trade: "plumbing", number: `JP-${digits7()}`, expires_on: days(300) }));
      t.ok(out.cards.length === 1, "Card not saved");
      return t.rejects(t.api.assignJob((await phoneJob(t, "plumbing")).id, tech.id), /no Florida Plumbing license on record \(their own or a company's\)/);
    },
  },
  {
    id: "HY6", section: "Company licenses", name: "A real license format with a letter in it (like CACA15797)", expect: "Accepted by the format check",
    run: async (t) => {
      const tech = await makeTech(t, ["hvac"]);
      const number = `CACA${digits7().slice(0, 5)}`;
      const out = await t.accepts(t.api.addLicense(tech.id, { trade: "hvac", license_type: "CAC", number, expires_on: days(300) }));
      t.ok(out.licenses.some((l) => l.number === number), "Not saved");
      return `Saved ${number}`;
    },
  },

  // ---------------------------------------------------------------- Mold (licensed: MRSR)
  {
    id: "MO1", section: "Mold", name: "Mold job to a technician with no mold license", expect: "Blocked: no Florida Mold mitigation license",
    run: async (t) => t.rejects(t.api.assignJob((await phoneJob(t, "mold")).id, (await makeTech(t, ["mold"])).id), /no Florida Mold mitigation license on record/),
  },
  {
    id: "MO2", section: "Mold", name: "Mold remediator license, short number like DBPR's (MRSR1342)", expect: "Saved; once verified, the mold job can be assigned",
    run: async (t) => {
      const tech = await makeTech(t, ["mold"]);
      const number = `MRSR${digits7().slice(0, 4).replace(/^0/, "1")}`;
      const out = await t.accepts(t.api.addLicense(tech.id, { trade: "mold", license_type: "MRSR", number, expires_on: days(400) }));
      await t.accepts(t.api.verifyLicense(tech.id, out.licenses[0].id));
      await t.accepts(t.api.assignJob((await phoneJob(t, "mold")).id, tech.id));
      return `Saved ${number} and assigned`;
    },
  },
  {
    id: "MO3", section: "Mold", name: "Mold number typed with leading zeros (MRSR0000017)", expect: "Saved as MRSR17, the way DBPR lists it",
    run: async (t) => {
      const tech = await makeTech(t, ["mold"]);
      const n = String(Number(digits7().slice(0, 4)) || 17);
      const out = await t.accepts(t.api.addLicense(tech.id, { trade: "mold", license_type: "MRSR", number: `MRSR0000${n}`, expires_on: days(400) }));
      t.ok(out.licenses[0].number === `MRSR${n}`, `Saved as ${out.licenses[0].number}`);
      return `Saved as ${out.licenses[0].number}`;
    },
  },
  {
    id: "MO4", section: "Mold", name: "Mold assessor license (MRSA) for a mold job", expect: "Refused: only Mold Remediator (MRSR) counts",
    run: async (t) => t.rejects(t.api.addLicense((await makeTech(t, ["mold"])).id, { trade: "mold", license_type: "MRSA", number: "MRSA4", expires_on: days(400) }), /MRSR \(Mold Remediator\)/),
  },

  // ---------------------------------------------------------------- Live location (GPS)
  {
    id: "GP1", section: "Live location", name: "Phone sends a position before the technician is on the way",
    expect: "Refused: shared only while on the way",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      return t.rejects(t.api.sendTechLocation(tokenOf(tech.link), { lat: 25.8, lon: -80.2 }), /only while you're on the way/);
    },
  },
  {
    id: "GP2", section: "Live location", name: "On the way: the customer's tracking page and the dispatcher's map",
    expect: "Both show the position and an arrival time",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const token = tokenOf(tech.link);
      await t.accepts(t.api.setTechJobStatus(token, job.id, "en_route"));
      await t.accepts(t.api.sendTechLocation(token, { lat: 25.8, lon: -80.2, accuracy: 10 }));
      const tr = await t.accepts(t.api.getTracking(tokenOf(job.tracking_url)));
      t.ok(tr.location?.lat === 25.8 && tr.location.fresh, `Tracking location: ${JSON.stringify(tr.location)}`);
      t.ok(tr.eta?.minutes >= 1, `Arrival time: ${JSON.stringify(tr.eta)}`);
      const map = await t.accepts(t.api.getLocations());
      t.ok(map.on_the_way.some((r) => r.job.id === job.id && r.location?.lat === 25.8), "Not on the dispatcher's map");
      return `About ${tr.eta.minutes} min away (${tr.eta.source})`;
    },
  },
  {
    id: "GP3", section: "Live location", name: "Technician arrives", expect: "The position disappears and the phone can't keep sending",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const token = tokenOf(tech.link);
      await t.accepts(t.api.setTechJobStatus(token, job.id, "en_route"));
      await t.accepts(t.api.sendTechLocation(token, { lat: 25.8, lon: -80.2 }));
      await t.accepts(t.api.setTechJobStatus(token, job.id, "arrived"));
      const tr = await t.accepts(t.api.getTracking(tokenOf(job.tracking_url)));
      t.ok(tr.location == null, "The position is still shown");
      return t.rejects(t.api.sendTechLocation(token, { lat: 25.8, lon: -80.2 }), /only while you're on the way/);
    },
  },
  {
    id: "GP4", section: "Live location", name: "Position that isn't on Earth (latitude 95)", expect: "Refused",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      const token = tokenOf(tech.link);
      await t.accepts(t.api.setTechJobStatus(token, job.id, "en_route"));
      return t.rejects(t.api.sendTechLocation(token, { lat: 95, lon: -80.2 }), /422|real position|less than or equal/);
    },
  },

  // ---------------------------------------------------------------- Auto-dispatch
  {
    id: "AD1", section: "Auto-dispatch", name: "New job with auto-assign on (Fort Myers, one free technician in Lee)",
    expect: "Assigned automatically, marked Auto, logged by Auto-dispatch",
    run: (t) => withAuto(t, async (made) => {
      const tech = await leeTech(t, made);
      const d = await leeJob(t);
      t.ok(d.status === "assigned" && d.technician?.id === tech.id && d.auto_assigned, `Got ${d.status} / ${d.technician?.name}`);
      t.ok(d.events.at(-1).actor === "Auto-dispatch", "Not logged as Auto-dispatch");
      return d.events.at(-1).detail;
    }),
  },
  {
    id: "AD2", section: "Auto-dispatch", name: "Second job while the only Lee technician is busy",
    expect: "Waits with the reason; assigned to them as soon as they finish",
    run: (t) => withAuto(t, async (made) => {
      const tech = await leeTech(t, made);
      const first = await leeJob(t);
      const second = await leeJob(t);
      t.ok(second.status === "new" && /busy/.test(second.dispatch_note || ""), `Second: ${second.status} / ${second.dispatch_note}`);
      await finishJob(t, tech, first.id);
      const after = await t.accepts(t.api.getJob(second.id));
      t.ok(after.technician?.id === tech.id, "Not assigned after the first job finished");
      return `Waited ("${second.dispatch_note}"), then assigned`;
    }),
  },
  {
    id: "AD3", section: "Auto-dispatch", name: "Dispatcher unassigns an auto-assigned job", expect: "Held for manual; auto-assign only returns when released",
    run: (t) => withAuto(t, async (made) => {
      await leeTech(t, made);
      const d = await leeJob(t);
      const u = await t.accepts(t.api.unassignJob(d.id));
      t.ok(u.status === "new" && u.auto_hold, "Not held");
      await t.accepts(t.api.updateDispatchSettings({ on: true }));      // a retry pass: the held job stays put
      t.ok(!(await t.accepts(t.api.getJob(d.id))).technician, "Auto-dispatch took a held job");
      const r = await t.accepts(t.api.releaseToAuto(d.id));
      t.ok(r.status === "assigned" && r.auto_assigned, "Not placed after release");
      return "Held, then placed when released";
    }),
  },
  {
    id: "AD4", section: "Auto-dispatch", name: "Technician switches to Off duty on their page", expect: "No auto jobs while off duty; the waiting job arrives when they switch back",
    run: (t) => withAuto(t, async (made) => {
      const tech = await leeTech(t, made);
      await t.accepts(t.api.setTechAvailability(tokenOf(tech.link), false));
      const d = await leeJob(t);
      t.ok(d.status === "new" && /off duty/.test(d.dispatch_note || ""), `Got ${d.status} / ${d.dispatch_note}`);
      await t.accepts(t.api.setTechAvailability(tokenOf(tech.link), true));
      t.ok((await t.accepts(t.api.getJob(d.id))).technician?.id === tech.id, "Not assigned after switching back");
      return "Waited while off duty, then assigned";
    }),
  },
  {
    id: "AD5", section: "Auto-dispatch", name: "Electrical job; the only Lee electrician has no verified license", expect: "Not auto-assigned (the license rule still applies)",
    run: (t) => withAuto(t, async (made) => {
      await leeTech(t, made, ["electrical"]);
      const d = await leeJob(t, "electrical");
      t.ok(d.status === "new" && /licensed and listed/.test(d.dispatch_note || ""), `Got ${d.status} / ${d.dispatch_note}`);
      return d.dispatch_note;
    }),
  },

  // ---------------------------------------------------------------- Payments
  {
    id: "PM1", section: "Payments", name: "Customer tries to pay before the job is done", expect: "Refused: pay once the job is done",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage");
      return t.rejects(t.api.payOrder(tokenOf(job.tracking_url)), /once the job is done/);
    },
  },
  {
    id: "PM2", section: "Payments", name: "Finished water damage job on the customer's tracking page", expect: "Amount due is the fixed price, $2,500.00",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const tr = await t.accepts(t.api.getTracking(tokenOf(job.tracking_url)));
      t.ok(tr.payment.amount_cents === 250000 && tr.payment.status === "unpaid", `Payment: ${JSON.stringify(tr.payment)}`);
      return "$2,500.00 due";
    },
  },
  {
    id: "PM3", section: "Payments", name: "Dispatcher changes the amount to $1,875.50", expect: "The customer's page shows the new amount; logged on the job",
    run: async (t) => {
      const job = await phoneJob(t, "water-damage");
      const d = await t.accepts(t.api.setJobAmount(job.id, "1875.50"));
      t.ok(d.payment.amount_cents === 187550 && d.payment.amount_source === "job", `Panel: ${JSON.stringify(d.payment)}`);
      t.ok(/Amount changed from \$2500.00 to \$1875.50/.test(d.events.at(-1).detail), "Not logged");
      const tr = await t.accepts(t.api.getTracking(tokenOf(job.tracking_url)));
      t.ok(tr.payment.amount_cents === 187550, "Tracking page shows the old amount");
      await t.rejects(t.api.setJobAmount(job.id, "-5"), /422|greater than/);
      return "Changed and shown to the customer";
    },
  },
  {
    id: "PM4", section: "Payments", name: "Customer pays (simulated PayPal in the demo)", expect: "Paid; amount locked; the job can't be deleted",
    only: ["demo"], skipWhy: "Paying needs PayPal keys; the backend tests cover it against a stand-in PayPal",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      const order = await t.accepts(t.api.payOrder(token));
      const paid = await t.accepts(t.api.payCapture(token, order.order_id));
      t.ok(paid.status === "paid", `Status ${paid.status}`);
      await t.rejects(t.api.payOrder(token), /already been paid/);
      await t.rejects(t.api.setJobAmount(job.id, "10"), /already paid/);
      await t.accepts(t.api.setJobStatus(job.id, "cancelled", "test"));
      return t.rejects(t.api.deleteJob(job.id, t.ownerPassword), /payment records/);
    },
  },

  // ---------------------------------------------------------------- Technician card (DoorDash feature 1)
  {
    id: "TC1", section: "Technician card", name: "Customer's tracking page after assignment, then after a finished job",
    expect: "First name, role, jobs completed counts up; no technician phone anywhere in the customer's data",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const first = tech.name.split(" ")[0];
      const digits = tech.phone.replace(/\D/g, "").slice(-7);
      const job1 = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job1.id, tech.id));
      const tr1 = await t.accepts(t.api.getTracking(tokenOf(job1.tracking_url)));
      t.ok(tr1.technician.name === first && tr1.technician.trade === "water" && tr1.technician.jobs_completed === 0,
        `Card: ${JSON.stringify(tr1.technician)}`);
      t.ok(tr1.technician.license_verified == null, "Shows a license badge for a trade with no state license");
      t.ok(!JSON.stringify(tr1).includes(digits), "The technician's phone number reaches the customer");
      await finishJob(t, tech, job1.id);
      const job2 = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job2.id, tech.id));
      const tr2 = await t.accepts(t.api.getTracking(tokenOf(job2.tracking_url)));
      t.ok(tr2.technician.jobs_completed === 1, `Jobs completed: ${tr2.technician.jobs_completed}`);
      return `${first}, ${tr2.technician.jobs_completed} job completed, no phone`;
    },
  },

  // ---------------------------------------------------------------- Ratings (DoorDash feature 2)
  {
    id: "RV1", section: "Ratings", name: "Customer tries to rate before the job is done", expect: "Refused",
    run: async (t) => t.rejects(t.api.rateJob(tokenOf((await phoneJob(t, "water-damage")).tracking_url), { stars: 5, tags: [], comment: "" }), /once the job is done/),
  },
  {
    id: "RV2", section: "Ratings", name: "Customer rates 5 stars, then tries again", expect: "Feeds the technician card; the second rating is refused",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      const before = await t.accepts(t.api.getTracking(token));
      t.ok(before.review.can_rate === true, "The rating card isn't offered");
      const r = await t.accepts(t.api.rateJob(token, { stars: 5, tags: ["on_time", "clean"], comment: "Great" }));
      t.ok(r.can_rate === false && r.submitted.stars === 5, `After: ${JSON.stringify(r)}`);
      const card = (await t.accepts(t.api.getTracking(token))).technician;
      t.ok(card.rating?.average === 5 && card.rating.count === 1 && card.reviews[0]?.comment === "Great", `Card: ${JSON.stringify(card)}`);
      await t.rejects(t.api.rateJob(token, { stars: 1, tags: [], comment: "" }), /already rated/);
      return "5.0 from 1 review on the card; second rating refused";
    },
  },
  {
    id: "RV3", section: "Ratings", name: "1-star rating (Late, Messy)", expect: "Needs a call right away; cleared when marked called",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const before = (await t.accepts(t.api.reviewsAttention())).needs_call;
      await t.accepts(t.api.rateJob(tokenOf(job.tracking_url), { stars: 1, tags: ["late", "messy"], comment: "Came very late" }));
      t.ok((await t.accepts(t.api.reviewsAttention())).needs_call === before + 1, "Not flagged for a call");
      const row = (await t.accepts(t.api.listReviews("call"))).reviews.find((r) => r.job.id === job.id);
      t.ok(row?.low && row.job.customer_name && row.technician_name === tech.name, `Row: ${JSON.stringify(row)}`);
      await t.accepts(t.api.followUpReview(row.id, "Apologized"));
      t.ok((await t.accepts(t.api.reviewsAttention())).needs_call === before, "Still flagged after the call");
      return "Flagged, then cleared after the call";
    },
  },
  {
    id: "RV4", section: "Ratings", name: "Rating with a made-up tag, or 6 stars", expect: "Refused",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      await t.rejects(t.api.rateJob(token, { stars: 5, tags: ["amazing"], comment: "" }), /422|Unknown tag/);
      return t.rejects(t.api.rateJob(token, { stars: 6, tags: [], comment: "" }), /422|1 to 5|less than or equal/);
    },
  },
  {
    id: "RV5", section: "Ratings", name: "Review comment with a phone number and an email", expect: "Removed on the public card; the office sees the original",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      for (let i = 0; i < 2; i++) {
        const job = await phoneJob(t, "water-damage");
        await t.accepts(t.api.assignJob(job.id, tech.id));
        await finishJob(t, tech, job.id);
        if (i === 0) await t.accepts(t.api.rateJob(tokenOf(job.tracking_url), { stars: 5, tags: [], comment: "Call him at 305-234-5679 or x@y.com" }));
        else {
          const card = (await t.accepts(t.api.getTracking(tokenOf(job.tracking_url)))).technician;
          t.ok(card.reviews[0]?.comment === "Call him at [removed] or [removed]", `Card shows: ${card.reviews[0]?.comment}`);
        }
      }
      return "Contact details removed on the card";
    },
  },

  // ---------------------------------------------------------------- Tips (DoorDash feature 3)
  {
    id: "TP1", section: "Tips", name: "Customer rates and adds a $20 tip before paying", expect: "The next payment is service + tip, in one PayPal payment",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      await t.accepts(t.api.rateJob(token, { stars: 5, tags: [], comment: "", tip_cents: 2000 }));
      const due = (await t.accepts(t.api.getTracking(token))).payment.due;
      t.ok(due?.kind === "service_tip" && due.service === 250000 && due.tip === 2000 && due.total === 252000, `Due: ${JSON.stringify(due)}`);
      return "Service $2,500.00 + tip $20.00 = $2,520.00 due";
    },
  },
  {
    id: "TP2", section: "Tips", name: "Tip of 50 cents, or $600", expect: "Refused (a tip is $1 to $500)",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      await t.rejects(t.api.rateJob(token, { stars: 5, tags: [], comment: "", tip_cents: 50 }), /422|at least \$1|between \$1/);
      return t.rejects(t.api.rateJob(token, { stars: 5, tags: [], comment: "", tip_cents: 60000 }), /422|less than or equal|between \$1/);
    },
  },
  {
    id: "TP3", section: "Tips", name: "Customer pays service + tip; the owner pays the tip out", expect: "Receipt shows both; the technician earns 100%; payouts never exceed what's owed",
    only: ["demo"], skipWhy: "Paying needs PayPal keys; the backend tests cover it against a stand-in PayPal",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      await t.accepts(t.api.rateJob(token, { stars: 5, tags: [], comment: "", tip_cents: 2000 }));
      const o = await t.accepts(t.api.payOrder(token));
      const paid = await t.accepts(t.api.payCapture(token, o.order_id));
      t.ok(paid.status === "paid" && paid.paid_total_cents === 252000 && paid.tip_paid_cents === 2000 && paid.amount_cents === 250000, `Receipt: ${JSON.stringify(paid)}`);
      await t.rejects(t.api.recordTipPayout(tech.id, "25", ""), /Only \$20.00 in tips is owed/);
      const after = await t.accepts(t.api.recordTipPayout(tech.id, "15", "Cash"));
      t.ok(after.earned_cents === 2000 && after.owed_cents === 500, `Tips: ${JSON.stringify(after)}`);
      return "$2,520.00 paid; $20.00 tip earned, $15.00 paid out, $5.00 owed";
    },
  },
  {
    id: "TP4", section: "Tips", name: "Customer pays first, then rates and tips $10", expect: "A separate tip-only payment",
    only: ["demo"], skipWhy: "Paying needs PayPal keys; the backend tests cover it against a stand-in PayPal",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      const token = tokenOf(job.tracking_url);
      const o1 = await t.accepts(t.api.payOrder(token));
      await t.accepts(t.api.payCapture(token, o1.order_id));
      await t.accepts(t.api.rateJob(token, { stars: 5, tags: [], comment: "", tip_cents: 1000 }));
      const due = (await t.accepts(t.api.getTracking(token))).payment.due;
      t.ok(due?.kind === "tip" && due.total === 1000, `Due: ${JSON.stringify(due)}`);
      const o2 = await t.accepts(t.api.payOrder(token));
      const done = await t.accepts(t.api.payCapture(token, o2.order_id));
      t.ok(done.due === null && done.tip_paid_cents === 1000, `After: ${JSON.stringify(done)}`);
      return "Service paid, then the $10.00 tip paid on its own";
    },
  },

  // ---------------------------------------------------------------- Favorite technician (DoorDash feature 4)
  {
    id: "FV1", section: "Favorites", name: "Customer saves A as favorite; next request with \u201cRequest my favorite first\u201d (Lee)",
    expect: "Goes to A even though fair rotation would pick B (who has never had a job)",
    run: (t) => withAuto(t, async (made) => {
      const a = await leeTech(t, made);
      const first = await leeJob(t);
      t.ok(first.technician?.id === a.id, "Setup: the first job didn't go to A");
      const b = await leeTech(t, made);
      await finishJob(t, a, first.id);
      const fav = await t.accepts(t.api.saveFavorite(tokenOf(first.tracking_url)));
      t.ok(fav.is_favorite, "Not saved");
      const next = await t.accepts(t.api.createJob({ name: t.unique("Fav "), phone: "305 555 0142", street: "123 SW 8th St", unit: "",
        zip_code: "33901", service_code: "water-damage", description: "again", language: "en", dispatcher_notes: "", favorite_first: true }));
      t.ok(next.technician?.id === a.id && next.favorite?.technician_id === a.id, `Went to ${next.technician?.name}, B is ${b.name}`);
      const tr = await t.accepts(t.api.getTracking(tokenOf(next.tracking_url)));
      t.ok(tr.favorite.outcome === "assigned", `Customer told: ${tr.favorite.outcome}`);
      return `Assigned to the favorite (${a.name}), not ${b.name}`;
    }),
  },
  {
    id: "FV2", section: "Favorites", name: "Favorite is busy on another job", expect: "Another verified technician is assigned and the customer is told",
    run: (t) => withAuto(t, async (made) => {
      const a = await leeTech(t, made);
      const first = await leeJob(t);
      await finishJob(t, a, first.id);
      await t.accepts(t.api.saveFavorite(tokenOf(first.tracking_url)));
      await leeJob(t);                                                    // A takes this one: now busy
      const b = await leeTech(t, made);
      const next = await t.accepts(t.api.createJob({ name: t.unique("Fav "), phone: "305 555 0142", street: "123 SW 8th St", unit: "",
        zip_code: "33901", service_code: "water-damage", description: "again", language: "en", dispatcher_notes: "", favorite_first: true }));
      t.ok(next.technician?.id === b.id, `Went to ${next.technician?.name}`);
      t.ok(next.events.some((e) => /favorite.*is busy on another job, so another verified technician was assigned/.test(e.detail)), "No note about the favorite");
      const tr = await t.accepts(t.api.getTracking(tokenOf(next.tracking_url)));
      t.ok(tr.favorite.outcome === "other", `Customer told: ${tr.favorite.outcome}`);
      return `${a.name} busy, so ${b.name}; customer told`;
    }),
  },
  {
    id: "FV3", section: "Favorites", name: "Dispatcher types the caller's number on a phone job", expect: "Finds their favorite (staff only, name only)",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage", { phone: "305 555 0143" });
      await t.accepts(t.api.assignJob(job.id, tech.id));
      await finishJob(t, tech, job.id);
      await t.accepts(t.api.saveFavorite(tokenOf(job.tracking_url)));
      const r = await t.accepts(t.api.favoriteLookup("(305) 555-0143"));
      t.ok(r.favorite?.name === tech.name && Object.keys(r.favorite).join() === "id,name,active", `Lookup: ${JSON.stringify(r)}`);
      return `Found ${tech.name}`;
    },
  },

  // ---------------------------------------------------------------- Leakage signals (brief rule 7)
  {
    id: "SG1", section: "Leakage signals", name: "Job cancelled after the technician arrived", expect: "Flagged for the owner with evidence; quiet once reviewed",
    run: async (t) => {
      const tech = await makeTech(t, ["water"]);
      const job = await phoneJob(t, "water-damage");
      await t.accepts(t.api.assignJob(job.id, tech.id));
      for (const st of ["en_route", "arrived"]) await t.accepts(t.api.setTechJobStatus(tokenOf(tech.link), job.id, st));
      await t.accepts(t.api.setJobStatus(job.id, "cancelled", "Customer changed their mind"));
      const sig = await t.accepts(t.api.getSignals());
      const row = sig.cancelled_after_arrival.find((r) => r.code === job.code);
      t.ok(row && row.technician_name === tech.name && row.reason === "Customer changed their mind" && row.arrived_at, `Row: ${JSON.stringify(row)}`);
      const after = await t.accepts(t.api.reviewSignal("cancelled_after_arrival", row.key, "Checked: false alarm"));
      t.ok(after.cancelled_after_arrival.find((r) => r.code === job.code).reviewed?.note === "Checked: false alarm" && after.open === sig.open - 1, "Not reviewed");
      return "Flagged, then reviewed";
    },
  },
  {
    id: "SG2", section: "Leakage signals", name: "Coordinator opens the signals", expect: "Refused: owner only",
    only: ["server"], skipWhy: "The demo has only the owner login",
    run: async (t) => t.asCoordinator(() => t.rejects(t.api.getSignals(), /403|Only the owner/)),
  },
];
