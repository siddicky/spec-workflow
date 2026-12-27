// One simulated build: scenario -> world -> operator -> result
import { World } from "./world.mjs";
import { Operator } from "./operator.mjs";
import { scenarioOf } from "./scenario.mjs";
import { machine } from "./tracker.mjs";
import fs from "node:fs";
import path from "node:path";

export async function simulate(scenario, { log = null, keep = false, maxCalls } = {}) {
  const w = new World(scenario);
  const t0 = Date.now();
  let op;
  const edges = {}, guards = {};
  const bump = (m) => (id) => { m[id] = (m[id] ?? 0) + 1; };
  const unwatch = (await machine())?.watch(bump(edges), bump(guards));
  try {
    await w.build();
    op = new Operator(w, { log, ...(maxCalls ? { maxCalls } : {}) });
    await op.drive();
    const complete = op.outcome === "complete";
    const last = op.snapshot();
    return {
      seed: scenario.seed, profile: scenario.profile, outcome: op.outcome, why: op.why ?? null, ms: Date.now() - t0,
      // the worst thing seen, for the triage: a broken invariant and a crash outrank how the build ended
      class: op.broken.length ? "invariant_broken" : op.crashes.length ? "crash" : op.outcome,
      waves: last?.wave ?? 0, calls: op.stats.calls, refused: op.stats.refused, repairs: w.repairs, unexplained: w.unexplained ?? [], restarts: w.restarted ?? 0,
      decisions: op.decisions, faults: w.faultLog, struck: struck(w),
      refused_hints: op.refusedHints, gaps: op.gaps ?? [], crashes: op.crashes, broken: op.broken,
      flaws_shipped: complete ? w.flawsShipped() : [],
      tasks: last?.tasks.map((t) => `${t.id} ${t.source} ${t.status}${t.resolution ? ` ${t.resolution.kind}` : ""}`) ?? [],
      edges, guards, ok: op.stats.ok, tried: op.stats.tried, coverage: [...op.coverage], transitions: [...op.transitions],
      trace: op.trace, ...(keep ? { root: w.root } : {}),
    };
  } finally { unwatch?.(); w.dispose({ keep }); }
}
function struck(w) { try { const n = {}; for (const l of fs.readFileSync(path.join(w.sim, "struck.log"), "utf8").trim().split("\n")) n[l] = (n[l] ?? 0) + 1; return n; } catch { return {}; } }
export { scenarioOf };
