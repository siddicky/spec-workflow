// AC-6 (model-routing plan, step 5): the floors. A protected path (the step's Files, or the range an attestation
// reviews, or the lane's diff since the wave base) floors an executor at `standard` and an attester at `high`;
// a `touches_stakes` answer at or above the policy floor does the same; the ceiling clamps first and never undoes
// a floor. Run it through `node test/routing-pins.mjs AC-6`. Expected values are the plan's `## Pins` P-6.1 to
// P-6.9 and P-1.1's menu, written out here (not read from the router): claude quick claude-haiku-5-5/high,
// standard claude-sonnet-5-6/high, high claude-opus-5-6/medium; codex gpt-6.2-sol at low, medium, high. Builds
// are created under old rules, as test/repro-handover.test.mjs does, in their own temporary git repos; the fake
// stands in for TypeSafe.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, startLog } from "./routing-fixtures.mjs";
import { makePlan, flow, git } from "./routing-ac-flow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac06-")));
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

// the effort-only default menu (when executor_model / attester_model are null, provider fallbacks low/medium/high apply)
const CLAUDE = { quick: [null, "low"], standard: [null, "medium"], high: [null, "high"] };
const CODEX = { quick: "low", standard: "medium", high: "high" };
// the plans the pins build on
const PLAN_ONE = makePlan({ slug: "floors", steps: [{ files: "src/a.mjs", check: "test -f README.md" }] });
// the step's own Files name the protected path
const PLAN_PROT_STEP = makePlan({ slug: "floors-prot", steps: [{ files: "src/a.mjs", check: "test -f README.md" }], protectedPaths: ["src/a.mjs"] });
// the step names no protected path; the diff changes one (golden), so the iteration needs an approval
const PLAN_PROT_DIFF = makePlan({ slug: "floors-golden", steps: [{ files: "src/a.mjs", check: "test -f README.md" }], protectedPaths: ["src/golden.json"] });
const ADD_A = "mkdir -p src && printf x > src/a.mjs";

const guardsOf = (d) => d.trace.guards.map((g) => g.guard);

test("P-6.1 a task whose step Files name a protected path launches the executor at standard with a floor guard and the attester at high", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const b = await F.build("p61", PLAN_PROT_STEP, { routing: "live" });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [ex] = F.decisionsOf(b, "executor");
  assert.deepEqual(guardsOf(ex), ["floor"]);
  assert.equal(ex.routed.tier, "standard");
  assert.deepEqual(F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args),
    { "--executor-lane": "claude", "--executor-model": CLAUDE.standard[0], "--executor-effort": CLAUDE.standard[1] });
  await F.finishIteration(b, lane, ADD_A);
  const at = await F.assignAttest(b, lane);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), ["floor"]);
  assert.equal(att.routed.tier, "high");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.high });
  pinRan(t, "P-6.1");
});

test("P-6.2 with the fake at stakes 0.4 and no protected path the executor launches standard and the attester high, the guard naming touches_stakes", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0.4 });
  const b = await F.build("p62", PLAN_ONE, { routing: "live" });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [ex] = F.decisionsOf(b, "executor");
  assert.deepEqual(guardsOf(ex), ["floor"]);
  assert.match(ex.trace.guards[0].why, /touches_stakes/);
  assert.equal(ex.routed.tier, "standard");
  assert.deepEqual(F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args),
    { "--executor-lane": "claude", "--executor-model": CLAUDE.standard[0], "--executor-effort": CLAUDE.standard[1] });
  await F.finishIteration(b, lane, ADD_A);
  const at = await F.assignAttest(b, lane);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), ["floor"]);
  assert.match(att.trace.guards[0].why, /touches_stakes/);
  assert.equal(att.routed.tier, "high");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.high });
  pinRan(t, "P-6.2");
});

test("P-6.3 with the fake at stakes 0.1 and no protected path the executor and the attester launch quick with no floor guard", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0.1 });
  const b = await F.build("p63", PLAN_ONE, { routing: "live" });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [ex] = F.decisionsOf(b, "executor");
  assert.deepEqual(guardsOf(ex), []);
  assert.equal(ex.routed.tier, "quick");
  assert.deepEqual(F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args),
    { "--executor-lane": "claude", "--executor-model": CLAUDE.quick[0], "--executor-effort": CLAUDE.quick[1] });
  await F.finishIteration(b, lane, ADD_A);
  const at = await F.assignAttest(b, lane);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), []);
  assert.equal(att.routed.tier, "quick");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.quick });
  pinRan(t, "P-6.3");
});

test("P-6.4 a step that names no protected path but whose iteration diff changes one (approved) floors the attester at high", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const b = await F.build("p64", PLAN_PROT_DIFF, { routing: "live" });
  F.approveEdit(b, "T-1", "src/golden.json");
  await F.route(b);
  const lane = await F.assignIteration(b);
  // the first iteration's executor sees no protected path yet: its own files name none and it has no diff
  const [ex] = F.decisionsOf(b, "executor");
  assert.deepEqual(guardsOf(ex), []);
  assert.equal(ex.routed.tier, "quick");
  await F.finishIteration(b, lane, "mkdir -p src && printf x > src/a.mjs && printf g > src/golden.json");
  const at = await F.assignAttest(b, lane);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), ["floor"]);
  assert.equal(att.routed.tier, "high");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.high });
  pinRan(t, "P-6.4");
});

test("P-6.5 with routing_ceiling standard and the fake at (4, 4) an executor with no floor launches standard with a ceiling guard", async (t) => {
  resetRouting();
  setFake({ complexity: 4, capability: 4, stakes: 0 });
  const b = await F.build("p65", PLAN_ONE, { routing: "live", routing_ceiling: "standard" });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [ex] = F.decisionsOf(b, "executor");
  assert.deepEqual(guardsOf(ex), ["ceiling"]);
  assert.equal(ex.trace.demand, 1);
  assert.equal(ex.routed.tier, "standard");
  assert.deepEqual(F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args),
    { "--executor-lane": "claude", "--executor-model": CLAUDE.standard[0], "--executor-effort": CLAUDE.standard[1] });
  pinRan(t, "P-6.5");
});

test("P-6.6 with routing_ceiling quick and a protected task the floor still launches the executor at standard and the attester at high", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const b = await F.build("p66", PLAN_PROT_STEP, { routing: "live", routing_ceiling: "quick" });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [ex] = F.decisionsOf(b, "executor");
  // the fake says quick, the ceiling is quick: nothing to clamp, so only the floor guard entry exists
  assert.deepEqual(guardsOf(ex), ["floor"]);
  assert.equal(ex.routed.tier, "standard");
  assert.deepEqual(F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args),
    { "--executor-lane": "claude", "--executor-model": CLAUDE.standard[0], "--executor-effort": CLAUDE.standard[1] });
  await F.finishIteration(b, lane, ADD_A);
  const at = await F.assignAttest(b, lane);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), ["floor"]);
  assert.equal(att.routed.tier, "high");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.high });
  pinRan(t, "P-6.6");
});

test("P-6.7 the protected task of P-6.4 failing its first check: iteration 2 launches standard with a floor guard and no escalation", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const b = await F.build("p67", PLAN_PROT_DIFF, { routing: "live" });
  F.approveEdit(b, "T-1", "src/golden.json");
  await F.route(b);
  const lane = await F.assignIteration(b);
  const rec = await F.finishIteration(b, lane, "mkdir -p src && printf x > src/a.mjs && printf g > src/golden.json && rm README.md");
  assert.equal(rec.lane_status, "checking");
  const lane2 = await F.assignIteration(b);
  assert.equal(lane2.lane_id, lane.lane_id);
  const [ex1, ex2] = F.decisionsOf(b, "executor");
  assert.equal(ex1.routed.tier, "quick");
  assert.deepEqual(guardsOf(ex2), ["floor"]);
  assert.equal(ex2.routed.tier, "standard");
  assert.equal(ex2.facts.streak, 0);
  assert.equal(ex2.facts.prev_tier, "quick");
  assert.deepEqual(F.launchOf(F.laneOf(b, lane2.lane_id).launch_spec.args),
    { "--executor-lane": "claude", "--executor-model": CLAUDE.standard[0], "--executor-effort": CLAUDE.standard[1] });
  pinRan(t, "P-6.7");
});

test("P-6.8 a protected diff in iteration 1 (approved, check failed) and a tests-only iteration 2: the first attestation launches high with a floor guard and a diffstat holding both paths", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const log = startLog(root);
  // the check depends on the test file, so the failing iteration 1 leaves README.md alone and the passing
  // iteration 2 changes the test file alone
  const b = await F.build("p68", makePlan({ slug: "floors-golden-test", steps: [{ files: "src/a.mjs", check: "test -f tests/a.test.mjs" }], protectedPaths: ["src/golden.json"] }), { routing: "live" });
  F.approveEdit(b, "T-1", "src/golden.json");
  await F.route(b);
  const lane = await F.assignIteration(b);
  const rec1 = await F.finishIteration(b, lane, "mkdir -p src && printf x > src/a.mjs && printf g > src/golden.json");
  assert.equal(rec1.lane_status, "checking");
  const before2 = F.laneOf(b, lane.lane_id).last_head_sha;
  const lane2 = await F.assignIteration(b);
  const rec2 = await F.finishIteration(b, lane2, "mkdir -p tests && printf t > tests/a.test.mjs");
  assert.equal(rec2.lane_status, "attesting");
  const laneRec = F.laneOf(b, lane2.lane_id);
  assert.deepEqual(git(laneRec.worktree, "diff", "--name-only", `${before2}..${laneRec.last_head_sha}`).split("\n"), ["tests/a.test.mjs"]);
  const at = await F.assignAttest(b, lane2);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), ["floor"]);
  assert.equal(att.routed.tier, "high");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.high });
  const rows = log.lines().filter((l) => l.state.point === "attester").at(-1).state.diffstat;
  assert.ok(rows.some((r) => r.path === "src/golden.json"));
  assert.ok(rows.some((r) => r.path === "tests/a.test.mjs"));
  pinRan(t, "P-6.8");
});

test("P-6.9 a step whose Files name a protected path while its iteration changes only an unprotected test file: the attester launches high with a floor guard", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const log = startLog(root);
  const b = await F.build("p69", PLAN_PROT_STEP, { routing: "live" });
  await F.route(b);
  const lane = await F.assignIteration(b);
  await F.finishIteration(b, lane, "mkdir -p tests && printf t > tests/a.test.mjs");
  const at = await F.assignAttest(b, lane);
  const [att] = F.decisionsOf(b, "attester");
  assert.deepEqual(guardsOf(att), ["floor"]);
  assert.equal(att.routed.tier, "high");
  assert.deepEqual(F.settings(at.command), { effort: CODEX.high });
  const rows = log.lines().filter((l) => l.state.point === "attester").at(-1).state.diffstat;
  assert.deepEqual(rows, [{ path: "tests/a.test.mjs", added: 1, removed: 0 }]);
  pinRan(t, "P-6.9");
});

test("a live Neon executor caps xhigh at the stored high effort and replays that launch", async () => {
  resetRouting();
  setFake({ complexity: 4, capability: 4, stakes: 1 });
  const { defaultMenu, replayDecision, replayDifferences } = await import("../server/router.mjs");
  const menu = defaultMenu();
  menu.models = { ...(menu.models ?? {}), "gemini-4-neon": [
    { tier: "quick", effort: "medium" }, { tier: "standard", effort: "high" }, { tier: "high", effort: "xhigh" },
  ] };
  const b = await F.build("neon-cap", PLAN_PROT_STEP, {
    routing: "live", executor: "agy", executor_model: "gemini-4-neon", executor_effort: "high", routing_menu: menu,
  });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [decision] = F.decisionsOf(b, "executor");
  assert.equal(decision.routed.effort, "xhigh");
  assert.equal(decision.ran.effort, "high");
  assert.equal(decision.ran.model, "gemini-4-neon-high");
  assert.deepEqual(lane.effort_clamp, { requested: "xhigh", effective: "high", ceiling: "high", reason: "saved executor effort" });
  assert.deepEqual(F.launchOf(F.laneOf(b, lane.lane_id).launch_spec.args), {
    "--executor-lane": "agy", "--executor-model": "gemini-4-neon-high", "--executor-effort": "high",
  });
  assert.deepEqual(replayDifferences(decision, replayDecision(decision, null, { menu })), []);
});

test("a visual lane keeps its own effort even when it shares the primary vendor", async () => {
  resetRouting();
  setFake({ complexity: 4, capability: 4, stakes: 1 });
  const plan = makePlan({ steps: [{ files: "e2e/login.visual.spec.ts", check: "test -f README.md && printf playwright" }] });
  const b = await F.build("visual-budget", plan, {
    routing: "live", executor: "codex", executor_effort: "minimal",
    visual_provider: "codex", visual_model: "gpt-6.1-terra",
  });
  await F.route(b);
  const lane = await F.assignIteration(b);
  const [decision] = F.decisionsOf(b, "executor");
  assert.equal(F.laneOf(b, lane.lane_id).visual, true);
  assert.equal(lane.execution.effort, "high");
  assert.equal(lane.effort_clamp, undefined);
  assert.equal(decision.effort_ceiling, undefined);
});

test("a persisted failover lane can launch in shadow mode when its vendor lacks the primary effort", async () => {
  resetRouting();
  setFake({ complexity: 4, capability: 4, stakes: 1 });
  const b = await F.build("failover-budget", PLAN_ONE, {
    routing: "shadow", executor: "codex", executor_effort: "minimal",
  });
  await F.route(b);
  const started = await F.assignIteration(b);
  const state = F.stateOf(b);
  const lane = state.lanes.find(({ id }) => id === started.lane_id);
  // Resume the lane after its original executor was replaced.
  Object.assign(lane, { status: "interrupted", executor: "claude" });
  fs.writeFileSync(b.run.state_file, JSON.stringify(state));
  const assigned = await F.assignIteration(b);
  const decision = F.decisionsOf(b, "executor").at(-1);
  assert.equal(assigned.lane_id, lane.id);
  assert.equal(assigned.execution.vendor, "claude");
  assert.equal(assigned.execution.effort, "high");
  assert.equal(assigned.effort_clamp, undefined);
  assert.equal(decision.effort_ceiling, undefined);
});

test("an impossible primary effort gets an actionable refusal before assignment", async () => {
  resetRouting();
  const b = await F.build("unsupported-budget", PLAN_ONE, {
    routing: "shadow", executor: "agy", executor_model: "gemini-4-neon", executor_effort: "none",
  });
  await F.route(b);
  await assert.rejects(async () => F.assignIteration(b), (error) => {
    assert.equal(error.constructor.name, "ToolError");
    assert.match(error.message, /executor_effort: agy cannot run gemini-4-neon-low at or below executor effort none/);
    return true;
  });
  assert.deepEqual(F.stateOf(b).lanes, []);
});
