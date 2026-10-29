// Runs the shared cases against the real FastAPI server. Bundled for Node by
// scripts/run-server-tests.mjs; not part of the web app.
import { httpApi } from "../api/http";
import { CASES } from "./cases";
import { runCases } from "./harness";

export async function runAgainstServer({ base, owner, coordinator, onResult }) {
  const realFetch = globalThis.fetch;
  const jars = { owner: "", coordinator: "", anon: "" };
  let current = "owner";
  let ip = "10.0.0.1";

  globalThis.fetch = async (path, opts = {}) => {
    const headers = new Headers(opts.headers || {});
    if (jars[current]) headers.set("cookie", jars[current]);
    headers.set("x-forwarded-for", ip);
    const res = await realFetch(base + path, { ...opts, headers });
    for (const c of res.headers.getSetCookie?.() || []) {
      const kv = c.split(";")[0];
      const value = kv.slice(kv.indexOf("=") + 1).replace(/"/g, "");
      jars[current] = value ? kv : "";
    }
    return res;
  };

  try {
    await httpApi.login(owner.email, owner.password);
    current = "coordinator";
    await httpApi.login(coordinator.email, coordinator.password);
    current = "owner";
    const swap = async (jar, fn) => {
      const prev = current;
      current = jar;
      try { return await fn(); } finally { current = prev; }
    };
    let n = 0;
    return await runCases(CASES, {
      env: "server",
      api: httpApi,
      ownerPassword: owner.password,
      coordinatorPassword: coordinator.password,
      anonymous: (fn) => swap("anon", fn),
      asCoordinator: (fn) => swap("coordinator", fn),
      setIp: (value) => { ip = value; },
      beforeEach: () => { n += 1; ip = `10.${Math.floor(n / 250) + 1}.${n % 250}.9`; },
    }, onResult);
  } finally {
    globalThis.fetch = realFetch;
  }
}
export { CASES };
