// hold_policy: who answers a lane held by a PLAN: DEVIATES line. ask (default) keeps today's operator-only hold;
// auto_policy has record_lane_attest answer it at once by rule, so a hold never stops the run. Builds are created the
// way spec-ralph creates one (fake docker, monotonic_gate and plan_adherence on); no model call is made.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, drivers, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-hold-policy-");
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
const { unsafeHold } = await import("../server/impl.mjs");
const { DENIED_TOOLS } = await import("../bin/decider.mjs");
const driver = drivers(tools);
const call = driver.call;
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

let n = 0;
async function build(params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2, extra: EXTRA }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  write(path.join(dir, "build.md"), "# fixture spec\n\n## Acceptance criteria\n\n- AC-1 The file src/one.txt holds the word one after step 1.\n\n```contract\nac: AC-1\nensures:\n  E1: src/one.txt holds the word one\n```\n");
  const create = (p) => createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 1 }, unprovable: UNPROVABLE, params: { monotonic_gate: true, plan_adherence: true, ...p } });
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

async function attest(b, plan, stance = "FIXED", { raw = false } = {}) {
  const assigned = await call("assign_lane_attest", { run_id: b.run_id, lane_id: b.laneId });
  write(b.lane().attest.output_file, raw ? plan : `${plan}\nATTEST T-1: ${stance} — read the diff and ran the checks\n`);
  return { assigned, rec: await call("record_lane_attest", { run_id: b.run_id, lane_id: b.laneId }) };
}

test("default ask: the run echoes hold_policy ask, the prompt has no rating, the PLAN text is read as before, and DEVIATES holds", async () => {
  const b = await build();
  assert.equal(b.run.hold_policy, "ask");
  const { assigned, rec } = await attest(b, `PLAN: DEVIATES — FAILS-CLOSED checks are missing`);
  assert.ok(!fs.readFileSync(assigned.prompt_file, "utf8").includes("FAILS-CLOSED"));
  assert.equal(rec.lane_status, "held");
  assert.equal(rec.plan_hold.reason, "FAILS-CLOSED checks are missing");
  assert.equal(rec.plan_hold.severity, undefined);
  assert.match(rec.next, /answer_plan_hold/);
});

test("auto_policy rule 1: with iterations left the hold is answered back_to_plan at once and the run never holds", async () => {
  const b = await build({ hold_policy: "auto_policy" });
  assert.equal(b.run.hold_policy, "auto_policy");
  const { assigned, rec } = await attest(b, `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}`);
  assert.ok(fs.readFileSync(assigned.prompt_file, "utf8").includes("PLAN: DEVIATES FAILS-CLOSED"));
  assert.equal(rec.lane_status, "checking", JSON.stringify(rec));
  assert.equal(rec.plan_hold_answer.rule, 1);
  assert.equal(rec.plan_hold_answer.decision_ref, "hold_policy auto_policy, rule 1 (iterations left)");
  assert.match(rec.next, /^assign_lane_iteration/);
  assert.equal(b.lane().plan_hold, undefined);
  assert.equal(b.task().plan_guidance.length, 1);
  assert.equal(b.state().plan_hold_known_issues, undefined);
});

test("auto_policy rule 2: last iteration and FAILS-CLOSED accepts the deviation, files a known issue, and report and close list it", async () => {
  const b = await build({ hold_policy: "auto_policy", lane_iter_cap: 1 });
  const { rec } = await attest(b, `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}`);
  assert.equal(rec.task_status, "done", JSON.stringify(rec));
  assert.equal(rec.plan_hold_answer.answer, "accept_deviation");
  assert.equal(rec.plan_hold_answer.known_issue, "PH-1");
  assert.equal(b.task().accepted_deviations.length, 1);
  const closed = await call("close_impl_run", { run_id: b.run_id, outcome: "aborted", reason: "test fixture" });
  assert.equal(closed.plan_holds[0].rule, 2);
  assert.equal(closed.plan_holds[0].decision_ref, "hold_policy auto_policy, rule 2 (last iteration, fails closed)");
  assert.equal(closed.plan_hold_known_issues[0].id, "PH-1");
  const report = fs.readFileSync(closed.report, "utf8");
  assert.match(report, /## Plan hold known issues/);
  assert.match(report, /\| PH-1 \| T-1 \| .* \| 2 \| accept_deviation \| FAILS-CLOSED \|/);
  assert.match(report, /- hold_policy: auto_policy/);
});

test("auto_policy rule 2 on a PARTIAL verdict accepts the deviation and closes the task done, the remaining findings filed as notes", async () => {
  const b = await build({ hold_policy: "auto_policy", lane_iter_cap: 1 });
  const { rec } = await attest(b, `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}`, "PARTIAL");
  assert.equal(rec.plan_hold_answer.rule, 2, JSON.stringify(rec));
  assert.equal(rec.plan_hold_answer.answer, "accept_deviation");
  assert.equal(rec.task_status, "done");
  assert.equal(b.lane().status, "done");
  const filed = b.state().plan_hold_known_issues[0].filed;
  assert.ok(filed.length >= 1, JSON.stringify(b.state().plan_hold_known_issues));
  assert.deepEqual(b.task().repro_notes.map((n) => n.id), filed);
  assert.ok((b.task().repros ?? []).every((rep) => rep.converged_note_id), "no reproduction is left as a check");
});

test("auto_policy rule 3: last iteration and FAILS-OPEN returns the task and files a known issue", async () => {
  const b = await build({ hold_policy: "auto_policy", lane_iter_cap: 1 });
  const { rec } = await attest(b, `PLAN: DEVIATES FAILS-OPEN — ${WHAT}`);
  assert.equal(rec.lane_status, "returned", JSON.stringify(rec));
  assert.equal(rec.task_status, "returned");
  assert.equal(rec.plan_hold_answer.rule, 3);
  assert.equal(b.state().plan_hold_known_issues[0].answer, "return_task");
});

test("auto_policy fail-safe: PLAN or FLAG lines it cannot read cleanly take rule 3 on the last iteration, never rule 2", async () => {
  // unrated, two tokens, misspelt, a second (wrapped) PLAN line, a FOLLOWS after DEVIATES, a FLAG answered twice
  for (const text of [
    `PLAN: DEVIATES — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED / FAILS-OPEN — ${WHAT}`,
    `PLAN: DEVIATES FAIL-CLOSED — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n1. PLAN: DEVIATES FAILS-OPEN — ${WHAT}`,
    `- PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\nPLAN: FOLLOWS`,
    `1. FLAG J-1: PROBLEM — weakened\nFLAG J-1: OK\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `- FLAG J-1: OK\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n**PLAN**: DEVIATES FAILS-OPEN — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\nplan: deviates fails-open — ${WHAT}`,
    `\`FLAG J-1: OK\`\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `FLAG J-99: PROBLEM — a test was weakened\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\nPLAN — DEVIATES FAILS-OPEN`,
    `FLAG J-1: OK — correction: FLAG J-1: PROBLEM\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `ATTEST T-1: NOT-FIXED — first look\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\nPLAN ADHERENCE: the pin was bypassed`,
    `FLAG J-1: OK\nFLAG J1: OK\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n2. PLAN ADHERENCE: FOLLOWS`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n1. PLAN ADHERENCE — the pin was bypassed`,
    `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n1. plan adherence — the pin was bypassed`,
    { text: `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}`, stance: "FIXED-ish" },
    `    PLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    { text: `ATTEST T-1: FIXED — read the diff\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n`, raw: true },
    `PLAN: DEVIATES FAILS-CLOSED — FAILS_OPEN`,
    `ATTEST T1: NOT-FIXED\nPLAN: DEVIATES FAILS-CLOSED — ${WHAT}`,
    "```\n" + `PLAN: DEVIATES FAILS-CLOSED — ${WHAT}\n` + "```",
  ]) {
    const b = await build({ hold_policy: "auto_policy", lane_iter_cap: 1 });
    const { rec } = typeof text === "string" ? await attest(b, text) : await attest(b, text.text, text.stance, { raw: text.raw });
    assert.equal(rec.plan_hold_answer?.rule, 3, `${JSON.stringify(text)}: ${JSON.stringify(rec)}`);
    assert.equal(rec.task_status, "returned");
  }
});

test("auto_policy never invents a hold: a FOLLOWS attestation that echoes the Plan adherence heading closes the task", async () => {
  const b = await build({ hold_policy: "auto_policy", lane_iter_cap: 1 });
  const { rec } = await attest(b, "## Plan adherence\nPLAN: FOLLOWS");
  assert.equal(rec.plan_hold_answer, undefined, JSON.stringify(rec));
  assert.equal(rec.task_status, "done");
});

test("a test-integrity problem or a contradicted verdict outweighs a FAILS-CLOSED rating", () => {
  const plan = { verdict: "DEVIATES", text: WHAT, severity: "FAILS-CLOSED" };
  assert.deepEqual(unsafeHold({ plan }), []);
  assert.deepEqual(unsafeHold({ plan, problems: [{ id: "J-1" }], unanswered: ["J-2"], contradiction: "x" }), ["FLAG J-1 answered PROBLEM", "FLAG J-2 unanswered", "verdict contradicted: x"]);
  assert.deepEqual(unsafeHold({ plan: { verdict: "MISSING" } }), ["no PLAN line"]);
});

test("set_hold_policy mid-run records who set it, answers the lane held now, and ends the pause taken for that hold", async () => {
  const b = await build();
  assert.equal((await attest(b, `PLAN: DEVIATES — ${WHAT}`)).rec.lane_status, "held");
  await call("pause_impl_run", { run_id: b.run_id, reason: `plan hold on ${b.laneId}: ${WHAT}` });
  const res = await call("set_hold_policy", { run_id: b.run_id, hold_policy: "auto_policy", by: "Sid", reason: "no stops on holds" });
  assert.equal(res.answered.length, 1);
  assert.equal(res.answered[0].rule, 1);
  assert.equal(b.lane().status, "checking");
  assert.equal(res.unpaused, true);
  assert.equal(b.state().pause ?? null, null);
  assert.ok(b.state().events.some((e) => /hold policy set to auto_policy \(was ask\) by Sid: no stops on holds/.test(e.what ?? e)));
  const st = await call("impl_status", { run_id: b.run_id });
  assert.equal(st.hold_policy, "auto_policy");
  assert.equal(st.hold_policy_note.by, "Sid");
  assert.ok(DENIED_TOOLS.includes("mcp__plugin_spec-workflow_review-tracker__set_hold_policy"), "a decider cannot set it");
});

test("the dispatcher's plan-hold pause is skipped once the lane is no longer held", async () => {
  const b = await build();
  await attest(b, `PLAN: DEVIATES — ${WHAT}`);
  await call("set_hold_policy", { run_id: b.run_id, hold_policy: "auto_policy", by: "Sid", reason: "no stops" });
  const res = await call("pause_impl_run", { run_id: b.run_id, reason: `plan hold on ${b.laneId}`, plan_hold_lane: b.laneId });
  assert.equal(res.paused, false);
  assert.match(res.skipped, /no longer held/);
  assert.equal(b.state().pause ?? null, null);
});

test("set_hold_policy ends a plan-hold pause even when the operator already answered that hold", async () => {
  const b = await build();
  await attest(b, `PLAN: DEVIATES — ${WHAT}`);
  await call("pause_impl_run", { run_id: b.run_id, reason: `plan hold on ${b.laneId}: ${WHAT}` });
  await call("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "back_to_plan", reason: "use the plan", decision_ref: "test" });
  const res = await call("set_hold_policy", { run_id: b.run_id, hold_policy: "auto_policy", by: "Sid", reason: "no stops" });
  assert.equal(res.unpaused, true, JSON.stringify(res));
  assert.equal(b.state().pause ?? null, null);
});

test("set_hold_policy lifts a pause made with plan_hold_lane whatever its reason says", async () => {
  const b = await build();
  await attest(b, `PLAN: DEVIATES — ${WHAT}`);
  await call("pause_impl_run", { run_id: b.run_id, reason: "waiting for the operator's ruling", plan_hold_lane: b.laneId });
  const res = await call("set_hold_policy", { run_id: b.run_id, hold_policy: "auto_policy", by: "Sid", reason: "no stops" });
  assert.equal(res.unpaused, true, JSON.stringify(res));
});

test("set_hold_policy ask never lifts a plan-hold pause", async () => {
  const b = await build();
  await attest(b, `PLAN: DEVIATES — ${WHAT}`);
  await call("pause_impl_run", { run_id: b.run_id, reason: `plan hold on ${b.laneId}: ${WHAT}` });
  await call("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "back_to_plan", reason: "use the plan", decision_ref: "test" });
  const res = await call("set_hold_policy", { run_id: b.run_id, hold_policy: "ask", by: "Sid", reason: "keep asking" });
  assert.equal(res.unpaused, undefined);
  assert.ok(b.state().pause);
});

test("a resume keeps the stored hold_policy whatever it is passed", async () => {
  const b = await build();
  const again = await b.create({ hold_policy: "auto_policy" });
  assert.equal(again.resumed, true);
  assert.equal(again.hold_policy, "ask");
  assert.match(again.hold_policy_note, /not applied/);
});

test("spec-settings saves hold_policy and passes it to the build stage only", () => {
  const settings = path.join(root, "settings.json");
  const cli = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL("../bin/spec-settings.mjs", import.meta.url)), ...args], { env: { ...process.env, SPEC_WORKFLOW_SETTINGS: settings }, encoding: "utf8" });
  cli("set", "hold-policy", "auto_policy");
  assert.equal(JSON.parse(cli("args", "--stage", "build")).hold_policy, "auto_policy");
  assert.equal(JSON.parse(cli("args", "--stage", "plan")).hold_policy, undefined);
  assert.throws(() => cli("set", "hold-policy", "maybe"));
});
