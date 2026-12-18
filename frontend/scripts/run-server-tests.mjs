// Runs the shared test cases (src/tests/cases.js) against a running API server and writes
// src/tests/server-results.json, which the test runner page shows next to its live demo run.
//
//   node scripts/run-server-tests.mjs http://127.0.0.1:8000 owner@test.com pass1 coord@test.com pass2 "notes"
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";

const here = path.dirname(fileURLToPath(import.meta.url));
// os.tmpdir(), not "/tmp": on Windows a bare /tmp resolves against whichever drive
// happens to be current, and the bundle is written somewhere Node then can't import.
const out = path.join(os.tmpdir(), "mr-server-runner.mjs");
await build({
  entryPoints: [path.join(here, "../src/tests/server-runner.js")],
  bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error",
  define: { "import.meta.env.MODE": '"server-tests"' },
});
const { runAgainstServer, CASES } = await import(pathToFileURL(out).href);
const [base, oe, op, ce, cp, notes = ""] = process.argv.slice(2);
const results = await runAgainstServer({
  base, owner: { email: oe, password: op }, coordinator: { email: ce, password: cp },
  onResult: (r) => console.log(`${r.status.toUpperCase().padEnd(4)} ${r.id.padEnd(5)} ${r.got}`),
});
const summary = { pass: 0, fail: 0, skip: 0 };
results.forEach((r) => { summary[r.status] += 1; });
console.log(`\n${summary.pass} passed, ${summary.fail} failed, ${summary.skip} skipped of ${CASES.length}`);
const file = path.join(here, "../src/tests/server-results.json");
writeFileSync(file, JSON.stringify({ ran_at: new Date().toISOString(), notes, summary, results }, null, 1));
console.log(`Wrote ${file}`);
