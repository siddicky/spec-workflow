// Step 2 of plan-adherence-edge-ki (AC-1..AC-3): on a run created with plan_adherence: true, a REPRO block rated EDGE is
// filed as a note whatever it cites, and a STAKES-citing one is marked cites_stakes; an unflagged run, also after a resume
// that asks for the flag, keeps today's STAKES exception. Builds are created the way spec-ralph creates one (default runtime,
// fake docker, so the reproduction container is on, monotonic_gate: true). No model call is made: the executor is a shell
// command run by the real lane-iter and the attester's answer is written by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, claimsOf, drivers, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-plan-adherence-edge-");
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

// A reproduction command runs a test runner itself, so a lane runs without this runner's NODE_TEST_CONTEXT.
async function iterate(run, taskId, executor) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await driver.iterate(run, taskId, executor); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
}

const AC1_TEXT = "The file src/one.txt holds the word one after step 1.";
const PIN_TEXT = '[AC-1.E1] src/one.txt reads exactly "one".';
const NEVER = "An exported multi-track file whose master box is wrong.";
const EXTRA = `\n## Pins\n\n- P-1.1 ${PIN_TEXT}\n\n## Stakes\n\n- Never acceptable:\n  - ${NEVER}\n- Routine scale and workflow:\n  - One operator runs one build at a time.\n`;
const STAKES_QUOTE = "an exported multi-track file whose master box is wrong";
const CITE_STAKES = `STAKES — "${STAKES_QUOTE}"`;
const CITE_AC1 = 'AC-1 — "file src/one.txt holds the word one"';
const CITE_P11 = 'P-1.1 — "src/one.txt reads exactly"';
const TRIGGER = "a multi-track export";
const SIGNAL = "wrong box";
const EDGE_ADS = `REALISM: EDGE — trigger: ${TRIGGER}; signal: ${SIGNAL}`;
const EDGE_XY = "REALISM: EDGE — trigger: x; signal: y";
const EXEC = { "T-1": "mkdir -p src && echo one > src/f1.txt", "T-2": "mkdir -p src && echo two > src/f2.txt" };
const CLAIMS = ["AC-1", "P-1.1", "T-2"];
const PLAN_OPTS = { steps: 1 };
const UNPROVABLE = { "P-1.1": "a fixture pin with no runtime check of its own", "T-2": "a fixture task with no check of its own" };

let n = 0;
const block = (id, { cites = null, realism = null } = {}) => {
  const f = `tests/r${++n}.test.mjs`;
  const body = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => assert.equal(1, 2));\n';
  return `REPRO ${id}: behaviour ${id}\nFILE: ${f}\nCMD: node --test ${f}\n${cites ? `CITES: ${cites}\n` : ""}${realism ? `${realism}\n` : ""}\`\`\`js\n${body}\`\`\`\n`;
};
const answer = (task, blocks, stance = "PARTIAL", plan = false) => `${blocks.join("")}${plan ? "PLAN: FOLLOWS\n" : ""}ATTEST ${task}: ${stance} — read the diff and ran the checks\n`;
const adsBlocks = () => [block("R-1", { cites: CITE_STAKES, realism: EDGE_ADS }), block("R-2", { cites: CITE_STAKES, realism: EDGE_ADS })];

async function build(params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2, extra: EXTRA }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  write(path.join(dir, "build.md"), `# fixture spec\n\n## Acceptance criteria\n\n- AC-1 ${AC1_TEXT}\n\n\`\`\`contract\nac: AC-1\nensures:\n  E1: src/one.txt holds the word one\n\`\`\`\n`);
  const all = { monotonic_gate: true, ...params };
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: PLAN_OPTS, unprovable: UNPROVABLE, params: all });
  const again = { plan_path: planFile, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf(PLAN_OPTS)), unprovable: UNPROVABLE, ...all };
  const state = () => read(run.state_file);
  const task = (id) => state().tasks.find((t) => t.id === id);
  const lane = (id) => state().lanes.find((l) => l.id === id);
  assert.equal(state().monotonic_gate, true);
  assert.equal(state().repro_container?.on, true);
  return { run, again, state, task, lane };
}

async function toAttesting(b, taskIds) {
  await call("route_wave", { run_id: b.run.run_id, candidates: taskIds.map((task_id) => ({ task_id })) });
  const lanes = {};
  for (const id of taskIds) {
    const it = await iterate(b.run, id, EXEC[id]);
    assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
    lanes[id] = it.lane.lane_id;
  }
  return lanes;
}

async function attest(b, laneId, text) {
  const at = await call("assign_lane_attest", { run_id: b.run.run_id, lane_id: laneId });
  const prompt = fs.readFileSync(at.prompt_file, "utf8");
  write(at.output_file, text);
  const rec = await call("record_lane_attest", { run_id: b.run.run_id, lane_id: laneId });
  return { prompt, rec };
}

async function t1(blocks, params = { plan_adherence: true }) {
  const b = await build(params);
  const lanes = await toAttesting(b, ["T-1"]);
  return { ...b, laneId: lanes["T-1"], ...(await attest(b, lanes["T-1"], answer("T-1", blocks, "PARTIAL", params.plan_adherence === true))) };
}

const ids = (xs) => (xs ?? []).map((x) => x.id);

let ads;
const adsRun = () => (ads ??= t1(adsBlocks()));

test("P-1.1 flagged: the ADS-366 replay stores no reproduction and files two cites_stakes EDGE notes with their trigger and signal", async () => {
  const r = await adsRun();
  assert.deepEqual(r.task("T-1").repros ?? [], []);
  const notes = r.task("T-1").repro_notes;
  assert.equal(notes.length, 2);
  for (const note of notes) {
    assert.equal(note.cites_stakes, true);
    assert.equal(note.stakes_quote, STAKES_QUOTE);
    assert.deepEqual(note.realism, { rating: "EDGE", trigger: TRIGGER, signal: SIGNAL });
  }
  assert.ok(r.rec.repros.filed.every((f) => f.cites_stakes === true));
});

test("P-1.2 flagged: the replay closes the lane and T-1 done, listing both notes under accepted_on_notes", async () => {
  const r = await adsRun();
  assert.equal(r.rec.lane_status, "done", JSON.stringify(r.rec));
  assert.equal(r.rec.task_status, "done");
  assert.equal(r.lane(r.laneId).status, "done");
  assert.equal(r.task("T-1").status, "done");
  assert.deepEqual(r.rec.accepted_on_notes, ids(r.task("T-1").repro_notes));
});

test("P-1.3 flagged: the replay's record answer lists no block as citing STAKES and not stored", async () => {
  const r = await adsRun();
  assert.ok(!JSON.stringify(r.rec).includes("cites STAKES"), JSON.stringify(r.rec));
  assert.ok(!(r.lane(r.laneId).attest.repros.blocked_convergence ?? []).some((x) => x.why.includes("cites STAKES")));
});

test("flagged: the close-time open risks and the report's Filed as notes section mark the replay's notes as citing Stakes", async () => {
  const r = await adsRun();
  const notes = r.task("T-1").repro_notes;
  const closed = await call("close_impl_run", { run_id: r.run.run_id, outcome: "aborted" });
  const filed = closed.open_risks.filter((x) => x.kind === "not_kept" && x.task === "T-1" && ids(notes).includes(x.id));
  assert.deepEqual(filed.map((x) => [x.id, x.cites_stakes]), notes.map((x) => [x.id, true]));
  const report = fs.readFileSync(closed.report, "utf8");
  const section = report.slice(report.indexOf("Filed as notes"));
  for (const note of notes) assert.match(section, new RegExp(`^- T-1 ${note.id} \\(cites Stakes\\): `, "m"));
});

test("flagged: an EDGE STAKES block whose quote is not in the Stakes is filed without cites_stakes and does not block the close", async () => {
  const r = await t1([block("R-1", { cites: 'STAKES — "the master box of an export is sometimes off"', realism: EDGE_ADS })]);
  assert.deepEqual(r.task("T-1").repros ?? [], []);
  const notes = r.task("T-1").repro_notes;
  assert.equal(notes.length, 1);
  assert.equal(Object.hasOwn(notes[0], "cites_stakes"), false);
  assert.ok(!(r.lane(r.laneId).attest.repros.blocked_convergence ?? []).some((x) => x.why.includes("cites STAKES")));
  assert.equal(r.task("T-1").status, "done", JSON.stringify(r.rec));
});

test("P-1.4 the flagged attest prompt drops 'unless it cites STAKES'; an unflagged one keeps it", async () => {
  const flagged = await t1([], { plan_adherence: true });
  assert.ok(flagged.prompt.includes("REALISM:"));
  assert.ok(!flagged.prompt.includes("unless it cites STAKES"));
  assert.ok(!flagged.prompt.includes("CITES decides what happens to the block"));
  const plain = await t1([], {});
  assert.ok(plain.prompt.includes("unless it cites STAKES"));
});

test("the no-AC task's attest prompt says an EDGE STAKES block is a note on a flagged run, and a check whatever its REALISM unflagged", async () => {
  const LINE = "A block that cites STAKES and quotes words that stand in a Stakes line below is a check when it is EXPECTED; an EDGE one is filed as a note.";
  const prompts = {};
  for (const [name, params] of [["flagged", { plan_adherence: true }], ["plain", {}]]) {
    const b = await build(params);
    const lanes = await toAttesting(b, ["T-2"]);
    const at = await call("assign_lane_attest", { run_id: b.run.run_id, lane_id: lanes["T-2"] });
    prompts[name] = fs.readFileSync(at.prompt_file, "utf8");
  }
  assert.ok(prompts.flagged.includes(LINE));
  assert.ok(!prompts.flagged.includes("whatever its REALISM"));
  assert.ok(!prompts.flagged.includes("unless it cites STAKES"));
  assert.ok(!prompts.plain.includes(LINE));
  assert.ok(prompts.plain.includes("is a check whatever its REALISM"));
});

test("P-2.1 flagged: a STAKES block rated EXPECTED is kept as a reproduction", async () => {
  const r = await t1([block("R-1", { cites: CITE_STAKES, realism: "REALISM: EXPECTED" })]);
  assert.deepEqual(ids(r.task("T-1").repros), ["R-1"]);
  assert.deepEqual(r.task("T-1").repro_notes ?? [], []);
});

test("P-2.2 flagged: AC-1 blocks rated EXPECTED or with no REALISM line are kept as reproductions", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: "REALISM: EXPECTED" }), block("R-2", { cites: CITE_AC1 })]);
  assert.deepEqual(ids(r.task("T-1").repros), ["R-1", "R-2"]);
  assert.deepEqual(r.task("T-1").repro_notes ?? [], []);
});

test("P-2.3 flagged: an EDGE block citing AC-1 is filed as a note without cites_stakes (with its sibling block)", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_XY }), block("R-2", { cites: CITE_P11, realism: EDGE_XY })]);
  assert.deepEqual(r.task("T-1").repros ?? [], []);
  const notes = r.task("T-1").repro_notes;
  assert.equal(notes.length, 2);
  for (const note of notes) {
    assert.equal(Object.hasOwn(note, "cites_stakes"), false);
    assert.deepEqual(note.realism, { rating: "EDGE", trigger: "x", signal: "y" });
  }
});

test("P-2.4 flagged: an EDGE block citing pin P-1.1 is filed as a note without cites_stakes (with its sibling block)", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_XY }), block("R-2", { cites: CITE_P11, realism: EDGE_XY })]);
  assert.deepEqual(r.task("T-1").repros ?? [], []);
  const notes = r.task("T-1").repro_notes;
  assert.equal(notes.length, 2);
  for (const note of notes) {
    assert.equal(Object.hasOwn(note, "cites_stakes"), false);
    assert.deepEqual(note.realism, { rating: "EDGE", trigger: "x", signal: "y" });
  }
});

let unflagged;
const unflaggedRun = () => (unflagged ??= (async () => {
  const b = await build();
  const lanes = await toAttesting(b, ["T-1", "T-2"]);
  const first = await attest(b, lanes["T-1"], answer("T-1", adsBlocks()));
  return { b, lanes, first };
})());
let resumedUnflagged;
const resumedRun = () => (resumedUnflagged ??= (async () => {
  const { b, lanes } = await unflaggedRun();
  const resumed = await tools.create_impl_run.run({ ...b.again, plan_adherence: true });
  const second = await attest(b, lanes["T-2"], answer("T-2", adsBlocks()));
  return { b, resumed, second };
})());

test("P-3.1 unflagged: the replay keeps both blocks as reproductions and files no note", async () => {
  const { b, first } = await unflaggedRun();
  assert.equal(first.rec.repros.filed, undefined);
  assert.deepEqual(ids(b.task("T-1").repros), ["R-1", "R-2"]);
  assert.deepEqual(b.task("T-1").repro_notes ?? [], []);
});

test("P-3.2 unflagged: a resume that asks for plan_adherence keeps it off, and a second replay keeps both blocks as reproductions", async () => {
  const { b, resumed } = await resumedRun();
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.plan_adherence, false);
  assert.deepEqual(ids(b.task("T-2").repros), ["R-1", "R-2"]);
  assert.deepEqual(b.task("T-2").repro_notes ?? [], []);
});

test("P-3.3 unflagged: after that resume the attest prompt keeps the STAKES exception", async () => {
  const { second } = await resumedRun();
  assert.ok(second.prompt.includes("unless it cites STAKES"));
  assert.ok(second.prompt.includes("is a check whatever its REALISM"));
  assert.ok(!second.prompt.includes("is a check when it is EXPECTED"));
});
