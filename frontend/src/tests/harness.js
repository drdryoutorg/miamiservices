// Runs the shared test cases (cases.js) against any backend with the app's API shape:
// the in-browser demo backend, or the real FastAPI server (scripts/run-server-tests.mjs).

export class Fail extends Error {}

function makeT(ctx, caseId) {
  let n = 0;
  return {
    api: ctx.api,
    env: ctx.env,
    id: caseId,
    ok(cond, msg) {
      if (!cond) throw new Fail(msg);
    },
    // The call must be refused, and the refusal must match (status and/or message).
    async rejects(promise, match) {
      let err = null;
      try {
        await promise;
      } catch (e) {
        err = e;
      }
      if (!err) throw new Fail(`Accepted, but it should have been refused (${match})`);
      const text = `${err.status ?? ""} ${err.message}`;
      const hit = match instanceof RegExp ? match.test(text) : text.includes(match);
      if (!hit) throw new Fail(`Refused with "${err.message}" (${err.status}), expected ${match}`);
      return `Refused: ${err.message}`;
    },
    async accepts(promise) {
      try {
        return await promise;
      } catch (e) {
        throw new Fail(`Refused: ${e.message} (${e.status})`);
      }
    },
    ownerPassword: ctx.ownerPassword,
    coordinatorPassword: ctx.coordinatorPassword,
    unique(prefix = "") {
      n += 1;
      return `${prefix}${caseId}-${n}`;
    },
    // Runs fn without a dispatcher session (server: empty cookie jar; demo: logged out).
    anonymous: (fn) => ctx.anonymous(fn),
    // Runs fn as the coordinator (non-owner) login. Server only.
    asCoordinator: (fn) => ctx.asCoordinator(fn),
    // Runs fn with production phone rules (no fictional test numbers). Returns null where the
    // environment can't switch them (the recorded server run allows test numbers).
    realPhoneRules: (fn) => (ctx.realPhoneRules ? ctx.realPhoneRules(fn) : Promise.resolve(null)),
    // Server only: requests in this case come from one fixed address (for the rate limit).
    fixedIp: (ip) => ctx.setIp?.(ip),
  };
}

export async function runCases(cases, ctx, onResult) {
  const results = [];
  for (const c of cases) {
    let result;
    if (c.only && !c.only.includes(ctx.env)) {
      result = { id: c.id, status: "skip", got: c.skipWhy || `Only runs against the ${c.only.join(", ")}` };
    } else {
      await ctx.beforeEach?.(c);
      const t = makeT(ctx, c.id);
      try {
        const got = await c.run(t);
        result = { id: c.id, status: "pass", got: got || "As expected" };
      } catch (e) {
        result = { id: c.id, status: "fail", got: e instanceof Fail ? e.message : `Error: ${e.message}` };
      }
    }
    results.push(result);
    onResult?.(result);
  }
  return results;
}
