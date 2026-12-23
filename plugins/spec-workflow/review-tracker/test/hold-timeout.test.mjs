// hold_policy ask_timeout and always_back (1.40.0): a plan deviation never leaves a build waiting for good. ask_timeout asks the
// operator and takes back_to_plan when hold_timeout_sec passes; always_back sends every deviation back and accepts none.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, drivers, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-hold-timeout-");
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
const driver = drivers(tools);
const call = async (...a) => driver.call(...a);
const BIN = fileURLToPath(new URL("../bin", import.meta.url));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const quietly = async (fn) => {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await fn(); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
};

const EXTRA = "\n## Pins\n\n- P-1.1 [AC-1.E1] src/one.txt reads exactly \"one\".\n";
const CLAIMS = ["AC-1", "P-1.1", "T-2"];
const UNPROVABLE = { "P-1.1": "a fixture pin with no runtime check of its own", "T-2": "a fixture task with no check of its own" };
const WHAT = "packet counting instead of masterBox()";
const DEVIATES = `PLAN: DEVIATES — ${WHAT}`;

let n = 0;
function fixture() {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2, extra: EXTRA }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  write(path.join(dir, "build.md"), "# fixture spec\n\n## Acceptance criteria\n\n- AC-1 The file src/one.txt holds the word one after step 1.\n\n```contract\nac: AC-1\nensures:\n  E1: src/one.txt holds the word one\n```\n");
  return async (p) => createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 1 }, unprovable: UNPROVABLE, params: { monotonic_gate: true, plan_adherence: true, ...p } });
}
async function build(params = {}) {
  const create = fixture();
  const run = await create(params);
  const b = { run, create, run_id: run.run_id, state: () => read(run.state_file) };
  b.lane = () => b.state().lanes.find((l) => l.id === b.laneId);
  b.task = () => b.state().tasks.find((t) => t.id === "T-1");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await quietly(() => driver.iterate(run, "T-1", "mkdir -p src && echo one > src/f1.txt"));
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  b.laneId = it.lane.lane_id;
  return b;
}
async function attest(b, plan, stance = "FIXED") {
  const assigned = await call("assign_lane_attest", { run_id: b.run_id, lane_id: b.laneId });
  write(b.lane().attest.output_file, `${plan}\nATTEST T-1: ${stance} — read the diff and ran the checks\n`);
  return { assigned, rec: await call("record_lane_attest", { run_id: b.run_id, lane_id: b.laneId }) };
}
// the hold was recorded `sec` seconds ago
const age = (b, sec) => {
  const s = b.state();
  s.lanes.find((l) => l.id === b.laneId).plan_hold.at = new Date(Date.now() - sec * 1000).toISOString();
  write(b.run.state_file, JSON.stringify(s, null, 2));
};
const timeOut = (b, more = {}) => call("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, timed_out: true, ...more });

test("ask_timeout: the lane is held, the default is 15 s, and the attestation says how to wait", async () => {
  const b = await build({ hold_policy: "ask_timeout" });
  assert.equal(b.run.hold_policy, "ask_timeout");
  assert.equal(b.run.hold_timeout_sec, 15);
  const { assigned, rec } = await attest(b, DEVIATES);
  assert.ok(!fs.readFileSync(assigned.prompt_file, "utf8").includes("FAILS-CLOSED"), "the attester gets the ask prompt");
  assert.equal(rec.lane_status, "held");
  assert.equal(rec.plan_hold.reason, WHAT);
  assert.equal(rec.hold_timeout.seconds, 15);
  assert.match(rec.hold_timeout.wait_command, /hold-wait\.mjs'? --state .* --lane /);
  assert.match(rec.hold_timeout.then, /"timed_out":true/);
  assert.match(rec.next, /timed_out: true after 15 s/);
  const st = await call("impl_status", { run_id: b.run_id });
  assert.equal(st.hold_timeout_sec, 15);
  const action = st.next_actions.find((a) => a.tool === "answer_plan_hold");
  assert.equal(action.args.lane_id, b.laneId, JSON.stringify(st.next_actions));
  assert.equal(action.mechanical, false);
});

test("ask_timeout: timed_out is refused early, then sends the lane back to the plan in the policy's name", async () => {
  const b = await build({ hold_policy: "ask_timeout", hold_timeout_sec: 60 });
  await attest(b, DEVIATES);
  await assert.rejects(timeOut(b), /has \d+ s left to answer \(hold_timeout_sec 60\)/);
  assert.equal(b.lane().status, "held");
  age(b, 61);
  for (const k of ["answer", "reason", "decision_ref"]) await assert.rejects(timeOut(b, { [k]: k === "answer" ? "accept_deviation" : "x" }), new RegExp(`timed_out takes no ${k}`));
  await assert.rejects(timeOut(b, { auto: true }), /never under --auto/);
  const out = await timeOut(b);
  assert.equal(out.answer, "back_to_plan");
  assert.equal(out.lane_status, "checking");
  assert.match(out.next, /^assign_lane_iteration/);
  assert.equal(out.decision_ref, "hold_policy ask_timeout, no operator answer in 60 s");
  assert.equal(b.task().accepted_deviations, undefined);
  assert.equal(b.task().plan_guidance.length, 1);
  const next = await call("assign_lane_iteration", { run_id: b.run_id, task_id: "T-1" });
  const prompt = fs.readFileSync(next.prompt_file, "utf8");
  assert.ok(prompt.includes("the run's hold policy sent it back to the plan"), "not told as the operator's decision");
  assert.ok(prompt.includes(WHAT));
  const closed = await call("close_impl_run", { run_id: b.run_id, outcome: "aborted", reason: "test fixture" });
  assert.equal(closed.plan_holds[0].by, "hold_policy ask_timeout");
  assert.equal(closed.hold_timeout_sec, 60);
  assert.match(fs.readFileSync(closed.report, "utf8"), /- hold_policy: ask_timeout \(60 s\)/);
});

test("ask_timeout: the operator's own answer still counts, and a second answer is refused", async () => {
  const b = await build({ hold_policy: "ask_timeout" });
  await attest(b, DEVIATES);
  const out = await call("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "accept_deviation", reason: "fine by me", decision_ref: "chat" });
  assert.equal(out.lane_status, "done");
  assert.equal(b.task().accepted_deviations[0].reason, "fine by me");
  await assert.rejects(timeOut(b), /is not held/);
});

test("ask_timeout on the last iteration returns the task, and never accepts it", async () => {
  const b = await build({ hold_policy: "ask_timeout", lane_iter_cap: 1 });
  await attest(b, DEVIATES);
  age(b, 20);
  const out = await timeOut(b);
  assert.equal(out.lane_status, "returned");
  assert.equal(out.task_status, "returned");
});

test("a paused run does not time out, and the other policies refuse timed_out", async () => {
  const b = await build({ hold_policy: "ask_timeout" });
  await attest(b, DEVIATES);
  age(b, 20);
  await call("pause_impl_run", { run_id: b.run_id, reason: "lunch" });
  await assert.rejects(timeOut(b), /does not time out on a paused run/);
  await call("unpause_impl_run", { run_id: b.run_id });
  await call("set_hold_policy", { run_id: b.run_id, hold_policy: "ask", by: "Sid", reason: "ask me" });
  assert.equal(b.state().hold_timeout_sec, undefined);
  await assert.rejects(timeOut(b), /needs hold_policy ask_timeout: this run has ask/);
  assert.equal(b.lane().status, "held");
});

test("the answer, reason and decision_ref are still required without timed_out", async () => {
  const b = await build();
  await attest(b, DEVIATES);
  const base = { run_id: b.run_id, lane_id: b.laneId };
  await assert.rejects(call("answer_plan_hold", base), /reason/);
  await assert.rejects(call("answer_plan_hold", { ...base, reason: "x" }), /decision_ref/);
  await assert.rejects(call("answer_plan_hold", { ...base, reason: "x", decision_ref: "y" }), /answer must be one of/);
});

test("always_back: every deviation goes back at once, even one rated FAILS-CLOSED, and the last iteration returns the task", async () => {
  const b = await build({ hold_policy: "always_back" });
  const { assigned, rec } = await attest(b, DEVIATES);
  assert.ok(!fs.readFileSync(assigned.prompt_file, "utf8").includes("FAILS-CLOSED"));
  assert.equal(rec.lane_status, "checking", JSON.stringify(rec));
  assert.equal(rec.plan_hold, undefined);
  assert.equal(rec.hold_timeout, undefined);
  assert.equal(rec.plan_hold_answer.decision_ref, "hold_policy always_back, rule 1 (iterations left)");

  const last = await build({ hold_policy: "always_back", lane_iter_cap: 1 });
  const end = (await attest(last, `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}`)).rec;
  assert.equal(end.task_status, "returned", JSON.stringify(end));
  assert.equal(end.plan_hold_answer.rule, 4);
  assert.equal(last.task().accepted_deviations, undefined);
  assert.equal(last.state().plan_hold_known_issues[0].answer, "return_task");
});

test("always_back leaves a FOLLOWS attestation alone", async () => {
  const b = await build({ hold_policy: "always_back" });
  const { rec } = await attest(b, "PLAN: FOLLOWS");
  assert.equal(rec.task_status, "done");
  assert.equal(rec.plan_hold_answer, undefined);
});

test("set_hold_policy on a held lane: always_back answers it, ask_timeout keeps it and lifts the plan-hold pause only", async () => {
  const a = await build();
  await attest(a, DEVIATES);
  await call("pause_impl_run", { run_id: a.run_id, reason: `plan hold on ${a.laneId}: ${WHAT}` });
  const back = await call("set_hold_policy", { run_id: a.run_id, hold_policy: "always_back", by: "Sid", reason: "never ask" });
  assert.equal(back.answered[0].rule, 1);
  assert.equal(back.unpaused, true);
  assert.equal(a.lane().status, "checking");

  const b = await build();
  await attest(b, DEVIATES);
  await call("pause_impl_run", { run_id: b.run_id, reason: `plan hold on ${b.laneId}: ${WHAT}` });
  const wait = await call("set_hold_policy", { run_id: b.run_id, hold_policy: "ask_timeout", hold_timeout_sec: 30, by: "Sid", reason: "15 s is short" });
  assert.equal(wait.hold_timeout_sec, 30);
  assert.equal(wait.answered, undefined);
  assert.equal(wait.unpaused, true);
  assert.equal(b.lane().status, "held");
  assert.equal(b.state().hold_policy_note.set, "ask_timeout (30 s)");

  const c = await build();
  await call("pause_impl_run", { run_id: c.run_id, reason: "lunch" });
  await call("set_hold_policy", { run_id: c.run_id, hold_policy: "ask_timeout", by: "Sid", reason: "go on" });
  assert.ok(c.state().pause, "any other pause stays");
});

test("bad values are refused at the start and on a running build; a resume keeps what the run has", async () => {
  const create = fixture();
  await assert.rejects(create({ hold_policy: "maybe" }), /hold_policy must be one of ask\|ask_timeout\|auto_policy\|always_back/);
  await assert.rejects(create({ hold_timeout_sec: 15 }), /hold_timeout_sec needs hold_policy ask_timeout/);
  await assert.rejects(create({ hold_policy: "always_back", hold_timeout_sec: 15 }), /needs hold_policy ask_timeout/);
  for (const bad of [0, 4, 3601, 7.5, "15"]) await assert.rejects(create({ hold_policy: "ask_timeout", hold_timeout_sec: bad }), /hold_timeout_sec/);
  const b = await build({ hold_policy: "ask_timeout" });
  await assert.rejects(call("set_hold_policy", { run_id: b.run_id, by: "Sid", reason: "x" }), /hold_policy/);
  await assert.rejects(call("set_hold_policy", { run_id: b.run_id, hold_policy: "ask", hold_timeout_sec: 20, by: "Sid", reason: "x" }), /needs hold_policy ask_timeout/);
  const again = await b.create({ hold_policy: "ask_timeout", hold_timeout_sec: 60 });
  assert.equal(again.resumed, true);
  assert.equal(again.hold_timeout_sec, 15);
  assert.match(again.hold_policy_note, /ask_timeout \(60 s\) was not applied: this run keeps ask_timeout \(15 s\)/);
});

test("hold-wait: ends when the time is up, at once when the lane was answered, and refuses a run with no time limit", async () => {
  const file = path.join(root, "wait.json");
  const state = (status, policy = { hold_policy: "ask_timeout", hold_timeout_sec: 1 }) => write(file, JSON.stringify({ ...policy, lanes: [{ id: "L-1", status }] }));
  const wait = (lane = "L-1") => spawnSync(process.execPath, [path.join(BIN, "hold-wait.mjs"), "--state", file, "--lane", lane], { encoding: "utf8" });
  state("held");
  const t0 = Date.now();
  const up = wait();
  assert.equal(up.status, 0, up.stderr);
  assert.match(up.stdout, /^timed_out: no answer for L-1 in 1 s/);
  assert.ok(Date.now() - t0 >= 1000);
  state("checking");
  assert.match(wait().stdout, /^answered: L-1 is checking/);
  state("held", { hold_policy: "ask" });
  assert.equal(wait().status, 2);
  assert.equal(wait("L-9").status, 2);
});

test("the wait command the tracker returns runs as given", async () => {
  const b = await build({ hold_policy: "ask_timeout", hold_timeout_sec: 5 });
  const { rec } = await attest(b, DEVIATES);
  const out = execFileSync("/bin/sh", ["-c", rec.hold_timeout.wait_command], { encoding: "utf8" });
  assert.match(out, /^timed_out: /);
  assert.equal((await timeOut(b)).answer, "back_to_plan", "the tracker agrees the time is up");
});

test("spec-settings saves both policies, drops a stale time, and passes them to the build stage only", () => {
  const settings = path.join(root, "settings.json");
  const cli = (...args) => execFileSync(process.execPath, [path.join(BIN, "spec-settings.mjs"), ...args], { env: { ...process.env, SPEC_WORKFLOW_SETTINGS: settings }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const args = (stage) => JSON.parse(cli("args", "--stage", stage));
  cli("set", "hold-policy", "ask_timeout:30");
  assert.equal(args("build").hold_policy, "ask_timeout");
  assert.equal(args("build").hold_timeout_sec, 30);
  assert.equal(args("plan").hold_timeout_sec, undefined);
  assert.match(cli("show"), /30 s to answer a plan hold/);
  cli("set", "hold-policy", "ask_timeout");
  assert.equal(args("build").hold_timeout_sec, undefined);
  assert.match(cli("show"), /15 s to answer a plan hold/);
  cli("set", "hold-policy", "ask_timeout:45");
  cli("set", "hold-policy", "always_back");
  assert.deepEqual(read(settings), { hold_policy: "always_back" });
  assert.match(cli("show"), /never asks and never accepts/);
  for (const bad of ["ask:15", "ask_timeout:1", "ask_timeout:x", "ask_timeout:15:2", "always_back:15"]) assert.throws(() => cli("set", "hold-policy", bad), undefined, bad);
  cli("set", "hold-policy", "ask_timeout:45");
  cli("unset", "hold-policy");
  assert.equal(fs.existsSync(settings) ? read(settings).hold_timeout_sec : undefined, undefined, "unset removes the time too");
  cli("show");
});
