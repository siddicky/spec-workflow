// The gate judges what the merge left, a retry runs when one is due, and one merge worker runs at a time. Every refusal here
// names a call, and the test takes it.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, createNewRulesBuild, installFakeDocker, drivers, execRules, git, read, write } from "./helpers/realign.mjs";
import { processRecord } from "../bin/lane-iter.mjs";

const env = setupTestEnv("rt-machine-gate-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(["AC-1"]) });
const executor = path.join(env.root, "exec.sh");
write(executor, "#!/bin/sh\nmkdir -p src\necho x >> src/f1.txt\n");
fs.chmodSync(executor, 0o755);

let run, id, repo, merged;
const edit = (fn) => { const s = read(run.state_file); fn(s, s.waves.at(-1)); write(run.state_file, s); };
const wave = () => read(run.state_file).waves.at(-1);
const next = async () => (await D.call("impl_status", id)).next;
const gateFile = () => { const s = read(run.state_file); const found = fs.readdirSync(path.join(path.dirname(run.state_file), s.run8), { recursive: true }).filter((f) => String(f).endsWith("review-run/tracker.json")); return path.join(path.dirname(run.state_file), s.run8, String(found[0])); };
const editGate = (fn) => { const g = read(gateFile()); fn(g); write(gateFile(), g); };
const refused = async (p, guard, tool) => {
  const err = await Promise.resolve().then(p).then(() => assert.fail(`${guard}: accepted`), (e) => e);
  assert.equal(err.guard, guard, err.message);
  assert.equal(err.nextAction?.[0]?.tool, tool);
};
const retry = async () => { const a = await D.call("retry_wave_verification", id); await D.runShellAsync(a.command); return D.call("record_wave_merge", id); };
const settled = async () => { const g = await D.gateReview(run); assert.equal(g.gate, "OPEN", JSON.stringify(g)); };

before(async () => {
  repo = makeRepo(env.root, "gate-evidence", { stateDir: env.stateDir });
  run = await createNewRulesBuild(tools, env.root, { name: "gate-evidence", repo, plan_opts: { steps: 1 } });
  id = { run_id: run.run_id };
  await D.call("route_wave", { ...id, candidates: ["T-1"] });
  const { lane } = await D.iterate(run, "T-1", executor);
  await D.attest(run, lane.lane_id, "T-1");
});

test("a second merge worker is not assigned while the first is alive", async () => {
  const a = await D.call("assign_wave_merge", id);
  const worker = spawn("sleep", ["60"], { stdio: "ignore", detached: true });
  const pidfile = path.join(path.dirname(a.manifest_file), "merge.pid");
  write(pidfile, `${processRecord(worker.pid)}\n`);
  await refused(() => D.call("assign_wave_merge", id), "assign_wave_merge.worker_running", "record_wave_merge");
  const gone = new Promise((r) => worker.on("exit", r));
  worker.kill("SIGKILL");
  await gone;
});

test("a merge assignment whose lane was resolved meanwhile is assigned again", async () => {
  const a = await D.assignMerge(run);
  assert.ok(a);
  const saved = fs.readFileSync(run.state_file, "utf8");
  edit((s) => { s.lanes[0].status = "superseded"; s.tasks[0].status = "skipped"; });
  assert.match((await next())[0], /^assign_wave_merge again .*L-1, now superseded/);
  await refused(() => D.call("record_wave_merge", id), "record_wave_merge.assignment_broken", "assign_wave_merge");
  assert.deepEqual((await D.call("assign_wave_merge", id)).lanes ?? [], []);
  fs.writeFileSync(run.state_file, saved);
  merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
});

test("a passed merge with current receipts is not verified again", async () => {
  await refused(() => D.call("retry_wave_verification", id), "retry_wave_verification.not_due", "impl_status");
  assert.ok(wave().merge);
});

test("no gate opens or is recorded while a verification retry is due", async () => {
  edit((s, w) => { w.verification_retry = true; w.merge.all_checks_passed = false; });
  await refused(() => D.call("open_wave_gate", id), "open_wave_gate.retry_due", "retry_wave_verification");
  await refused(() => D.call("record_wave_gate", id), "record_wave_gate.retry_due", "retry_wave_verification");
  assert.match((await next())[0], /^retry_wave_verification /);
  assert.equal((await retry()).all_checks_passed, true);
});

test("a run whose gate was opened before its retry is told to finish the reviewers first", async () => {
  const gate = await D.call("open_wave_gate", id);
  const saved = fs.readFileSync(run.state_file, "utf8");
  const lane = gate.gate_lanes[0].lane;
  editGate((g) => { g.lanes[lane].status = "assigned"; });
  edit((s, w) => { w.verification_retry = true; });
  assert.match((await next())[0], new RegExp(`^next_action \\{"run_id":"${gate.gate_run_id}"\\}`));
  await refused(() => D.call("record_wave_gate", id), "record_wave_gate.retry_due", "next_action");
  await refused(() => D.call("retry_wave_verification", id), "retry_wave_verification.reviews_in_flight", "next_action");
  editGate((g) => { g.lanes[lane].status = "unassigned"; });
  fs.writeFileSync(run.state_file, saved);
});

test("a reviewer left over from an earlier cycle is named before a new cycle opens", async () => {
  const saved = fs.readFileSync(run.state_file, "utf8");
  const gate = fs.readFileSync(gateFile(), "utf8");
  editGate((g) => { g.lanes[Object.keys(g.lanes)[0]].status = "assigned"; });
  edit((s, w) => { w.retry_gate_cycle_floor = w.gate_cycle; delete w.gate; delete w.gate_cycle; delete w.gate_scope; });
  assert.match((await next())[0], /^next_action .*lanes still in flight/);
  await refused(() => D.call("open_wave_gate", id), "open_wave_gate.reviews_in_flight", "next_action");
  fs.writeFileSync(gateFile(), gate);
  assert.equal((await next())[0], "open_wave_gate");
  fs.writeFileSync(run.state_file, saved);
});

test("a cycle that judged another head is not this wave's verdict; open_wave_gate opens one that does", async () => {
  const before = wave().gate_cycle;
  editGate((g) => { g.snapshots[String(g.cycle)] = "f".repeat(40); });
  await refused(() => D.call("record_wave_gate", id), "record_wave_gate.other_head", "open_wave_gate");
  assert.match((await next())[0], /^open_wave_gate/);
  await settled();
  assert.equal(wave().gate_cycle, before + 1);
});

test("a gate run advanced on its own is caught up with, not refused for good", async () => {
  await D.call("next_cycle", { run_id: read(run.state_file).gate_run_id, snapshot: "e".repeat(40) });
  await refused(() => D.call("record_wave_gate", id), "record_wave_gate.cycle_mismatch", "open_wave_gate");
  await settled();
});

test("a wave marked as having nothing to review is reviewed once that no longer holds", async () => {
  edit((s, w) => { delete w.gate; delete w.gate_cycle; delete w.gate_snapshot; w.gate_scope = { scope: "none", why: "was empty", sat_out: [] }; });
  await refused(() => D.call("record_wave_gate", id), "record_wave_gate.review_needed", "open_wave_gate");
  // the gate run's cycle is new to the wave and judged this very head: it is taken up as it stands
  assert.equal((await D.gate(run)).gate, "OPEN");
  assert.ok(wave().gate_cycle);
});

test("a gate run closed on its own is opened again for its build", async () => {
  edit((s, w) => { delete w.gate; });
  await D.call("close_run", { run_id: read(run.state_file).gate_run_id, reason: "by hand", force: true });
  assert.match((await next())[0], /^open_wave_gate/);
  assert.equal((await D.call("open_wave_gate", id)).idempotent, true);
  assert.equal(read(gateFile()).status, "open");
  assert.equal((await D.call("record_wave_gate", id)).gate, "OPEN");
});

test("a moved head is verified again although both failure retries are spent", async () => {
  edit((s, w) => { w.verification_attempts = [1, 2].map(() => ({ merge: { ...w.merge, all_checks_passed: false }, assignment: w.merge_assigned, gate: null, gate_cycle: null })); });
  const branch = read(run.state_file).integration_branch;
  const tree = git(repo, "rev-parse", `${branch}^{tree}`);
  const commit = git(repo, "commit-tree", tree, "-p", git(repo, "rev-parse", branch), "-m", "by hand");
  git(path.join(repo, ".spec-ralph", "worktrees", "_merge"), "reset", "-q", "--hard", commit);
  assert.equal(git(repo, "rev-parse", branch), commit);
  assert.match((await next())[0], /^retry_wave_verification /);
  assert.equal((await retry()).all_checks_passed, true);
  await settled();
  assert.equal((await D.call("close_impl_run", { ...id, outcome: "complete" })).outcome, "complete");
});
