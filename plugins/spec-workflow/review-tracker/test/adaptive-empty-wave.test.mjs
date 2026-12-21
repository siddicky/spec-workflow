import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateArgs } from "../server/schema.mjs";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-adaptive-empty-");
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

let n = 0;
async function build() {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  const claims = ["AC-1", "AC-2", "AC-3"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "README.md": "fixture\n" } });
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText({ steps: 3 }));
  const run = await createNewRulesBuild(tools, dir, { repo, plan, plan_opts: { steps: 3 }, runtime: runtimeFor(claims), params: { repro_citations: false, lane_iter_cap: 1, review_policy: "adaptive-v1", review_boundary_interval: 2 } });
  return { run, state: () => read(run.state_file) };
}

// One wave of T-<task> whose lane changes nothing (the lane is returned, the task stays open): the merge lands nothing.
async function emptyWave(b, task) {
  await d.call("route_wave", { run_id: b.run.run_id, candidates: [{ task_id: task }] });
  const it = await d.iterate(b.run, task, "true");
  assert.equal(it.rec.empty_diff, true);
  assert.equal(it.rec.task_status, "returned");
  await d.merge(b.run);
  const wave = b.state().waves.at(-1);
  assert.deepEqual(wave.merge.merged, []);
  return wave;
}

test("P-8.1 an empty nonfinal adaptive-v1 wave with an unresolved reproduction on its task gets a full gate, not the no-review shortcut", async () => {
  const b = await build();
  const wave = await emptyWave(b, "T-1");
  assert.equal(wave.n, 1);
  // the wave's task holds a reproduction the review left unresolved
  const st = b.state();
  st.tasks.find((t) => t.id === "T-1").repros = [{ id: "R-1", status: "unresolved" }];
  write(b.run.state_file, st);
  const gate = await d.call("open_wave_gate", { run_id: b.run.run_id });
  assert.notEqual(gate.no_review, true, JSON.stringify(gate.gate_scope));
  assert.equal(gate.gate_scope.scope, "full");
  assert.ok(gate.gate_scope.why.startsWith("adaptive-v1: "), gate.gate_scope.why);
  assert.equal(gate.gate_scope.why, "adaptive-v1: review left unresolved executable evidence");
  assert.ok(gate.gate_lanes.length > 0);
  assert.equal(typeof gate.cycle, "number");
});

test("P-9.1 an empty nonfinal adaptive-v1 wave on a boundary wave with no escalation reason gets no review, scope none", async () => {
  const b = await build();
  await emptyWave(b, "T-1");
  const first = await d.call("open_wave_gate", { run_id: b.run.run_id });
  assert.equal(first.no_review, true);
  await d.call("record_wave_gate", { run_id: b.run.run_id });
  const wave = await emptyWave(b, "T-2");
  assert.equal(wave.n, 2); // review_boundary_interval 2: a boundary-numbered wave
  assert.deepEqual(wave.merge.conflicts ?? [], []);
  const st = b.state();
  assert.ok(st.tasks.some((t) => t.status !== "done"), "the wave is nonfinal");
  assert.ok(st.tasks.every((t) => !(t.repros ?? []).some((r) => r.status === "unresolved") && !(t.protected_edits ?? []).length));
  const gate = await d.call("open_wave_gate", { run_id: b.run.run_id });
  assert.equal(gate.no_review, true, JSON.stringify(gate.gate_scope));
  assert.equal(gate.gate_scope.scope, "none");
  assert.equal(gate.cycle, null);
  assert.deepEqual(gate.gate_lanes, []);
  assert.doesNotMatch(gate.gate_scope.why, /adaptive-v1/);
});

test("route_wave takes a bare task id as {task_id}", async () => {
  const b = await build();
  // the tools/call handler validates against the schema before run: a bare id has to pass it, a number must not
  assert.deepEqual(validateArgs(tools.route_wave.schema, { run_id: b.run.run_id, candidates: ["T-1"] }), []);
  assert.notDeepEqual(validateArgs(tools.route_wave.schema, { run_id: b.run.run_id, candidates: [1] }), []);
  await d.call("route_wave", { run_id: b.run.run_id, candidates: ["T-1"] });
  assert.deepEqual(b.state().waves.at(-1).task_ids, ["T-1"]);
});
