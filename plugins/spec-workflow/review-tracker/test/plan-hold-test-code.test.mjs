import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-hold-test-code-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2", "AC-2", "P-2.1", "T-2", "F-001"];
installFakeDocker(T.root, { model: { services: Object.fromEntries(["web", "web-api", "web-web"].map((name) => [name, { build: { context: "." } }])) }, exec: execRules(CLAIMS) });

const VALUES = (four, six) => `export const four = () => ${four};\nexport const six = () => ${six};\n`;
const TESTS = `import test from "node:test";
import assert from "node:assert/strict";
import { four, six } from "../src/value.mjs";
test("gives 4", () => assert.equal(four(), 4));
test("gives 6", () => assert.equal(six(), 6));
`;
const twinOf = (before, after) => ({ edits: [{ file: "src/value.mjs", before, after }] });
const TWINS = { "P-1.1": twinOf("four = () => 4;", "four = () => 5;"), "P-1.2": twinOf("six = () => 6;", "six = () => 7;") };
const CHECK = "node --test test/value.test.mjs";
const WRAPPED_CHECK = "bash scripts/run_tests.sh node --test test/value.test.mjs";
const FINDING_CHECK = "bash scripts/require_tests.py gives -- node --test test/value.test.mjs";
const HELPER = "scripts/require_tests.py";
const TEST_FILE = "test/value.test.mjs";

const PLAN = `# Return two values
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return both values.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none
2. **Never return 0.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |
| AC-2 | 1 | [behavioral_test] [new] \`${WRAPPED_CHECK}\` |

## Pins

- P-1.1 the first value is 4
  Wrong answer: returns 5 for the first value
- P-1.2 the second value is 6
  Wrong answer: returns 7 for the second value
`;
const PRODUCT_PLAN = PLAN.replace("2. **Never", `   Product files: \`${HELPER}\`\n2. **Never`);

const laneOf = (run) => read(run.state_file).lanes.find((lane) => lane.id === "L-1");
const taskOf = (run) => read(run.state_file).tasks.find((task) => task.id === "T-1");
const edit = (file, change) => {
  const state = read(file);
  change(state);
  write(file, state);
};

/** One build whose lane waits for its attester after a real iteration; `reset` brings it back there, with changes. */
async function attestingBuild() {
  const files = {
    "src/value.mjs": VALUES(0, 0),
    "src/plan/problem.mjs": "export const none = null;\n",
    "test/note.test.mjs": 'import test from "node:test";\ntest("noted", () => {});\n',
    [HELPER]: 'while [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n',
    "scripts/run_tests.sh": 'exec "$@"\n',
  };
  const repo = makeRepo(T.root, "held", { stateDir: T.stateDir, files });
  const planFile = path.join(T.root, "held.plan.md");
  write(planFile, PLAN);
  const run = await createNewRulesBuild(tools, T.root, { name: "held", repo, plan: planFile, runtime: runtimeFor(CLAIMS) });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  edit(run.state_file, (state) => {
    const task = state.tasks.find((t) => t.id === "T-1");
    task.local_checks.push({ ac: "F-001", cmd: FINDING_CHECK });
    task.regression_checks = [{ ac: "F-001", cmd: FINDING_CHECK }];
  });
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  const twinsDir = path.join(path.dirname(lane.qa_dir), "twins");
  const writeTwins = () => {
    for (const [pin, twin] of Object.entries(TWINS)) write(path.join(twinsDir, `${pin}.json`), twin);
  };
  const executor = path.join(T.root, "executor.mjs");
  write(executor, `#!${process.execPath}
import fs from "node:fs";
fs.mkdirSync("test", { recursive: true });
fs.writeFileSync("src/value.mjs", ${JSON.stringify(VALUES(4, 6))});
fs.writeFileSync("test/value.test.mjs", ${JSON.stringify(TESTS)});
`);
  fs.chmodSync(executor, 0o755);
  writeTwins();
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const rec = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: "L-1" });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  const state = read(run.state_file);
  const reset = (policy, { cap = 5, plan = PLAN, change = () => {} } = {}) => {
    const next = structuredClone(state);
    Object.assign(next, { plan_adherence: true, hold_policy: policy, lane_iter_cap: cap, monotonic_gate: false });
    next.plan_sha256 = createHash("sha256").update(plan).digest("hex");
    change(next);
    write(run.state_file, next);
    write(planFile, plan);
    writeTwins();
  };
  return { ...run, planFile, reset };
}

const build = await attestingBuild();

const OK = (pin) => `TWIN ${pin}: OK — the edit gives that value and its test fails on it`;
const BOTH_OK = [OK("P-1.1"), OK("P-1.2")];
const DEVIATES = "PLAN: DEVIATES FAILS-CLOSED — it uses a helper file";
const FAILS_OPEN = "PLAN: DEVIATES FAILS-OPEN — it uses a helper file";
const listOf = (...files) => `DEFECT-FILES: ${files.map((file) => `\`${file}\``).join(", ")}`;
const NOTE = ["REPRO R-1: the readme does not name the function", "FILE: test/extra.test.mjs", "CMD: node --test test/extra.test.mjs", "CITES: none",
  "```js", 'import test from "node:test";', 'test("names it", () => {});', "```"];
const POLICIES = ["always_back", "auto_policy"];

const assignAttest = () => D.call("assign_lane_attest", { run_id: build.run_id, lane_id: "L-1" });
async function attest(lines, { verdict = "FIXED", evidence = "read the diff and ran the check", assigned: change } = {}) {
  const assigned = await assignAttest();
  if (change) edit(build.state_file, (state) => change(state.lanes[0].attest));
  write(assigned.output_file, [...BOTH_OK.filter((ok) => !lines.some((line) => line.startsWith(ok.split(":")[0]))), ...lines, `ATTEST T-1: ${verdict} — ${evidence}`, ""].join("\n"));
  return D.call("record_lane_attest", { run_id: build.run_id, lane_id: "L-1" });
}

function assertRule(rec, rule, label = "") {
  const context = `${label} ${JSON.stringify(rec)}`;
  assert.equal(rec.plan_hold_answer?.rule, rule, context);
  assert.equal(rec.plan_hold_answer.answer, { 1: "back_to_plan", 2: "accept_deviation", 3: "return_task", 4: "return_task", 5: "accept_deviation" }[rule], context);
}
function assertDone(rec) {
  assert.deepEqual([rec.lane_status, rec.task_status], ["done", "done"], JSON.stringify(rec));
  assert.deepEqual([laneOf(build).status, taskOf(build).status], ["done", "done"]);
}
const rejectedList = (rec, label) => {
  const { hold } = rec.plan_hold_answer;
  assert.equal(hold.would, "done", label);
  assert.equal(hold.defect_files.accepted, false, label);
  assert.ok(hold.defect_files.why, label);
  return hold.defect_files.why;
};

const closing = () => ({
  merge_checks: read(build.state_file).merge_checks.filter((check) => check.regression_for).map(({ ac, cmd, regression_for }) => ({ ac, cmd, regression_for })),
  notes: (taskOf(build).repro_notes ?? []).map(({ id, behaviour, why }) => ({ id, behaviour, why })),
});

test("P-1.1 with iterations left a deviation with only a test file is accepted by rule 5 and closes as a review that follows the plan", async () => {
  for (const policy of POLICIES) {
    for (const [verdict, extra] of [["FIXED", []], ["PARTIAL", NOTE]]) {
      const label = `${policy} ${verdict}`;
      build.reset(policy);
      assertDone(await attest([...extra, "PLAN: FOLLOWS"], { verdict }));
      const followed = closing();
      assert.deepEqual(followed.merge_checks, [{ ac: "F-001", cmd: FINDING_CHECK, regression_for: "F-001" }], label);
      assert.deepEqual(followed.notes.map((note) => note.behaviour), extra.length ? ["the readme does not name the function"] : [], label);

      build.reset(policy);
      const rec = await attest([...extra, DEVIATES, listOf(TEST_FILE)], { verdict });
      assertRule(rec, 5, label);
      assertDone(rec);
      assert.deepEqual(closing(), followed, label);
      assert.deepEqual(rec.plan_hold_answer.hold.defect_files, { files: [TEST_FILE], accepted: true, why: null }, label);
      assert.equal(rec.plan_hold_answer.decision_ref, `hold_policy ${policy}, rule 5 (only test or helper code left)`);
      assert.equal(rec.plan_hold_answer.hold.severity ?? null, policy === "auto_policy" && verdict === "FIXED" ? "FAILS-CLOSED" : null, label);
      assert.match(taskOf(build).accepted_deviations.at(-1).reason, /^Only test or helper code is left \(test\/value\.test\.mjs\)/, label);
    }
  }
});

test("P-2.1 on the last iteration the same review closes the task by rule 5", async () => {
  for (const [policy, line] of [["always_back", DEVIATES], ["auto_policy", FAILS_OPEN]]) {
    build.reset(policy, { cap: 1 });
    const rec = await attest([line, listOf(TEST_FILE)]);
    assertRule(rec, 5, policy);
    assertDone(rec);
  }
});

test("P-3.1 a list with a test file and a product file is answered by the other rules", async () => {
  const lines = (line) => [line, listOf(TEST_FILE, "src/value.mjs")];
  for (const [policy, line, cap, rule] of [
    ["always_back", DEVIATES, 5, 1], ["auto_policy", DEVIATES, 5, 1],
    ["always_back", DEVIATES, 1, 4], ["auto_policy", DEVIATES, 1, 2], ["auto_policy", FAILS_OPEN, 1, 3],
  ]) {
    build.reset(policy, { cap });
    const rec = await attest(lines(line));
    assertRule(rec, rule, `${policy} cap ${cap}`);
    assert.match(rejectedList(rec, policy), /src\/value\.mjs/);
  }
});

test("P-3.2 a product file that only the ATTEST line or the PLAN line names keeps the list from being accepted", async () => {
  for (const [line, evidence] of [[DEVIATES, "src/value.mjs:3 still returns early"], ["PLAN: DEVIATES FAILS-CLOSED — src/value.mjs:3 adds a helper", "ran the check"]]) {
    for (const policy of POLICIES) {
      build.reset(policy);
      const rec = await attest([line, listOf(TEST_FILE)], { evidence });
      assertRule(rec, 1, `${policy}: ${line} ${evidence}`);
      assert.match(rejectedList(rec), /src\/value\.mjs/);
    }
  }
});

test("P-3.3 a script the plan names as product code is not helper code, and none is when the plan file is gone", async () => {
  for (const policy of POLICIES) {
    build.reset(policy, { plan: PRODUCT_PLAN });
    const named = await attest([DEVIATES, listOf(HELPER)]);
    assertRule(named, 1, policy);
    assert.match(rejectedList(named), /require_tests\.py/);

    build.reset(policy);
    fs.rmSync(build.planFile);
    const gone = await attest([DEVIATES, listOf(HELPER)]);
    assertRule(gone, 1, policy);
    assert.match(rejectedList(gone), /plan file/);
  }
});

test("P-4.1 with a missing or unusable list rule 1 answers and says why the list was not accepted", async () => {
  const unusable = {
    "no line": [[], /no DEFECT-FILES line/],
    "an empty one": [["DEFECT-FILES:"], /not a bare/],
    "two lines": [[listOf(TEST_FILE), listOf(TEST_FILE)], /more than one/],
    "a list marker": [[`- ${listOf(TEST_FILE)}`], /not a bare/],
    "no backticks": [[`DEFECT-FILES: ${TEST_FILE}`], /not a bare/],
    "an absolute path": [[listOf(`/srv/${TEST_FILE}`)], /relative to the repo root/],
    "a parent path": [[listOf("../x")], /relative to the repo root/],
    "an untracked path": [[listOf("test/missing.test.mjs")], /not a regular file tracked/],
  };
  for (const [name, [lines, why]] of Object.entries(unusable)) {
    build.reset("always_back");
    const rec = await attest([DEVIATES, ...lines]);
    assertRule(rec, 1, name);
    assert.match(rejectedList(rec, name), why, name);
  }

  build.reset("auto_policy");
  const quoted = [...NOTE.slice(0, 5), "/*", "PLAN: DEVIATES — quoted by the test source", "*/", ...NOTE.slice(5)];
  const rec = await attest([...quoted, listOf(TEST_FILE)], { verdict: "PARTIAL" });
  assert.equal(rec.plan_hold_answer?.hold.would, "done", JSON.stringify(rec));
  assertRule(rec, 1, "a DEVIATES line only in a reproduction's source");
});

const ASK_SECTION = `## Plan adherence
Compare the diff with the plan step above and its pins: the functions, mechanisms and files the step names, and the expected value each pin gives.
Write one line before the ATTEST line, on its own with no list marker or backticks:
- \`PLAN: FOLLOWS\` when the diff uses the design this step names (its functions, mechanisms and files) and every test keeps each pin's expected values.
- \`PLAN: DEVIATES — <the named design or pin value, and what the diff does instead>\` otherwise.
A design the step does not name, or a pinned expected value changed in a test, is DEVIATES whatever your ATTEST verdict. A DEVIATES line stops the lane until the operator decides.

`;

async function promptFor(policy) {
  build.reset(policy);
  const prompt = fs.readFileSync((await assignAttest()).prompt_file, "utf8");
  const section = prompt.split(/^(?=## )/m).find((part) => part.startsWith("## Plan adherence"));
  return { prompt, section: section.split(/^(?=Finish with )/m)[0] };
}

test("P-7.1 only the automatic policies ask for the DEFECT-FILES line and say when it is accepted", async () => {
  for (const policy of ["ask", "ask_timeout"]) {
    const { prompt, section } = await promptFor(policy);
    assert.equal(section, ASK_SECTION, policy);
    assert.doesNotMatch(prompt, /DEFECT-FILES/, policy);
  }
  for (const policy of POLICIES) {
    const { prompt, section } = await promptFor(policy);
    for (const text of [
      "write exactly one more bare line before the ATTEST line", "``DEFECT-FILES: `path`, `path` ``",
      "every file that holds the deviation or a defect this review still reports", "Paths are relative to the repo root",
      "each listed file is test or helper code and your verdict would close the task without the deviation",
      "With one product file, or without a clear list, the hold is answered by the policy's other rules as if there were no list.",
    ]) assert.ok(section.includes(text), `${policy}: ${text}\n${section}`);
    assert.doesNotMatch(section, /until the operator decides/, policy);
    assert.match(prompt, /^Finish with .*the DEFECT-FILES line/m, policy);
  }
});

test("P-7.2 the DEFECT-FILES line, however it is written, does not make an auto_policy review unclear", async () => {
  const file = "src/plan/problem.mjs";
  for (const lines of [
    [listOf(file)], [`DEFECT-FILES: ${file}`], [`## DEFECT-FILES: ${file}`], [`**DEFECT-FILES:** ${file}`], [`1. defect-files: ${file}`], [],
  ]) {
    build.reset("auto_policy", { cap: 1 });
    const rec = await attest([DEVIATES, ...lines]);
    assertRule(rec, 2, lines.join());
    assert.equal(rec.plan_hold_answer.hold.unsafe, undefined, lines.join());
  }
});

const afterAnEarlierFinding = (state) => {
  state.monotonic_gate = true;
  state.lanes[0].history.push({ attest: "PARTIAL", head_sha: "e".repeat(40), result_path: path.join(T.root, "of-another-head.json"), by: "codex", ts: "2026-12-01T00:00:00.000Z", snapshot: "e".repeat(40), reviewed_iter: 7, summary: "the second value was 5" });
};
const PRIOR = "PRIOR L-1#7: FIXED — it is 6 now";

test("P-8.1 a helper script that only a gate finding's check runs closes the task, and a product file beside it does not", async () => {
  assert.deepEqual(taskOf(build).local_checks.filter((check) => check.cmd.includes(HELPER)).map((check) => check.ac), ["F-001"]);
  for (const policy of POLICIES) {
    build.reset(policy, { change: afterAnEarlierFinding });
    const rec = await attest([PRIOR, DEVIATES, listOf(HELPER)], { verdict: "PARTIAL" });
    assertRule(rec, 5, policy);
    assertDone(rec);

    build.reset(policy, { change: afterAnEarlierFinding });
    const mixed = await attest([PRIOR, DEVIATES, listOf(HELPER, TEST_FILE, "test/note.test.mjs", "src/value.mjs")], { verdict: "PARTIAL" });
    assertRule(mixed, 1, policy);
    assert.match(rejectedList(mixed), /src\/value\.mjs/);
  }
});

const CLAIMED = { id: "m1", file: "src/value.mjs", line: 1, kind: "condition", original: "a", replacement: "", before: "a", after: "", file_sha256: "s", outcome: "survived", claim: { reason: "no input tells them apart" } };
const withClaim = (state) => {
  state.lanes[0].history.findLast((row) => Array.isArray(row.failing)).mutation = { rows: [CLAIMED] };
};
const flagged = (attestation) => {
  attestation.flags = [{ id: "J-1", file: TEST_FILE, kind: "test_disabled", why: "a test was skipped" }];
};
const borrowedTest = (state) => {
  state.tasks.find((task) => task.id === "T-1").repros = [{ id: "R-1", status: "proposed", moved_from: "T-2", behaviour: "never 0", file: "test/extra.test.mjs", cmd: "node --test test/extra.test.mjs" }];
};
const acceptedList = (rec, label) => assert.equal(rec.plan_hold_answer.hold.defect_files.accepted, true, label);

const WORKSPACE_PLAN = `# Return two values
> Status: APPROVED by user on 2026-12-24

## Repos

- \`api\` the api repo
- \`web\` the web repo

## Steps

### Step 1. Return both values.
Depends on: none
Repo: web
Files: \`src/value.mjs\`, \`test/value.test.mjs\`

### Step 2. Keep the api script.
Depends on: none
Repo: api
Files: \`src/value.mjs\`
Product files: \`${HELPER}\`

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${FINDING_CHECK}\` |
| AC-2 | 2 | [static_assertion] [new] \`test -f src/value.mjs\` |

## Pins

- P-1.1 both values are returned
- P-2.1 the script stays
`;

test("P-5.1 in a workspace build the checks and the Product files lines of the lane's own repo decide what is helper code", async () => {
  const dir = path.join(T.root, "workspace");
  const files = { "src/value.mjs": VALUES(0, 0), [HELPER]: 'while [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n' };
  const { ws } = makeWorkspace(dir, "ws", ["api", "web"], { stateDir: T.stateDir, files });
  const plan = path.join(dir, "build.plan.md");
  write(plan, WORKSPACE_PLAN);
  const runtime = runtimeFor(["AC-1", "P-1.1", "AC-2", "P-2.1"]);
  for (const check of Object.values(runtime.checks)) check.service = "web-api";
  const run = await createNewRulesBuild(tools, dir, { workspace: ws, plan, runtime });
  edit(run.state_file, (state) => Object.assign(state, { plan_adherence: true, hold_policy: "always_back", monotonic_gate: false }));
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const written = path.join(dir, "written");
  write(path.join(written, "src/value.mjs"), VALUES(4, 6));
  write(path.join(written, TEST_FILE), TESTS);
  const { lane, rec: iterated } = await D.iterate(run, "T-1", `cp -R ${written}/. .`);
  assert.equal(iterated.lane_status, "attesting", JSON.stringify(iterated));

  const assigned = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  write(assigned.output_file, [DEVIATES, listOf(HELPER), "ATTEST T-1: FIXED — read the diff and ran the check", ""].join("\n"));
  const rec = await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  assertRule(rec, 5);
  assert.deepEqual(rec.plan_hold_answer.hold.defect_files, { files: [HELPER], accepted: true, why: null });
  assert.deepEqual([rec.lane_status, rec.task_status], ["done", "done"], JSON.stringify(rec));
});

test("P-9.1 rule 5 is not used while something the tracker measured speaks against the close", async () => {
  const review = [DEVIATES, listOf(TEST_FILE)];
  const doubted = {
    "a WRONG twin": { lines: [OK("P-1.1"), "TWIN P-1.2: WRONG — it breaks the import", ...review], written: 1 },
    "a claim not confirmed": { lines: ["CLAIM 1: DIFFERENT — a negative input tells them apart", ...review], change: withClaim, written: 1 },
    "a FLAG answered PROBLEM": { lines: ["FLAG J-1: PROBLEM — the test no longer runs", ...review], assigned: flagged },
    "a test from another task that was not run": { lines: review, change: borrowedTest, written: 1 },
  };
  for (const [name, { lines, change, assigned, written = 0 }] of Object.entries(doubted)) {
    build.reset("always_back", { change });
    const rec = await attest(lines, { assigned });
    assertRule(rec, 1, name);
    acceptedList(rec, name);
    assert.equal(rec.plan_hold_answer.hold.unsafe?.length ?? 0, written, name);
  }

  build.reset("always_back");
  assert.equal((await attest(review, { assigned: flagged })).needs_reattest, true);
  const unanswered = await attest(review, { assigned: flagged });
  assert.deepEqual(unanswered.unanswered_flags, ["J-1"]);
  assert.equal(unanswered.stance, "FIXED");
  assert.equal(unanswered.plan_hold_answer.hold.would, "done");
  acceptedList(unanswered);
  assertRule(unanswered, 1, "a FLAG left unanswered twice");
});

test("P-9.1 with none of these a FAILS-OPEN rating and a confirmed claim do not stop rule 5", async () => {
  build.reset("auto_policy", { change: withClaim });
  const rec = await attest(["CLAIM 1: EQUIVALENT — both forms return the same value for every input", "FLAG J-1: OK — the step asks for it", FAILS_OPEN, listOf(TEST_FILE)], { assigned: flagged });
  assertRule(rec, 5);
  assertDone(rec);
});

test("P-7.1 a hold recorded under ask has no list, so set_hold_policy answers it by rules 1 to 4", async () => {
  build.reset("ask");
  assert.equal((await attest([DEVIATES, listOf(TEST_FILE)])).plan_hold.defect_files, undefined);
  const { answered: [answer] } = await D.call("set_hold_policy", { run_id: build.run_id, hold_policy: "auto_policy", by: "the operator", reason: "answer by rule" });
  assert.equal(answer.rule, 1);
});

test("P-6.1 a close by rule 5 is listed as a known issue with its files in the status, the close and the report", async () => {
  build.reset("auto_policy");
  assertDone(await attest([DEVIATES, listOf(TEST_FILE, HELPER)]));
  const expected = [{ id: "PH-1", rule: 5, lane: "L-1", task: "T-1", files: [TEST_FILE, HELPER], deviates: "it uses a helper file" }];
  const shown = (issues) => issues.map(({ id, rule, lane, task, files, deviates }) => ({ id, rule, lane, task, files, deviates }));
  assert.deepEqual(shown((await D.call("impl_status", { run_id: build.run_id })).plan_hold_known_issues), expected);
  const closed = await D.call("close_impl_run", { run_id: build.run_id, outcome: "aborted", reason: "read the report" });
  assert.deepEqual(shown(closed.plan_hold_known_issues), expected);
  const section = fs.readFileSync(closed.report, "utf8").split(/^(?=## )/m).find((part) => part.startsWith("## Plan hold known issues"));
  assert.doesNotMatch(section, /last iteration: write/);
  assert.match(section, /^\| id \| task \| lane \| head \| rule \| answer \| severity \| files \| DEVIATES \|$/m);
  assert.match(section, /^\| PH-1 \| T-1 \| L-1 \| [0-9a-f]+ \| 5 \| accept_deviation \| FAILS-CLOSED \| test\/value\.test\.mjs, scripts\/require_tests\.py \| it uses a helper file \|$/m);
});
