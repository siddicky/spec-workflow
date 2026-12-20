// Step 4 of plan-adherence-edge-ki (AC-5, AC-6, AC-8): on a run created with plan_adherence: true the attester gives a
// PLAN line; DEVIATES (or a second missing line on one head) holds the lane for the operator, whatever the ATTEST verdict.
// Builds are created the way spec-ralph creates one (default runtime, fake docker, monotonic_gate: true). No model call is
// made: the executor is a shell command run by the real lane-iter and the attester's answer is written by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, drivers, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-plan-adherence-hold-");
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

async function iterate(run, taskId, executor) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await driver.iterate(run, taskId, executor); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
}

const NEVER = "An exported multi-track file whose master box is wrong.";
const EXTRA = `\n## Pins\n\n- P-1.1 [AC-1.E1] src/one.txt reads exactly "one".\n\n## Stakes\n\n- Never acceptable:\n  - ${NEVER}\n- Routine scale and workflow:\n  - One operator runs one build at a time.\n`;
const CITE_STAKES = 'STAKES — "an exported multi-track file whose master box is wrong"';
const EDGE = "REALISM: EDGE — trigger: a multi-track export; signal: wrong box";
const CLAIMS = ["AC-1", "P-1.1", "T-2"];
const PLAN_OPTS = { steps: 1 };
const UNPROVABLE = { "P-1.1": "a fixture pin with no runtime check of its own", "T-2": "a fixture task with no check of its own" };
const DEVIATES_TEXT = "packet counting instead of masterBox()";
const HELD = "held for an operator decision";

let n = 0;
const edgeBlock = (id) => {
  const f = `tests/h${++n}.test.mjs`;
  const body = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => assert.equal(1, 2));\n';
  return `REPRO ${id}: behaviour ${id}\nFILE: ${f}\nCMD: node --test ${f}\nCITES: ${CITE_STAKES}\n${EDGE}\n\`\`\`js\n${body}\`\`\`\n`;
};
const answer = (stance, { plan = null, blocks = [] } = {}) => `${blocks.join("")}${plan ? `${plan}\n` : ""}ATTEST T-1: ${stance} — read the diff and ran the checks\n`;

async function build(params = { plan_adherence: true }) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2, extra: EXTRA }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  write(path.join(dir, "build.md"), "# fixture spec\n\n## Acceptance criteria\n\n- AC-1 The file src/one.txt holds the word one after step 1.\n\n```contract\nac: AC-1\nensures:\n  E1: src/one.txt holds the word one\n```\n");
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: PLAN_OPTS, unprovable: UNPROVABLE, params: { monotonic_gate: true, ...params } });
  const state = () => read(run.state_file);
  const b = { run, state, task: (id) => state().tasks.find((t) => t.id === id), lane: (id) => state().lanes.find((l) => l.id === id) };
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await iterate(run, "T-1", "mkdir -p src && echo one > src/f1.txt");
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  b.laneId = it.lane.lane_id;
  return b;
}

async function attest(b, text) {
  const at = await call("assign_lane_attest", { run_id: b.run.run_id, lane_id: b.laneId });
  const prompt = fs.readFileSync(at.prompt_file, "utf8");
  write(at.output_file, text);
  const rec = await call("record_lane_attest", { run_id: b.run.run_id, lane_id: b.laneId });
  return { prompt, rec };
}

const refusal = async (name, params) => {
  try {
    await call(name, params);
  } catch (err) {
    return err.message;
  }
  assert.fail(`${name} was accepted`);
};

const section = (prompt, heading) => {
  const at = prompt.indexOf(`${heading}\n`);
  if (at < 0) return null;
  const end = prompt.indexOf("\n## ", at + heading.length);
  return end < 0 ? prompt.slice(at) : prompt.slice(at, end);
};

let deviatesFixed;
const heldFixed = () => (deviatesFixed ??= (async () => {
  const b = await build();
  const r = await attest(b, answer("FIXED", { plan: `PLAN: DEVIATES — ${DEVIATES_TEXT}` }));
  return { ...b, ...r };
})());

test("P-5.1 the flagged attest prompt has a Plan adherence section with both PLAN lines; an unflagged one has none", async () => {
  const flagged = await build();
  const stepText = flagged.task("T-1").step_text;
  for (const s of ["PLAN:", "named", "expected value"]) assert.ok(!stepText.includes(s), `fixture step text contains ${s}`);
  const at = await call("assign_lane_attest", { run_id: flagged.run.run_id, lane_id: flagged.laneId });
  const prompt = fs.readFileSync(at.prompt_file, "utf8");
  const plan = section(prompt, "## Plan adherence");
  assert.ok(plan, prompt);
  for (const s of ["PLAN: FOLLOWS", "PLAN: DEVIATES — ", "the design this step names", "each pin's expected values"]) assert.ok(plan.includes(s), `missing ${s} in:\n${plan}`);
  assert.ok(prompt.indexOf("## Plan adherence") < prompt.lastIndexOf("ATTEST T-1:"));
  const plain = await build({});
  const at2 = await call("assign_lane_attest", { run_id: plain.run.run_id, lane_id: plain.laneId });
  assert.equal(section(fs.readFileSync(at2.prompt_file, "utf8"), "## Plan adherence"), null);
});

test("P-6.1 DEVIATES with a FIXED verdict holds the lane, leaves T-1 active and would have closed it done", async () => {
  const r = await heldFixed();
  assert.equal(r.rec.lane_status, "held", JSON.stringify(r.rec));
  assert.equal(r.lane(r.laneId).status, "held");
  assert.equal(r.task("T-1").status, "active");
  const hold = r.lane(r.laneId).plan_hold;
  assert.equal(hold.would, "done");
  assert.ok(hold.reason.includes(DEVIATES_TEXT), hold.reason);
  assert.equal(hold.stance, "FIXED");
  assert.equal(hold.head, r.lane(r.laneId).last_head_sha);
  assert.deepEqual(r.rec.plan_hold, hold);
  assert.equal(r.rec.next, `answer_plan_hold ${r.laneId} (operator decision)`);
  assert.equal(r.lane(r.laneId).iterations, 1);
  assert.ok(!r.state().merge_checks.some((c) => c.regression_for === "T-1"));
});

test("P-6.2 a held lane: next_actions names a non-mechanical answer_plan_hold, no route or merge, and assign_lane_iteration is refused", async () => {
  const r = await heldFixed();
  const st = await call("impl_status", { run_id: r.run.run_id });
  assert.ok(st.next.some((h) => h.startsWith(`answer_plan_hold ${r.laneId} (operator decision: `) && h.includes(DEVIATES_TEXT)), JSON.stringify(st.next));
  const hold = st.next_actions.find((a) => a.tool === "answer_plan_hold");
  assert.ok(hold, JSON.stringify(st.next_actions));
  assert.equal(hold.args.lane_id, r.laneId);
  assert.equal(hold.args.run_id, r.run.run_id);
  assert.equal(hold.mechanical, false);
  assert.ok(!st.next_actions.some((a) => a.tool === "route_wave" || a.tool === "assign_wave_merge"), JSON.stringify(st.next_actions));
  const msg = await refusal("assign_lane_iteration", { run_id: r.run.run_id, task_id: "T-1" });
  assert.ok(msg.includes(HELD), msg);
  assert.equal(msg, `lane ${r.laneId} is held for an operator decision: answer_plan_hold`);
});

test("P-6.5 a held lane: resolve_task (waived, accepted), reset_lane and assign_lane_attest are refused and T-1 stays active", async () => {
  const r = await heldFixed();
  const run_id = r.run.run_id;
  for (const p of [{ resolution: "waived", reason: "drop it" }, { resolution: "accepted", reason: "the operator accepts it" }, { resolution: "on_base", reason: "on base" }]) {
    const msg = await refusal("resolve_task", { run_id, task_id: "T-1", ...p });
    assert.ok(msg.includes(HELD), `${p.resolution}: ${msg}`);
  }
  for (const [name, params] of [["reset_lane", { run_id, lane_id: r.laneId }], ["assign_lane_attest", { run_id, lane_id: r.laneId }]]) {
    const msg = await refusal(name, params);
    assert.ok(msg.includes(HELD), `${name}: ${msg}`);
  }
  assert.equal(r.task("T-1").status, "active");
  assert.equal(r.lane(r.laneId).status, "held");
});

test("a held lane counts as between iterations for retiring a reproduction, like a checking one", async () => {
  const r = await heldFixed();
  const msg = await refusal("disposition_repro", { run_id: r.run.run_id, task_id: "T-1", repro_id: "R-1", reason: "retire it", decision_ref: "operator, test", expected_revision: r.state().revision });
  assert.ok(!msg.includes("finish the active wave"), msg);
});

test("P-6.3 DEVIATES with PARTIAL holds the lane (would checking), and with NOT-FIXED also holds it", async () => {
  const plan = "PLAN: DEVIATES — changed P-4.11's expected '1920x1080' to a 150-packet boundary";
  const partial = await build();
  const p = await attest(partial, answer("PARTIAL", { plan }));
  assert.equal(p.rec.lane_status, "held", JSON.stringify(p.rec));
  assert.equal(partial.lane(partial.laneId).plan_hold.would, "checking");
  assert.ok(partial.lane(partial.laneId).plan_hold.reason.includes("150-packet boundary"));
  assert.equal(partial.task("T-1").status, "active");
  const notFixed = await build();
  const nf = await attest(notFixed, answer("NOT-FIXED", { plan }));
  assert.equal(nf.rec.lane_status, "held", JSON.stringify(nf.rec));
  assert.equal(notFixed.lane(notFixed.laneId).plan_hold.stance, "NOT-FIXED");
  assert.equal(notFixed.task("T-1").status, "active");
});

test("P-6.4 FOLLOWS with FIXED ends the lane and T-1 done", async () => {
  const b = await build();
  const r = await attest(b, answer("FIXED", { plan: "PLAN: FOLLOWS" }));
  assert.equal(r.rec.lane_status, "done", JSON.stringify(r.rec));
  assert.equal(b.task("T-1").status, "done");
  assert.equal(b.lane(b.laneId).plan_hold, undefined);
  assert.deepEqual(b.lane(b.laneId).attest.plan, { verdict: "FOLLOWS" });
});

test("P-6.6 a notes-only PARTIAL with DEVIATES holds (would done) and writes no close-only field while held", async () => {
  const b = await build();
  const r = await attest(b, answer("PARTIAL", { plan: "PLAN: DEVIATES — x", blocks: [edgeBlock("R-1"), edgeBlock("R-2")] }));
  assert.equal(r.rec.lane_status, "held", JSON.stringify(r.rec));
  const lane = b.lane(b.laneId);
  assert.equal(lane.plan_hold.would, "done");
  assert.equal(lane.attest.accepted_on_notes, undefined);
  assert.equal(b.task("T-1").accepted_on_unconfirmed, undefined);
  assert.equal(r.rec.accepted_on_notes, undefined);
  assert.equal(b.task("T-1").status, "active");
  assert.equal(lane.plan_hold.pending_close.kind, "notes_only");
  assert.deepEqual(lane.plan_hold.pending_close.filed, lane.attest.repros.filed);
  assert.equal(lane.plan_hold.pending_close.filed.length, 2);
});

test("DEVIATES with no text after it holds with the reason 'no detail given'", async () => {
  const b = await build();
  const r = await attest(b, answer("FIXED", { plan: "PLAN: DEVIATES" }));
  assert.equal(r.rec.lane_status, "held");
  assert.equal(b.lane(b.laneId).plan_hold.reason, "no detail given");
});

test("the last PLAN line wins, and a PLAN line inside a REPRO block's test file is not read", async () => {
  const b = await build();
  const quoted = "REPRO R-1: behaviour\nFILE: tests/q.test.mjs\nCMD: node --test tests/q.test.mjs\nCITES: " + CITE_STAKES + "\n" + EDGE + "\n```js\n// PLAN: DEVIATES — inside a test\nPLAN: DEVIATES — inside a test\n```\n";
  const r = await attest(b, `PLAN: DEVIATES — first\nPLAN: FOLLOWS\n${quoted}ATTEST T-1: FIXED — fine\n`);
  assert.equal(r.rec.lane_status, "done", JSON.stringify(r.rec));
});

test("P-8.1 a first attestation with no PLAN line is not recorded: it asks for a re-attest and the lane stays attesting", async () => {
  const b = await build();
  const first = await attest(b, answer("FIXED"));
  assert.equal(first.rec.needs_reattest, true, JSON.stringify(first.rec));
  assert.equal(first.rec.missing_plan_line, true);
  assert.equal(b.lane(b.laneId).status, "attesting");
  assert.equal(b.task("T-1").status, "active");
  const st = await call("impl_status", { run_id: b.run.run_id });
  assert.ok(st.next.some((h) => h.startsWith(`assign_lane_attest ${b.laneId} (re-attest: no PLAN line)`)), JSON.stringify(st.next));
  const again = await refusal("record_lane_attest", { run_id: b.run.run_id, lane_id: b.laneId });
  assert.ok(again.includes("no PLAN line"), again);
});

test("P-8.2 a second attestation with no PLAN line on the same head holds the lane", async () => {
  const b = await build();
  const first = await attest(b, answer("FIXED"));
  assert.equal(first.rec.missing_plan_line, true, JSON.stringify(first.rec));
  const second = await attest(b, answer("FIXED"));
  assert.ok(second.prompt.includes("gave no PLAN line"), "the re-attest prompt asks for the PLAN line");
  assert.equal(second.rec.lane_status, "held", JSON.stringify(second.rec));
  const hold = b.lane(b.laneId).plan_hold;
  assert.ok(hold.reason.includes("no PLAN line"), hold.reason);
  assert.equal(hold.reason, `the attester gave no PLAN line twice on ${b.lane(b.laneId).last_head_sha}`);
  assert.equal(hold.would, "done");
  assert.equal(b.task("T-1").status, "active");
});

test("unflagged: no PLAN line is asked for or read, and a DEVIATES line never holds", async () => {
  const quiet = await build({});
  const r = await attest(quiet, answer("FIXED"));
  assert.equal(r.rec.lane_status, "done", JSON.stringify(r.rec));
  assert.equal(r.rec.needs_reattest, undefined);
  const loud = await build({});
  const d = await attest(loud, answer("FIXED", { plan: `PLAN: DEVIATES — ${DEVIATES_TEXT}` }));
  assert.equal(d.rec.lane_status, "done", JSON.stringify(d.rec));
  assert.equal(loud.task("T-1").status, "done");
  assert.equal(loud.lane(loud.laneId).attest.plan, undefined);
});
