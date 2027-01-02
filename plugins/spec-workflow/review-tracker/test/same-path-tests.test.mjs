import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { commandClaim } from "../server/orbstack.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { checkFor, claimsOf, createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeWorkspace, read, refused, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-same-path-tests-");
const testPath = process.env.PATH;
after(() => { process.env.PATH = testPath; T.cleanup(); });

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const RUNS = path.join(T.root, "runs.jsonl");
const RUNNER = path.join(T.root, "runner", "pytest");
/** Stands in for pytest: it runs the test in each named file, or in each file of a named folder, and logs the text of every file it ran. */
write(RUNNER, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const files = process.argv.slice(2).flatMap((named) => !fs.existsSync(named) ? []
  : fs.statSync(named).isDirectory() ? fs.readdirSync(named).sort().map((name) => path.join(named, name)) : [named]);
if (!files.length) { console.log("no tests ran in 0.01s"); process.exit(5); }
const failures = [];
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  fs.appendFileSync(${JSON.stringify(RUNS)}, JSON.stringify({ file, text }) + "\\n");
  const [, title] = /def (\\w+)/.exec(text);
  const [, needed] = /exists\\("(.+)"\\)/.exec(text);
  if (!fs.existsSync(needed)) failures.push({ file, title, line: text.split("\\n").findIndex((line) => line.includes("assert exists")) + 1 });
}
const passed = files.length - failures.length;
if (failures.length) {
  console.log("=================================== FAILURES ===================================");
  for (const { file, title, line } of failures) console.log("_________________ " + title + " _________________\\n" + fs.realpathSync(file) + ":" + line + ": in " + title + "\\n    assert exists\\nE   AssertionError");
}
console.log([failures.length && failures.length + " failed", passed && passed + " passed"].filter(Boolean).join(", ") + " in 0.01s");
process.exit(failures.length ? 1 : 0);
`);
fs.chmodSync(RUNNER, 0o755);
process.env.PATH = `${path.dirname(RUNNER)}${path.delimiter}${process.env.PATH}`;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const ranTexts = () => fs.readFileSync(RUNS, "utf8").trim().split("\n").map((line) => JSON.parse(line).text);

const textOf = (needed) => `from os.path import exists\n\n\ndef test_${needed}():\n    assert exists("src/${needed}.txt")\n`;
const reviewersTest = (file, needed, cmd = `pytest ${file}`) => ({ file, cmd, text: textOf(needed) });
const edited = ({ text }) => text.replace("\n\n\n", "\n\nHELPERS = [\n    1,\n    2,\n]\n\n\n");
const passing = (name) => `from os.path import exists\n\n\ndef test_${name}():\n    assert exists("README.md")\n`;

const PAIR = "pytest test/pair";
const claimsOfBuild = (steps, verification) => [...claimsOf({ steps }), ...verification.map((cmd) => commandClaim(`SR_REPO=api ${cmd}`))];
installFakeDocker(T.root, { model: { services: { "web-api": { build: { context: "." } } } }, exec: execRules([...claimsOfBuild(4, [PAIR]), "R-1"]) });

let builds = 0;
async function startBuild({ steps, verification = [], files = {} }) {
  const name = `same-path-${++builds}`;
  const claims = claimsOfBuild(steps, verification);
  const runtime = runtimeFor(claims);
  for (const check of Object.values(runtime.checks)) check.service = "web-api";
  const run = await createNewRulesBuild(tools, T.root, {
    name,
    workspace: makeWorkspace(T.root, name, ["api"], { stateDir: T.stateDir, files }).ws,
    plan_opts: { steps, repos: ["api"], extra: verification.length ? `\n## Verification\n\n${verification.map((cmd) => `- [api] \`${cmd}\``).join("\n")}\n` : "" },
    runtime,
    params: { max_lanes: steps },
  });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2", "T-3"] });
  return run;
}

const stateOf = (run) => read(run.state_file);
const taskOf = (run, id) => stateOf(run).tasks.find((task) => task.id === id);
const laneOf = (run, id) => stateOf(run).lanes.findLast((lane) => lane.task_id === id);
const reproOf = (run, name) => { const [task, id] = name.split("/"); return taskOf(run, task).repros.find((rep) => rep.id === id); };
const reset = (run, task) => D.call("reset_lane", { run_id: run.run_id, lane_id: laneOf(run, task).id });

let tries = 0;
/** An executor that leaves the task's own file, new on every try, and the given ones in the lane. */
function workOn(task, files = {}) {
  const work = path.join(T.root, `work-${++tries}`);
  for (const [file, text] of Object.entries({ [`src/f${task.slice(2)}.txt`]: `try ${tries}\n`, ...files })) write(path.join(work, file), text);
  return `cp -R ${work}/. .`;
}

async function proveClaims({ run_id }, target, claims) {
  const { deployment_id } = await D.call("start_deployment", { run_id, ...target });
  const { argv, expected, observation } = checkFor("R-1");
  for (const claim of claims) await D.call("run_claim_check", { run_id, deployment_id, claim, verdict: "verified", service: "web-api", argv, expected, observation });
}

/** Records a merge whose every check passed, once each of its tests has the receipt that the tracker asks for. */
async function recordPassedMerge(run) {
  const record = async () => D.call("record_wave_merge", { run_id: run.run_id });
  const { nextAction } = await record().then(() => ({ nextAction: [] }), (error) => error);
  await proveClaims(run, {}, nextAction.map(({ args }) => args.claim).filter(Boolean));
  const { all_checks_passed } = await record();
  assert.equal(all_checks_passed, true);
}

/** Records a receipt for each test of the task, for which the tracker asks once every check of the lane passed on the host. */
async function proveInContainer(run, task, lane_id) {
  const open = (taskOf(run, task).repros ?? []).filter(({ status }) => ["proposed", "verified"].includes(status));
  if (!open.length) return;
  await proveClaims(run, { lane_id }, open.map(({ id }) => id));
}

/**
 * A try of each named task. `work`: the files that its executor leaves. `status`: how the tracker records it.
 * First tries run one after another, because parallel `git worktree add` calls in one repository can fail; later ones run side by side.
 * `then`: what the executor of a task does after leaving its files.
 */
async function tryAll(run, work, status, then = () => "") {
  const lanes = {};
  for (const task of Object.keys(work)) lanes[task] = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const start = (task) => D.runShellAsync(lanes[task].command, { SPEC_RALPH_EXECUTOR_CMD: workOn(task, work[task]) + then(task) });
  const firstTries = Object.keys(lanes).filter((task) => !fs.existsSync(lanes[task].worktree));
  for (const task of firstTries) await start(task);
  await Promise.all(Object.keys(lanes).filter((task) => !firstTries.includes(task)).map(start));
  const tried = {};
  for (const [task, { lane_id, out_dir }] of Object.entries(lanes)) {
    if (status === "attesting") await proveInContainer(run, task, lane_id);
    const recorded = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
    assert.equal(recorded.lane_status, status, JSON.stringify(recorded));
    const prompt = path.join(out_dir, "prompt.effective.md");
    tried[task] = { ...read(path.join(out_dir, "result.json")), out_dir, prompt: fs.existsSync(prompt) ? fs.readFileSync(prompt, "utf8") : "" };
  }
  return tried;
}

// The commit holds the other bytes and the working file the test itself, so the try's record sees no edit of the test. The
// index flag keeps the harness's commit from taking the working file, and is cleared before the next try checks the tree out.
const commitsOtherBytes = (task) => {
  const { file } = SWAPPED[task];
  return ` && git add -A && git commit -qm wip && git show HEAD~1:${file} > ${file} && git update-index --assume-unchanged ${file}`;
};

/** Tries of T-1 and T-2 that bring other bytes to a test's path in a commit of the lane. Returns the worktree of T-1. */
async function bringOtherBytes(run) {
  const tasks = Object.keys(SWAPPED);
  await tryAll(run, Object.fromEntries(tasks.map((task) => [task, { [SWAPPED[task].file]: STRANGE }])), "checking", commitsOtherBytes);
  for (const task of tasks) git(laneOf(run, task).worktree, "update-index", "--no-assume-unchanged", SWAPPED[task].file);
  return laneOf(run, "T-1").worktree;
}

async function attest(run, task, verdict, tests = []) {
  const { output_file, flags = [] } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: laneOf(run, task).id });
  const blocks = tests.map(({ file, cmd, text }, i) => `REPRO R-${i + 1}: ${file} fails
FILE: ${file}
CMD: ${cmd}
CITES: AC-${task.slice(2)}
REALISM: EXPECTED — trigger: any use; signal: none
\`\`\`
${text}\`\`\`
`);
  write(output_file, [...blocks, ...flags.map((flag) => `FLAG ${flag.split(" ")[0]}: OK — the assertion is the same`), `ATTEST ${task}: ${verdict} — read the diff`, ""].join("\n"));
  const { task_status } = await D.call("record_lane_attest", { run_id: run.run_id, lane_id: laneOf(run, task).id });
  if (verdict === "FIXED") assert.equal(task_status, "done");
  else assert.deepEqual(taskOf(run, task).repros.map(({ status }) => status), tests.map(() => "proposed"));
}

const resolve = async (run, task, resolution, by) =>
  D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution, by_task: by, reason: "one step delivers both" });

async function refusedHandOver(run, task, resolution, by) {
  const before = fs.readFileSync(run.state_file, "utf8");
  const message = await refused(resolve(run, task, resolution, by));
  return { message, wrote: fs.readFileSync(run.state_file, "utf8") !== before };
}

function assertNames({ message, wrote }, tests) {
  for (const named of [...tests, BUG, "disposition_repro"]) assert.ok(message.includes(named), message);
  assert.equal(wrote, false);
}

const rowOf = ({ checks }, id) => checks.find(({ repro }) => repro === id);
const mergeRowOf = ({ merge_checks }, name) => merge_checks.find(({ repros = [] }) => repros.some(({ id }) => id === name));
const assertCredited = (row) => assert.deepEqual([row.exit, row.acceptance_valid], [0, true], JSON.stringify(row));
function assertRefused(row, reason) {
  assert.deepEqual([row.acceptance_valid, row.execution_status, row.log], [false, "did_not_run", null], JSON.stringify(row));
  assert.match(row.acceptance_reason, reason);
}
/** What the prompt of a try says about a confirmed test after "now: ". */
const nowInPrompt = ({ prompt }, id) => /^  now: (.*)$/m.exec(prompt.split(`\n- ${id}: `)[1])[1];

const BUG = "test/test_bug.py";
const [ONE, TWO, THREE] = ["one", "two", "three"].map((needed) => reviewersTest(BUG, needed));

/** A build in which T-1, T-2 and T-3 each hold another test at the same path, up to the merge that holds T-3 back. */
async function offerHandOvers(handOvers) {
  await tryAll(handOvers, { "T-1": {}, "T-2": {}, "T-3": {} }, "attesting");
  for (const [task, reviewed] of [["T-1", ONE], ["T-2", TWO], ["T-3", THREE]]) await attest(handOvers, task, "PARTIAL", [reviewed]);
  await reset(handOvers, "T-2");
  const toOpenTask = await refusedHandOver(handOvers, "T-2", "superseded_by", "T-1");
  const { "T-1": replacedByOther } = await tryAll(handOvers, { "T-1": { "src/two.txt": "2\n", [BUG]: TWO.text } }, "checking");
  const editByOther = reproOf(handOvers, "T-1/R-1").edits;
  await tryAll(handOvers, { "T-1": { "src/one.txt": "1\n", [BUG]: ONE.text }, "T-3": { "src/three.txt": "3\n" } }, "attesting");
  for (const task of ["T-1", "T-3"]) await attest(handOvers, task, "FIXED");
  const toDoneTask = await refusedHandOver(handOvers, "T-2", "landed_by", "T-1");
  await D.merge(handOvers);
  D.gateOpen(handOvers);
  return { toOpenTask, toDoneTask, replacedByOther, editByOther };
}

/** T-2, with the same test as T-1, and T-3, with one at another path, are handed over to T-1. Returns the next try of T-1. */
async function handOverConfirmedTests(run) {
  await tryAll(run, { "T-1": {}, "T-2": {}, "T-3": {} }, "attesting");
  const elsewhere = reviewersTest("test/test_elsewhere.py", "two");
  for (const [task, reviewed] of [["T-1", ONE], ["T-2", ONE], ["T-3", elsewhere]]) await attest(run, task, "PARTIAL", [reviewed]);
  await tryAll(run, { "T-1": {}, "T-2": {}, "T-3": {} }, "checking");
  for (const task of ["T-2", "T-3"]) {
    await reset(run, task);
    await resolve(run, task, "superseded_by", "T-1");
  }
  const { "T-1": next } = await tryAll(run, { "T-1": { "src/one.txt": "1\n", "src/two.txt": "2\n", "src/f2.txt": "2\n", "src/f3.txt": "3\n" } }, "attesting");
  return next;
}

/** T-1 passes its test when it takes over the same one from T-2, which nobody has confirmed. Returns the next try of T-1. */
async function handOverUnconfirmedTest(run) {
  await tryAll(run, { "T-1": {}, "T-2": {} }, "attesting");
  await attest(run, "T-1", "PARTIAL", [ONE, reviewersTest("test/test_elsewhere.py", "two")]);
  await attest(run, "T-2", "PARTIAL", [ONE]);
  await reset(run, "T-2");
  await tryAll(run, { "T-1": { "src/one.txt": "1\n" } }, "checking");
  await resolve(run, "T-2", "superseded_by", "T-1");
  const { "T-1": next } = await tryAll(run, { "T-1": { "src/two.txt": "2\n", "src/f2.txt": "2\n" } }, "attesting");
  return next;
}

const FINDINGS = ["F-001", "F-002"];
/** The gate adopts two findings, whose open tasks take T-2 and T-3 over with their different tests at one path. Returns these tasks. */
async function giveTestsToFindings(run) {
  await tryAll(run, { "T-1": {}, "T-2": {}, "T-3": {} }, "attesting");
  await attest(run, "T-1", "FIXED");
  for (const [task, reviewed] of [["T-2", ONE], ["T-3", TWO]]) {
    await attest(run, task, "PARTIAL", [reviewed]);
    await reset(run, task);
  }
  await D.merge(run);
  const { gate_run_id, gate_lanes, snapshot } = await D.call("open_wave_gate", { run_id: run.run_id });
  for (const { lane, role, prompt_skeleton } of gate_lanes) {
    const prompt_file = path.join(T.root, `gate-${lane}.md`);
    write(prompt_file, prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const { output_file } = await D.call("assign_task", { run_id: gate_run_id, lane, prompt_file });
    write(output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snapshot, findings: [] })}\n${role === "attack" ? "" : "VERDICT: SHIP\n"}`);
    await D.call("record_result", { run_id: gate_run_id, lane, exit_code: 0 });
  }
  const { deployment_id } = await D.call("start_deployment", { run_id: gate_run_id });
  const { argv, expected, observation } = checkFor("R-1");
  for (const claim of FINDINGS) {
    await D.call("ledger_add", {
      run_id: gate_run_id, lane: gate_lanes[0].lane, severity: "MAJOR", scope_kind: "requirement", scope_ref: "AC-1",
      trigger: "routine input", consequence: "wrong output", evidence: "src/f1.txt:1", description: `defect ${claim}`, ref: "api/src/f1.txt:1",
    });
    const { evidence_id } = await D.call("run_claim_check", { run_id: gate_run_id, deployment_id, claim, verdict: "verified", service: "web-api", argv, expected, observation });
    await D.call("adjudicate", { run_id: gate_run_id, finding_id: claim, disposition: "ADOPTED", evidence: evidence_id });
  }
  const { new_tasks } = await D.call("record_wave_gate", { run_id: run.run_id });
  for (const [i, task] of ["T-2", "T-3"].entries()) await resolve(run, task, "superseded_by", new_tasks[i]);
  return new_tasks;
}

const EDITED = { "T-1": reviewersTest("test/test_edited.py", "one"), "T-2": reviewersTest("test/test_older.py", "two"), "T-3": reviewersTest("test/test_lost.py", "three") };
const SWAPPED = { "T-1": reviewersTest("test/test_swapped.py", "one"), "T-2": reviewersTest("test/test_older_swapped.py", "two") };
const AT_BOTH = reviewersTest("test/test_both.py", "one");
const [FIRST_OF_PAIR, SECOND_OF_PAIR] = ["first", "second"].map((name) => reviewersTest(`test/pair/test_${name}.py`, "one", PAIR));
const TESTS = { "T-1": [EDITED["T-1"], SWAPPED["T-1"], FIRST_OF_PAIR, SECOND_OF_PAIR, AT_BOTH], "T-2": [EDITED["T-2"], SWAPPED["T-2"], AT_BOTH], "T-3": [EDITED["T-3"]] };
const REPAIRS = { "T-1": { "src/one.txt": "1\n" }, "T-2": { "src/one.txt": "1\n", "src/two.txt": "2\n" }, "T-3": { "src/three.txt": "3\n" } };
const [STRANGE, STRANGE_AGAIN, STRANGE_IN_PAIR, STRANGE_AT_MERGE] = ["strange", "strange_again", "strange_in_pair", "strange_at_merge"].map(passing);

/** Makes the state what the tracker before this change wrote: an edit has no digest. */
function forgetDigests(run, tasks) {
  const state = stateOf(run);
  for (const { id, repros = [] } of state.tasks) if (tasks.includes(id)) for (const edit of repros.flatMap(({ edits = [] }) => edits)) delete edit.final_sha256;
  write(run.state_file, state);
}

async function mergeUnrecorded(run) {
  forgetDigests(run, ["T-2", "T-3"]);
  const { result_path } = await D.assignMerge(run);
  return read(result_path);
}

/** The tries and merges of a build whose tests are edited, or replaced by other files, on the way. */
async function changeTestFiles(run) {
  await tryAll(run, { "T-1": {}, "T-2": {}, "T-3": {} }, "attesting");
  for (const [task, reviewed] of Object.entries(TESTS)) await attest(run, task, "PARTIAL", reviewed);
  const editingTry = await tryAll(run, {
    "T-1": { [EDITED["T-1"].file]: edited(EDITED["T-1"]) },
    "T-2": { [EDITED["T-2"].file]: edited(EDITED["T-2"]), [SWAPPED["T-2"].file]: edited(SWAPPED["T-2"]) },
    "T-3": { [EDITED["T-3"].file]: edited(EDITED["T-3"]) },
  }, "checking");
  const recordedEdit = reproOf(run, "T-1/R-1").edits;
  const worktree = await bringOtherBytes(run);
  await tryAll(run, { "T-3": {} }, "checking");
  forgetDigests(run, ["T-2", "T-3"]);
  fs.rmSync(path.join(editingTry["T-3"].out_dir, "result.json"));
  const nextTry = await tryAll(run, { ...REPAIRS, "T-2": { ...REPAIRS["T-2"], [SWAPPED["T-2"].file]: STRANGE_AGAIN } }, "checking");
  const swappedFile = fs.readFileSync(path.join(worktree, SWAPPED["T-1"].file), "utf8");
  const swappedEdit = reproOf(run, "T-2/R-2").edits.at(-1);
  const putBack = ({ file, text }) => ({ [file]: text });
  const lastTry = await tryAll(run, { "T-1": putBack(SWAPPED["T-1"]), "T-2": putBack(SWAPPED["T-2"]), "T-3": putBack(EDITED["T-3"]) }, "attesting");
  for (const task of Object.keys(TESTS)) await attest(run, task, "FIXED");

  const outcomeOfEdit = path.join(editingTry["T-2"].out_dir, "result.json");
  fs.renameSync(outcomeOfEdit, `${outcomeOfEdit}.away`);
  const mergeWithoutOutcome = await mergeUnrecorded(run);
  fs.renameSync(`${outcomeOfEdit}.away`, outcomeOfEdit);
  const firstMerge = await mergeUnrecorded(run);
  await recordPassedMerge(run);
  D.gateOpen(run);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-4"] });
  await tryAll(run, { "T-4": { [SECOND_OF_PAIR.file]: STRANGE_IN_PAIR, [SWAPPED["T-1"].file]: STRANGE_AT_MERGE, [EDITED["T-2"].file]: STRANGE_AT_MERGE, [AT_BOTH.file]: STRANGE_AT_MERGE } }, "attesting");
  await attest(run, "T-4", "FIXED");
  const { merge_worktree, result_path } = await D.assignMerge(run);
  const secondMerge = read(result_path);
  const mergedFile = fs.readFileSync(path.join(merge_worktree, "api", SWAPPED["T-1"].file), "utf8");
  await D.call("record_wave_merge", { run_id: run.run_id });
  return { recordedEdit, nextTry, swappedFile, swappedEdit, lastTry, mergeWithoutOutcome, firstMerge, secondMerge, mergedFile };
}

const handOvers = await startBuild({ steps: 4 });
const bundled = await startBuild({ steps: 3 });
const unconfirmed = await startBuild({ steps: 3 });
const equalTests = await startBuild({ steps: 3 });
const run = await startBuild({ steps: 4, verification: [PAIR], files: { "test/pair/test_base.py": passing("base") } });
const [{ toOpenTask, toDoneTask, replacedByOther, editByOther }, afterHandOver, changed, tasksOfFindings, afterUnconfirmed] =
  await Promise.all([offerHandOvers(handOvers), handOverConfirmedTests(equalTests), changeTestFiles(run), giveTestsToFindings(bundled), handOverUnconfirmedTest(unconfirmed)]);
const { recordedEdit, nextTry, swappedFile, swappedEdit, lastTry, mergeWithoutOutcome, firstMerge, secondMerge, mergedFile } = changed;
const ran = ranTexts();

test("P-5.1 a task is not handed to one that holds another test at the same path, and nothing is written", () => {
  for (const refusal of [toOpenTask, toDoneTask]) assertNames(refusal, ["T-1/R-1", "T-2/R-1"]);
});

test("P-5.1 a task and its repair with different tests at one path are handed over together only after one test is retired", async () => {
  const { id: repair } = stateOf(handOvers).tasks.find(({ conflict_branch }) => conflict_branch);
  assert.equal(laneOf(handOvers, "T-3").merged, false);
  await resolve(handOvers, "T-2", "superseded_by", repair);
  assertNames(await refusedHandOver(handOvers, repair, "superseded_by", "T-4"), ["T-3/R-1", `${repair}/R-1`]);

  await D.call("disposition_repro", {
    run_id: handOvers.run_id, task_id: repair, repro_id: "R-1", expected_revision: stateOf(handOvers).revision, reason: "the other test shows the defect", decision_ref: "D-1",
  });
  const { handed } = await resolve(handOvers, repair, "superseded_by", "T-4");
  assert.deepEqual(handed.closed_with_it, ["T-3"]);
  assert.deepEqual(taskOf(handOvers, "T-4").repros.filter(({ status }) => status === "verified").map(({ moved_from }) => moved_from), ["T-3/R-1"]);
});

test("P-5.1 a bundle that would take over different tests at one path is refused, and routed once one test is retired", async () => {
  const route = () => D.call("route_wave", {
    run_id: bundled.run_id, candidates: [{ new: { title: "Fix both defects", rationale: "one cause", ac_refs: ["AC-1"], repo: "api", covers_findings: FINDINGS } }],
  });
  const before = fs.readFileSync(bundled.state_file, "utf8");
  const message = await refused(route());
  assertNames({ message, wrote: fs.readFileSync(bundled.state_file, "utf8") !== before }, tasksOfFindings.map((task) => `${task}/R-1`));

  await D.call("disposition_repro", {
    run_id: bundled.run_id, task_id: tasksOfFindings[0], repro_id: "R-1", expected_revision: stateOf(bundled).revision, reason: "the other test shows the defect", decision_ref: "D-1",
  });
  const { picked: [bundle] } = await route();
  assert.deepEqual(taskOf(bundled, bundle).repros.filter(({ status }) => status === "proposed").map(({ moved_from }) => moved_from), [`${tasksOfFindings[1]}/R-1`]);
});

test("P-5.2 another reviewer's test that a try puts at the path is no edit of the test, and its pass is not counted", () => {
  assertRefused(rowOf(replacedByOther, "R-1"), /^test\/test_bug\.py does not hold the test T-1\/R-1$/);
  assert.deepEqual(editByOther.map(({ kind, final_sha256 }) => [kind, final_sha256]), [["repro_edited", null]]);
});

test("P-5.2 a later try leaves other bytes at a test's path alone, does not run them and refuses the test", () => {
  assert.match(nowInPrompt(nextTry["T-1"], "R-2"), /^not run \(test\/test_swapped\.py does not hold the test T-1\/R-2\)/);
  assertRefused(rowOf(nextTry["T-1"], "R-2"), /^test\/test_swapped\.py does not hold the test T-1\/R-2$/);
  assert.equal(swappedFile, STRANGE);
  assert.ok(!ran.includes(STRANGE));
  assertCredited(rowOf(lastTry["T-1"], "R-2"));
});

test("P-5.2 a merge leaves other bytes at a test's path alone, does not run them and refuses the test", () => {
  assertCredited(mergeRowOf(firstMerge, "T-1/R-2"));
  assertRefused(mergeRowOf(secondMerge, "T-1/R-2"), /^test\/test_swapped\.py does not hold the test T-1\/R-2$/);
  assert.equal(mergedFile, STRANGE_AT_MERGE);
  assert.ok(!ran.includes(STRANGE_AT_MERGE));
  assert.equal(reproOf(run, "T-1/R-2").merge.passed, false);
});

test("P-5.2 an edit that a try recorded runs and is credited at later tries and at the merge", () => {
  assert.deepEqual(recordedEdit.map(({ kind, final_sha256 }) => [kind, final_sha256]), [["repro_edited", sha256(edited(EDITED["T-1"]))]]);
  assert.match(nowInPrompt(nextTry["T-1"], "R-1"), /^fails \(exit 1\)/);
  for (const row of [rowOf(nextTry["T-1"], "R-1"), rowOf(lastTry["T-1"], "R-1"), mergeRowOf(firstMerge, "T-1/R-1"), mergeRowOf(secondMerge, "T-1/R-1")]) assertCredited(row);
});

test("P-5.2 an edit of other bytes at the path does not make them the test", () => {
  assertRefused(rowOf(nextTry["T-2"], "R-2"), /does not hold the test T-2\/R-2$/);
  assert.equal(swappedEdit.final_sha256, null);
  assert.ok(!ran.includes(STRANGE_AGAIN));
});

test("P-5.2 an edit from an older tracker is credited by the bytes that its try's stored outcome names, and other bytes are refused", () => {
  for (const row of [rowOf(nextTry["T-2"], "R-1"), mergeRowOf(firstMerge, "T-2/R-1")]) assertCredited(row);
  assert.match(nowInPrompt(nextTry["T-2"], "R-2"), /^not run \(test\/test_older_swapped\.py does not hold the test T-2\/R-2\)/);
  assertRefused(mergeRowOf(secondMerge, "T-2/R-1"), /^test\/test_older\.py does not hold the test T-2\/R-1$/);
});

test("P-5.2 when that outcome is gone only the test's own bytes are accepted, and the refusal names disposition_repro", () => {
  assertRefused(rowOf(nextTry["T-3"], "R-1"), /^test\/test_lost\.py does not hold the test T-3\/R-1: .*disposition_repro/);
  assertRefused(mergeRowOf(mergeWithoutOutcome, "T-2/R-1"), /^test\/test_older\.py does not hold the test T-2\/R-1: .*disposition_repro/);
  for (const row of [rowOf(lastTry["T-3"], "R-1"), mergeRowOf(firstMerge, "T-3/R-1")]) assertCredited(row);
});

test("P-5.2 a merge row that two tests share is refused when the file of one is another, although a Verification entry ran the command", () => {
  const shared = mergeRowOf(firstMerge, "T-1/R-3");
  assert.deepEqual(shared.repros.map(({ id }) => id), ["T-1/R-3", "T-1/R-4"]);
  assertCredited(shared);
  assertRefused(mergeRowOf(secondMerge, "T-1/R-3"), /^test\/pair\/test_second\.py does not hold the test T-1\/R-4$/);
  const [verification] = secondMerge.verification;
  assert.deepEqual([verification.cmd, verification.exit], [`SR_REPO=api ${PAIR}`, 0]);
});

test("P-5.2 a merge row that two tests at one path share is refused when the file is neither", () => {
  const shared = mergeRowOf(firstMerge, "T-1/R-5");
  assert.deepEqual(shared.repros.map(({ id }) => id), ["T-1/R-5", "T-2/R-3"]);
  assertCredited(shared);
  assertRefused(mergeRowOf(secondMerge, "T-1/R-5"), /^test\/test_both\.py does not hold the test T-1\/R-5$/);
});

test("P-5.3 tests with the same content or another path are handed over, and the receiver's next try runs them", () => {
  assert.deepEqual(taskOf(equalTests, "T-1").repros.map(({ moved_from }) => moved_from), [undefined, "T-2/R-1", "T-3/R-1"]);
  for (const id of ["R-1", "R-2", "R-3"]) assertCredited(rowOf(afterHandOver, id));
});

test("P-5.3 a test handed over unconfirmed is run in the file that holds it already, and its rejection leaves the file to the other test", () => {
  const { moved_from, status, reject_reason } = reproOf(unconfirmed, "T-1/R-3");
  assert.deepEqual([moved_from, status], ["T-2/R-1", "rejected"]);
  assert.match(reject_reason, /it passes on this commit/);
  assertCredited(rowOf(afterUnconfirmed, "R-1"));
});
