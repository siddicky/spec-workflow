import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TRACKER_ROOT, cleanChildEnv, initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";
import { runMutations } from "../bin/mutation-run.mjs";
import { claimWasAdded, claimsPath, claimsToConfirm, judgeMutation, mutationFailures, mutationSections } from "../server/mutation.mjs";
import { namedToRunner } from "../server/test-reports.mjs";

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
const SOURCE = "export const on = () => false;\n";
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
/** A lane whose commit added one source file per name of `tests`, whose tests were there before, and the tests of `added`; `extra` was there too. */
function makeLane(tests, added = {}, { checked = "", extra = {} } = {}) {
  const root = path.join(T.root, `lane-${++lanes}`);
  const names = Object.keys(tests);
  const textOf = (files) => Object.fromEntries(Object.entries(files).map(([name, body]) => [testOf(name), header(name) + body]));
  const weak = `import test from "node:test";\n${names.map((name) => `import "../${sourceOf(name)}";`).join("\n")}\ntest("loads", () => {});\n${checked}`;
  const repo = initGitRepo(path.join(root, "repo"), { [testOf("weak")]: weak, ...extra, ...textOf(tests) });
  const base = repo.head();
  const sources = Object.fromEntries(names.map((name) => [sourceOf(name), SOURCE]));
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

// Stand-ins for Vitest and pytest. The report has a test without a name, one inside a suite and one whose name holds the report's own
// separator. Both named tests fail with the failures that `REPORTED` has for the test file, and are placed where `PLACES` says.
const ASSERTION = '<failure type="AssertionError" message="expected true to be false"/>';
const REPORTED = {
  bareAssert: '<failure message="assert True is False"/>',
  bareName: '<failure message="AssertionError: no: it is on"/>',
  typeError: '<failure type="TypeError" message="AssertionError: no"/>',
  bareError: '<failure message="TypeError: assert is no function"/>',
  noText: "<failure/>",
  twoErrors: `${ASSERTION}<failure type="TypeError" message="no"/>`,
  teardown: `${ASSERTION}<error type="TypeError" message="no"/>`,
};
const PLACES = {
  fileAttribute: 'file="<cwd>/test/fileAttribute.test.mjs" classname="Tests.Is"',
  module: 'classname="test.test_module.TestIs"',
  moduleInFolder: 'classname="test_moduleInFolder"',
  otherModule: 'classname="test.test_otherModule2"',
  otherFile: 'classname="test.otherFile.test.mjs"',
  noPlace: "",
};
const SUITE = 's {"} > ';
for (const program of ["vitest", "pytest"]) {
  write(path.join(BIN, program), `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const [, file, name] = args.map((arg) => /^((?:.*\\/)?(?:test_)?(\\w+)\\.(?:test\\.mjs|py))/.exec(arg)).find(Boolean);
const on = fs.readFileSync(path.join(process.cwd().replace(/\\/test$/, ""), "src", name + ".mjs"), "utf8").includes("true");
const failure = on ? ${JSON.stringify(REPORTED)}[name] ?? ${JSON.stringify(ASSERTION)} : "";
const place = (${JSON.stringify(PLACES)}[name] ?? 'classname="' + file + '"').replace("<cwd>", process.cwd());
const cases = "<testcase " + place + "/>" + ["switch &gt; is off", "off | on"].map((title) => "<testcase " + place + ' name="' + title + '">' + failure + "</testcase>").join("");
fs.writeFileSync(args.map((arg) => arg.match(/^--(?:outputFile\\.junit|junitxml)=(.+)$/)?.[1]).find(Boolean),
  '<testsuites><testsuite><testsuite name="${SUITE.replace('"', "&quot;")}">' + cases + "</testsuite></testsuite></testsuites>");
process.stdout.write(${JSON.stringify(program)} === "pytest" ? (on ? "===== 2 failed, 1 passed in 0.01s =====\\n" : "===== 3 passed in 0.01s =====\\n")
  : on ? " Test Files  1 failed (1)\\n      Tests  2 failed | 1 passed (3)\\n" : " Test Files  1 passed (1)\\n      Tests  3 passed (3)\\n");
process.exitCode = on ? 1 : 0;
`);
  fs.chmodSync(path.join(BIN, program), 0o755);
}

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
    ["a reason in another entry than the same test", false, isNew(failedBefore, [...named(OLD), claimOn("a", { reason: "same" })])],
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
    `- Or name an existing test that fails with it, as \`caught_by\` in \`${claimsPath(DIR)}\`. The command is one call of the test runner from the repo root (\`cd <folder> && <command>\` is fine). It names one test file, which was there when this lane started and which this lane has not changed, and nothing else beside options written as \`--option=value\`. The title is the whole title as the runner reports it, or the suites and the title joined by \` > \`. The harness runs the command without the change, with it and without it again: that test must pass, fail by an assertion and pass again. Another error is no catch, and neither is a run that also has tests of another file. Leave the entries for other changes in the file. A named test counts before a reason for the same change, so take its entry out when you claim that change instead.`,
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
      bareAssert: "",
      bareName: "",
      fileAttribute: "",
      module: "",
      moduleInFolder: "",
      kept: `describe("switch", () => { ${IS_OFF.replace("is off", "record > is off (now)?")} });`,
    }, {}, { extra: { "test/test_module.py": "", "test/test_moduleInFolder.py": "" } });
    const inVitest = (title) => caughtBy("junit", title, "cd test && vitest run junit.test.mjs");
    const claims = [null, claimOn("node", { reason: "nobody calls it" }), claimOn("node", { caught_by: caughtBy("node", "is on") }),
      claimOn("node", { caught_by: caughtBy("node") }), claimOn("junit", { caught_by: inVitest("switch > is off") }),
      claimOn("bareAssert", { caught_by: caughtBy("bareAssert", "off | on", `vitest run ${testOf("bareAssert")}:6:1`) }),
      claimOn("bareName", { caught_by: caughtBy("bareName", "off | on", `vitest --silent ${testOf("bareName")}::off::on`) }),
      claimOn("kept", { caught_by: caughtBy("kept", "record > is off (now)?") }),
      claimOn("fileAttribute", { caught_by: caughtBy("fileAttribute", `${SUITE} > switch > is off`, `vitest run ${testOf("fileAttribute")}`) }),
      claimOn("module", { caught_by: caughtBy("module", "off | on", "pytest test/test_module.py::TestIs") }),
      claimOn("moduleInFolder", { caught_by: caughtBy("moduleInFolder", "off | on", "cd test && pytest test_moduleInFolder.py") })];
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
    for (const name of ["junit", "bareAssert", "bareName", "fileAttribute", "module", "moduleInFolder", "kept"]) assert.equal(rows[name].outcome, "caught", rows[name].reason);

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

  test("P-7.1 lane-iter takes the switch from the mutation file, and the commit that the lane started from out of --base", () => {
    const lane = makeLane({ started: IS_OFF });
    const root = path.dirname(lane.worktree);
    const git = (...args) => spawnSync("git", ["-C", lane.repo, ...args], { encoding: "utf8" }).stdout.trim();
    const withoutTheTest = git("commit-tree", git("hash-object", "-t", "tree", "-w", "/dev/null"), "-m", "an older wave");
    const claims_file = path.join(root, "claims.json");
    write(claims_file, { claims: [claimOn("started", { caught_by: caughtBy("started") })] });
    write(path.join(root, "checks.json"), lane.checks);
    write(path.join(root, "prompt.md"), "do it");
    const rowOf = (name, inFile, flag) => {
      const outDir = path.join(root, name);
      write(path.join(root, `${name}.json`), { base: withoutTheTest, claims_file, ...inFile });
      const run = spawnSync(process.execPath, [path.join(TRACKER_ROOT, "bin", "lane-iter.mjs"), "--repo", lane.repo, "--worktree", lane.worktree, "--branch", "lane", "--base", lane.base,
        "--iter", "1", "--path-env", PATH_ENV, "--hooks-dir", path.join(TRACKER_ROOT, "hooks", "no-push"), "--prompt-file", path.join(root, "prompt.md"), "--checks-file", path.join(root, "checks.json"),
        "--out-dir", outDir, "--mutation-file", path.join(root, `${name}.json`), "--checks-only", "1", "--expect-head", lane.headSha, ...flag],
      { encoding: "utf8", env: cleanChildEnv({ SPEC_RALPH_EXECUTOR_CMD: "true" }) });
      assert.equal(run.status, 0, run.stderr);
      const { mutation } = read(path.join(outDir, "result.json"));
      assert.equal(mutation.ran, true, mutation.why);
      return mutation.rows.find(({ file }) => file === sourceOf("started"));
    };
    const on = rowOf("on", { test_lifecycle: true }, []);
    assert.equal(on.outcome, "caught", on.reason);
    const off = rowOf("off", {}, ["--test-lifecycle", "1"]);
    assert.deepEqual([off.outcome, Object.hasOwn(off, "caught_by")], ["survived", false]);
  });

  test("P-7.2 a named test that does not catch the change leaves it open and says why", async () => {
    const counterOf = (name) => JSON.stringify(path.join(T.root, `${name}-runs`));
    const thirdRun = (name) => `fs.appendFileSync(${counterOf(name)}, "x");\nconst isThird = fs.readFileSync(${counterOf(name)}, "utf8") === "xxx";`;
    const SAME = 'test("is a function", () => assert.equal(typeof on, "function"));';
    const BY_AN_ERROR = "the test fails with the change by an error and not by an assertion";
    const ONE_FILE = "beside options written as `--option=value` the command must name one test file alone, and it names";
    const notThere = (file) => `${file} is no test file of the commit that the lane started from`;
    const NO_TITLE = "no test with this title passed without the change";
    const notAlone = (file, name) => `the command must run the tests of ${file} alone, and a report has a test that is not placed in it: ${name}`;
    const ofHelper = (name) => `${testOf("helper")}:5:1 ${testOf(name)} > is off`;
    const inJUnit = (name, more) => ({ body: "", title: "switch > is off", command: `vitest run ${testOf(name)}`, ...more });
    const inSuite = `{} > ${JSON.stringify({ name: SUITE })} > `;
    const outcomes = {
      passes: { body: SAME, title: "is a function", why: "the check passes with the change" },
      failsWithout: { body: IS_OFF.replace("false", "null"), why: "the command does not pass without the change: it exits 1" },
      failsAgain: { body: `${thirdRun("failsAgain")}\ntest("is off", () => assert.equal(on() || isThird, false));`, why: "the command does not pass again without the change: it exits 1" },
      skippedAgain: { body: `${thirdRun("skippedAgain")}\n${SAME}\ntest("is off", { skip: isThird }, () => assert.equal(on(), false));`,
        why: "the test is not reported as passed again without the change" },
      error: { body: 'test("is off", async () => { if (on()) await import("./missing.mjs"); });',
        why: "the check exits 1 with the change, but no assertion failed, a test ended in an error: the change must make an assertion fail" },
      timeOut: { body: 'test("is off", { timeout: 300 }, () => on() && new Promise((resolve) => setTimeout(resolve, 2000)));',
        why: "the check exits 1 with the change, but no assertion failed, a test ended in an error: the change must make an assertion fail" },
      otherFails: { body: `${IS_OFF}\n${SAME}`, title: "is a function", why: "other tests fail with the change, but no assertion of this one does" },
      noReport: { body: `if (on()) process.exit(0);\n${IS_OFF}`, command: `node ${testOf("noReport")}`, why: "with the change, it left no readable report that names its tests" },
      noTitle: { body: IS_OFF, title: "off", why: NO_TITLE },
      skipped: { body: `${SAME}\ntest("is off", { skip: !on() }, () => assert.fail());`, why: NO_TITLE },
      runtimeError: { body: 'test("is off", () => assert.equal((on() ? undefined : { id: 1 }).id, 1));', why: BY_AN_ERROR },
      sameName: { body: 'for (const read of [on, () => on() && undefined.id]) test("is off", () => assert.equal(read(), false));', why: BY_AN_ERROR },
      sameNameLoads: { body: 'for (const loads of [false, true]) test("is off", async () => { if (loads && on()) await import("./missing.mjs"); assert.equal(on(), false); });', why: BY_AN_ERROR },
      ...Object.fromEntries(["typeError", "bareError", "noText", "twoErrors", "teardown"].map((name) => [name, inJUnit(name, { why: BY_AN_ERROR })])),
    };
    const titlesAndCommands = {
      otherFile: inJUnit("otherFile", { why: notAlone(testOf("otherFile"), `${inSuite}{"classname":"test.otherFile.test.mjs"}`) }),
      noPlace: inJUnit("noPlace", { why: notAlone(testOf("noPlace"), `${inSuite}{}`) }),
      otherModule: inJUnit("otherModule", { command: "pytest test/test_otherModule.py", why: notAlone("test/test_otherModule.py", `${inSuite}{"classname":"test.test_otherModule2"}`) }),
      endOfTitle: { body: IS_OFF.replace("is off", "record > is off"), why: NO_TITLE },
      endOfPath: { body: `describe("outer", () => describe("inner", () => { ${IS_OFF} }));`, title: "inner > is off", why: NO_TITLE },
      endInVitest: inJUnit("endInVitest", { title: "is off", why: NO_TITLE }),
      helper: { body: IS_OFF, command: `node --test ${testOf("importer")}`, why: notAlone(testOf("importer"), ofHelper("importer")) },
      importer: { body: `import "./helper.test.mjs";\n${IS_OFF}`, why: notAlone(testOf("importer"), ofHelper("importer")) },
      importsWithChange: { body: `if (on()) await import("./helper.test.mjs");\n${IS_OFF}`, why: notAlone(testOf("importsWithChange"), ofHelper("importsWithChange")) },
    };
    const refused = {
      changedTest: { body: IS_OFF, now: `${IS_OFF}\ntest("is new", () => {});`, why: `the lane changed ${testOf("changedTest")}, and only a test file that is as the lane found it counts` },
      added: { body: "", command: `node --test ${testOf("own")}`, why: notThere(testOf("own")) },
      twoFiles: { body: IS_OFF, command: `node --test ${testOf("twoFiles")} test/own*.mjs`, why: `${ONE_FILE} 2: ${testOf("twoFiles")}, test/own*.mjs` },
      noFile: { body: IS_OFF, command: "node --test", why: `${ONE_FILE} 0: ` },
      wildcard: { body: IS_OFF, command: "node --test test/wild*.test.mjs", why: notThere("test/wild*.test.mjs") },
      noTestFile: { body: IS_OFF, command: "node --test other/plain.mjs", why: notThere("other/plain.mjs") },
      inShell: { body: IS_OFF, command: `sh -c 'node --test ${testOf("inShell")}'`,
        why: "the command must be one call of the test runner, after at most `cd <folder> &&` and without an option that moves its root" },
      unnamed: { body: IS_OFF, command: "go test ./...", why: "the command has no report that names its tests" },
      blank: { body: IS_OFF, title: " ", why: "it needs the texts `command` and `test`" },
      noCommand: { body: IS_OFF, command: 7, why: "it needs the texts `command` and `test`" },
    };
    const cases = { ...outcomes, ...titlesAndCommands, ...refused };
    const answers = Object.fromEntries(Object.entries(cases).map(([name, { title, command }]) => [name, caughtBy(name, title, command)]));
    const laneOf = (some) => makeLane(Object.fromEntries(Object.entries(some).map(([name, { body }]) => [name, body])),
      { own: "", ...Object.fromEntries(Object.entries(some).filter(([, { now }]) => now).map(([name, { now }]) => [name, now])) },
      { extra: { "other/plain.mjs": "", "test/test_otherModule.py": "" } });
    const claims = [...Object.entries(answers).map(([name, caught_by]) => claimOn(name, { caught_by, reason: "not read beside a named test" })),
      claimOn("passes", { reason: "nobody calls it" })];
    const confirmed = { ...claimOn("skipped", { reason: "same" }), replacement: "true", file_sha256: crypto.createHash("sha256").update(SOURCE).digest("hex") };
    const lane = laneOf(outcomes);
    const [{ result, rows: ofOutcomes }, { rows: ofOthers }] = await Promise.all([lane, laneOf({ ...titlesAndCommands, ...refused })].map((each) => rowsOf(each, { claims, confirmed: [confirmed] })));
    const rows = { ...ofOutcomes, ...ofOthers };
    for (const [name, { why }] of Object.entries(cases)) {
      const { outcome, reason, caught_by, caught_by_logs, failed_tests, claim } = rows[name];
      assert.deepEqual({ outcome, reason, caught_by, runs: caught_by_logs.length, failed_tests, claim }, { outcome: "survived", reason: refusal(answers[name], why), caught_by: answers[name],
        runs: Object.hasOwn(refused, name) ? 0 : 3, failed_tests: [], claim: name === "skipped" ? { ...confirmed, confirmed: true } : undefined }, name);
    }

    const direct = (operands, folder = ".") => ({ folder, operands });
    const commands = {
      "node --test --test-reporter=tap a.test.mjs": direct(["a.test.mjs"]),
      "cd web && npx --yes vitest run a.test.ts": direct(["a.test.ts"], "web"),
      "vitest a.test.ts run": direct(["a.test.ts", "run"]),
      "vitest run --dir=web a.test.ts": direct(["a.test.ts"]),
      "vitest run --root=web a.test.ts": null,
      "vitest run -r web a.test.ts": null,
      "encore test a.test.ts": direct(["a.test.ts"]),
      "php artisan test tests/ATest.php": direct(["tests/ATest.php"]),
      "pytest run test_a.py": direct(["run", "test_a.py"]),
      "pnpm -C web vitest run a.test.ts": null,
      "npm test a.test.mjs": null,
      "npx c8 node --test a.test.mjs": null,
      "node --test a.test.mjs && node --test b.test.mjs": null,
      "node --test 'a.test.mjs": null,
    };
    for (const [command, expected] of Object.entries(commands)) assert.deepEqual(namedToRunner(command), expected, command);

    const judged = judgeMutation({ raw: { ...result, rows: [rows.passes, { ...rows.noTitle, column: undefined }] }, headSha: lane.headSha, models: () => assert.fail("no claim is left to confirm") });
    assert.deepEqual(mutationFailures(judged).map(({ reason }) => reason), ["passes", "noTitle"].map((name) =>
      `no test noticed a change of src/${name}.mjs:1 (${CHANGE}): \`false\` becomes \`true\`; ${rows[name].reason}`));
    assert.deepEqual(claimsToConfirm({ lane: { history: [{ failing: [], mutation: judged }] } }), []);
    assert.equal(judged.rows[1].column, 1);

    const partly = makeLane({ alone: IS_OFF, slow: "" }, {}, { checked: `import { on } from "../${sourceOf("slow")}";
test("ends", { timeout: 300 }, () => on() && new Promise((resolve) => setTimeout(resolve, 2000)));\n` });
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
