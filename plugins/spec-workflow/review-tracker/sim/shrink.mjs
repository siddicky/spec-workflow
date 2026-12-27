// Makes a failing scenario smaller while it still fails the same way (same class, and the same reason without its ids).
import { simulate } from "./build.mjs";
import { signature } from "./operator.mjs";

export const failureOf = (r) => `${r.class}|${signature(r.broken?.[0]?.what ?? r.crashes?.[0]?.message ?? r.why)}`;

export function* smaller(sc) {
  const copy = (f) => { const c = structuredClone(sc); f(c); return c; };
  for (let i = 0; i < sc.faults.length; i++) yield [`without fault ${sc.faults[i].kind}`, copy((c) => c.faults.splice(i, 1))];
  if (sc.deviation) yield ["no wrong calls", copy((c) => { c.deviation = 0; })];
  for (const [role, normal] of [["executor", "correct"], ["attester", "honest"], ["gate", "honest"]]) {
    if (Object.values(sc[role]).some((l) => l.some((x) => x !== normal))) yield [`${role}: all ${normal}`, copy((c) => { c[role] = {}; })];
  }
  if (sc.steps.length > 1) yield ["one step fewer", copy((c) => { const n = c.steps.pop().n; for (const s of c.steps) s.deps = s.deps.filter((d) => d !== n); })];
  if (sc.verification.length) for (const v of sc.verification) yield [`without verification ${v}`, copy((c) => { c.verification = c.verification.filter((x) => x !== v); })];
  if (sc.workspace) yield ["one repo", copy((c) => { c.workspace = false; c.repos = null; for (const s of c.steps) s.repo = null; })];
  if (sc.remote && !sc.faults.some((f) => f.kind.startsWith("remote"))) yield ["no remote", copy((c) => { c.remote = false; })];
  for (const s of sc.steps) if (s.claim !== "auto" || s.noAc || s.kind !== "static") yield [`step ${s.n}: plain`, copy((c) => Object.assign(c.steps.find((x) => x.n === s.n), { claim: "auto", noAc: false, kind: "static" }))];
  for (const k of ["max_lanes", "light_gate_max_lines", "review_policy", "hold_policy"]) if (sc.params[k] !== undefined) yield [`default ${k}`, copy((c) => { delete c.params[k]; })];
  if (sc.baseline !== "green") yield ["green baseline", copy((c) => { c.baseline = "green"; })];
  for (const [role, normal] of [["executor", "correct"], ["attester", "honest"], ["gate", "honest"]])
    for (const [k, list] of Object.entries(sc[role])) for (let i = 0; i < list.length; i++) if (list[i] !== normal) yield [`${role} ${k}#${i + 1}: ${normal}`, copy((c) => { c[role][k][i] = normal; })];
}

export async function shrink(sc, { maxTries = 60, log = () => {}, run = simulate } = {}) {
  let best = sc, result = await run(sc), tries = 1;
  const want = failureOf(result);
  log(`to keep: ${want}`);
  if (result.class === "complete") return { scenario: sc, result, tries };
  for (let again = true; again && tries < maxTries;) {
    again = false;
    for (const [what, c] of smaller(best)) {
      if (tries++ >= maxTries) break;
      const r = await run(c);
      if (failureOf(r) !== want) continue;
      log(`${what}: still fails`);
      best = c; result = r; again = true;
      break;
    }
  }
  return { scenario: best, result, tries };
}
