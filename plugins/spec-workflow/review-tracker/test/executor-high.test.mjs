// executor_high (1.41.0): an executor iteration that live routing puts in the high tier runs the operator's executor_high_model;
// every other iteration, and every other role, keeps its own model.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, drivers, read, write } from "./helpers/realign.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

const root = tmpRoot("rt-executor-high-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  SPEC_WORKFLOW_SETTINGS: path.join(root, "settings.json"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
for (const k of ["SPEC_RALPH_EXECUTOR_CMD", "CLAUDE_COMPANION_MODEL", "CODEX_COMPANION_MODEL"]) delete process.env[k];
resetRouting();
const { tools } = await import("../server/review-tracker.mjs");
const ROUTER = await import("../server/router.mjs");
const driver = drivers(tools);
const call = async (...a) => driver.call(...a);
const SETTINGS = fileURLToPath(new URL("../bin/spec-settings.mjs", import.meta.url));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const SONNET = "claude-sonnet-5-6";
const OPUS = "claude-opus-5-6";
const EASY = { complexity: 0, capability: 0, deep: 0.1, stakes: 0.1, confidence: 0.9 };
const HARD = { complexity: 4, capability: 4, deep: 0.95, stakes: 0.9, confidence: 0.95 };
const HIGH = { executor_high_model: OPUS, executor_high_effort: "high" };

let n = 0;
async function build(params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(["AC-1", "T-2"]) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText({ steps: 2 }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  const run = await createNewRulesBuild(tools, dir, {
    repo, plan, plan_opts: { steps: 1 }, unprovable: { "T-2": "a fixture task with no check of its own" },
    params: { executor: "claude", executor_model: SONNET, attester: "codex", routing: "live", ...params },
  });
  const b = { run, run_id: run.run_id, state: () => read(run.state_file) };
  b.route = () => call("route_wave", { run_id: b.run_id, candidates: [{ task_id: "T-1" }] });
  b.assign = async (fake) => {
    setFake(fake);
    try {
      await call("assign_lane_iteration", { run_id: b.run_id, task_id: "T-1" });
    } finally {
      setFake(null);
    }
    const s = b.state();
    const lane = s.lanes.find((l) => l.task_id === "T-1");
    const args = lane.launch_spec.args;
    const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    return { lane, model: flag("--executor-model"), effort: flag("--executor-effort"), advisor: flag("--executor-advisor-model"), decision: s.routing.decisions?.at(-1) ?? null };
  };
  return b;
}
const replayDiff = (b, d) => {
  const s = b.state();
  return ROUTER.replayDifferences(d, ROUTER.replayDecision(d, null, { menu: s.routing.menu, ceiling: s.routing.ceiling }));
};

test("high-tier work runs the high model; easy work keeps the executor's own", async () => {
  const hard = await build(HIGH);
  assert.deepEqual(hard.run.executor_high, { model: OPUS, effort: "high" });
  assert.equal(hard.run.executor_high_note, undefined);
  await hard.route();
  const h = await hard.assign(HARD);
  assert.deepEqual(h.decision.ran, { vendor: "claude", model: OPUS, effort: "high", tier: "high" });
  assert.deepEqual([h.model, h.effort], [OPUS, "high"]);
  assert.equal(h.advisor, null, "the advisor model does not advise itself");
  assert.equal(h.decision.routed.model, SONNET, "what routing chose before the operator's rule stays on record");
  assert.equal(h.lane.attempts.at(-1).execution.model, OPUS);
  assert.deepEqual(replayDiff(hard, h.decision), []);

  const easy = await build(HIGH);
  await easy.route();
  const e = await easy.assign(EASY);
  assert.notEqual(e.decision.ran.tier, "high");
  assert.deepEqual([e.model, e.advisor], [SONNET, OPUS]);
  assert.deepEqual(replayDiff(easy, e.decision), []);
});

test("without executor_high, or without live routing, the model never changes", async () => {
  const none = await build();
  assert.equal(none.run.executor_high, undefined);
  await none.route();
  const a = await none.assign(HARD);
  assert.equal(a.decision.ran.tier, "high");
  assert.deepEqual([a.model, a.advisor], [SONNET, OPUS]);
  assert.equal(a.decision.executor_high, undefined);

  for (const routing of ["off", "shadow"]) {
    const b = await build({ ...HIGH, routing });
    assert.match(b.run.executor_high_note, /routing live/);
    await b.route();
    assert.equal((await b.assign(HARD)).model, SONNET, routing);
  }
});

test("a routing fallback keeps the executor's own model", async () => {
  const b = await build(HIGH);
  await b.route();
  const a = await b.assign({ ...HARD, confidence: 0.01 });
  assert.ok(a.decision.fallback, JSON.stringify(a.decision));
  assert.equal(a.model, SONNET);
});

test("the high model's own effort is not cut to executor_effort", async () => {
  const b = await build({ ...HIGH, executor_effort: "medium" });
  await b.route();
  const a = await b.assign(HARD);
  assert.deepEqual([a.model, a.effort], [OPUS, "high"]);
  assert.equal(a.decision.effort_clamp, undefined);
  assert.deepEqual(replayDiff(b, a.decision), []);
});

test("refusals: another vendor, an effort it does not take, an effort alone", async () => {
  await assert.rejects(() => build({ executor_high_model: "gpt-6.2-sol" }), /codex model; it must be of the executor's vendor \(claude\)/);
  await assert.rejects(() => build({ executor_high_model: OPUS, executor_high_effort: "ultra" }), /executor_high\.effort/);
  await assert.rejects(() => build({ executor_high_effort: "high" }), /needs executor_high_model/);
});

test("a lane moves up when its next pass is harder, and keeps its high model after set_run_executor changes the run's", async () => {
  const b = await build(HIGH);
  await b.route();
  const first = await b.assign(EASY);
  assert.equal(first.model, SONNET);
  await call("set_run_executor", { run_id: b.run_id, executor: "claude", executor_effort: "medium", reason: "less effort" });
  assert.deepEqual(b.state().executor_high, { model: OPUS, effort: "high" }, "kept: the model did not change");
  const moved = await call("set_run_executor", { run_id: b.run_id, executor: "claude", executor_model: "claude-haiku-5-5", reason: "another model" });
  assert.equal(moved.change.to.executor_high, undefined);
  assert.equal(b.state().executor_high, undefined, "dropped with the model it was chosen for");
  await call("reset_lane", { run_id: b.run_id, lane_id: first.lane.id, reason: "fixture" });
  const next = await b.assign(HARD);
  assert.equal(next.lane.id, first.lane.id);
  assert.ok(next.lane.executor_pinned, "the lane was created before the change");
  assert.deepEqual([next.model, next.effort], [OPUS, "high"]);
});

test("saved settings: set, passed to a build, used as the default, refused, dropped with the provider", async () => {
  const run = (...args) => spawnSync(process.execPath, [SETTINGS, ...args], { encoding: "utf8", env: process.env });
  const buildArgs = () => JSON.parse(run("args", "--stage", "build").stdout);
  try {
    assert.equal(run("set", "routing", "live").status, 0);
    assert.equal(run("set", "ralph-executor", `claude:${SONNET}`).status, 0);
    assert.match(run("set", "ralph-executor-high", OPUS).stdout, /saved claude-opus-5-6@high/);
    assert.deepEqual([buildArgs().executor_high_model, buildArgs().executor_high_effort], [OPUS, "high"]);
    assert.equal(JSON.parse(run("args", "--stage", "plan").stdout).executor_high_model, undefined);
    assert.match(run("show").stdout, /executor=claude:claude-sonnet-5-6 \(high tier: claude-opus-5-6@high\)/);
    assert.deepEqual((await build()).run.executor_high, { model: OPUS, effort: "high" }, "the saved one is the default");
    assert.equal((await build({ executor_high_model: null })).run.executor_high, undefined, "null turns it off for one run");
    assert.equal((await build({ executor_model: "claude-haiku-5-5" })).run.executor_high, undefined, "another executor model does not take it");
    const bad = run("set", "ralph-executor-high", "gpt-6.2-sol");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /executor's vendor/);
    assert.match(run("set", "ralph-executor", "codex:gpt-6.2-sol").stdout, /dropped the high-tier model/);
    assert.equal(buildArgs().executor_high_model, undefined);
  } finally {
    fs.rmSync(process.env.SPEC_WORKFLOW_SETTINGS, { force: true });
  }
});
