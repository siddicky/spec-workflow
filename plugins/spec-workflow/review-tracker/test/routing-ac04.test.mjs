// AC-4 (model-routing plan, step 4): on a live run the executor's launch arguments and the attest command carry the decision's `ran`
// settings; a run with routing off keeps today's attester model. Run it through `node test/routing-pins.mjs AC-4`.
// Expected values are the plan's `## Pins` P-4.1 to P-4.3, written out here (not read from the router). Builds are created under old
// rules in their own temporary git repos, as test/repro-handover.test.mjs does; the fake stands in for TypeSafe.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac04-")));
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

const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
};
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const call = (name, args) => tools[name].run(args);

const PLAN = `# live plan
> Status: APPROVED by user on 2026-12-03

## Steps

1. **Touch a file.** Files: \`src/a.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`test -f README.md\`
`;
let seq = 0;
const build = async (label, extra = {}) => {
  const name = `${label}-${seq++}`;
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const planFile = path.join(root, `${name}.plan.md`);
  write(planFile, PLAN);
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
  return { name, repo, run };
};
const stateOf = (b) => read(b.run.state_file);
const decisions = (b, point) => stateOf(b).routing.decisions.filter((d) => d.point === point);
const settings = (command) => {
  const out = {};
  for (const m of command.matchAll(/\s'?--(executor-model|executor-effort|model|effort)'? '?([A-Za-z0-9._:/-]+)'?(?=\s)/g)) out[m[1]] = m[2];
  return out;
};
const runCommand = (command) => {
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo 'x' >> src/a.mjs" };
  delete env.NODE_TEST_CONTEXT; // the lane command is not part of this test run
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env });
  assert.equal(ran.status, 0, ran.stderr);
};
// route, assign and run the iteration, record it; returns the lane assignment
const toAttesting = async (b) => {
  await call("route_wave", { run_id: b.run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await call("assign_lane_iteration", { run_id: b.run.run_id, task_id: "T-1" });
  runCommand(lane.command);
  const rec = await call("record_lane_iteration", { run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting");
  return lane;
};

test("P-4.1 on a live run the executor launches with the routed model and effort, and the decision's ran is its routed choice", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await build("p41", { routing: "live" });
  await call("route_wave", { run_id: b.run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await call("assign_lane_iteration", { run_id: b.run.run_id, task_id: "T-1" });
  assert.deepEqual(settings(lane.command), { "executor-effort": "low" });
  const stored = stateOf(b).lanes[0].launch_spec.args;
  assert.equal(stored.includes("--executor-model"), false);
  assert.equal(stored[stored.indexOf("--executor-effort") + 1], "low");
  assert.equal(stored[stored.indexOf("--executor-lane") + 1], "claude");
  const [d] = decisions(b, "executor");
  assert.deepEqual(d.ran, d.routed);
  assert.deepEqual(d.ran, { vendor: "claude", model: null, effort: "low", tier: "quick" });
  // with an explicit executor_model, routing keeps that model and uses its model-specific effort ladder
  const bModel = await build("p41m", { routing: "live", executor_model: "claude-sonnet-5-5" });
  await call("route_wave", { run_id: bModel.run.run_id, candidates: [{ task_id: "T-1" }] });
  const laneM = await call("assign_lane_iteration", { run_id: bModel.run.run_id, task_id: "T-1" });
  assert.deepEqual(settings(laneM.command), { "executor-model": "claude-sonnet-5-5", "executor-effort": "medium" });
  const [dM] = decisions(bModel, "executor");
  assert.deepEqual(dM.ran, dM.routed);
  assert.deepEqual(dM.ran, { vendor: "claude", model: "claude-sonnet-5-5", effort: "medium", tier: "quick" });
  pinRan(t, "P-4.1");
});

test("P-4.2 on a live run the attest command carries the routed model and effort, and the decision's ran is its routed choice", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await build("p42", { routing: "live" });
  const lane = await toAttesting(b);
  const at = await call("assign_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.deepEqual(settings(at.command), { effort: "low" });
  assert.equal(stateOf(b).lanes[0].attest.command, at.command);
  const [d] = decisions(b, "attester");
  assert.deepEqual(d.ran, d.routed);
  assert.deepEqual(d.ran, { vendor: "codex", model: null, effort: "low", tier: "quick" });
  // with an explicit attester_model, routing keeps that model and uses its model-specific effort ladder
  const bModel = await build("p42m", { routing: "live", attester_model: "gpt-6-luna" });
  const laneM = await toAttesting(bModel);
  const atM = await call("assign_lane_attest", { run_id: bModel.run.run_id, lane_id: laneM.lane_id });
  assert.deepEqual(settings(atM.command), { model: "gpt-6-luna", effort: "medium" });
  const [dM] = decisions(bModel, "attester");
  assert.deepEqual(dM.ran, dM.routed);
  assert.deepEqual(dM.ran, { vendor: "codex", model: "gpt-6-luna", effort: "medium", tier: "quick" });
  pinRan(t, "P-4.2");
});

test("P-4.3 with routing off the attest command carries the run's attester_model, and none without one", async (t) => {
  resetRouting();
  const withModel = await build("p43a", { routing: "off", attester_model: "gpt-6-luna" });
  const lane = await toAttesting(withModel);
  const at = await call("assign_lane_attest", { run_id: withModel.run.run_id, lane_id: lane.lane_id });
  assert.ok(at.command.includes("--model 'gpt-6-luna'"), at.command);
  assert.deepEqual(stateOf(withModel).routing.decisions, []);
  const without = await build("p43b", { routing: "off" });
  const lane2 = await toAttesting(without);
  const at2 = await call("assign_lane_attest", { run_id: without.run.run_id, lane_id: lane2.lane_id });
  assert.ok(!at2.command.includes("--model"), at2.command);
  pinRan(t, "P-4.3");
});
