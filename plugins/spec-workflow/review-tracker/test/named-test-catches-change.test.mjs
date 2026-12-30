import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";
import { runMutations } from "../bin/mutation-run.mjs";
import { claimWasAdded, claimsPath, claimsToConfirm, judgeMutation, mutationFailures, mutationSections } from "../server/mutation.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-named-test-");
putRealGitFirstOnPath();

const CLAIMS = ["AC-1", "P-1.1"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const BIN = path.join(T.root, "bin");
const PATH_ENV = [BIN, path.dirname(process.execPath), process.env.PATH].join(path.delimiter);
const CHANGE = "boolean@1:25"; // `false` becomes `true`
const sourceOf = (name) => `src/${name}.mjs`;
const testOf = (name) => `test/${name}.test.mjs`;
const header = (name) => `import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { on } from "../${sourceOf(name)}";
`;
const IS_OFF = 'test("is off", () => assert.equal(on(), false));';
const caughtBy = (name, title = "is off", command = `node --test ${testOf(name)}`) => ({ command, test: title });
const claimOn = (name, answer) => ({ file: sourceOf(name), change: CHANGE, ...answer });
const refusal = (caught_by, why) => `the answer \`caught_by\` ${JSON.stringify(caught_by)} does not count: ${why}`;

let lanes = 0;
/** A lane whose commit added one source file per name of `tests`, whose tests were there before; its own check runs only `checked`. */
function makeLane(tests, added = {}, checked = "") {
  const root = path.join(T.root, `lane-${++lanes}`);
  const names = Object.keys(tests);
  const textOf = (files) => Object.fromEntries(Object.entries(files).map(([name, body]) => [testOf(name), header(name) + body]));
  const weak = `import test from "node:test";\n${names.map((name) => `import "../${sourceOf(name)}";`).join("\n")}\ntest("loads", () => {});\n${checked}`;
  const repo = initGitRepo(path.join(root, "repo"), { [testOf("weak")]: weak, ...textOf(tests) });
  const base = repo.head();
  const sources = Object.fromEntries(names.map((name) => [sourceOf(name), "export const on = () => false;\n"]));
  for (const [file, text] of Object.entries({ ...sources, ...textOf(added) })) write(path.join(repo.dir, file), text);
  repo.git("add", "-A");
  repo.git("commit", "-qm", "the step");
  const worktree = path.join(root, "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  return { repo: repo.dir, worktree, base, headSha: repo.head(), outDir: path.join(root, "out"),
    checks: [{ ac: "AC-1", cmd: `node --test ${testOf("weak")}`, check_kind: "behavioral_test" }] };
}

async function rowsOf(lane, options, unproven = null) {
  const result = await runMutations({ ...lane, pathEnv: PATH_ENV, checkTimeoutSec: 60, setupTimeoutSec: 60, testLifecycle: true, ...options });
  assert.equal(result.ran, true, result.why);
  assert.equal(result.unproven, unproven);
  return { result, rows: Object.fromEntries(result.rows.map((row) => [path.basename(row.file, ".mjs"), row])) };
}

// A stand-in Vitest, whose report has a test without a name, one inside a suite and one whose name holds the report's own separator.
write(path.join(BIN, "vitest"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const on = fs.readFileSync("src/junit.mjs", "utf8").includes("true");
const failure = on ? '<failure type="AssertionError" message="expected true to be false"/>' : "";
const cases = '<testcase classname="a"/><testcase file="junit" classname="a" name="switch &gt; is off">' + failure + '</testcase><testcase classname="a" name="off | on">' + failure + "</testcase>";
fs.writeFileSync(args.map((arg) => arg.match(/^--outputFile\\.junit=(.+)$/)?.[1]).find(Boolean), '<testsuites><testsuite name="s {&quot;} > ">' + cases + "</testsuite></testsuites>");
process.stdout.write(on ? " Test Files  1 failed (1)\\n      Tests  2 failed | 1 passed (3)\\n" : " Test Files  1 passed (1)\\n      Tests  3 passed (3)\\n");
process.exitCode = on ? 1 : 0;
`);
fs.chmodSync(path.join(BIN, "vitest"), 0o755);

const DIR = path.join(T.root, "answers");
const survivor = (name, more = {}) => ({ id: CHANGE, kind: "boolean", file: sourceOf(name), line: 1, original: "false", replacement: "true", before: "old", after: "new",
  outcome: "survived", reason: "every check passes with the change", file_sha256: "f", cmds: ["the check"], ...more });
const triedLane = (rows, { runs = [], ac = "mutation", claims_refused = null } = {}) => ({ id: "L-1", task_id: "T-1",
  history: [{ iter: 1, failing: [{ ac }], runs, mutation: { ran: true, rows, claims_refused, limits: [] } }] });
const OLD = caughtBy("a", "old title");

test("P-7.3 only a new answer to an open change stands in for a commit", () => {
  const isNew = (rows, claims, { confirmed, onLane, ...before } = {}) => {
    const tried = triedLane(rows, before);
    write(claimsPath(DIR), { claims: [null, ...claims] });
    const lane = onLane ? { id: onLane, task_id: "T-1", history: [] } : tried;
    return claimWasAdded({ lanes: [tried, lane], lane, dir: DIR, confirmed });
  };
  const named = (caught_by, more) => [claimOn("a", { caught_by, ...more })];
  const failedBefore = [survivor("a", { caught_by: OLD, reason: "no" })];
  const claimedBefore = [survivor("a", { claim: { reason: "same" } })];
  const same = { file: sourceOf("a"), change: CHANGE, replacement: "true", file_sha256: "f" };
  const expected = [
    ["a first named test", true, isNew([survivor("a")], named(OLD))],
    ["another title", true, isNew(failedBefore, named({ ...OLD, test: "is off" }))],
    ["another command", true, isNew(failedBefore, named({ ...OLD, command: "node --test test/b.test.mjs" }))],
    ["a reason after a named test", true, isNew(failedBefore, [claimOn("a", { reason: "same" })])],
    ["a named test in place of a refused claim", true, isNew(claimedBefore, named(OLD), { claims_refused: "too many" })],
    ["the same test on another lane", true, isNew(failedBefore, named(OLD), { onLane: "L-2" })],
    ["the same test", false, isNew(failedBefore, named(OLD))],
    ["the same test with a reason that is not read", false, isNew(failedBefore, named(OLD, { reason: "same" }))],
    ["another test before the same one", false, isNew(failedBefore, [...named({ ...OLD, test: "is off" }), ...named(OLD)])],
    ["no title", false, isNew([survivor("a")], named({ command: OLD.command }))],
    ["no command", false, isNew([survivor("a")], named({ test: OLD.test }))],
    ["a change of another file", false, isNew([survivor("b")], named(OLD))],
    ["another change of the file", false, isNew([survivor("a", { id: "boolean@2:25" })], named(OLD))],
    ["a caught change", false, isNew([survivor("a", { outcome: "caught" })], named(OLD))],
    ["a change that is confirmed as equivalent", false, isNew([survivor("a")], named(OLD), { confirmed: [same] })],
    ["a try that a check failed", false, isNew([survivor("a")], named(OLD), { ac: "AC-1" })],
    ["a build without the switch", false, isNew([survivor("a")], named(OLD), { runs: null })],
    ["a reason beside it in a build without the switch", true, isNew([survivor("a")], named(OLD, { reason: "same" }), { runs: null })],
  ];
  assert.deepEqual(expected.map(([name, , is]) => [name, is]), expected.map(([name, should]) => [name, should]));
});

test("P-7.3 with the switch the prompt also offers to name an existing test, and says what became of one", () => {
  const promptOf = (rows, testLifecycle, before) => {
    const lane = triedLane(rows, before);
    return mutationSections({ lanes: [lane], lane, dir: DIR, ...(testLifecycle && { testLifecycle }) });
  };
  const onlyIn = (lines, others) => lines.filter((line) => !others.includes(line));
  const [off, on] = [false, true].map((testLifecycle) => promptOf([survivor("a")], testLifecycle));
  const byReason = "An iteration that only adds a claim with a reason for one of these changes that has none in the claims file yet";
  assert.deepEqual(onlyIn(off, on), [`${byReason} needs no commit.`]);
  assert.deepEqual(onlyIn(on, off), [
    `- Or name an existing test that fails with it, as \`caught_by\` in \`${claimsPath(DIR)}\`. The command runs from the repo root (\`cd <folder> && <command>\` is fine) and names one test file, which was there before this step. The harness runs it without the change, with it and without it again: the test with that title must pass, fail by an assertion and pass again. Leave the entries that the file already has.`,
    "The same with a named test in place of the reason:",
    JSON.stringify({ claims: [claimOn("a", { caught_by: { command: "<a command that names one test file>", test: "<the test's title>" } })] }),
    "A named test is no claim: it does not count toward this limit, and no reviewer has to confirm it.",
    `${byReason}, or names another test for one, needs no commit.`,
  ]);
  assert.ok(off.includes(JSON.stringify({ claims: [claimOn("a", { reason: "<why no input can tell the two apart>" })] })));

  const tried = survivor("a", { caught_by: OLD, reason: refusal(OLD, "the check\npasses") });
  assert.deepEqual(onlyIn(promptOf([tried], true), on), [`   - Still to do: ${refusal(OLD, "the check passes")}`]);
  const refused = [survivor("a", { claim: { reason: "same" } })];
  const lastLines = [false, true].map((testLifecycle) => promptOf(refused, testLifecycle, { claims_refused: "too many" }).at(-1));
  assert.deepEqual(lastLines, ["This iteration needs a commit, also when you add claims.", `${byReason}, or names another test for one, needs no commit.`]);
});

const CHECK = "node --test test/value.test.mjs";
const PLAN = `# Say who is an adult
> Status: APPROVED by user on 2026-12-26

## Steps

1. **Say who is an adult.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the function says who is an adult
  no twin: the changes are what is tried here
`;
const valueTests = (tests) => `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/value.mjs";
${Object.entries(tests).map(([title, [input, expected]]) => `test("${title}", () => assert.equal(value(${input}), ${expected}));`).join("\n")}
`;

describe("with real runs", { concurrency: true }, () => {
  test("P-7.1 a named test that passes, fails by an assertion with the change and passes again catches it in three runs, and is no claim", async () => {
    const counter = path.join(T.root, "runs");
    const lane = makeLane({
      node: `fs.appendFileSync(${JSON.stringify(counter)}, on() ? "changed " : "unchanged ");\ndescribe("switch", () => { ${IS_OFF} });`,
      junit: "",
    });
    const inVitest = (title) => caughtBy("junit", title, `vitest run ${testOf("junit")}`);
    const claims = [null, claimOn("node", { reason: "nobody calls it" }), claimOn("node", { caught_by: caughtBy("node", "is on") }),
      claimOn("node", { caught_by: caughtBy("node") }), claimOn("junit", { caught_by: inVitest("is off") })];
    const { result, rows } = await rowsOf(lane, { claims });

    assert.equal(fs.readFileSync(counter, "utf8"), "unchanged changed unchanged ");
    const { outcome, reason, failed_tests, caught_by, caught_by_logs } = rows.node;
    assert.equal(outcome, "caught", reason);
    assert.deepEqual(caught_by, caughtBy("node"));
    assert.equal(failed_tests.length, 1);
    assert.match(failed_tests[0], /^test\/node\.test\.mjs:6:\d+ switch \(.*\) > is off$/);
    assert.equal(reason, `the named test passes without the change, fails with it and passes again: ${failed_tests[0]}`);
    const besideItsRuns = (name) => path.join(path.dirname(rows.node.runs[0].log), name);
    assert.deepEqual(caught_by_logs, ["named-before.log", "named-changed.log", "named-after.log"].map(besideItsRuns));
    assert.deepEqual(caught_by_logs.map((log) => /not ok|✖/.test(fs.readFileSync(log, "utf8"))), [false, true, false]);
    assert.equal(result.runs.filter(({ cmd }) => cmd === caught_by.command).length, 3);
    assert.equal(rows.junit.outcome, "caught", rows.junit.reason);
    const piped = await rowsOf({ ...lane, outDir: `${lane.outDir}-piped` }, { claims: [claimOn("junit", { caught_by: inVitest("off | on") })] });
    assert.equal(piped.rows.junit.outcome, "caught", piped.rows.junit.reason);

    const judged = judgeMutation({ raw: result, headSha: lane.headSha, models: () => assert.fail("no claim is left to confirm") });
    assert.deepEqual([judged.claims_refused, judged.limits, mutationFailures(judged)], [null, [], []]);
    assert.deepEqual(claimsToConfirm({ lane: { history: [{ failing: [], mutation: judged }] } }), []);
    const kept = judged.rows.find(({ file }) => file === sourceOf("node"));
    assert.deepEqual([kept.caught_by, kept.caught_by_logs, Object.hasOwn(kept, "claim")], [caught_by, caught_by_logs, false]);

    const off = await rowsOf({ ...lane, outDir: `${lane.outDir}-off` }, { claims: claims.slice(3), testLifecycle: false });
    for (const row of Object.values(off.rows)) {
      assert.deepEqual([row.outcome, row.reason, row.claim], ["survived", "every check passes with the change", { reason: undefined }]);
      assert.equal(Object.hasOwn(row, "caught_by"), false);
    }
  });

  test("P-7.2 a named test that does not catch the change leaves it open and says why", async () => {
    const counterOf = (name) => JSON.stringify(path.join(T.root, `${name}-runs`));
    const thirdRun = (name) => `fs.appendFileSync(${counterOf(name)}, "x");\nconst isThird = fs.readFileSync(${counterOf(name)}, "utf8") === "xxx";`;
    const SAME = 'test("is a function", () => assert.equal(typeof on, "function"));';
    const cases = {
      passes: { body: SAME, title: "is a function", why: "the check passes with the change" },
      failsWithout: { body: 'test("is off", () => assert.fail());', why: "the command does not pass without the change: it exits 1" },
      failsAgain: { body: `${thirdRun("failsAgain")}\ntest("is off", () => assert.equal(on() || isThird, false));`, why: "the command does not pass again without the change: it exits 1" },
      skippedAgain: { body: `${thirdRun("skippedAgain")}\n${SAME}\ntest("is off", { skip: isThird }, () => assert.equal(on(), false));`,
        why: "the test is not reported as passed again without the change" },
      error: { body: 'test("is off", async () => { if (on()) await import("./missing.mjs"); });',
        why: "the check exits 1 with the change, but no assertion failed, a test ended in an error: the change must make an assertion fail" },
      timeOut: { body: 'test("is off", { timeout: 300 }, () => on() && new Promise((resolve) => setTimeout(resolve, 2000)));',
        why: "the check exits 1 with the change, but no assertion failed, a test ended in an error: the change must make an assertion fail" },
      otherFails: { body: `${IS_OFF}\n${SAME}`, title: "is a function", why: "other tests fail with the change, but no assertion of this one does" },
      noReport: { body: `if (on()) process.exit(0);\n${IS_OFF}`, command: `node ${testOf("noReport")}`, why: "with the change, it left no readable report that names its tests" },
      noTitle: { body: IS_OFF, title: "off", why: "no test with this title passed without the change" },
      skipped: { body: `${SAME}\ntest("is off", { skip: !on() }, () => assert.fail());`, why: "no test with this title passed without the change" },
      added: { body: "", command: `node --test ${testOf("own")}`, why: `${testOf("own")} is not in the commit that the lane started from` },
      twoFiles: { body: IS_OFF, command: `node --test ${testOf("twoFiles")} ${testOf("weak")}`, why: "the command must name one test file, and it names 2" },
      noTestFile: { body: IS_OFF, command: `node --test ${sourceOf("noTestFile")}`, why: "the command must name one test file, and it names 0" },
      unnamed: { body: IS_OFF, command: "go test ./...", why: "the command has no report that names its tests" },
      blank: { body: IS_OFF, title: " ", why: "it needs the texts `command` and `test`" },
      noCommand: { body: IS_OFF, command: 7, why: "it needs the texts `command` and `test`" },
    };
    const answers = Object.fromEntries(Object.entries(cases).map(([name, { title, command }]) => [name, caughtBy(name, title, command)]));
    const lane = makeLane(Object.fromEntries(Object.entries(cases).map(([name, { body }]) => [name, body])), { own: "" });
    const claims = [...Object.entries(answers).map(([name, caught_by]) => claimOn(name, { caught_by, reason: "not read beside a named test" })),
      claimOn("passes", { reason: "nobody calls it" })];
    const { result, rows } = await rowsOf(lane, { claims });
    for (const [name, { why }] of Object.entries(cases)) {
      const { outcome, reason, caught_by, failed_tests, claim } = rows[name];
      assert.deepEqual({ outcome, reason, caught_by, failed_tests, claim }, { outcome: "survived", reason: refusal(answers[name], why), caught_by: answers[name],
        failed_tests: [], claim: name === "passes" ? { reason: "nobody calls it" } : undefined }, name);
    }
    assert.deepEqual([rows.failsAgain, rows.passes, rows.failsWithout, rows.added].map(({ caught_by_logs }) => caught_by_logs.length), [3, 2, 1, 0]);

    const judged = judgeMutation({ raw: { ...result, rows: [rows.passes, { ...rows.noTitle, column: undefined }] }, headSha: lane.headSha, models: () => ({ executors: [], attester: {} }) });
    assert.equal(mutationFailures(judged)[0].reason,
      `no test noticed a change of src/noTitle.mjs:1 (${CHANGE}): \`false\` becomes \`true\`; ${rows.noTitle.reason}`);
    assert.equal(judged.rows[1].column, 1);

    const partly = makeLane({ alone: IS_OFF, slow: "" }, {}, `import { on } from "../${sourceOf("slow")}";
test("ends", { timeout: 300 }, () => on() && new Promise((resolve) => setTimeout(resolve, 2000)));\n`);
    const failingAt = async (failed, nth, unproven) => {
      let count = 0;
      const onStep = (step) => { if (step === failed && ++count === nth) throw new Error("the disk is full"); };
      const options = { claims: [claimOn("alone", { caught_by: caughtBy("alone") })], onStep };
      const { rows: { alone, slow } } = await rowsOf({ ...partly, outDir: `${partly.outDir}-${failed}` }, options, unproven);
      return { alone, slow };
    };
    const broken = await failingAt("apply", 3);
    assert.deepEqual([broken.alone.outcome, broken.alone.reason], ["survived", refusal(caughtBy("alone"), "the disk is full")]);
    assert.equal(broken.slow.outcome, "caught", `${broken.slow.reason}`);
    const notAgain = "the checks do not pass again on the unchanged code: the disk is full";
    const unsure = await failingAt("control", 2, notAgain);
    assert.deepEqual([unsure.slow.outcome, unsure.slow.reason, unsure.alone.outcome], ["unproven", notAgain, "caught"]);
  });

  test("P-7.3 a try without a commit that only names a test is judged, and one without a new answer is refused", async () => {
    const repo = makeRepo(T.root, "adult", { stateDir: T.stateDir, files: {
      "src/value.mjs": "export const value = (age) => age;\n",
      "test/limits.test.mjs": valueTests({ "18 is adult": [18, true], "17 is not": [17, false] }),
    } });
    const plan = path.join(T.root, "adult.plan.md");
    write(plan, PLAN);
    const run = await createNewRulesBuild(tools, T.root, { name: "adult", repo, plan, runtime: runtimeFor(CLAIMS), params: { test_lifecycle: true } });
    await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });

    const iterate = async (writes) => {
      const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
      const files = writes(path.join(path.dirname(lane.qa_dir), "mutation"));
      const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
      write(executor, `#!${process.execPath}
import fs from "node:fs";
for (const [file, text] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(file, text);
`);
      fs.chmodSync(executor, 0o755);
      await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
      const { committed } = read(path.join(lane.out_dir, "result.json"));
      return { committed, rec: await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id }) };
    };
    const answer = (titles) => (dir) => ({ [claimsPath(dir)]: JSON.stringify({ claims: Object.entries(titles).map(([change, title]) =>
      ({ file: "src/value.mjs", change, caught_by: { command: "node --test test/limits.test.mjs", test: title } })) }) });
    const entriesOf = ({ rec }) => rec.failing.map(({ ac }) => ac);

    const first = await iterate(() => ({ "src/value.mjs": "export const value = (age) => age >= 18;\n", "test/value.test.mjs": valueTests({ "30 is adult": [30, true] }) }));
    assert.deepEqual(entriesOf(first), ["mutation", "mutation", "mutation"], JSON.stringify(first.rec));

    const wrong = await iterate(answer({ "comparison@1:35": "18 is adult", "number@1:38.1": "18 is adult", "number@1:38.2": "18 is adult" }));
    assert.deepEqual([wrong.committed, wrong.rec.all_passed, wrong.rec.lane_status, entriesOf(wrong)], [false, false, "checking", ["mutation"]]);
    assert.match(wrong.rec.failing[0].reason, /^no test noticed a change of src\/value\.mjs:1 \(number@1:38\.2\): .*; the answer `caught_by` .* other tests fail with the change, but no assertion of this one does$/);

    const state = read(run.state_file);
    const idle = await iterate(() => ({}));
    assert.deepEqual([idle.committed, idle.rec.all_passed, entriesOf(idle)], [false, false, ["mutation", "executor"]]);
    write(run.state_file, state);

    const right = await iterate(answer({ "comparison@1:35": "18 is adult", "number@1:38.1": "18 is adult", "number@1:38.2": "17 is not" }));
    assert.deepEqual([right.committed, right.rec.all_passed, right.rec.lane_status, right.rec.failing], [false, true, "attesting", []]);
  });
});
