// A scenario is plain data generated from (seed, profile): the plan, what every stand-in does, which faults strike and when. The
// simulator replays a scenario, so a failing build is reproduced from its seed, or shrunk by editing the data.
import { rngOf } from "./rng.mjs";
import { FAULTS } from "./faults.mjs";

// THE FAULT MIX IS AN ASSUMPTION, not a measurement of the owner's builds. `clean` has no fault and no wrong worker; `faulty` draws
// every worker behaviour below with these weights and 2..5 environment faults, each kind equally likely, so that every kind is hit
// often; a third stay until repaired, a fifth outlast the tracker's retries; `adversarial` is `faulty` with an operator who also makes wrong calls. A rate measured here is a rate UNDER THIS MIX.
export const EXECUTOR_MIX = { correct: 58, partial: 9, none: 3, dirty: 6, protected: 3, crash: 4, crash_late: 3, timeout: 1, breaks_verification: 4, flaw: 6, shared: 8, clash: 8, weakens_test: 2 };
export const ATTEST_MIX = { honest: 70, partial_repro: 6, partial_note: 4, partial_bare: 4, not_fixed: 3, malformed: 3, no_plan: 3, blind: 6, deviates: 4, no_output: 2, flags_unanswered: 1, flag_problem: 1 };
export const GATE_MIX = { honest: 72, false_must_fix: 6, contested: 4, minor: 6, hardening: 2, malformed: 3, dead: 4, silent: 3 };

export function scenarioOf(seed, profile = "faulty") {
  const rng = rngOf(seed, profile);
  const p = rng.for("plan");
  const steps = p.weighted({ 1: 25, 2: 35, 3: 25, 4: 10, 5: 5 }) | 0;
  const workspace = p.chance(0.15);
  const repos = workspace ? ["api", "web"] : null;
  const list = [];
  for (let i = 1; i <= steps; i++) {
    const deps = [];
    for (let j = 1; j < i; j++) if (p.chance(0.3)) deps.push(j);
    list.push({
      n: i,
      deps,
      repo: repos ? repos[(i - 1) % repos.length] : null,
      kind: p.weighted({ static: 80, test: 20 }), // how its criterion is checked
      claim: p.weighted({ auto: 82, manual: 9, unprovable: 9 }),
      noAc: !workspace && steps > 1 && i > 1 && p.chance(0.08), // a step with no criterion of its own (its claim is the task id)
    });
  }
  const verification = [];
  if (p.chance(0.75)) verification.push("suite");
  if (p.chance(0.2)) verification.push("node");
  if (p.chance(0.1)) verification.push("manual");
  const s = {
    seed, profile, workspace, repos, steps: list, verification,
    remote: p.chance(0.5),
    spec: p.chance(0.15), // a spec with contract blocks beside the plan
    baseline: "green",
    params: {
      reachability_rules: true, monotonic_gate: true, plan_adherence: true,
      ...(p.chance(0.15) ? { max_lanes: 1 } : {}),
      ...(p.chance(0.1) ? { light_gate_max_lines: 0 } : {}),
      ...(p.chance(0.1) ? { review_policy: p.pick(["reduced", "adaptive-v1"]) } : {}),
      ...(p.chance(0.15) ? { hold_policy: p.pick(["auto_policy", "always_back"]) } : {}),
    },
    executor: {}, attester: {}, gate: {}, faults: [], acts: [], deviation: 0,
  };
  if (profile === "clean") return s;
  if (p.chance(0.15)) s.baseline = p.pick(["red", "passes_on_base"]);
  // what each worker does at its k-th attempt on a task; past the list (and for tasks not named here) it works correctly
  const keys = [...list.map((x) => `T-${x.n}`), "merge-conflict", "verification", "gate-finding"];
  for (const k of keys) {
    const r = rng.for(`executor:${k}`);
    s.executor[k] = Array.from({ length: 4 }, () => r.weighted(EXECUTOR_MIX));
    const a = rng.for(`attester:${k}`);
    s.attester[k] = Array.from({ length: 4 }, () => a.weighted(ATTEST_MIX));
  }
  for (let c = 1; c <= 4; c++) s.gate[c] = Array.from({ length: 2 }, (_, i) => rng.for(`gate:${c}:${i}`).weighted(GATE_MIX));
  const f = rng.for("faults");
  const kinds = Object.keys(FAULTS).filter((k) => (FAULTS[k].needs?.(s) ?? true));
  for (let i = f.int(2, 5); i > 0; i--) {
    const kind = f.pick(kinds);
    const def = FAULTS[kind];
    s.faults.push({ kind, on: f.pick(def.on), nth: Math.min(def.maxNth ?? 3, f.weighted({ 1: 60, 2: 25, 3: 15 }) | 0), times: def.oneShot ? 1 : f.chance(0.35) ? -1 : f.weighted({ 1: 35, 2: 25, 3: 20, 5: 20 }) | 0 });
  }
  if (profile === "adversarial") s.deviation = 0.25;
  return s;
}
