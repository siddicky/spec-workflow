// Step 5 of plan-adherence-edge-ki (AC-7): answer_plan_hold, the operator's three answers to a lane held for a plan
// decision. Builds are created the way spec-ralph creates one (default runtime, fake docker, monotonic_gate: true,
// plan_adherence: true). No model call is made: the executor is a shell command run by the real lane-iter and the
// attester's answer is written by hand, always with a PLAN line (a flagged run re-attests without one).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, drivers, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-plan-adherence-answer-");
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
const call = driver.call;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const quietly = async (fn) => {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await fn(); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
};
const iterate = (run, taskId, executor) => quietly(() => driver.iterate(run, taskId, executor));

const NEVER = "An exported multi-track file whose master box is wrong.";
const EXTRA = `\n## Pins\n\n- P-1.1 [AC-1.E1] src/one.txt reads exactly "one".\n\n## Stakes\n\n- Never acceptable:\n  - ${NEVER}\n- Routine scale and workflow:\n  - One operator runs one build at a time.\n`;
const CITE_STAKES = 'STAKES — "an exported multi-track file whose master box is wrong"';
const EDGE = "REALISM: EDGE — trigger: a multi-track export; signal: wrong box";
const CLAIMS = ["AC-1", "P-1.1", "T-2"];
const UNPROVABLE = { "P-1.1": "a fixture pin with no runtime check of its own", "T-2": "a fixture task with no check of its own" };
const DEVIATES_TEXT = "packet counting instead of masterBox()";
const OPERATOR = { reason: "use masterBox() as the step says", decision_ref: "operator in the build session, 2026-12-18" };

let n = 0;
const edgeBlock = (id) => {
  const f = `tests/a${++n}.test.mjs`;
  const body = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => assert.equal(1, 2));\n';
  return `REPRO ${id}: behaviour ${id}\nFILE: ${f}\nCMD: node --test ${f}\nCITES: ${CITE_STAKES}\n${EDGE}\n\`\`\`js\n${body}\`\`\`\n`;
};
const answer = (stance, { plan, blocks = [] }) => `${blocks.join("")}${plan}\nATTEST T-1: ${stance} — read the diff and ran the checks\n`;
const deviates = (text = DEVIATES_TEXT) => `PLAN: DEVIATES — ${text}`;

async function build(params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2, extra: EXTRA }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  write(path.join(dir, "build.md"), "# fixture spec\n\n## Acceptance criteria\n\n- AC-1 The file src/one.txt holds the word one after step 1.\n\n```contract\nac: AC-1\nensures:\n  E1: src/one.txt holds the word one\n```\n");
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 1 }, unprovable: UNPROVABLE, params: { monotonic_gate: true, plan_adherence: true, ...params } });
  const state = () => read(run.state_file);
  const b = { run, run_id: run.run_id, state, task: (id) => state().tasks.find((t) => t.id === id), lane: (id) => state().lanes.find((l) => l.id === id) };
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await iterate(run, "T-1", "mkdir -p src && echo one > src/f1.txt");
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  b.laneId = it.lane.lane_id;
  return b;
}

async function attest(b, text) {
  await call("assign_lane_attest", { run_id: b.run_id, lane_id: b.laneId });
  const at = b.lane(b.laneId).attest;
  write(at.output_file, text);
  return call("record_lane_attest", { run_id: b.run_id, lane_id: b.laneId });
}

async function held(stance = "FIXED", { params, blocks, plan = deviates() } = {}) {
  const b = await build(params);
  const rec = await attest(b, answer(stance, { plan, blocks }));
  assert.equal(rec.lane_status, "held", JSON.stringify(rec));
  return b;
}

const answerHold = (b, answer, extra = {}) => call("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer, ...OPERATOR, ...extra });

const refusal = async (name, params) => {
  try {
    await call(name, params);
  } catch (err) {
    return err.message;
  }
  assert.fail(`${name} was accepted`);
};

const section = (text, heading) => {
  const at = text.indexOf(`${heading}\n`);
  if (at < 0) return null;
  const end = text.indexOf("\n## ", at + heading.length);
  return end < 0 ? text.slice(at) : text.slice(at, end);
};

async function closedReport(b) {
  const closed = await call("close_impl_run", { run_id: b.run_id, outcome: "aborted", reason: "test fixture" });
  return { closed, report: fs.readFileSync(closed.report, "utf8") };
}

test("P-7.1 back_to_plan below the cap sets the lane checking and the next iteration prompt has a Return to the plan section", async () => {
  const b = await held("FIXED");
  const head = b.lane(b.laneId).plan_hold.head;
  const res = await answerHold(b, "back_to_plan");
  assert.equal(res.lane_status, "checking", JSON.stringify(res));
  assert.equal(b.lane(b.laneId).status, "checking");
  assert.equal(b.lane(b.laneId).plan_hold, undefined);
  assert.equal(b.task("T-1").status, "active");
  const guidance = b.task("T-1").plan_guidance;
  assert.equal(guidance.length, 1);
  assert.deepEqual({ ...guidance[0], at: undefined }, { from_lane: b.laneId, head, deviates: DEVIATES_TEXT, ...OPERATOR, at: undefined });
  const next = await call("assign_lane_iteration", { run_id: b.run_id, task_id: "T-1" });
  assert.equal(next.lane_id, b.laneId);
  const back = section(fs.readFileSync(next.prompt_file, "utf8"), "## Return to the plan");
  assert.ok(back, "no Return to the plan section");
  for (const s of [DEVIATES_TEXT, OPERATOR.reason, "Use the design this step names", "restore each pin's expected values", "do not keep the deviation"])
    assert.ok(back.includes(s), `missing ${s} in:\n${back}`);
});

test("back_to_plan at lane_iter_cap returns the lane and the task with last_branch kept, and a new lane's prompt still returns to the plan", async () => {
  const b = await held("FIXED", { params: { lane_iter_cap: 1 } });
  const res = await answerHold(b, "back_to_plan");
  assert.equal(res.lane_status, "returned", JSON.stringify(res));
  assert.equal(b.task("T-1").status, "returned");
  assert.equal(b.task("T-1").last_branch, b.lane(b.laneId).branch);
  const next = await call("assign_lane_iteration", { run_id: b.run_id, task_id: "T-1" });
  assert.notEqual(next.lane_id, b.laneId);
  const back = section(fs.readFileSync(next.prompt_file, "utf8"), "## Return to the plan");
  assert.ok(back && back.includes(DEVIATES_TEXT), String(back));
});

test("P-7.2 accept_deviation on a FIXED hold sets the lane and T-1 done and lists the deviation", async () => {
  const b = await held("FIXED");
  const head = b.lane(b.laneId).plan_hold.head;
  const res = await answerHold(b, "accept_deviation");
  assert.equal(res.lane_status, "done", JSON.stringify(res));
  assert.equal(b.lane(b.laneId).status, "done");
  assert.equal(b.task("T-1").status, "done");
  const dev = b.task("T-1").accepted_deviations;
  assert.equal(dev.length, 1);
  assert.deepEqual({ ...dev[0], at: undefined }, { lane: b.laneId, head, deviates: DEVIATES_TEXT, ...OPERATOR, at: undefined });
});

test("P-7.2 accept_deviation on a PARTIAL hold below the cap sets the lane checking; a later DEVIATES on the task holds again", async () => {
  const b = await held("PARTIAL");
  assert.equal(b.lane(b.laneId).plan_hold.would, "checking");
  const res = await answerHold(b, "accept_deviation");
  assert.equal(res.lane_status, "checking", JSON.stringify(res));
  assert.equal(b.task("T-1").status, "active");
  assert.equal(b.task("T-1").accepted_deviations.length, 1);
  const it = await iterate(b.run, "T-1", "mkdir -p src && echo again > src/f2.txt");
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  const again = await attest(b, answer("FIXED", { plan: deviates("a second departure") }));
  assert.equal(again.lane_status, "held", JSON.stringify(again));
  assert.ok(b.lane(b.laneId).plan_hold.reason.includes("a second departure"));
  assert.equal(b.task("T-1").status, "active");
});

test("P-7.3 return_task sets the lane and T-1 returned with last_branch kept", async () => {
  const b = await held("FIXED");
  const res = await answerHold(b, "return_task");
  assert.equal(res.lane_status, "returned", JSON.stringify(res));
  assert.equal(b.lane(b.laneId).status, "returned");
  assert.equal(b.task("T-1").status, "returned");
  assert.equal(b.task("T-1").last_branch, b.lane(b.laneId).branch);
  assert.ok(b.task("T-1").history.some((h) => String(h.note).includes("returned by the operator after a plan hold")));
});

test("P-7.4 every answer is in lane history, the task's notes, the report's Plan holds section and close_impl_run's plan_holds", async () => {
  for (const kind of ["back_to_plan", "accept_deviation", "return_task"]) {
    const b = await held("FIXED");
    const head = b.lane(b.laneId).plan_hold.head;
    await answerHold(b, kind);
    const row = b.lane(b.laneId).history.find((h) => h.plan_hold_answer);
    assert.equal(row.plan_hold_answer, kind);
    assert.equal(row.deviates, DEVIATES_TEXT);
    assert.ok(b.task("T-1").history.some((h) => String(h.note).includes(OPERATOR.reason)), kind);
    const again = await refusal("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: kind, ...OPERATOR });
    assert.ok(again.includes("is not held"), again);
    assert.equal(again, `lane ${b.laneId} is not held`);
    const { closed, report } = await closedReport(b);
    const holds = section(report, "## Plan holds");
    assert.ok(holds, `${kind}: no Plan holds section in:\n${report}`);
    for (const s of [b.laneId, head, DEVIATES_TEXT, kind, OPERATOR.reason, OPERATOR.decision_ref]) assert.ok(holds.includes(s), `${kind}: missing ${s} in:\n${holds}`);
    assert.equal(closed.plan_holds.length, 1);
    assert.deepEqual({ ...closed.plan_holds[0], at: undefined }, { lane: b.laneId, task: "T-1", head, deviates: DEVIATES_TEXT, answer: kind, ...OPERATOR, at: undefined });
  }
});

test("P-7.5 auto: true is refused before any change and the lane stays held", async () => {
  const b = await held("FIXED");
  const before = b.state().revision;
  const msg = await refusal("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "accept_deviation", ...OPERATOR, auto: true });
  assert.ok(msg.includes("never under --auto"), msg);
  assert.equal(msg, "a plan hold is answered by the operator, never under --auto");
  assert.equal(b.lane(b.laneId).status, "held");
  assert.equal(b.state().revision, before);
  assert.ok(tools.answer_plan_hold.schema.properties.auto, "the schema declares auto");
});

test("an unknown answer, a missing reason or decision_ref, and a closed run are refused", async () => {
  const b = await held("FIXED");
  assert.match(await refusal("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "ignore_it", ...OPERATOR }), /answer must be one of/);
  assert.match(await refusal("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "return_task", decision_ref: OPERATOR.decision_ref }), /reason/);
  assert.match(await refusal("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "return_task", reason: OPERATOR.reason }), /decision_ref/);
  assert.equal(b.lane(b.laneId).status, "held");
  await call("close_impl_run", { run_id: b.run_id, outcome: "aborted", reason: "test fixture" });
  assert.match(await refusal("answer_plan_hold", { run_id: b.run_id, lane_id: b.laneId, answer: "return_task", ...OPERATOR }), /is closed/);
});

test("P-7.6 on a paused run back_to_plan succeeds, the run stays paused and next names unpause_impl_run", async () => {
  const b = await held("FIXED");
  await call("pause_impl_run", { run_id: b.run_id, reason: `plan hold on ${b.laneId}: ${DEVIATES_TEXT}` });
  const res = await answerHold(b, "back_to_plan");
  assert.equal(res.lane_status, "checking", JSON.stringify(res));
  assert.ok(res.next.includes("unpause_impl_run"), res.next);
  assert.ok(b.state().pause, "the run is still paused");
  const st = await call("impl_status", { run_id: b.run_id });
  assert.ok(st.pause);
});

test("P-6.6 a notes-only PARTIAL with DEVIATES holds without the close fields, and accept_deviation writes them", async () => {
  const b = await held("PARTIAL", { blocks: [edgeBlock("R-1"), edgeBlock("R-2")], plan: "PLAN: DEVIATES — x" });
  const hold = b.lane(b.laneId).plan_hold;
  assert.equal(hold.would, "done");
  assert.equal(b.lane(b.laneId).attest.accepted_on_notes, undefined);
  assert.equal(b.task("T-1").accepted_on_unconfirmed, undefined);
  const pending = hold.pending_close;
  assert.ok(pending, JSON.stringify(hold));
  const res = await answerHold(b, "accept_deviation");
  assert.equal(res.lane_status, "done", JSON.stringify(res));
  assert.equal(b.task("T-1").status, "done");
  const lane = b.lane(b.laneId);
  assert.equal(pending.kind, "notes_only");
  assert.deepEqual(pending.carried, []);
  assert.deepEqual(lane.attest.accepted_on_notes, pending.filed);
  assert.equal(lane.attest.accepted_on_notes.length, 2);
  assert.deepEqual(lane.history.findLast((h) => h.attest).accepted_on_notes, lane.attest.accepted_on_notes);
  assert.equal(b.task("T-1").accepted_on_unconfirmed, undefined);
});

const commandShapeBlock = (id) => {
  const f = `tests/a${++n}.test.mjs`;
  const body = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => assert.equal(1, 2));\n';
  return `REPRO ${id}: behaviour ${id}\nFILE: ${f}\nCMD: node --test ${f} README.md\nCITES: P-1.1 — "src/one.txt reads exactly"\nREALISM: EXPECTED\n\`\`\`js\n${body}\`\`\`\n`;
};

test("P-6.6 an unconfirmed PARTIAL with DEVIATES holds without filing its reproduction, and accept_deviation files it and sets accepted_on_unconfirmed", async () => {
  const b = await build();
  const first = await attest(b, answer("PARTIAL", { plan: "PLAN: FOLLOWS" }));
  assert.equal(first.lane_status, "checking", JSON.stringify(first));
  await iterate(b.run, "T-1", "mkdir -p src && echo again > src/f2.txt");
  const at = await call("assign_lane_attest", { run_id: b.run_id, lane_id: b.laneId });
  const earlier = [...fs.readFileSync(at.prompt_file, "utf8").matchAll(/^- (L-\d+#\d+) (?:PARTIAL|NOT-FIXED)/gm)].map((m) => m[1]);
  assert.ok(earlier.length > 0, "the prompt lists the earlier PARTIAL");
  const prior = earlier.map((id) => `PRIOR ${id}: FIXED — checked\n`).join("");
  write(at.output_file, prior + answer("PARTIAL", { plan: "PLAN: DEVIATES — x", blocks: [commandShapeBlock("R-1")] }));
  const rec = await call("record_lane_attest", { run_id: b.run_id, lane_id: b.laneId });
  assert.equal(rec.lane_status, "held", JSON.stringify(rec));
  const reproduction = () => (b.task("T-1").repros ?? []).find((rep) => rep.behaviour === "behaviour R-1");
  const rep = reproduction();
  assert.ok(rep, JSON.stringify(b.task("T-1")));
  assert.equal(rep.status, "unresolved");
  assert.equal(rep.unresolved_kind, "command_shape");
  assert.equal(rep.converged_note_id, undefined);
  const hold = b.lane(b.laneId).plan_hold;
  assert.equal(hold.would, "done");
  assert.equal(hold.pending_close?.kind, "unconfirmed_partial", JSON.stringify(hold));
  assert.deepEqual(hold.pending_close.current, [rep.id]);
  assert.equal(b.lane(b.laneId).attest.accepted_on_notes, undefined);
  assert.equal(b.lane(b.laneId).attest.accepted_on_unconfirmed, undefined);
  assert.equal(b.task("T-1").accepted_on_unconfirmed, undefined);
  assert.ok(!(b.task("T-1").repro_notes ?? []).some((note) => note.from_repro === rep.id));
  const res = await answerHold(b, "accept_deviation");
  assert.equal(res.lane_status, "done", JSON.stringify(res));
  const lane = b.lane(b.laneId);
  assert.equal(lane.status, "done");
  assert.equal(b.task("T-1").status, "done");
  assert.equal(b.task("T-1").accepted_on_unconfirmed, true);
  assert.equal(lane.attest.accepted_on_unconfirmed, true);
  const noteId = reproduction().converged_note_id;
  assert.ok(noteId, JSON.stringify(reproduction()));
  assert.deepEqual(lane.attest.accepted_on_notes, [noteId]);
  assert.deepEqual(res.accepted_on_notes, [noteId]);
  assert.deepEqual(lane.history.findLast((h) => h.attest).accepted_on_notes, [noteId]);
  assert.equal(b.task("T-1").repro_notes.find((note) => note.id === noteId)?.from_repro, rep.id);
});
