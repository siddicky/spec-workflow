import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write, refused } from "./helpers/realign.mjs";

const root = tmpRoot("rt-plan-adherence-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const d = drivers(tools);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const CLAIMS = ["AC-1", "AC-2", "AC-3"];
let n = 0;
async function build(params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "README.md": "fixture\n" } });
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText({ steps: 3 }));
  const all = { repro_citations: false, lane_iter_cap: 1, light_gate_max_lines: 0, ...params };
  const run = await createNewRulesBuild(tools, dir, { repo, plan, plan_opts: { steps: 3 }, runtime: runtimeFor(CLAIMS), params: all });
  const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(CLAIMS), ...all };
  return { run, call, state: () => read(run.state_file) };
}

const gateState = (b) => read(path.join(b.run.output_dir, "gate", "review-run", "tracker.json"));
const status = (b) => d.call("impl_status", { run_id: b.run.run_id });

async function attestLane(run, laneId, flagged) {
  const at = await d.call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, `${flagged ? "PLAN: FOLLOWS\n" : ""}ATTEST T-1: FIXED — checked the diff and ran it\n`);
  return d.call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
}

async function openGateAfterWave(b) {
  await d.call("route_wave", { run_id: b.run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await d.iterate(b.run, "T-1", "mkdir -p src && echo ok > src/f1.txt && seq 1 20 > src/app1.mjs && git add -A && git commit -qm f1");
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await attestLane(b.run, it.lane.lane_id, b.run.plan_adherence);
  await d.merge(b.run);
  return d.call("open_wave_gate", { run_id: b.run.run_id });
}

async function reportOf(b) {
  const closed = await d.call("close_impl_run", { run_id: b.run.run_id, outcome: "aborted" });
  return fs.readFileSync(closed.report, "utf8");
}

test("create_impl_run refuses a non-boolean plan_adherence", async () => {
  const b = await build();
  for (const bad of ["yes", 1, null])
    assert.match(await refused(tools.create_impl_run.run({ ...b.call, plan_adherence: bad })), /plan_adherence must be a boolean/);
});

test("P-1.1 plan_adherence: true is reported at creation, in impl_status, on the gate run and in the report, and kept on resume", async () => {
  const b = await build({ plan_adherence: true });
  assert.equal(b.run.plan_adherence, true);
  assert.equal(b.state().plan_adherence, true);
  assert.equal(status(b).plan_adherence, true);
  const resumed = await tools.create_impl_run.run({ ...b.call, plan_adherence: false });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.plan_adherence, true);
  assert.equal(b.state().plan_adherence, true);
  await openGateAfterWave(b);
  assert.equal(gateState(b).plan_adherence, true);
  assert.match(await reportOf(b), /^- plan_adherence: true$/m);
});

test("a build without plan_adherence, or with false, reports false everywhere, stores nothing and a resume does not set it", async () => {
  for (const extra of [{}, { plan_adherence: false }]) {
    const b = await build(extra);
    assert.equal(b.run.plan_adherence, false);
    assert.equal(status(b).plan_adherence, false);
    assert.equal(Object.hasOwn(b.state(), "plan_adherence"), false);
    const resumed = await tools.create_impl_run.run({ ...b.call, plan_adherence: true });
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.plan_adherence, false);
    assert.equal(Object.hasOwn(b.state(), "plan_adherence"), false);
    assert.equal(status(b).plan_adherence, false);
    await openGateAfterWave(b);
    assert.equal(Object.hasOwn(gateState(b), "plan_adherence"), false);
    assert.match(await reportOf(b), /^- plan_adherence: false$/m);
  }
});

test("list_runs advertises the plan_adherence capability on server 1.36.1", () => {
  const listed = d.call("list_runs", {});
  assert.equal(listed.server_version, "1.36.1");
  assert.ok(listed.capabilities.includes("plan_adherence"));
});
