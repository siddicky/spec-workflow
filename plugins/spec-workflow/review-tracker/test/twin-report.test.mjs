import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";
import { contractCoverage, pinLines } from "../server/contract.mjs";
import { gateTwinLines, twinReportSection } from "../server/twins.mjs";

const T = setupTestEnv("rt-twin-report-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2", "AC-2", "P-2.1", "P-2.2", "T-2"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const VALUES = (four, six) => `export const four = () => ${four};\nexport const six = () => ${six};\n`;
const testOf = (name, value) => `import test from "node:test";
import assert from "node:assert/strict";
import { ${name} } from "../src/value.mjs";
test("gives ${value}", () => assert.equal(${name}(), ${value}));
`;
const FILES = { "src/value.mjs": VALUES(4, 6), "test/four.test.mjs": testOf("four", 4), "test/six.test.mjs": testOf("six", 6) };
const TWIN = { edits: [{ file: "src/value.mjs", before: "four = () => 4;", after: "four = () => 5555;" }] };

const WRONG = "  Wrong answer: returns 5555\n";
const NO_TWIN = "  no twin: absence, nothing runs\n";
const planText = ({ first = WRONG, second = NO_TWIN, shared = "  Wrong answer: returns 7777\n" } = {}) => `# Return two values
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return both values.**
   Files: \`src/value.mjs\`, \`test/four.test.mjs\`, \`test/six.test.mjs\`.
   Depends on: none
2. **Document them.**
   Files: \`docs/values.md\`.
   Depends on: step 1

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`node --test test/four.test.mjs\` |
| AC-2 | 1, 2 | [behavioral_test] [new] \`node --test test/six.test.mjs\` |

## Pins

- P-1.1 the first value is 4
${first}- P-1.2 nothing is printed
${second}- P-2.1 the second value is 6
${shared}- P-2.2 the second value is even
${second}`;

const HEADING = "## Must-fail twins";
const linesUnder = (text, heading) => {
  const [, rest] = `\n${text}`.split(`\n${heading}\n`);
  assert.ok(rest !== undefined, `${heading} is missing in:\n${text}`);
  return rest.split(/\n(?=## )/)[0].split("\n").filter(Boolean);
};
const stateOf = (run) => read(run.state_file);
const twinsDirOf = (lane) => path.join(path.dirname(lane.qa_dir), "twins");

async function startBuild(name, plan) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUES(0, 0) } });
  const file = path.join(T.root, `${name}.plan.md`);
  write(file, planText(plan));
  return { ...(await createNewRulesBuild(tools, T.root, { name, repo, plan: file, runtime: runtimeFor(CLAIMS), params: { mutation: false } })), repo };
}

async function closeWith(run, outcome) {
  const { report } = await D.call("close_impl_run", { run_id: run.run_id, outcome });
  return fs.readFileSync(report, "utf8");
}

/** One iteration of `task`: its executor writes `files` in the worktree, `twins` in the lane's twins folder and one receipt. */
async function iterate(run, task, files, twins = {}) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const twinFiles = Object.entries(twins).map(([pin, twin]) => [path.join(twinsDirOf(lane), `${pin}.json`), JSON.stringify(twin)]);
  const written = { ...files, ...Object.fromEntries(twinFiles), [path.join(lane.qa_dir, "receipt.txt")]: "ran it\n" };
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
for (const [file, text] of Object.entries(${JSON.stringify(written)})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
`);
  fs.chmodSync(executor, 0o755);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const rec = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  return lane;
}

const OK = "TWIN P-1.1: OK — the edit returns 5555 and the test fails on it";

async function attest(run, lane, task, { verdict = "FIXED", twinLines = [] } = {}) {
  const { output_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  write(output_file, [...twinLines, `ATTEST ${task}: ${verdict} — read the diff and ran the check`, ""].join("\n"));
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
}

async function mergeAll(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
}

const landed = await startBuild("landed");
await D.call("route_wave", { run_id: landed.run_id, candidates: ["T-1"] });
const firstLane = await iterate(landed, "T-1", FILES, { "P-1.1": TWIN });
assert.equal((await attest(landed, firstLane, "T-1", { twinLines: [OK] })).task_status, "done");
await mergeAll(landed);
const { ac_list: acList } = await D.call("open_wave_gate", { run_id: landed.run_id });
await D.gateReview(landed);
await D.call("route_wave", { run_id: landed.run_id, candidates: ["T-2"] });
const secondLane = await iterate(landed, "T-2", { "docs/values.md": "four and six\n" });
assert.equal((await attest(landed, secondLane, "T-2")).task_status, "done");
await mergeAll(landed);
await D.gateReview(landed);
const landedReport = await closeWith(landed, "complete");

test("P-7.1 the report says how each pin's twin ended", () => {
  const { last_head_sha: head, history } = stateOf(landed).lanes.find((lane) => lane.id === firstLane.lane_id);
  const [failing] = history.find((row) => row.twins).twins[0].failed_tests;
  assert.match(failing, /gives 4/);
  assert.deepEqual(linesUnder(landedReport, HEADING), [
    `- P-1.1: rejected at ${head.slice(0, 12)} (${failing})`,
    "- P-1.2: no twin: absence, nothing runs",
    "- P-2.1: not run (several steps deliver AC-2)",
    "- P-2.2: no twin: absence, nothing runs",
  ]);
});

test("P-7.2 the gate's criteria show the wrong answer of a pin several steps deliver and ask for the test that would reject it", () => {
  assert.ok(acList.includes("    - P-2.1: the second value is 6\n      wrong answer: returns 7777 (no twin was run: name the test on the merged head that would reject it)\n    - P-2.2: "), acList);
  assert.equal(acList.match(/wrong answer/gi).length, 1);
});

test("P-7.3 neither the wrong value nor a twin file reaches the integration branch, and no receipt line lists the twins folder", () => {
  const { integration_branch: branch } = stateOf(landed);
  assert.ok(fs.existsSync(path.join(twinsDirOf(firstLane), "P-1.1.json")));
  const history = git(landed.repo, "log", "-p", "-m", branch);
  const tree = git(landed.repo, "ls-tree", "-r", "--name-only", branch);
  assert.match(history, /four = \(\) => 4;/);
  assert.match(tree, /^src\/value\.mjs$/m);
  assert.doesNotMatch(history, /5555|P-1\.1\.json/);
  assert.doesNotMatch(tree, /P-1\.1|twins/);
  assert.match(git(landed.repo, "show", `${branch}:src/value.mjs`), /four = \(\) => 4;/);
  const receipts = linesUnder(landedReport, "## QA receipts");
  assert.equal(receipts.length, 2);
  for (const line of receipts) assert.match(line, /: 1 file\(s\) in `[^`]*\/qa` — receipt\.txt$/);
});

test("P-7.2 a task closed by hand reads not run, although its lane had a rejected and confirmed twin", async () => {
  const run = await startBuild("by-hand");
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const lane = await iterate(run, "T-1", FILES, { "P-1.1": TWIN });
  const verdict = await attest(run, lane, "T-1", { verdict: "PARTIAL", twinLines: [OK] });
  assert.equal(verdict.task_status, "active", JSON.stringify(verdict));
  await D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
  const returned = stateOf(run);
  const { history, last_head_sha: head } = returned.lanes[0];
  assert.deepEqual(history.flatMap((row) => row.twins ?? []).map((row) => [row.outcome, row.head_sha]), [["rejected", head]]);
  assert.deepEqual(history.flatMap((row) => (row.twin_answers ?? []).map(({ answer }) => [answer, row.snapshot])), [["OK", head]]);

  const closings = [
    [null, "T-1 was still open when the build closed: returned"],
    [{ resolution: "waived" }, "T-1 was closed with resolve_task (waived)"],
    [{ resolution: "on_base" }, "T-1 was closed with resolve_task (on_base)"],
    [{ resolution: "accepted" }, "T-1 was closed with resolve_task (accepted)"],
    [{ resolution: "superseded_by", by_task: "T-2" }, "T-2 was still open when the build closed: pending"],
  ];
  for (const [how, why] of closings) {
    write(run.state_file, returned);
    if (how) await D.call("resolve_task", { run_id: run.run_id, task_id: "T-1", reason: "the operator's ruling", ...how });
    const [first] = linesUnder(await closeWith(run, "aborted"), HEADING);
    assert.equal(first, `- P-1.1: not run (${why})`);
  }
});

test("P-7.1 an old plan's pins read no wrong answer in the plan", async () => {
  const run = await startBuild("old-plan", { first: "", second: "", shared: "" });
  assert.deepEqual(linesUnder(await closeWith(run, "aborted"), HEADING), ["P-1.1", "P-1.2", "P-2.1", "P-2.2"].map((pin) => `- ${pin}: no wrong answer in the plan`));
});

test("P-7.1 a build from before the update reads its plan's lines and shows every wrong answer as not run", async () => {
  const run = await startBuild("open-build");
  const state = stateOf(run);
  delete state.twins;
  for (const pin of state.acs.flatMap((a) => a.pins)) {
    delete pin.wrong_answer;
    delete pin.no_twin;
  }
  write(run.state_file, state);
  assert.deepEqual(linesUnder(await closeWith(run, "aborted"), HEADING), [
    "- P-1.1: not run (this build did not ask for twins)",
    "- P-1.2: no twin: absence, nothing runs",
    "- P-2.1: not run (this build did not ask for twins)",
    "- P-2.2: no twin: absence, nothing runs",
  ]);
});

/** P-1.1's line for the landed build with `change` made to its state. */
function lineAfter(change) {
  const state = structuredClone(stateOf(landed));
  change(state, { task: (id) => state.tasks.find((t) => t.id === id), lane: (id) => state.lanes.find((l) => l.task_id === id) });
  const [first] = twinReportSection(state).filter((line) => line.startsWith("- P-1.1: "));
  return first.slice("- P-1.1: ".length);
}

const OTHER_HEAD = "b".repeat(40);
const judgedRow = (lane) => lane.history.find((row) => row.twins);
const answerRow = (lane) => lane.history.find((row) => row.twin_answers);

/** T-1 closed in favour of T-2, which holds its criterion now. */
function handOver({ task, lane }, kind) {
  const [from, to] = [task("T-1"), task("T-2")];
  to.local_checks = [...(to.local_checks ?? []), ...from.local_checks];
  to.delivers_acs = ["AC-1"];
  Object.assign(from, { status: "skipped", local_checks: [], ac_refs: [], resolution: { kind, by_task: "T-2", held_by: "T-2", handed: { acs: ["AC-1"], checks: [] } } });
  return { from: lane("T-1"), to: lane("T-2") };
}

/** The twin's row and the answer to it, moved from one lane to the head of another. */
function moveTwin(from, to) {
  to.history.unshift({ ...judgedRow(from), head_sha: to.last_head_sha, twins: judgedRow(from).twins.map((row) => ({ ...row, head_sha: to.last_head_sha })) });
  to.history.findLast((row) => row.attest).twin_answers = answerRow(from).twin_answers;
}

test("P-7.1 rejected needs the run, the rejection and the OK on the last attested head of the lane that landed", () => {
  assert.match(lineAfter(() => {}), /^rejected at /);
  const L1 = `${firstLane.lane_id} of T-1`;
  const cases = [
    [(s, { lane }) => { lane("T-1").merged = false; }, `${L1} has not landed`],
    [(s, { lane }) => { Object.assign(lane("T-1"), { merged: false, status: "superseded", superseded_by: "conflict lane" }); }, `${L1} did not land by itself: conflict lane`],
    [(s, { lane }) => { lane("T-1").last_head_sha = OTHER_HEAD; }, `${L1} landed at bbbbbbbbbbbb, and its last attested head is ${stateOf(landed).lanes[0].last_head_sha.slice(0, 12)}`],
    [(s, { lane }) => { judgedRow(lane("T-1")).head_sha = OTHER_HEAD; }, `${L1} did not run it on its attested head`],
    [(s, { lane }) => { Object.assign(judgedRow(lane("T-1")).twins[0], { outcome: "accepted", reason: "every test passes" }); }, `in ${L1} it ended as accepted: every test passes`],
    [(s, { lane }) => { judgedRow(lane("T-1")).twins[0].cmd = "true"; }, `${L1} ran it with another command`],
    [(s, { lane }) => { answerRow(lane("T-1")).twin_answers = []; }, `in ${L1} TWIN P-1.1 was left unanswered`],
    [(s, { lane }) => { answerRow(lane("T-1")).twin_answers[0].file_sha256 = "c".repeat(64); }, `in ${L1} TWIN P-1.1 was left unanswered`],
    [(s, { lane }) => { Object.assign(answerRow(lane("T-1")).twin_answers[0], { answer: "WRONG", reason: "it breaks\n## the import" }); }, `in ${L1} TWIN P-1.1 was answered WRONG — it breaks ## the import`],
    [(s, { task }) => { task("T-1").status = "active"; }, "T-1 was still open when the build closed: active"],
    [(s, { task }) => { task("T-1").resolution = { kind: "landed_by", by_task: "T-2", auto: true }; }, "T-1 was closed without a lane of its own (landed_by T-2)"],
    [(s) => { delete s.twins; }, "this build did not ask for twins"],
    [(s) => { s.acs[0].steps = [1, 2]; }, "several steps deliver AC-1"],
  ];
  for (const [change, why] of cases) assert.equal(lineAfter(change), `not run (${why})`);
});

test("P-7.2 a criterion handed to another task shows that task's twin only when that task ran and confirmed it", () => {
  const L2 = `${secondLane.lane_id} of T-2`;
  for (const kind of ["landed_by", "superseded_by"]) {
    assert.equal(lineAfter((s, find) => { handOver(find, kind); }), `not run (T-2 took AC-1 over from T-1, and ${L2} did not run it on its attested head)`);
    const { last_head_sha: head } = stateOf(landed).lanes.find((l) => l.task_id === "T-2");
    assert.ok(lineAfter((s, find) => { const { from, to } = handOver(find, kind); moveTwin(from, to); }).startsWith(`rejected at ${head.slice(0, 12)} (`));
    const both = lineAfter((s, find) => {
      handOver(find, kind);
      Object.assign(find.task("T-2"), { status: "skipped", local_checks: [], delivers_acs: [], resolution: { kind: "waived", by_task: null } });
    });
    assert.equal(both, `not run (T-1 was closed with resolve_task (${kind} T-2); T-2 was closed with resolve_task (waived))`);
  }
});

test("P-7.1 when two landed tasks owe a twin, the one that landed last decides", () => {
  const sameCheck = ({ task }) => Object.assign(task("T-2"), { local_checks: task("T-1").local_checks, delivers_acs: ["AC-1"] });
  assert.equal(lineAfter((s, find) => { sameCheck(find); }), `not run (${secondLane.lane_id} of T-2 did not run it on its attested head)`);
  assert.match(lineAfter((s, find) => { sameCheck(find); s.waves.reverse(); }), /^rejected at /);
});

test("P-7.1 texts of the plan and of the test report stay on their pin's line", () => {
  const state = structuredClone(stateOf(landed));
  judgedRow(state.lanes[0]).twins[0].failed_tests = ["a test\r\n## Not a heading\n- not an item", "another"];
  state.acs[0].pins[1].no_twin = "nothing\u2028# runs\n\n1. here";
  const lines = twinReportSection(state);
  assert.equal(lines.length, 7);
  assert.match(lines[2], /^- P-1\.1: rejected at [0-9a-f]{12} \(a test ## Not a heading - not an item and 1 more\)$/);
  assert.equal(lines[3], "- P-1.2: no twin: nothing # runs 1. here");
});

test("P-7.1 a plan without pins gets no section on twins", () => {
  assert.deepEqual(twinReportSection({ twins: true, tasks: [], lanes: [], acs: [{ ac: "AC-1", steps: [1] }] }), []);
});

test("P-7.2 only a build with twins shows a wrong answer at the gate, for a pin that has one and several delivering steps", () => {
  const pin = { id: "P-2.1", text: "the second value is 6", wrong_answer: "returns\n- 7777" };
  const shared = { ac: "AC-2", steps: [1, 2] };
  assert.deepEqual(gateTwinLines({ twins: true }, shared, pin), ["      wrong answer: returns - 7777 (no twin was run: name the test on the merged head that would reject it)"]);
  assert.deepEqual(gateTwinLines({}, shared, pin), []);
  assert.deepEqual(gateTwinLines({ twins: true }, { ...shared, steps: [1] }, pin), []);
  assert.deepEqual(gateTwinLines({ twins: true }, shared, { ...pin, wrong_answer: undefined, no_twin: "nothing runs" }), []);
});

/** T-2 holds the check of AC-1 too, and landed after T-1. */
const shareCheck = ({ task }) => Object.assign(task("T-2"), { local_checks: task("T-1").local_checks, delivers_acs: ["AC-1"] });
const confirmLater = ({ lane }) => moveTwin(lane("T-1"), lane("T-2"));
const headOf = (task) => stateOf(landed).lanes.find((lane) => lane.task_id === task).last_head_sha.slice(0, 12);

/** T-9 and L-9: a copy of T-2 and its lane, landed in a wave of its own after them. */
function addThirdOwner(state, { task, lane }) {
  state.tasks.push({ ...structuredClone(task("T-2")), id: "T-9" });
  state.lanes.push({ ...structuredClone(lane("T-2")), id: "L-9", task_id: "T-9" });
  state.waves.push({ n: 3, merge: { merged: ["L-9"], already: [] } });
}

test("P-7.1 a later task that owes the same twin and confirmed it gives the line its own head", () => {
  assert.notEqual(headOf("T-1"), headOf("T-2"));
  assert.ok(lineAfter((s, find) => { shareCheck(find); confirmLater(find); }).startsWith(`rejected at ${headOf("T-2")} (`));
  assert.ok(lineAfter((s, find) => { shareCheck(find); confirmLater(find); s.waves.reverse(); }).startsWith(`rejected at ${headOf("T-1")} (`));
});

test("P-7.2 a later task that owes the same twin and did not confirm it takes the rejection away and is named", () => {
  const L2 = `${secondLane.lane_id} of T-2`;
  const handed = (s) => ({ acs: ["AC-1"], checks: [{ ac: "AC-1", cmd: s.acs[0].check.cmd }] });
  const cases = [
    [(s, { lane }) => { answerRow(lane("T-2")).twin_answers = []; }, `in ${L2} TWIN P-1.1 was left unanswered`],
    [(s, { lane }) => { answerRow(lane("T-2")).twin_answers = [{ ...answerRow(lane("T-1")).twin_answers[0], answer: "WRONG", reason: "it breaks the import" }]; }, `in ${L2} TWIN P-1.1 was answered WRONG — it breaks the import`],
    [(s, { task }) => { task("T-2").resolution = { kind: "accepted" }; }, "T-2 was closed with resolve_task (accepted)"],
    [(s, { task }) => { task("T-2").status = "returned"; }, "T-2 was still open when the build closed: returned"],
    [(s, { task }) => { Object.assign(task("T-2"), { status: "skipped", local_checks: [], delivers_acs: [], resolution: { kind: "waived", by_task: null, handed: handed(s) } }); }, "T-2 was closed with resolve_task (waived)"],
    [(s, find) => { addThirdOwner(s, find); answerRow(find.lane("T-2")).twin_answers = []; }, `in ${L2} TWIN P-1.1 was left unanswered`],
    [(s, find) => { addThirdOwner(s, find); answerRow(find.lane("T-9")).twin_answers = []; }, "in L-9 of T-9 TWIN P-1.1 was left unanswered"],
  ];
  for (const [change, why] of cases) assert.equal(lineAfter((s, find) => { shareCheck(find); confirmLater(find); change(s, find); }), `not run (${why})`);
});

test("P-7.2 a twin that two tasks confirmed reads not run when the order they landed in is not recorded", () => {
  const [L1, L2] = [firstLane.lane_id, secondLane.lane_id];
  const orders = [
    [{ merged: [], already: [L1, L2] }],
    [{ merged: [L2], already: [L1] }],
    [{ merged: [L1], already: [L2] }],
    [{ merged: [L1], already: [] }],
  ];
  for (const merges of orders) {
    const line = lineAfter((s, find) => { shareCheck(find); confirmLater(find); s.waves = merges.map((merge, i) => ({ n: i + 1, merge })); });
    assert.equal(line, `not run (the build does not record which landed last: ${L1} of T-1, ${L2} of T-2)`);
  }
  assert.ok(lineAfter((s, find) => { shareCheck(find); confirmLater(find); s.waves = [{ n: 1, merge: { merged: [L2, L1], already: [] } }]; }).startsWith(`rejected at ${headOf("T-1")} (`));
});

test("P-7.2 a task handed over along a chain never borrows the twin of a task outside it", () => {
  const waivedT1 = (s, find) => {
    shareCheck(find);
    confirmLater(find);
    Object.assign(find.task("T-1"), { status: "skipped", local_checks: [], ac_refs: [], resolution: { kind: "waived", by_task: null } });
  };
  assert.equal(lineAfter(waivedT1), "not run (T-1 was closed with resolve_task (waived))");
  const pendingT9 = (s, find) => {
    waivedT1(s, find);
    s.tasks.push({ id: "T-9", source: "proposed", status: "pending", local_checks: [] });
    find.task("T-1").resolution = { kind: "superseded_by", by_task: "T-9" };
  };
  assert.equal(lineAfter(pendingT9), "not run (T-9 was still open when the build closed: pending)");
  assert.equal(lineAfter((s, find) => { pendingT9(s, find); s.tasks.pop(); }), "not run (T-1 was closed with resolve_task (superseded_by T-9))");
  const circle = (s, find) => { pendingT9(s, find); Object.assign(find.task("T-9"), { status: "skipped", resolution: { kind: "superseded_by", by_task: "T-1" } }); };
  assert.equal(lineAfter(circle), "not run (T-1 was closed with resolve_task (superseded_by T-9); T-9 was closed with resolve_task (superseded_by T-1))");
});

/** What retry_wave_verification and the merge after it leave of a wave's merge. */
function retryMerge(wave) {
  wave.verification_attempts = [...(wave.verification_attempts ?? []), { merge: wave.merge }];
  wave.merge = { ...wave.merge, merged: [], already: [] };
}

test("P-7.1 a retry of the merge checks changes no line", async () => {
  const run = await startBuild("retried");
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const lane = await iterate(run, "T-1", FILES, { "P-1.1": TWIN });
  await attest(run, lane, "T-1", { twinLines: [OK] });
  await mergeAll(run);
  const before = twinReportSection(stateOf(run));
  assert.match(before[2], /^- P-1\.1: rejected at /);
  const { command } = await D.call("retry_wave_verification", { run_id: run.run_id });
  await D.runShellAsync(command);
  await D.call("record_wave_merge", { run_id: run.run_id });
  const [wave] = stateOf(run).waves;
  assert.deepEqual([wave.verification_attempts[0].merge.merged, wave.merge.merged, wave.merge.already], [[lane.lane_id], [], []]);
  assert.deepEqual(twinReportSection(stateOf(run)), before);

  const changes = [(s, find) => { shareCheck(find); }, (s, find) => { shareCheck(find); confirmLater(find); }];
  for (const change of changes) {
    for (const retried of [[0], [1], [0, 1], [1, 1]]) {
      const line = lineAfter((s, find) => { change(s, find); for (const i of retried) retryMerge(s.waves[i]); });
      assert.equal(line, lineAfter(change), `retried: ${retried}`);
    }
  }
});

test("P-7.1 the report shows the pins of every Pins section, each id by its first declaration", () => {
  const state = stateOf(landed);
  const parse = (text) => parsePlan(text, process.env.PATH, landed.repo);
  const more = "\n## Pins for edge cases\n\n- P-1.1 the first value is even\n  no twin: another case\n- P-1.3 the first value is a number\n  Wrong answer: returns a string\n";
  const plan = parse(`${planText()}${more}\n## **Pins**\n\n- P-2.3 the second value is a number\n  no twin: nothing runs\n`);
  assert.deepEqual(plan.pins.map(({ id }) => id), ["P-1.1", "P-1.2", "P-2.1", "P-2.2", "P-1.3", "P-2.3"]);
  assert.deepEqual(plan.warnings.filter((line) => line.includes("duplicate pin")), ["pins: duplicate pin id P-1.1 (the first one is kept)"]);
  assert.deepEqual(twinReportSection({ ...state, acs: plan.acs }).slice(2, -1), [
    linesUnder(landedReport, HEADING)[0],
    "- P-1.2: no twin: absence, nothing runs",
    `- P-1.3: not run (${firstLane.lane_id} of T-1 did not run it on its attested head)`,
    "- P-2.1: not run (several steps deliver AC-2)",
    "- P-2.2: no twin: absence, nothing runs",
    "- P-2.3: no twin: nothing runs",
  ]);
});

test("P-7.1 a build from before the update takes a repeated pin's lines from its first declaration", async () => {
  const repeated = `${NO_TWIN}- P-1.1 the first value is even\n  no twin: another case\n`;
  const run = await startBuild("open-repeated", { second: repeated });
  const state = stateOf(run);
  delete state.twins;
  for (const pin of state.acs.flatMap((a) => a.pins)) {
    delete pin.wrong_answer;
    delete pin.no_twin;
  }
  write(run.state_file, state);
  const [first] = linesUnder(await closeWith(run, "aborted"), HEADING);
  assert.equal(first, "- P-1.1: not run (this build did not ask for twins)");
});

test("P-7.2 a lane that a merge only found already contained is never taken as landed after another", () => {
  const [L1, L2] = [firstLane.lane_id, secondLane.lane_id];
  const lineOf = (merges, isRetried) => lineAfter((s, find) => {
    shareCheck(find);
    confirmLater(find);
    s.waves = merges.map((merge, i) => ({ n: i + 1, merge }));
    if (isRetried) s.waves.forEach(retryMerge);
  });
  for (const isRetried of [false, true]) {
    for (const [first, second] of [[L1, L2], [L2, L1]]) {
      const unproven = [{ merged: [first], already: [] }, { merged: [], already: [second] }];
      assert.equal(lineOf(unproven, isRetried), `not run (the build does not record which landed last: ${L1} of T-1, ${L2} of T-2)`);
      const proven = [{ merged: [], already: [first] }, { merged: [second], already: [] }];
      assert.ok(lineOf(proven, isRetried).startsWith(`rejected at ${headOf(second === L1 ? "T-1" : "T-2")} (`));
    }
  }
});

const MORE_PINS = "\n## Pins for edge cases\n\n- P-1.3 the first value is a number\n  Wrong answer: returns a string\n- P-1.4 nothing is written\n  no twin: nothing runs\n- P-1.5 the first value is whole\n";

test("P-7.1 a report lists the approved plan's pins in its order, also those the build did not store, and the stored ones once the plan changed", async () => {
  const run = await startBuild("resumed");
  const approved = `${planText()}${MORE_PINS}`;
  const plan_path = path.join(T.root, "resumed-approved.plan.md");
  write(plan_path, approved);
  const stored = { ...stateOf(run), plan_path, plan_sha256: createHash("sha256").update(approved).digest("hex") };
  const reportOf = async (state) => {
    write(run.state_file, state);
    const lines = linesUnder(await closeWith(run, "aborted"), HEADING);
    assert.deepEqual(stateOf(run).acs, stored.acs);
    return lines;
  };
  for (const twins of [true, undefined]) {
    const state = { ...stored, twins };
    const ofStored = [
      `- P-1.1: not run (${twins ? "T-1 was still open when the build closed: pending" : "this build did not ask for twins"})`,
      "- P-1.2: no twin: absence, nothing runs",
      `- P-2.1: not run (${twins ? "several steps deliver AC-2" : "this build did not ask for twins"})`,
      "- P-2.2: no twin: absence, nothing runs",
    ];
    assert.deepEqual(await reportOf(state), [
      ...ofStored,
      "- P-1.3: not run (this build did not read it)",
      "- P-1.4: no twin: nothing runs",
      "- P-1.5: no wrong answer in the plan",
    ]);
    assert.deepEqual(await reportOf({ ...state, plan_sha256: "0".repeat(64) }), ofStored);
    assert.deepEqual(await reportOf({ ...state, plan_path: `${plan_path}.gone` }), ofStored);
  }
});

test("P-7.2 a confirmed twin counts only for the declaration of the pin that the approved plan holds", () => {
  const state = stateOf(landed);
  const stored = state.acs[0].pins[0];
  const lineFor = (approved) => twinReportSection(state, [approved])[2];
  assert.match(lineFor({ ...stored }), /^- P-1\.1: rejected at /);
  for (const other of [{ text: "the first value is even" }, { wrong_answer: "returns 7" }]) {
    assert.equal(lineFor({ ...stored, ...other }), "- P-1.1: not run (this build read another declaration of it)");
  }
});

test("P-7.1 the contract check reads the pins of every Pins section, and a clause counts as covered by a pin's first declaration", () => {
  const contracts = { "AC-1": { requires: {}, ensures: { E1: "gives 4", E2: "prints nothing" }, invariants: {} } };
  const plan = (second) => `## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | x |\n\n## Pins\n\n- P-1.1 [AC-1.E1] gives 4\n\n## **Pins** for output\n\n${second}\n`;
  const coverage = (second) => {
    const { unmapped, unknown } = contractCoverage(contracts, pinLines(plan(second)));
    return [unmapped.map(({ id }) => id), unknown];
  };
  assert.deepEqual(coverage("- P-1.2 [AC-1.E2] prints nothing"), [[], []]);
  assert.deepEqual(coverage("- P-1.1 [AC-1.E2] prints nothing"), [["AC-1.E2"], []]);
  assert.deepEqual(coverage("- P-1.2 [AC-1.E9] prints nothing"), [["AC-1.E2"], [{ pin: "P-1.2", cite: "AC-1.E9" }]]);
});
