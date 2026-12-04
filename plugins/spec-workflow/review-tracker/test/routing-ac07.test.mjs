// AC-7 (model-routing plan, step 5): escalation and attester monotonicity. Streak 1 steps an executor at least
// one tier above its previous tier (at least `standard` when the previous iteration ran the fixed settings);
// streak >= 2, iteration >= 3 or the replan signal go to `high`; an attester never runs below the highest tier an
// attestation of the task already ran; and, in `live`, an attestation that ran the fixed settings and found a
// defect locks every later attestation of the task to the fixed settings. Run it through
// `node test/routing-pins.mjs AC-7`. Expected values are the plan's `## Pins` P-7.1 to P-7.11 and P-1.1's menu,
// written out here (not read from the router): claude quick claude-haiku-5-5/high, standard claude-sonnet-5-5/high,
// high claude-opus-5-5/medium; codex gpt-6.2-sol at low, medium, high. Builds are created under old rules, as
// test/repro-handover.test.mjs does, in their own temporary git repos; the fake stands in for TypeSafe.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, startLog } from "./routing-fixtures.mjs";
import { makePlan, flow, write } from "./routing-ac-flow.mjs";
import { attestationLocked } from "../server/impl.mjs";
import { ROUTING_POLICY, replayDecision, replayDifferences } from "../server/router.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac07-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
resetRouting();
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
delete process.env.REX_SESSION;
process.env.REVIEW_TRACKER_REX = "0";
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(HERE, "..", "companions");
const { tools, setLegacyRules } = await import(path.join(SERVER, "review-tracker.mjs"));
setLegacyRules(true);
const F = flow({ tools, root });

// the default menu of plan P-1.1, written out
const CLAUDE = { quick: ["claude-haiku-5-5", "high"], standard: ["claude-sonnet-5-5", "high"], high: ["claude-opus-5-5", "medium"] };
const CODEX = { quick: ["gpt-6.2-sol", "low"], standard: ["gpt-6.2-sol", "medium"], high: ["gpt-6.2-sol", "high"] };
const LANES = {
  quick: { "--executor-lane": "claude", "--executor-model": CLAUDE.quick[0], "--executor-effort": CLAUDE.quick[1] },
  standard: { "--executor-lane": "claude", "--executor-model": CLAUDE.standard[0], "--executor-effort": CLAUDE.standard[1] },
  high: { "--executor-lane": "claude", "--executor-model": CLAUDE.high[0], "--executor-effort": CLAUDE.high[1] },
};
const CODEX_SETTINGS = {
  quick: { model: CODEX.quick[0], effort: CODEX.quick[1] },
  standard: { model: CODEX.standard[0], effort: CODEX.standard[1] },
  high: { model: CODEX.high[0], effort: CODEX.high[1] },
};
const FIXED_ATTEST = { effort: "low" }; // the off run's attest command: no --model, the run's attester effort
const plans = {
  one: makePlan({ slug: "escalate", steps: [{ files: "src/a.mjs", check: "test -f README.md" }] }),
  protStep: makePlan({ slug: "escalate-prot", steps: [{ files: "src/a.mjs", check: "test -f README.md" }], protectedPaths: ["src/a.mjs"] }),
  protDiff: makePlan({ slug: "escalate-golden", steps: [{ files: "src/a.mjs", check: "test -f README.md" }], protectedPaths: ["src/golden.json"] }),
  fail: makePlan({ slug: "escalate-fail", steps: [{ files: "src/a.mjs", check: "test -f tests/t1.test.mjs", kind: "[behavioral] [new]" }] }),
  two: makePlan({ slug: "escalate-two", steps: [{ files: "src/a.mjs", check: "test -f README.md" }, { files: "src/b.mjs", check: "test -f NOTES.md" }] }),
  three: makePlan({ slug: "escalate-three", steps: [{ files: "src/a.mjs", check: "test -f README.md" }, { files: "src/b.mjs", check: "test -f NOTES.md" }, { files: "src/c.mjs", check: "test -f LICENSE" }] }),
};
const ADD_A = "mkdir -p src && printf x > src/a.mjs";
const ADD_B = "mkdir -p src && printf b > src/b.mjs";
const ADD_A_GOLDEN = "mkdir -p src && printf x > src/a.mjs && printf g > src/golden.json";
const ADD_TEST = "mkdir -p tests && printf t > tests/a.test.mjs";
const guardsOf = (d) => d.trace.guards.map((g) => g.guard);
const DEFECT_EXPECT = { ran_tier: "high", guards: ["monotonic"], settings: CODEX_SETTINGS.high };

// ---- the drivers: one per scenario; each pin asserts its PARTIAL run, P-7.10 re-runs the driver with NOT-FIXED ----

// P-7.1 and P-7.2: three iterations of one task, a PARTIAL/NOT-FIXED attestation between each
const streakFlow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("streak", plans.one, { routing: "live" });
  await F.route(b);
  // each assignment rewrites the lane's launch_spec, so every iteration's launch is read right after its own assign
  const launchNow = (lane) => F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args);
  const l1 = await F.assignIteration(b);
  const i1 = { d: F.decisionsOf(b, "executor")[0], launch: launchNow(l1) };
  await F.finishIteration(b, l1, ADD_A);
  await F.recordAttest(b, l1, await F.assignAttest(b, l1), verdict);
  const l2 = await F.assignIteration(b);
  const i2 = { d: F.decisionsOf(b, "executor")[1], launch: launchNow(l2) };
  await F.finishIteration(b, l2, ADD_A);
  await F.recordAttest(b, l2, await F.assignAttest(b, l2), verdict);
  const l3 = await F.assignIteration(b);
  const i3 = { d: F.decisionsOf(b, "executor")[2], launch: launchNow(l3) };
  const view = (x) => ({ tier: x.d.routed.tier, guards: guardsOf(x.d), launch: x.launch });
  return { i1: view(i1), i2: view(i2), i3: view(i3) };
};

// P-7.4: one PARTIAL/NOT-FIXED, then iteration 2, under a replan_after setting
const replanFlow = async (verdict, after) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("replan", plans.one, { routing: "live", replan_after: after });
  await F.route(b);
  const launchNow = (lane) => F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args);
  const l1 = await F.assignIteration(b);
  const i1 = launchNow(l1);
  await F.finishIteration(b, l1, ADD_A);
  await F.recordAttest(b, l1, await F.assignAttest(b, l1), verdict);
  const l2 = await F.assignIteration(b);
  const d = F.decisionsOf(b, "executor")[1];
  return { i1, i2: { tier: d.routed.tier, guards: guardsOf(d), why: d.trace.guards.find((g) => g.guard === "escalation")?.why, facts_replan: d.facts.replan, launch: launchNow(l2) } };
};

// P-7.5 first clause: the launched attester tiers of attestations 1, 2 and 3
const attTierFlow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("atttiers", plans.one, { routing: "live" });
  await F.route(b);
  const out = [];
  let lane = await F.assignIteration(b);
  await F.finishIteration(b, lane, ADD_A);
  for (let n = 0; n < 3; n++) {
    const at = await F.assignAttest(b, lane);
    const d = F.decisionsOf(b, "attester")[n];
    out.push({ tier: d.ran.tier, guards: guardsOf(d), settings: F.settings(at.command) });
    await F.recordAttest(b, lane, at, verdict);
    if (n < 2) {
      lane = await F.assignIteration(b);
      await F.finishIteration(b, lane, ADD_A);
    }
  }
  return out;
};

// P-7.5 second clause: the first attestation floored to high, then a trivial answer still launches high
const monotonicFlow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("mono", plans.protStep, { routing: "live" });
  await F.route(b);
  const l1 = await F.assignIteration(b);
  await F.finishIteration(b, l1, ADD_A);
  const a1 = await F.assignAttest(b, l1);
  const d1 = F.decisionsOf(b, "attester")[0];
  await F.recordAttest(b, l1, a1, verdict);
  const l2 = await F.assignIteration(b);
  await F.finishIteration(b, l2, ADD_TEST);
  const a2 = await F.assignAttest(b, l2);
  const d2 = F.decisionsOf(b, "attester")[1];
  return {
    a1: { tier: d1.routed.tier, guards: guardsOf(d1) },
    a2: { tier: d2.routed.tier, guards: guardsOf(d2), settings: F.settings(a2.command), min_tier: d2.facts.min_tier },
  };
};

// P-7.6: ceiling standard; a floored attestation, then an unprotected range that must still launch high; iteration 3
const ceilingFlow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("ceil", plans.protDiff, { routing: "live", routing_ceiling: "standard" });
  F.approveEdit(b, "T-1", "src/golden.json");
  await F.route(b);
  const l1 = await F.assignIteration(b);
  await F.finishIteration(b, l1, ADD_A_GOLDEN);
  const a1 = await F.assignAttest(b, l1);
  const d1 = F.decisionsOf(b, "attester")[0];
  await F.recordAttest(b, l1, a1, verdict);
  const l2 = await F.assignIteration(b);
  await F.finishIteration(b, l2, ADD_TEST);
  const a2 = await F.assignAttest(b, l2);
  const d2 = F.decisionsOf(b, "attester")[1];
  await F.recordAttest(b, l2, a2, verdict);
  const l3 = await F.assignIteration(b);
  const i3 = F.decisionsOf(b, "executor")[2];
  return {
    a1: { tier: d1.routed.tier, guards: guardsOf(d1) },
    a2: { tier: d2.routed.tier, guards: guardsOf(d2), settings: F.settings(a2.command) },
    i3: { tier: i3.routed.tier, guards: guardsOf(i3), launch: F.launchOf(F.laneOf(b, l3.lane_id).launch_spec.args) },
  };
};

// P-7.7: attestation 1 of task 1 falls back (it runs the fixed settings) and finds a defect; attestation 2 is locked,
// while task 2, none of whose attestations ran the fixed settings, routes normally
const lockFlow = async (verdict) => {
  resetRouting();
  const log = startLog(root);
  setFake({ delay_ms: 10000 });
  const b = await F.build("lock", plans.two, { routing: "live" });
  await F.route(b, ["T-1", "T-2"]);
  const l1 = await F.assignIteration(b, "T-1");
  assert.equal(F.decisionsOf(b, "executor", "T-1")[0].fallback, "timeout");
  await F.finishIteration(b, l1, ADD_A);
  const a1 = await F.assignAttest(b, l1);
  const d1 = F.decisionsOf(b, "attester", "T-1")[0];
  assert.equal(d1.fallback, "timeout");
  assert.equal(d1.ran.tier, null);
  await F.recordAttest(b, l1, a1, verdict);
  setFake({ complexity: 0, capability: 0 });
  const l1b = await F.assignIteration(b, "T-1");
  await F.finishIteration(b, l1b, ADD_TEST);
  const before = log.count();
  const a2 = await F.assignAttest(b, l1b);
  const a2Delta = log.count() - before; // read now: the task-2 requests below share the log
  const d2 = F.decisionsOf(b, "attester", "T-1")[1];
  const l2 = await F.assignIteration(b, "T-2");
  await F.finishIteration(b, l2, ADD_B);
  const mark = log.count();
  const aT2 = await F.assignAttest(b, l2);
  const dT2 = F.decisionsOf(b, "attester", "T-2")[0];
  return {
    a2: { delta: a2Delta, fixed: d2.fixed, settings: F.settings(a2.command), ran_tier: d2.ran.tier },
    t2: { delta: log.count() - mark, fixed: dT2.fixed, settings: F.settings(aT2.command) },
  };
};

// P-7.8: iteration 1 assigned under the kill switch (fixed settings, no decision), then the variable deleted
const offFirstFlow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("offfirst", plans.one, { routing: "live" });
  await F.route(b);
  process.env.SPEC_ROUTING = "off";
  const l1 = await F.assignIteration(b);
  assert.equal(F.stateOf(b).routing.decisions.length, 0);
  await F.finishIteration(b, l1, ADD_A);
  const a1 = await F.assignAttest(b, l1);
  assert.equal(F.stateOf(b).routing.decisions.length, 0);
  await F.recordAttest(b, l1, a1, verdict);
  delete process.env.SPEC_ROUTING;
  const l2 = await F.assignIteration(b);
  const d = F.decisionsOf(b, "executor")[0];
  return { i2: { tier: d.routed.tier, guards: guardsOf(d), prev_tier: d.facts.prev_tier, launch: F.launchOf(F.laneOf(b, l2.lane_id).launch_spec.args) } };
};

// P-7.9 and P-7.10: the attestation after a floored defect, under every fallback reason. `phase2` is a fake config,
// or a mutator run on the run state just before the second attestation is assigned.
const floorDefectFlow = async (verdict, phase2) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const log = startLog(root);
  const b = await F.build("defect", plans.protDiff, { routing: "live" });
  F.approveEdit(b, "T-1", "src/golden.json");
  await F.route(b);
  const l1 = await F.assignIteration(b);
  await F.finishIteration(b, l1, ADD_A_GOLDEN);
  const a1 = await F.assignAttest(b, l1);
  const d1 = F.decisionsOf(b, "attester")[0];
  assert.equal(d1.routed.tier, "high");
  await F.recordAttest(b, l1, a1, verdict);
  const l2 = await F.assignIteration(b);
  await F.finishIteration(b, l2, ADD_TEST);
  const before = log.count();
  if (typeof phase2 === "function") phase2(b);
  else setFake(phase2 ?? {});
  const a2 = await F.assignAttest(b, l2);
  const d = F.decisionsOf(b, "attester")[1];
  return {
    b,
    d,
    out: { delta: log.count() - before, fallback: d.fallback, caught: d.caught === true, ran_tier: d.ran.tier, guards: guardsOf(d), settings: F.settings(a2.command) },
  };
};

// the same in a child process: phase 1 under the fake, phase 2 with the fake off — no TypeSafe key (`nokey`) or a
// key and an SDK module that does not exist (`nosdk`). Prints every decision for a parent-side replay.
const floorDefectChild = (verdict, kind) => {
  const phase2 = kind === "nokey"
    ? `delete process.env.REVIEW_TRACKER_JEV_FAKE;`
    : `delete process.env.REVIEW_TRACKER_JEV_FAKE;
       process.env.TYPESAFE_API_KEY = "synthetic-local-test";
       process.env.REVIEW_TRACKER_JEV_TEST = "1";
       process.env.REVIEW_TRACKER_ROUTING_SDK_MODULE = "./routing-ac-no-such-sdk.mjs";`;
  const script = `
    import { execFileSync, spawnSync } from "node:child_process";
    import fs from "node:fs";
    import path from "node:path";
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.SPEC_RALPH_CHILD_ROOT, "child-")));
    process.env.REVIEW_TRACKER_STATE_DIR = path.join(dir, "state");
    process.env.REVIEW_TRACKER_REX = "0";
    process.env.REVIEW_TRACKER_NO_STDIO = "1";
    process.env.REVIEW_TRACKER_COMPANION_ROOT = ${JSON.stringify(path.join(HERE, "..", "companions"))};
    process.env.REVIEW_TRACKER_JEV_FAKE = "1";
    process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify({ complexity: 0, capability: 0 });
    delete process.env.SPEC_ROUTING;
    const { tools, setLegacyRules } = await import(${JSON.stringify(path.join(SERVER, "review-tracker.mjs"))});
    setLegacyRules(true);
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo, { recursive: true });
    const git = (...a) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main"); git("config", "user.email", "f@localhost"); git("config", "user.name", "f");
    for (const [n, c] of [["README.md", "base"], [".gitignore", ".spec-ralph/\\n"]]) fs.writeFileSync(path.join(repo, n), c);
    git("add", "."); git("commit", "-qm", "base");
    const planFile = path.join(dir, "p.plan.md");
    fs.writeFileSync(planFile, ${JSON.stringify(plans.protDiff)});
    const run = await tools.create_impl_run.run({ plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, routing: "live" });
    const st0 = JSON.parse(fs.readFileSync(run.state_file, "utf8"));
    await tools.approve_protected_edit.run({ run_id: run.run_id, task_id: "T-1", expected_revision: st0.revision, reason: "the step needs the golden data refreshed", decision_ref: "op-approve-1", path: "src/golden.json", base_sha: run.base_sha });
    await tools.route_wave.run({ run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const runIter = async (executor) => {
      const lane = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
      const r = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor } });
      if (r.status !== 0) throw new Error("lane command failed: " + r.stderr);
      return tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: lane.lane_id });
    };
    await runIter("mkdir -p src && printf x > src/a.mjs && printf g > src/golden.json");
    const a1 = await tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: "L-1" });
    fs.writeFileSync(a1.output_file, "ATTEST T-1: ${verdict} — checked\\n");
    await tools.record_lane_attest.run({ run_id: run.run_id, lane_id: "L-1" });
    await runIter("mkdir -p tests && printf t > tests/a.test.mjs");
    ${phase2}
    const a2 = await tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: "L-1" });
    const st = JSON.parse(fs.readFileSync(run.state_file, "utf8"));
    const d = st.routing.decisions.filter((x) => x.point === "attester")[1];
    const settings = (command) => {
      const out = {};
      for (const m of command.matchAll(/\\s'?--(executor-model|executor-effort|model|effort)'? '?([A-Za-z0-9._:/-]+)'?(?=\\s)/g)) out[m[1]] = m[2];
      return out;
    };
    process.stdout.write(JSON.stringify({
      fallback: d.fallback, caught: d.caught === true, ran_tier: d.ran.tier,
      guards: d.trace.guards.map((g) => g.guard), settings: settings(a2.command),
      decisions: st.routing.decisions, menu: st.routing.menu, ceiling: st.routing.ceiling,
    }));
  `;
  const env = { ...process.env, SPEC_RALPH_CHILD_ROOT: root };
  for (const k of ["REVIEW_TRACKER_JEV_FAKE", "REVIEW_TRACKER_ROUTING_FAKE", "REVIEW_TRACKER_ROUTING_FAKE_LOG", "TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_TEST", "REVIEW_TRACKER_ROUTING_SDK_MODULE", "SPEC_ROUTING", "NODE_TEST_CONTEXT", "NODE_OPTIONS"]) delete env[k];
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env, cwd: root, maxBuffer: 64 * 1024 * 1024 });
  if (ran.status !== 0) throw new Error(`child exited ${ran.status}: ${ran.stderr.slice(-2000)}`);
  return JSON.parse(ran.stdout);
};

// P-7.9's tail scenarios by verdict: the kill switch before attestation 2 (no decision saved, the off run's
// command), and the shadow run whose lock does not apply — the next attestation makes its request, records a
// routed pick and runs the fixed settings
const killSwitchAndShadow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const { b } = await floorDefectFlow(verdict, { complexity: 0, capability: 0 });
  setFake({ throw_in_block: "before_facts" });
  process.env.SPEC_ROUTING = "off";
  const before = F.stateOf(b).routing.decisions.length;
  const a2 = await F.assignAttest(b, F.stateOf(b).lanes.find((l) => l.status === "attesting"));
  const kill = { savedNoDecision: F.stateOf(b).routing.decisions.length === before, settings: F.settings(a2.command) };
  delete process.env.SPEC_ROUTING;
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const log = startLog(root);
  const shadow = await F.build("shadowlock", plans.protDiff);
  assert.equal(shadow.run.routing.mode, "shadow");
  F.approveEdit(shadow, "T-1", "src/golden.json");
  await F.route(shadow);
  const l1 = await F.assignIteration(shadow);
  await F.finishIteration(shadow, l1, ADD_A_GOLDEN);
  await F.recordAttest(shadow, l1, await F.assignAttest(shadow, l1), verdict);
  const l2 = await F.assignIteration(shadow);
  await F.finishIteration(shadow, l2, ADD_TEST);
  const mark = log.count();
  const a2s = await F.assignAttest(shadow, l2);
  const d2 = F.decisionsOf(shadow, "attester")[1];
  return {
    kill,
    shadow: { requests: log.count() - mark, fixed: d2.fixed, fallback: d2.fallback, tier: d2.routed.tier, settings: F.settings(a2s.command) },
  };
};

// P-7.11: a replacement lane's iteration 1 carries the streak; a one-defect step above standard; a streak over
// null prev_tier (both earlier iterations ran the fixed settings)
const threeTasksFlow = async (verdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("three", plans.three, { routing: "live", lane_iter_cap: 2, replan_after: 0 });
  await F.route(b, ["T-1", "T-2", "T-3"]);
  const stateLane = (taskId, status) => F.stateOf(b).lanes.find((l) => l.task_id === taskId && l.status === status);
  const launchNow = (lane) => F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args);
  const drive = async (task, executor, answered) => {
    if (answered) setFake(answered);
    const lane = await F.assignIteration(b, task);
    const launch = launchNow(lane);
    const d = F.decisionsOf(b, "executor", task).at(-1);
    const rec = await F.finishIteration(b, lane, executor);
    return { lane, d, launch, rec };
  };
  const attestRecord = async (task, verdictV) => {
    const lane = stateLane(task, "attesting");
    const at = await F.assignAttest(b, lane);
    return F.recordAttest(b, { lane_id: lane.id }, at, verdictV);
  };
  // task T: quick, then standard, then returned at the cap; a new lane carries the streak
  const t1 = await drive("T-1", ADD_A);
  assert.equal(t1.rec.lane_status, "attesting");
  await attestRecord("T-1", verdict);
  const t2 = await drive("T-1", ADD_A);
  await attestRecord("T-1", verdict);
  assert.ok(stateLane("T-1", "returned"));
  const tNew = await F.assignIteration(b, "T-1");
  const tLaunch = launchNow(tNew);
  const tD = F.decisionsOf(b, "executor", "T-1").at(-1);
  // task U: standard, then one defect above standard
  const u1 = await drive("T-2", ADD_B, { complexity: 2, capability: 2 });
  assert.equal(u1.rec.lane_status, "attesting");
  await attestRecord("T-2", verdict);
  const u2 = await drive("T-2", "mkdir -p src && printf b2 > src/b.mjs", { complexity: 0, capability: 0 });
  // task V: both iterations under the kill switch, then returned; a new lane escalates from a null prev_tier
  process.env.SPEC_ROUTING = "off";
  const v1 = await drive("T-3", "mkdir -p src && printf c > src/c.mjs");
  assert.equal(v1.rec.lane_status, "attesting");
  await attestRecord("T-3", verdict);
  await drive("T-3", "mkdir -p src && printf c2 > src/c.mjs");
  await attestRecord("T-3", verdict);
  delete process.env.SPEC_ROUTING;
  const vNew = await F.assignIteration(b, "T-3");
  const vLaunch = launchNow(vNew);
  const vD = F.decisionsOf(b, "executor", "T-3").at(-1);
  setFake({ complexity: 0, capability: 0 });
  const view = (d, launch) => ({ tier: d.routed.tier, guards: guardsOf(d), why: d.trace.guards.find((g) => g.guard === "escalation")?.why, facts: d.facts, launch });
  return { T: view(tD, tLaunch), T_launches: [t1.launch, t2.launch], U: view(u2.d, u2.launch), U_first: u1.launch, V: view(vD, vLaunch) };
};

// ---- the pins ----

test("P-7.1 one task at the fake's trivial answer: iteration 1 launches quick and iteration 2 after one PARTIAL launches standard with an escalation guard", async (t) => {
  const got = await streakFlow("PARTIAL");
  assert.deepEqual(got.i1, { tier: "quick", guards: [], launch: LANES.quick });
  assert.deepEqual(got.i2, { tier: "standard", guards: ["escalation"], launch: LANES.standard });
  pinRan(t, "P-7.1");
});

test("P-7.2 after a second consecutive PARTIAL iteration 3 launches high", async (t) => {
  const got = await streakFlow("PARTIAL");
  assert.deepEqual(got.i3, { tier: "high", guards: ["escalation"], launch: LANES.high });
  pinRan(t, "P-7.2");
});

test("P-7.3 two iterations that failed their checks with no review: iteration 3 launches high with an escalation guard naming the iteration", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await F.build("p73", plans.fail, { routing: "live" });
  await F.route(b);
  const srcOnly = "mkdir -p src && printf x > src/a.mjs";
  const l1 = await F.assignIteration(b);
  assert.equal((await F.finishIteration(b, l1, srcOnly)).lane_status, "checking");
  const l2 = await F.assignIteration(b);
  assert.equal((await F.finishIteration(b, l2, srcOnly)).lane_status, "checking");
  const l3 = await F.assignIteration(b);
  const [e1, e2, e3] = F.decisionsOf(b, "executor");
  assert.equal(e1.routed.tier, "quick");
  assert.equal(e2.routed.tier, "quick");
  assert.equal(e3.routed.tier, "high");
  assert.deepEqual(guardsOf(e3), ["escalation"]);
  assert.match(e3.trace.guards[0].why, /iteration 3/);
  assert.deepEqual(F.launchOf(F.laneOf(b, l3.lane_id).launch_spec.args), LANES.high);
  pinRan(t, "P-7.3");
});

test("P-7.4 with replan_after 1 one PARTIAL sends iteration 2 to high naming the replan signal; with replan_after 0 it steps to standard", async (t) => {
  const on = await replanFlow("PARTIAL", 1);
  assert.deepEqual(on.i1, LANES.quick);
  assert.deepEqual(on.i2, { tier: "high", guards: ["escalation"], why: "replan signal", facts_replan: true, launch: LANES.high });
  const off = await replanFlow("PARTIAL", 0);
  assert.deepEqual(off.i1, LANES.quick);
  assert.deepEqual(off.i2, { tier: "standard", guards: ["escalation"], why: "one review found defects; previous iteration ran quick", facts_replan: false, launch: LANES.standard });
  pinRan(t, "P-7.4");
});

test("P-7.5 the launched attester tiers of attestations 1 to 3 are non-decreasing, and a floored high first attestation holds the second at high", async (t) => {
  const tiers = await attTierFlow("PARTIAL");
  assert.deepEqual(tiers, [
    { tier: "quick", guards: [], settings: CODEX_SETTINGS.quick },
    { tier: "quick", guards: [], settings: CODEX_SETTINGS.quick },
    { tier: "quick", guards: [], settings: CODEX_SETTINGS.quick },
  ]);
  const mono = await monotonicFlow("PARTIAL");
  assert.deepEqual(mono.a1, { tier: "high", guards: ["floor"] });
  assert.deepEqual(mono.a2, { tier: "high", guards: ["monotonic"], settings: CODEX_SETTINGS.high, min_tier: "high" });
  pinRan(t, "P-7.5");
});

test("P-7.6 under a standard ceiling a floored attestation holds the next, unprotected one at high with a monotonic guard, and iteration 3 still launches high", async (t) => {
  const got = await ceilingFlow("PARTIAL");
  assert.deepEqual(got.a1, { tier: "high", guards: ["floor"] });
  assert.deepEqual(got.a2, { tier: "high", guards: ["monotonic"], settings: CODEX_SETTINGS.high });
  assert.deepEqual(got.i3, { tier: "high", guards: ["escalation"], launch: LANES.high });
  pinRan(t, "P-7.6");
});

test("P-7.7 a fixed-settings attestation that found a defect locks the task's next attestation to the fixed settings; another task routes normally; the predicate reads FIXED as unlocked", async (t) => {
  const got = await lockFlow("PARTIAL");
  assert.deepEqual(got.a2, { delta: 0, fixed: "earlier attestation ran fixed settings", settings: FIXED_ATTEST, ran_tier: null });
  assert.deepEqual(got.t2, { delta: 1, fixed: undefined, settings: CODEX_SETTINGS.quick });
  assert.equal(attestationLocked({ attest_runs: [{ verdict: "FIXED", ran_tier: null }] }, "live"), false);
  assert.equal(attestationLocked({ attest_runs: [{ verdict: "PARTIAL", ran_tier: null }] }, "live"), true);
  assert.equal(attestationLocked({ attest_runs: [] }, "live"), false);
  pinRan(t, "P-7.7");
});

test("a live task whose tracker predates attest_runs recovers the lock from the lane history and the routing decisions (F-021)", async (t) => {
  // attestation 1 falls back (timeout: it runs the fixed settings) and records PARTIAL; the state is then rewritten
  // as a pre-wave tracker (no attest_runs on the task) and the next attestation must still hold the fixed settings
  resetRouting();
  setFake({ delay_ms: 10000 });
  const b = await F.build("prewave", plans.two, { routing: "live" });
  await F.route(b, ["T-1", "T-2"]);
  const l1 = await F.assignIteration(b, "T-1");
  await F.finishIteration(b, l1, ADD_A);
  await F.recordAttest(b, l1, await F.assignAttest(b, l1), "PARTIAL");
  const st = F.stateOf(b);
  const task = st.tasks.find((x) => x.id === "T-1");
  assert.equal(task.attest_runs.length, 1);
  delete task.attest_runs;
  write(b.run.state_file, JSON.stringify(st, null, 2));
  setFake({ complexity: 0, capability: 0 });
  const l1b = await F.assignIteration(b, "T-1");
  await F.finishIteration(b, l1b, ADD_TEST);
  const a2 = await F.assignAttest(b, l1b);
  const d2 = F.decisionsOf(b, "attester", "T-1")[1];
  assert.equal(d2.fixed, "earlier attestation ran fixed settings");
  assert.equal(d2.ran.tier, null);
  assert.deepEqual(F.settings(a2.command), FIXED_ATTEST);
  // a tiered launch is not recovered as the fixed settings: the saved decision's tier keeps the lock off (the
  // monotonic floor already holds the attestation at that tier)
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b2 = await F.build("prewave-tier", plans.protStep, { routing: "live" });
  await F.route(b2);
  const m1 = await F.assignIteration(b2);
  await F.finishIteration(b2, m1, ADD_A);
  await F.recordAttest(b2, m1, await F.assignAttest(b2, m1), "PARTIAL");
  const st2 = F.stateOf(b2);
  const task2 = st2.tasks.find((x) => x.id === "T-1");
  delete task2.attest_runs;
  write(b2.run.state_file, JSON.stringify(st2, null, 2));
  const m2 = await F.assignIteration(b2);
  await F.finishIteration(b2, m2, ADD_TEST);
  const e2 = await F.assignAttest(b2, m2);
  const p2 = F.decisionsOf(b2, "attester", "T-1")[1];
  assert.equal(p2.fixed, undefined);
  assert.equal(p2.facts.min_tier, "high");
  assert.equal(p2.ran.tier, "high");
  assert.deepEqual(F.settings(e2.command), CODEX_SETTINGS.high);
  // the predicate itself, on recovered state: a defect verdict with no paired decision (the kill switch saved
  // none) holds; an unrecorded verdict holds; a paired tiered decision on an accounted lane does not (the lane
  // carries attest_count from every assign_lane_attest; without the counter the decision may not speak, so the
  // same state holds); counts that disagree hold
  const lanes = (history, id = "L-1") => [{ id, task_id: "T-1", history }];
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: lanes([{ attest: "PARTIAL" }]), routing: { decisions: [] } }), true);
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: lanes([{ attest_unrecorded: "NOT-FIXED" }]), routing: { decisions: [] } }), true);
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: [{ id: "L-1", task_id: "T-1", attest_count: 1, history: [{ attest: "PARTIAL" }] }], routing: { decisions: [{ point: "attester", task_id: "T-1", lane: "L-1", ran: { tier: "high" } }] } }), false);
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: lanes([{ attest: "PARTIAL" }]), routing: { decisions: [{ point: "attester", task_id: "T-1", lane: "L-1", ran: { tier: "high" } }] } }), true);
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: lanes([{ attest: "FIXED" }]), routing: { decisions: [] } }), false);
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: lanes([{ attest: "FIXED" }, { attest: "PARTIAL" }]), routing: { decisions: [{ point: "attester", task_id: "T-1", lane: "L-1", ran: { tier: null } }] } }), true);
  assert.equal(attestationLocked({ attest_runs: undefined }, "live", { lanes: [], routing: { decisions: [] } }), false);
});

test("P-7.8 an iteration assigned under the kill switch leaves prev_tier null: the next iteration after a PARTIAL steps to standard with an escalation guard", async (t) => {
  const got = await offFirstFlow("PARTIAL");
  assert.deepEqual(got.i2, { tier: "standard", guards: ["escalation"], prev_tier: null, launch: LANES.standard });
  pinRan(t, "P-7.8");
});

test("P-7.9 every fallback reason on the attestation after a floored defect still runs the high menu entry, and replay agrees on every stored decision", async (t) => {
  const cases = [
    ["timeout", { delay_ms: 10000 }, "timeout", false],
    ["low confidence", { confidence_capability: 0.2 }, "low confidence", false],
    ["error", { throw: true }, (f) => typeof f === "string" && f.includes("error"), false],
    ["invalid answer", { raw_answers: { complexity: 2 } }, "invalid answer", false],
    ["invalid input", (b) => {
      const st = F.stateOf(b);
      st.stakes_lines = 42; // the attester state carries stakes as a string: this is invalid input, facts.min_tier stays valid
      write(b.run.state_file, JSON.stringify(st, null, 2));
    }, "invalid input", false],
    ["caught before facts", { throw_in_block: "before_facts" }, "error", true],
    ["caught after facts", { throw_in_block: "after_facts" }, "error", true],
  ];
  for (const [label, phase2, fallback, caught] of cases) {
    const { b, d, out } = await floorDefectFlow("PARTIAL", phase2);
    const okFallback = typeof fallback === "function" ? fallback(out.fallback) : out.fallback === fallback;
    assert.ok(okFallback, `${label}: fallback ${out.fallback}`);
    assert.equal(out.caught, caught, `${label}: caught flag`);
    assert.deepEqual({ ran_tier: out.ran_tier, guards: out.guards, settings: out.settings }, DEFECT_EXPECT, label);
    assert.equal(d.mode, "live", label);
    const st = F.stateOf(b);
    for (const stored of st.routing.decisions) {
      const replayed = replayDecision(stored, ROUTING_POLICY, { menu: st.routing.menu, ceiling: st.routing.ceiling });
      assert.deepEqual(replayDifferences(stored, replayed), [], `${label}: replay of ${stored.point} disagrees`);
    }
  }
  // the same two in child processes: no key, and a keyed run whose SDK module does not exist
  for (const kind of ["nokey", "nosdk"]) {
    const got = floorDefectChild("PARTIAL", kind);
    assert.ok(got.fallback === "missing key" || (kind === "nosdk" && got.fallback === "missing sdk"), `${kind}: fallback ${got.fallback}`);
    assert.deepEqual({ ran_tier: got.ran_tier, guards: got.guards, settings: got.settings }, DEFECT_EXPECT, kind);
    for (const stored of got.decisions) {
      const replayed = replayDecision(stored, ROUTING_POLICY, { menu: got.menu, ceiling: got.ceiling });
      assert.deepEqual(replayDifferences(stored, replayed), [], `${kind}: replay of ${stored.point} disagrees`);
    }
  }
  // the kill switch before attestation 2: no decision, the off run's command; in shadow the lock does not
  // apply: the next attestation makes its request, records a routed pick, runs the fixed settings
  const tail = await killSwitchAndShadow("PARTIAL");
  assert.ok(tail.kill.savedNoDecision, "the kill switch saved no decision");
  assert.deepEqual(tail.kill.settings, FIXED_ATTEST);
  assert.equal(tail.shadow.requests, 1);
  assert.equal(tail.shadow.fixed, undefined);
  assert.equal(tail.shadow.fallback, undefined);
  assert.equal(tail.shadow.tier, "quick");
  assert.deepEqual(tail.shadow.settings, FIXED_ATTEST);
  pinRan(t, "P-7.9");
});

test("P-7.11 a replacement lane's iteration 1 escalates on the streak, one defect above standard goes high, and a streak over a null prev_tier goes high", async (t) => {
  const got = await threeTasksFlow("PARTIAL");
  assert.equal(got.T.tier, "high");
  assert.deepEqual(got.T.guards, ["escalation"]);
  assert.match(got.T.why, /2 consecutive PARTIAL\/NOT-FIXED reviews/);
  assert.deepEqual(got.T.facts, { protected: false, streak: 2, iteration: 1, replan: false, prev_tier: "standard", min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: false, changed_lines: null });
  assert.deepEqual(got.T.launch, LANES.high);
  assert.deepEqual(got.T_launches, [LANES.quick, LANES.standard]);
  assert.deepEqual(got.U_first, LANES.standard);
  assert.equal(got.U.tier, "high");
  assert.deepEqual(got.U.guards, ["escalation"]);
  assert.match(got.U.why, /one review found defects; previous iteration ran standard/);
  assert.deepEqual(got.U.launch, LANES.high);
  assert.equal(got.V.tier, "high");
  assert.deepEqual(got.V.guards, ["escalation"]);
  assert.match(got.V.why, /2 consecutive PARTIAL\/NOT-FIXED reviews/);
  assert.equal(got.V.facts.prev_tier, null);
  assert.equal(got.V.facts.streak, 2);
  assert.equal(got.V.facts.iteration, 1);
  assert.deepEqual(got.V.launch, LANES.high);
  pinRan(t, "P-7.11");
});

test("P-7.10 every scenario of P-7.1, P-7.2, P-7.4, P-7.5, P-7.6, P-7.7, P-7.8, P-7.9 and P-7.11 gives the same tiers, guards, reasons, deltas and settings with NOT-FIXED recorded", async (t) => {
  const streak = await streakFlow("NOT-FIXED");
  assert.deepEqual(streak.i1, { tier: "quick", guards: [], launch: LANES.quick });
  assert.deepEqual(streak.i2, { tier: "standard", guards: ["escalation"], launch: LANES.standard });
  assert.deepEqual(streak.i3, { tier: "high", guards: ["escalation"], launch: LANES.high });
  const replanOn = await replanFlow("NOT-FIXED", 1);
  assert.deepEqual(replanOn.i1, LANES.quick);
  assert.deepEqual(replanOn.i2, { tier: "high", guards: ["escalation"], why: "replan signal", facts_replan: true, launch: LANES.high });
  const replanOff = await replanFlow("NOT-FIXED", 0);
  assert.deepEqual(replanOff.i1, LANES.quick);
  assert.deepEqual(replanOff.i2, { tier: "standard", guards: ["escalation"], why: "one review found defects; previous iteration ran quick", facts_replan: false, launch: LANES.standard });
  const tiers = await attTierFlow("NOT-FIXED");
  assert.deepEqual(tiers, [
    { tier: "quick", guards: [], settings: CODEX_SETTINGS.quick },
    { tier: "quick", guards: [], settings: CODEX_SETTINGS.quick },
    { tier: "quick", guards: [], settings: CODEX_SETTINGS.quick },
  ]);
  const mono = await monotonicFlow("NOT-FIXED");
  assert.deepEqual(mono.a1, { tier: "high", guards: ["floor"] });
  assert.deepEqual(mono.a2, { tier: "high", guards: ["monotonic"], settings: CODEX_SETTINGS.high, min_tier: "high" });
  const ceil = await ceilingFlow("NOT-FIXED");
  assert.deepEqual(ceil.a1, { tier: "high", guards: ["floor"] });
  assert.deepEqual(ceil.a2, { tier: "high", guards: ["monotonic"], settings: CODEX_SETTINGS.high });
  assert.deepEqual(ceil.i3, { tier: "high", guards: ["escalation"], launch: LANES.high });
  const lock = await lockFlow("NOT-FIXED");
  assert.deepEqual(lock.a2, { delta: 0, fixed: "earlier attestation ran fixed settings", settings: FIXED_ATTEST, ran_tier: null });
  assert.deepEqual(lock.t2, { delta: 1, fixed: undefined, settings: CODEX_SETTINGS.quick });
  const offFirst = await offFirstFlow("NOT-FIXED");
  assert.deepEqual(offFirst.i2, { tier: "standard", guards: ["escalation"], prev_tier: null, launch: LANES.standard });
  const defectCases = [
    [{ delay_ms: 10000 }, "timeout", false],
    [{ confidence_capability: 0.2 }, "low confidence", false],
    [{ throw: true }, (f) => typeof f === "string" && f.includes("error"), false],
    [{ raw_answers: { complexity: 2 } }, "invalid answer", false],
    [(b) => {
      const st = F.stateOf(b);
      st.stakes_lines = 42;
      write(b.run.state_file, JSON.stringify(st, null, 2));
    }, "invalid input", false],
    [{ throw_in_block: "before_facts" }, "error", true],
    [{ throw_in_block: "after_facts" }, "error", true],
  ];
  for (const [phase2, fallback, caught] of defectCases) {
    const { out } = await floorDefectFlow("NOT-FIXED", phase2);
    const okFallback = typeof fallback === "function" ? fallback(out.fallback) : out.fallback === fallback;
    assert.ok(okFallback, `NOT-FIXED fallback ${out.fallback}`);
    assert.equal(out.caught, caught, `NOT-FIXED caught flag`);
    assert.deepEqual({ ran_tier: out.ran_tier, guards: out.guards, settings: out.settings }, DEFECT_EXPECT);
  }
  for (const kind of ["nokey", "nosdk"]) {
    const got = floorDefectChild("NOT-FIXED", kind);
    assert.ok(got.fallback === "missing key" || (kind === "nosdk" && got.fallback === "missing sdk"), `${kind}: fallback ${got.fallback}`);
    assert.deepEqual({ ran_tier: got.ran_tier, guards: got.guards, settings: got.settings }, DEFECT_EXPECT, kind);
  }
  const three = await threeTasksFlow("NOT-FIXED");
  assert.equal(three.T.tier, "high");
  assert.match(three.T.why, /2 consecutive PARTIAL\/NOT-FIXED reviews/);
  assert.deepEqual(three.T.facts, { protected: false, streak: 2, iteration: 1, replan: false, prev_tier: "standard", min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: false, changed_lines: null });
  assert.deepEqual(three.T.launch, LANES.high);
  assert.deepEqual(three.T_launches, [LANES.quick, LANES.standard]);
  assert.deepEqual(three.U_first, LANES.standard);
  assert.equal(three.U.tier, "high");
  assert.deepEqual(three.U.guards, ["escalation"]);
  assert.deepEqual(three.U.launch, LANES.high);
  assert.equal(three.V.tier, "high");
  assert.equal(three.V.facts.prev_tier, null);
  assert.deepEqual(three.V.launch, LANES.high);
  const tail = await killSwitchAndShadow("NOT-FIXED");
  assert.ok(tail.kill.savedNoDecision, "NOT-FIXED: the kill switch saved no decision");
  assert.deepEqual(tail.kill.settings, FIXED_ATTEST);
  assert.equal(tail.shadow.requests, 1);
  assert.equal(tail.shadow.fixed, undefined);
  assert.equal(tail.shadow.fallback, undefined);
  assert.equal(tail.shadow.tier, "quick");
  assert.deepEqual(tail.shadow.settings, FIXED_ATTEST);
  pinRan(t, "P-7.10");
});
