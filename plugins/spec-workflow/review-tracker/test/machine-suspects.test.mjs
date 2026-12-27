// Calls that used to write over a state they had not read: after a wait, on a lane that had landed, on a lane still at work,
// from a result nobody asked for. Each refuses (or ignores it) and names a call that is accepted.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, createNewRulesBuild, installFakeDocker, drivers, execRules, read, write } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-machine-sus-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(["AC-1", "AC-2"]) });
const executor = path.join(env.root, "exec.sh");
write(executor, "#!/bin/sh\nmkdir -p src\necho x >> src/f1.txt\necho x >> src/f2.txt\n");
fs.chmodSync(executor, 0o755);
const newBuild = async (name) => {
  const repo = makeRepo(env.root, name, { stateDir: env.stateDir });
  const run = await createNewRulesBuild(tools, env.root, { name, repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return run;
};
const edit = (run, fn) => { const s = read(run.state_file); fn(s); write(run.state_file, s); };
// what a refusal must be: a guard id, and a next action the tracker knows
const refused = async (p, guard, tool) => {
  const err = await Promise.resolve().then(p).then(() => assert.fail(`${guard}: accepted`), (e) => e);
  assert.equal(err.guard, guard, err.message);
  assert.equal(err.nextAction?.[0]?.tool, tool);
  assert.ok(tools[tool], tool);
};

let run, id, lane;
before(async () => {
  run = await newBuild("suspects");
  id = { run_id: run.run_id };
  lane = await D.call("assign_lane_iteration", { ...id, task_id: "T-1" });
});

test("reset_lane does not overwrite a lane that moved while its workers died", async () => {
  const saved = fs.readFileSync(run.state_file, "utf8");
  const pending = D.call("reset_lane", { ...id, lane_id: lane.lane_id });
  edit(run, (s) => { s.lanes[0].status = "attesting"; s.lanes[0].last_head_sha = "a".repeat(40); });
  await refused(() => pending, "reset_lane.lane_moved", "impl_status");
  assert.equal(read(run.state_file).lanes[0].status, "attesting");
  fs.writeFileSync(run.state_file, saved);
  // the way on: nothing moved, the same call resets
  assert.equal((await D.call("reset_lane", { ...id, lane_id: lane.lane_id })).status, "interrupted");
  await D.call("assign_lane_iteration", { ...id, task_id: "T-1" });
});

test("close_impl_run aborted does not overwrite a close that finished while the workers died", async () => {
  const saved = fs.readFileSync(run.state_file, "utf8");
  const pending = D.call("close_impl_run", { ...id, outcome: "aborted" });
  edit(run, (s) => { s.status = "closed"; s.outcome = "complete"; });
  await refused(() => pending, "close_impl_run.closed_meanwhile", "impl_status");
  assert.equal(read(run.state_file).outcome, "complete");
  fs.writeFileSync(run.state_file, saved);
});

test("a result for a reproduction the runner was not handed is ignored and recorded as an event", async () => {
  // Run the lane, then hand the record a result that names an unresolved reproduction (host-judged build)
  const { spawnSync } = await import("node:child_process");
  const again = read(run.state_file).lanes[0];
  const a = await D.call("reset_lane", { ...id, lane_id: again.id }).then(() => D.call("assign_lane_iteration", { ...id, task_id: "T-1" }));
  assert.equal(spawnSync("/bin/sh", ["-c", a.command], { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor }, encoding: "utf8" }).status, 0);
  const file = path.join(read(run.state_file).lanes[0].out_dir, "result.json");
  const result = read(file);
  write(file, { ...result, repros: [{ id: "R-9", outcome: "verified", base_sha: result.head_sha }] });
  edit(run, (s) => {
    s.repro_container = { on: false };
    s.tasks[0].repros = [{ id: "R-9", status: "unresolved", behaviour: "b", cmd: "true", file: "test/x.test.mjs", reviewed_sha: result.head_sha }];
  });
  await D.call("record_lane_iteration", { ...id, lane_id: a.lane_id });
  const s = read(run.state_file);
  assert.equal(s.tasks[0].repros[0].status, "unresolved");
  assert.ok(s.events.some((e) => /R-9.*not handed to the runner/.test(e.text ?? e.msg ?? JSON.stringify(e))));
  edit(run, (x) => { delete x.tasks[0].repros; x.repro_container = { on: true, service: "web", reason: null }; });
});

test("record_wave_merge does not retire the live lane of a branch a repair carried in", async () => {
  const id1 = read(run.state_file).lanes[0].id;
  await D.attest(run, id1, "T-1");
  await D.assignMerge(run);
  const saved = fs.readFileSync(run.state_file, "utf8");
  const resultFile = read(run.state_file).waves[0].merge_assigned.result_path;
  const result = fs.readFileSync(resultFile, "utf8");
  edit(run, (s) => {
    const other = { ...s.lanes[0], id: "L-9", branch: "carried", status: "attesting", task_id: "T-9", merged: false };
    s.lanes.push(other);
    s.tasks.push({ ...s.tasks[0], id: "T-9", status: "active", title: "carried" }, { ...s.tasks[0], id: "T-10", status: "done", source: "merge-conflict", conflict_branch: "carried", local_checks: [], ac_refs: [] });
  });
  write(resultFile, { ...JSON.parse(result), already: [{ lane: "L-9", branch: "carried" }] });
  await refused(() => D.call("record_wave_merge", id), "record_wave_merge.repaired_lane_live", "reset_lane");
  // the way on: the lane is handed back, then the record supersedes it
  await D.call("reset_lane", { ...id, lane_id: "L-9" });
  await D.call("record_wave_merge", id);
  assert.equal(read(run.state_file).lanes.find((l) => l.id === "L-9").status, "superseded");
  fs.writeFileSync(run.state_file, saved);
  fs.writeFileSync(resultFile, result);
});

test("resolve_task accepted refuses a lane that landed or was superseded; the task is routed again", async () => {
  await D.call("record_wave_merge", id);
  D.gateOpen(run);
  // what the gate leaves when it reopens a finding's task: returned, its last branch kept
  edit(run, (s) => { s.tasks[0].status = "returned"; s.tasks[0].last_branch = s.lanes[0].branch; });
  await refused(() => D.call("resolve_task", { ...id, task_id: "T-1", resolution: "accepted", reason: "good enough" }), "accept.lane_landed", "route_wave");
  assert.equal(read(run.state_file).tasks[0].status, "returned");
  edit(run, (s) => { s.lanes[0].status = "superseded"; s.lanes[0].merged = false; });
  await refused(() => D.call("resolve_task", { ...id, task_id: "T-1", resolution: "accepted", reason: "good enough" }), "accept.lane_landed", "route_wave");
  edit(run, (s) => { s.lanes[0].status = "done"; s.lanes[0].merged = true; });
  assert.deepEqual((await D.call("route_wave", { ...id, candidates: ["T-1"] })).picked, ["T-1"]);
});
