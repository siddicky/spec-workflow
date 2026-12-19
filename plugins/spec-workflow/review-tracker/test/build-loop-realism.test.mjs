// The realism filter (AC-1..AC-3) and the Stakes read at attest time (AC-8) of the bounded build review loop: an attester
// rates each REPRO block EXPECTED or EDGE; with citations on, an EDGE block that would be kept is filed as a note carrying its
// trigger and signal (unless it cites STAKES), and the Stakes lines a block may cite are read from the plan when the attester
// is asked and answered, so a run whose stored `stakes` is [] still holds a STAKES citation. Also P-6.1, P-6.3 and P-6.4: the
// legacy shapes of i-96bfa22d close on notes. No model call is made: the executor is a shell command run by the real
// lane-iter, the attester's answer is written by hand, the container answers come from the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write, refused } from "./helpers/realign.mjs";

const root = tmpRoot("rt-realism-");
const stateDir = path.join(root, "state");
const home = path.join(root, "home");
fs.mkdirSync(home);
Object.assign(process.env, {
  HOME: home,
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const impl = await import("../server/impl.mjs");
const driver = drivers(tools);
const call = driver.call;
// A reproduction command runs a test runner itself, so a lane runs without this runner's NODE_TEST_CONTEXT. It is removed
// only while the lane runs: removed for the whole file, the file would report outside the runner's protocol.
async function iterate(run, taskId, executor) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await driver.iterate(run, taskId, executor); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
}

// ---- the fixture of the plan's Pins section

const AC1_TEXT = "The file src/one.txt holds the word one after step 1.";
const PIN_TEXT = '[AC-1.E1] src/one.txt reads exactly "one".';
const STAKE = "A feature credited without a successful execution.";
const ROUTINE = "One operator runs one build at a time.";
const EXTRA = `\n## Pins\n\n- P-1.1 ${PIN_TEXT}\n\n## Stakes\n\n- Never acceptable:\n  - ${STAKE}\n- Routine scale and workflow:\n  - ${ROUTINE}\n`;
const CITE_AC1 = 'AC-1 — "file src/one.txt holds the word one"';
const CITE_P11 = 'P-1.1 — "src/one.txt reads exactly"';
const CITE_STAKE = 'STAKES — "a feature credited without a successful execution"';
const EDGE_P1 = "REALISM: EDGE — trigger: two merges in one second; signal: a duplicate merge row";
const EXEC = { "T-1": "mkdir -p src && echo one > src/f1.txt", "T-2": "mkdir -p src && echo two > src/f2.txt" };
// the claims of the build's runtime: AC-1, its pin P-1.1, and T-2's task-level claim (T-2 has no AC and no check of its own)
const CLAIMS = ["AC-1", "P-1.1", "T-2"];

let n = 0;
// One REPRO block. `cites` null: no CITES line; `realism` null: no REALISM line; `unclosed`: the code fence is never closed.
const block = (id, { cites = null, realism = null, file, unclosed = false } = {}) => {
  const f = file ?? `tests/r${++n}.test.mjs`;
  const body = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => assert.equal(1, 2));\n';
  return `REPRO ${id}: behaviour ${id}\nFILE: ${f}\nCMD: node --test ${f}\n${cites ? `CITES: ${cites}\n` : ""}${realism ? `${realism}\n` : ""}\`\`\`js\n${body}${unclosed ? "" : "```\n"}`;
};
const answer = (task, blocks, stance = "PARTIAL") => `${blocks.join("")}ATTEST ${task}: ${stance} — read the diff and ran the checks\n`;

// A new-rules build on the two-step Stakes plan, citations at their default (on). T-2's AC row is removed, so its ac_refs is [].
async function build({ params = {} } = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2, extra: EXTRA }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  write(path.join(dir, "build.md"), `# fixture spec\n\n## Acceptance criteria\n\n- AC-1 ${AC1_TEXT}\n\n\`\`\`contract\nac: AC-1\nensures:\n  E1: src/one.txt holds the word one\n\`\`\`\n`);
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 1 }, runtime: runtimeFor(CLAIMS), params });
  // Preserve the stored format these historical fixtures exercise. Current builds use the S05 suite.
  const existing = read(run.state_file);
  delete existing.repro_container;
  write(run.state_file, existing);
  const state = () => read(run.state_file);
  const task = (id) => state().tasks.find((t) => t.id === id);
  const lane = (id) => state().lanes.find((l) => l.id === id);
  return { dir, repo, run, planFile, docker, state, task, lane };
}

// route the task, run one iteration that passes its checks, and return the lane ready for its attestation
async function toAttesting(b, taskId) {
  await call("route_wave", { run_id: b.run.run_id, candidates: [{ task_id: taskId }] });
  const it = await iterate(b.run, taskId, EXEC[taskId]);
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  return it.lane.lane_id;
}

// ask for the attestation, write `text` as the answer, record it -> {prompt, rec}
async function attest(b, laneId, text) {
  const at = await call("assign_lane_attest", { run_id: b.run.run_id, lane_id: laneId });
  const prompt = fs.readFileSync(at.prompt_file, "utf8");
  write(at.output_file, text);
  const rec = await call("record_lane_attest", { run_id: b.run.run_id, lane_id: laneId });
  return { prompt, rec };
}

// the prompt of T-1 lists AC-1 and P-1.1 with their text (a fixture without AC text fails here)
const assertT1Contract = (prompt) => {
  assert.ok(prompt.includes(`- AC-1: ${AC1_TEXT}`), "T-1's attest prompt lists AC-1 with its text");
  assert.ok(prompt.includes(`- P-1.1: ${PIN_TEXT}`), "T-1's attest prompt lists P-1.1 with its text");
};

async function closeReport(b) {
  const closed = await call("close_impl_run", { run_id: b.run.run_id, outcome: "aborted" });
  return fs.readFileSync(closed.report, "utf8");
}

const EDGE_REALISM = { rating: "EDGE", trigger: "two merges in one second", signal: "a duplicate merge row" };
const EDGE_WHY = "rated EDGE by the attester (trigger: two merges in one second; signal: a duplicate merge row)";

// one build, T-1 at its attestation, answered with `blocks` (PARTIAL unless `stance`)
async function t1(blocks, { stance = "PARTIAL", params = {}, prep = null } = {}) {
  const b = await build({ params });
  const laneId = await toAttesting(b, "T-1");
  await prep?.(b);
  const at = await attest(b, laneId, answer("T-1", blocks, stance));
  return { ...b, laneId, ...at };
}
async function t2(blocks, { stance = "PARTIAL", prep = null } = {}) {
  const b = await build();
  const laneId = await toAttesting(b, "T-2");
  await prep?.(b);
  const at = await attest(b, laneId, answer("T-2", blocks, stance));
  return { ...b, laneId, ...at };
}
const legacy = (b) => { const st = b.state(); st.stakes = []; write(b.run.state_file, st); };

test("P-1.1 an EDGE block citing AC-1 is filed as note N-1 carrying its trigger and signal, and no reproduction is stored", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_P1 })]);
  assertT1Contract(r.prompt);
  assert.deepEqual(r.rec.repros.filed.map((f) => f.id), ["N-1"]);
  assert.deepEqual(r.rec.repros.stored, []);
  assert.deepEqual(r.task("T-1").repros ?? [], []);
  const note = r.task("T-1").repro_notes[0];
  assert.equal(note.id, "N-1");
  assert.deepEqual(note.realism, EDGE_REALISM);
  assert.equal(note.why, EDGE_WHY);
  assert.equal(r.rec.repros.filed[0].why, EDGE_WHY);
  assert.match(r.rec.repros.filed_means, /rated EDGE/);
});

test("P-1.2 the P-1.1 answer closes the task on notes: accepted_on_notes N-1, lane and task done", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_P1 })]);
  assertT1Contract(r.prompt);
  assert.deepEqual(r.rec.accepted_on_notes, ["N-1"]);
  assert.equal(r.lane(r.laneId).status, "done");
  assert.equal(r.task("T-1").status, "done");
});

test("P-1.3 an EDGE and an EXPECTED block citing AC-1: one proposed reproduction, one note, the lane checking", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_P1 }), block("R-2", { cites: CITE_AC1, realism: "REALISM: EXPECTED" })]);
  assertT1Contract(r.prompt);
  assert.deepEqual(r.task("T-1").repros.map((x) => [x.id, x.status]), [["R-2", "proposed"]]);
  assert.deepEqual(r.rec.repros.filed.map((f) => f.id), ["N-1"]);
  assert.equal(r.rec.accepted_on_notes, undefined);
  assert.equal(r.lane(r.laneId).status, "checking");
});

test("P-1.4 an EDGE block citing P-1.1 is filed as N-1 with its realism and the task closes on notes", async () => {
  const r = await t1([block("R-1", { cites: CITE_P11, realism: "REALISM: EDGE — trigger: t; signal: s" })]);
  assertT1Contract(r.prompt);
  const note = r.task("T-1").repro_notes[0];
  assert.equal(note.id, "N-1");
  assert.deepEqual(note.realism, { rating: "EDGE", trigger: "t", signal: "s" });
  assert.deepEqual(r.rec.accepted_on_notes, ["N-1"]);
  assert.equal(r.task("T-1").status, "done");
});

test("P-1.5 on T-2 (no AC): the prompt asks for REALISM and lists the Stakes; EDGE is a note, unrated and STAKES-citing EDGE are kept", async () => {
  const edge = await t2([block("R-1", { realism: "REALISM: EDGE — trigger: t; signal: s" })]);
  assert.match(edge.prompt, /^REALISM: /m);
  assert.match(edge.prompt, /^CITES: STAKES/m);
  assert.ok(edge.prompt.includes(`- STAKES: ${STAKE}`));
  assert.ok(edge.prompt.includes(ROUTINE));
  assert.ok(!edge.prompt.includes(AC1_TEXT) && !edge.prompt.includes(PIN_TEXT), "T-2's prompt lists neither AC-1 nor P-1.1");
  assert.deepEqual(edge.task("T-2").repro_notes.map((x) => [x.id, x.realism]), [["N-1", { rating: "EDGE", trigger: "t", signal: "s" }]]);
  assert.deepEqual(edge.rec.accepted_on_notes, ["N-1"]);
  assert.equal(edge.task("T-2").status, "done");
  assert.equal(edge.lane(edge.laneId).status, "done");

  const plain = await t2([block("R-1")]);
  assert.deepEqual(plain.task("T-2").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(plain.rec.repros.filed, undefined);

  const stakes = await t2([block("R-1", { cites: CITE_STAKE, realism: "REALISM: EDGE — trigger: x; signal: y" })]);
  assert.deepEqual(stakes.task("T-2").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(stakes.rec.repros.filed, undefined);
  assert.deepEqual(stakes.task("T-2").repro_notes ?? [], []);
  assert.equal(stakes.lane(stakes.laneId).status, "checking");
});

test("P-1.6 an EDGE sibling never closes a task that kept a block, nor one that dropped a malformed block", async () => {
  const mixed = await t1([block("R-1", { cites: CITE_P11, realism: "REALISM: EDGE — trigger: t; signal: s" }), block("R-2", { cites: CITE_P11, realism: "REALISM: EXPECTED" })]);
  assertT1Contract(mixed.prompt);
  assert.deepEqual(mixed.task("T-1").repros.map((x) => [x.id, x.status]), [["R-2", "proposed"]]);
  assert.deepEqual(mixed.rec.repros.filed.map((f) => [f.id, f.why]), [["N-1", "rated EDGE by the attester (trigger: t; signal: s)"]]);
  assert.equal(mixed.rec.accepted_on_notes, undefined);
  assert.equal(mixed.lane(mixed.laneId).status, "checking");

  const broken = await t1([block("R-1", { cites: CITE_P11, realism: "REALISM: EDGE — trigger: t; signal: s" }), block("R-2", { cites: CITE_P11, realism: "REALISM: EDGE — trigger: t; signal: s", unclosed: true })]);
  assertT1Contract(broken.prompt);
  assert.deepEqual(broken.rec.repros.filed.map((f) => f.id), ["N-1"]);
  assert.ok(broken.rec.repros.notes.length > 0, JSON.stringify(broken.rec.repros));
  assert.equal(broken.rec.accepted_on_notes, undefined);
  assert.notEqual(broken.lane(broken.laneId).status, "done");
});

test("P-2.1 a block citing AC-1 rated EXPECTED is a proposed reproduction and files no note", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: "REALISM: EXPECTED" })]);
  assertT1Contract(r.prompt);
  assert.deepEqual(r.task("T-1").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(r.rec.repros.filed, undefined);
});

test("P-2.2 a block citing AC-1 with no REALISM line, and one with REALISM: maybe, are both proposed reproductions", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1 }), block("R-2", { cites: CITE_AC1, realism: "REALISM: maybe" })]);
  assertT1Contract(r.prompt);
  assert.deepEqual(r.task("T-1").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"], ["R-2", "proposed"]]);
  assert.equal(r.rec.repros.filed, undefined);
});

test("P-2.3 a block citing STAKES rated EDGE is a proposed reproduction and files no note", async () => {
  const r = await t1([block("R-1", { cites: CITE_STAKE, realism: "REALISM: EDGE — trigger: x; signal: y" })]);
  assertT1Contract(r.prompt);
  assert.deepEqual(r.task("T-1").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(r.rec.repros.filed, undefined);
});

test("P-2.4 with citations off a block rated EDGE is a proposed reproduction and the prompt asks for no REALISM", async () => {
  const r = await t1([block("R-1", { realism: "REALISM: EDGE" })], { params: { repro_citations: false } });
  assert.equal(r.run.repro_cite, false);
  assert.ok(!r.prompt.includes("REALISM:"), "no REALISM text in the prompt");
  assert.deepEqual(r.task("T-1").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(r.rec.repros.filed, undefined);
});

test("P-3.1 the attest prompt asks for one REALISM line per block, gives its format, and defines EXPECTED and EDGE", async () => {
  const LINE = "REALISM: EXPECTED | EDGE — trigger: <what must coincide>; signal: <what would show it in production>";
  const EXPECTED_DEF = "EXPECTED: a defect in the workflow and at the scale the plan's Stakes call routine";
  const EDGE_DEF = "EDGE: needs a coincidence the Stakes do not call routine";
  const one = await t1([], { stance: "FIXED" });
  assertT1Contract(one.prompt);
  const two = await t2([], { stance: "FIXED" });
  for (const [task, prompt] of [["T-1", one.prompt], ["T-2", two.prompt]]) {
    const lines = prompt.split("\n");
    const at = lines.indexOf(LINE);
    assert.ok(at >= 0, `${task}: the REALISM format line`);
    const rule = lines.slice(at + 1).join("\n");
    assert.match(rule, /one REALISM line in each REPRO block/, task);
    assert.ok(rule.includes("`trigger:`") && rule.includes("`signal:`"), `${task}: an EDGE block gives trigger: and signal:`);
    assert.ok(rule.includes(EXPECTED_DEF), `${task}: ${EXPECTED_DEF}`);
    assert.ok(rule.includes(EDGE_DEF), `${task}: ${EDGE_DEF}`);
  }
});

test("P-3.2 parseRepros reads the REALISM line: case-insensitive rating, trigger and signal, anything else EXPECTED", () => {
  const parse = (line) => impl.parseRepros(block("R-1", { realism: line })).blocks[0].realism;
  assert.deepEqual(parse("REALISM: edge — trigger: a; signal: b"), { rating: "EDGE", trigger: "a", signal: "b" });
  assert.deepEqual(parse("REALISM: EDGE"), { rating: "EDGE", trigger: null, signal: null });
  assert.equal(parse("REALISM: banana").rating, "EXPECTED");
  assert.equal(impl.parseRepros(block("R-1", { realism: "REALISM: EDGE — trigger: a; signal: b" })).blocks[0].problem, null);
});

test("parseRepros scans line by line: a fence left open takes the next block, which makes the open block unusable", () => {
  const { blocks } = impl.parseRepros([
    block("R-1", { realism: EDGE_P1, unclosed: true }),
    block("R-2", { realism: "REALISM: EXPECTED" }),
    "PRIOR L-1#1: STILL-BROKEN — x\n",
    "```\n",
    "a fence after the PRIOR line\n",
    "```\n",
    "ATTEST T-1: PARTIAL — x",
  ].join(""));
  // R-2's header is inside R-1's open fence: content, never a boundary, so there is no R-2 block; R-1 cannot be used
  assert.deepEqual(blocks.map((b) => b.attester_id), ["R-1"]);
  assert.notEqual(blocks[0].problem, null);
  // a malformed REPRO header is a boundary outside a fence and opens a malformed block of its own
  const bad = impl.parseRepros(`${block("R-1")}REPRO R-2 no colon\n\`\`\`\nx\n\`\`\`\n`);
  assert.deepEqual(bad.blocks.map((b) => [b.attester_id, b.problem === null]), [["R-1", true], ["R-2", false]]);
  // a segment cut by a PRIOR line has no code block of its own
  const cut = impl.parseRepros("REPRO R-1: x\nFILE: tests/a.test.mjs\nCMD: node --test tests/a.test.mjs\nPRIOR L-1#1: FIXED — y\n```\nbody\n```\n");
  assert.equal(cut.blocks[0].problem, "no code block");
  const two = impl.parseRepros(`${block("R-1")}\`\`\`\nsecond\n\`\`\`\n`);
  assert.notEqual(two.blocks[0].problem, null, "a segment holds exactly one code block");
});

test("a test file whose text holds REPRO, FLAG and ATTEST lines at column 0 parses as one usable block", () => {
  const { blocks, notes } = impl.parseRepros([
    "REPRO R-1: the parser reads fixture text",
    "FILE: tests/fixture-text.test.mjs",
    "CMD: node --test tests/fixture-text.test.mjs",
    "```js",
    "const fixture = `",
    "REPRO R-9: x",
    "REPRO: none",
    "FLAG J-1: OK — y",
    "ATTEST T-1: FIXED — z",
    "`;",
    'test("t", () => assert.equal(fixture, ""));',
    "```",
    "ATTEST T-1: PARTIAL — reviewed",
  ].join("\n"));
  assert.deepEqual(notes, []);
  assert.deepEqual(blocks.map((b) => [b.attester_id, b.problem]), [["R-1", null]]);
  assert.match(blocks[0].content, /^REPRO R-9: x$/m);
  assert.match(blocks[0].content, /^ATTEST T-1: FIXED — z$/m);
});

test("P-3.3 the report lists the EDGE note with its trigger and signal under Filed as notes", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_P1 })]);
  assertT1Contract(r.prompt);
  const report = await closeReport(r);
  const after = report.split("Filed as notes")[1];
  assert.ok(after, "the report has a Filed as notes section");
  const line = after.split("\n").find((l) => l.includes("T-1 N-1"));
  assert.ok(line, after);
  assert.ok(line.includes("trigger: two merges in one second"), line);
  assert.ok(line.includes("signal: a duplicate merge row"), line);
});

test("P-8.1 a new run stores the plan's Stakes lines as the exported parser reads them", async () => {
  const b = await build();
  const text = fs.readFileSync(b.planFile, "utf8");
  assert.deepEqual(b.state().stakes, impl.stakesLines(text));
  assert.ok(b.state().stakes.includes(STAKE));
});

test("P-8.2 on a legacy state (stakes []) the prompt lists the Stakes and a STAKES citation holds, on T-1 and on T-2", async () => {
  const one = await t1([block("R-1", { cites: CITE_STAKE })], { prep: legacy });
  assertT1Contract(one.prompt);
  assert.deepEqual(one.state().stakes, []);
  assert.ok(one.prompt.includes(`- STAKES: ${STAKE}`));
  assert.deepEqual(one.task("T-1").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(one.rec.repros.filed, undefined);
  const two = await t2([block("R-1", { cites: CITE_STAKE })], { prep: legacy });
  assert.deepEqual(two.state().stakes, []);
  assert.ok(two.prompt.includes(`- STAKES: ${STAKE}`));
  assert.deepEqual(two.task("T-2").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
  assert.equal(two.rec.repros.filed, undefined);
});

test("P-8.3 a plan edited after creation: the stored Stakes lines hold, the edited line does not, on T-1 and on T-2", async () => {
  const edit = (b) => fs.writeFileSync(b.planFile, fs.readFileSync(b.planFile, "utf8").replace(`  - ${STAKE}`, "  - An edited stake line."));
  const blocks = () => [block("R-1", { cites: CITE_STAKE }), block("R-2", { cites: 'STAKES — "an edited stake line"' })];
  const one = await t1(blocks(), { prep: edit });
  const two = await t2(blocks(), { prep: edit });
  assertT1Contract(one.prompt);
  for (const [task, r] of [["T-1", one], ["T-2", two]]) {
    assert.ok(fs.readFileSync(r.planFile, "utf8").includes("An edited stake line"), "the plan was edited");
    assert.ok(r.prompt.includes(STAKE), task);
    assert.ok(!r.prompt.includes("An edited stake line"), task);
    assert.deepEqual(r.task(task).repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]], task);
    assert.deepEqual(r.rec.repros.filed.map((f) => f.attester_id ?? f.id), ["N-1"], task);
    assert.equal(r.task(task).repro_notes[0].attester_id, "R-2", task);
    assert.match(r.task(task).repro_notes[0].why, /the words it quotes are not in the plan's Stakes/, task);
  }
});

test("P-6.1 on a legacy state the P-1.1 answer closes on notes, and an unrated STAKES citation is kept", async () => {
  const r = await t1([block("R-1", { cites: CITE_AC1, realism: EDGE_P1 })], { prep: legacy });
  assertT1Contract(r.prompt);
  assert.deepEqual(r.state().stakes, []);
  assert.deepEqual(r.task("T-1").repro_notes.map((x) => [x.id, x.realism]), [["N-1", EDGE_REALISM]]);
  assert.deepEqual(r.rec.accepted_on_notes, ["N-1"]);
  assert.equal(r.lane(r.laneId).status, "done");
  assert.equal(r.task("T-1").status, "done");
  const s = await t1([block("R-1", { cites: CITE_STAKE })], { prep: legacy });
  assert.deepEqual(s.state().stakes, []);
  assert.deepEqual(s.task("T-1").repros.map((x) => [x.id, x.status]), [["R-1", "proposed"]]);
});

// P-6.3 / P-6.4: the legacy runtime no-AC shape of i-96bfa22d's T-3. T-2 (no AC, no local check; its task-level claim T-2 is
// in runtime.checks) is attested PARTIAL with reproductions that fail on its first head; its second iteration makes them pass
// and is recorded green with a verified container receipt for each reproduction only (no receipt for T-2 on that head).
const FIX = "fixed";
const reproBody = (name) => `import test from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\ntest("${name}", () => assert.equal(fs.readFileSync("src/f2.txt", "utf8").trim(), "${FIX}"));\n`;
const reproFile = (id) => `tests/${id.toLowerCase()}.test.mjs`;
const reproBlock = (id) => `REPRO ${id}: src/f2.txt is not fixed (${id})\nFILE: ${reproFile(id)}\nCMD: node --test ${reproFile(id)}\n\`\`\`js\n${reproBody(id)}\`\`\`\n`;
async function legacyNoAc(ids) {
  const b = await build();
  const first = await toAttesting(b, "T-2");
  const at = await attest(b, first, answer("T-2", ids.map(reproBlock)));
  assert.deepEqual(at.rec.repros.stored.map((r) => r.id), ids);
  // the reproductions' container checks, as a run whose runtime covers them has them
  const st = b.state();
  st.stakes = [];
  for (const id of ids) st.runtime.checks[id] = { service: "web", argv: ["echo", `${id}: ok`], expected: `${id}: ok`, observation: `${id} holds` };
  write(b.run.state_file, st);
  b.docker.setControl({ exec: execRules([...CLAIMS, ...ids]) });
  const second = await iterate(b.run, "T-2", `echo ${FIX} > src/f2.txt`);
  assert.equal(second.rec.lane_status, "attesting", JSON.stringify(second.rec));
  const row = b.lane(first).history.findLast((h) => h.head_sha === b.lane(first).last_head_sha);
  assert.equal(row.all_passed, true);
  assert.deepEqual(Object.keys(row.runtime_evidence ?? {}).sort(), [...ids].sort(), "the row holds receipts for its reproductions only");
  assert.ok(ids.every((id) => b.task("T-2").repros.find((r) => r.id === id).status === "verified"));
  assert.deepEqual(b.task("T-2").ac_refs, []);
  assert.deepEqual(b.task("T-2").local_checks, []);
  assert.ok(Object.hasOwn(b.state().runtime.checks, "T-2"));
  return { ...b, laneId: first };
}
const EDGE_ONLY = () => answer("T-2", [block("R-9", { realism: "REALISM: EDGE — trigger: t; signal: s" })]);

test("P-6.3 legacy runtime no-AC shape: an EDGE-only answer closes on notes with no T-2 receipt; a row claim with no receipt anywhere refuses", async () => {
  const b = await legacyNoAc(["R-1"]);
  const at = await attest(b, b.laneId, EDGE_ONLY());
  assert.equal(at.rec.accepted_on_notes.length, 1, JSON.stringify(at.rec));
  assert.deepEqual(at.rec.accepted_on_notes, b.task("T-2").repro_notes.map((x) => x.id));
  assert.equal(b.lane(b.laneId).status, "done");
  assert.equal(b.task("T-2").status, "done");

  const c = await legacyNoAc(["R-1", "R-2"]);
  const st = c.state();
  const lane = st.lanes.find((l) => l.id === c.laneId);
  delete lane.history.findLast((h) => h.head_sha === lane.last_head_sha).runtime_evidence["R-2"];
  write(c.run.state_file, st);
  const store = path.join(stateDir, "orbstack", c.run.run_id);
  for (const f of fs.readdirSync(store).filter((x) => x.endsWith(".json")))
    if (read(path.join(store, f)).claim === "R-2") fs.rmSync(path.join(store, f));
  const assigned = await call("assign_lane_attest", { run_id: c.run.run_id, lane_id: c.laneId });
  write(assigned.output_file, EDGE_ONLY());
  assert.match(await refused((async () => call("record_lane_attest", { run_id: c.run.run_id, lane_id: c.laneId }))()), /OrbStack evidence required for R-2/);
  assert.equal(c.lane(c.laneId).status, "attesting");
});

test("P-6.4 legacy runtime no-AC shape answered FIXED: the lane and task are done with no T-2 receipt", async () => {
  const b = await legacyNoAc(["R-1"]);
  const at = await attest(b, b.laneId, answer("T-2", [], "FIXED"));
  assert.equal(at.rec.stance, "FIXED");
  assert.equal(b.lane(b.laneId).status, "done");
  assert.equal(b.task("T-2").status, "done");
});

// record_lane_attest on a hand-built state, its attester output read from memory (no build, no git)
function recordFixture(t, answer, { flags } = {}) {
  const output = "/virtual/attest.out.md";
  const head = "a".repeat(40);
  const task = { id: "T-1", status: "active", ac_refs: ["AC-1"], local_checks: [], history: [] };
  const lane = {
    id: "L-1", task_id: task.id, status: "attesting", executor: "claude",
    last_head_sha: head, iterations: 1, history: [{ iter: 1, head_sha: head, all_passed: true }],
    attest: { lane: "codex", snapshot: head, output_file: output, iteration: 1, ...(flags ? { flags } : {}) },
  };
  const state = {
    repo: process.cwd(), handover: 1, wave: 1, lane_iter_cap: 3, repro_cite: false, stakes: [],
    acs: [{ ac: "AC-1", pins: [{ id: "P-1.1", text: "Every merge records one row." }] }], tasks: [task], lanes: [lane],
  };
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...o) => (file === output ? answer : readFile(file, ...o)));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", () => {});
  const own = {};
  impl.registerImplTools(own, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {},
    laneBase: (vendor) => vendor, nowIso: () => "2026-12-05T00:00:00Z", pushEvent() {}, git: () => null,
  });
  return own.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
}

const fixtureAnswer = (indent, tail) => [
  "REPRO R-1: the verdict scan reads fixture text",
  "FILE: tests/verdict-fixture.test.mjs",
  "CMD: node --test tests/verdict-fixture.test.mjs",
  `${indent}\`\`\`js`,
  "const fixture = `",
  "FLAG J-1: OK — fixture text",
  "ATTEST T-1: FIXED — fixture text",
  "`;",
  'test("t", () => assert.equal(fixture, ""));',
  `${indent}\`\`\``,
  ...tail,
].join("\n");

test("the verdict and FLAG lines are read outside the code blocks the scanner finds, indented fence or not", (t) => {
  for (const indent of ["", "  "]) {
    const r = recordFixture(t, fixtureAnswer(indent, ["ATTEST T-1: PARTIAL — reviewed"]));
    assert.equal(r.stance, "PARTIAL", `indent ${JSON.stringify(indent)}`);
    assert.deepEqual(r.repros.stored.map((x) => x.id), ["R-1"], `indent ${JSON.stringify(indent)}`);
  }
  // a FLAG line inside the test answers no flag
  const flagged = recordFixture(t, fixtureAnswer("  ", ["ATTEST T-1: PARTIAL — reviewed"]), { flags: [{ id: "J-1", file: "a.test.mjs" }] });
  assert.equal(flagged.needs_reattest, true);
  assert.deepEqual(flagged.unanswered_flags, ["J-1"]);
});
