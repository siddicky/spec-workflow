import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { failureSignatures } from "../bin/check-delta.mjs";
import { limitOf, readClaims, runMutations } from "../bin/mutation-run.mjs";
import { runTwins } from "../bin/twin-run.mjs";

const T = setupTestEnv("rt-mutation-verdicts-");
after(T.cleanup);

const BIN = path.join(T.root, "bin");
const PATH_ENV = [BIN, path.dirname(process.execPath), process.env.PATH].join(path.delimiter);

// The one change of this file turns `on` to true.
const SWITCH = { "src/on.mjs": "export const on = () => false;\n" };
const testFile = (...body) => `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { on } from "../src/on.mjs";
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
${body.join("\n")}
`;
const UNNOTICED = 'test("is a function", () => assert.equal(typeof on, "function"));';
const NOTICED = 'test("is off", () => assert.equal(on(), false));';
const ENDLESS = 'test("ends", () => { while (on()) block(1000); });';
const NOT_LOADED = 'if (on()) await import("./missing.mjs");';
const NO_TEST = `if (!on()) { ${UNNOTICED} }`;
const SHORT_LIMIT = 6;

let laneNo = 0;
// A lane whose last commit added `src`; `tests` are the bodies of its test files, each run by a check of its own.
function makeLane({ src = SWITCH, tests = {} }) {
  const root = path.join(T.root, `case-${++laneNo}`);
  const files = Object.fromEntries(Object.entries(tests).map(([name, body]) => [`test/${name}.test.mjs`, testFile(body)]));
  const repo = initGitRepo(path.join(root, "repo"), { "README.md": "readme\n", ...files });
  const base = repo.head();
  for (const [rel, text] of Object.entries(src)) {
    fs.mkdirSync(path.dirname(path.join(repo.dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo.dir, rel), text);
  }
  repo.git("add", "-A");
  repo.git("commit", "-qm", "the step");
  const worktree = path.join(root, "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  return { root, repo: repo.dir, worktree, base, headSha: repo.head(), outDir: path.join(root, "out"), checks: Object.keys(tests).map((name, i) => nodeCheck(name, `AC-${i + 1}`)) };
}
const nodeCheck = (name, ac = "AC-1") => ({ ac, cmd: `node --test test/${name}.test.mjs`, check_kind: "behavioral_test" });
const mutate = (lane, options = {}) => runMutations({ ...lane, pathEnv: PATH_ENV, checkTimeoutSec: 60, setupTimeoutSec: 60, ...options });
async function onlyRow(lane, options) {
  const result = await mutate(lane, options);
  assert.equal(result.ran, true, result.why);
  assert.equal(result.unproven, null);
  assert.equal(result.rows.length, 1);
  return result.rows[0];
}
const assertRow = (row, outcome, reason) => {
  assert.equal(row.outcome, outcome, row.reason);
  if (reason) assert.match(row.reason, reason);
  assert.equal(row.failed_tests.length > 0, outcome === "caught");
};
const caughtBy = (row, title) => {
  assertRow(row, "caught");
  assert.equal(row.failed_tests.length, 1);
  assert.ok(row.failed_tests[0].endsWith(` ${title}`), row.failed_tests[0]);
};

test("P-2.1 a change that a passing Node test fails on is caught, and the row names the test and the line", async () => {
  const { rows } = await mutate(makeLane({
    src: { ...SWITCH, "src/small.mjs": "// smaller than\nexport const small = (a, b) => a < b;\n" },
    tests: { small: `const { small } = await import("../src/small.mjs");
test("smaller", () => assert.ok(small(1, 2)));
test("equal is not smaller", () => assert.equal(small(2, 2), false));` },
  }));
  const row = rows.find(({ file }) => file === "src/small.mjs");
  assert.equal(row.after, "export const small = (a, b) => a <= b;");
  assert.equal(row.line, 2);
  caughtBy(row, "equal is not smaller");
});

test("P-2.1 a test that also fails on the unchanged code catches nothing", async () => {
  const result = await mutate(makeLane({ tests: { fails: `${UNNOTICED}\ntest("never passes", () => assert.fail());` } }));
  assert.equal(result.ran, false);
  assert.equal(result.rows, undefined);
});

test("P-2.1 a failing test that was new or skipped on the unchanged code decides nothing, and one that passed there catches", async () => {
  const late = 'if (on()) test("late", () => assert.fail());';
  const skipped = 'test("skipped before", { skip: !on() }, () => assert.fail());';
  const [added, unskipped, both] = await Promise.all([`${UNNOTICED}\n${late}`, `${UNNOTICED}\n${skipped}`, `${late}\n${skipped}\n${NOTICED}`]
    .map((body) => onlyRow(makeLane({ tests: { a: body } }))));
  assertRow(added, "did not load", /failed test is new, skipped or unclear in the control run: .* late$/);
  assertRow(unskipped, "did not load", /failed test is new, skipped or unclear in the control run: .* skipped before$/);
  caughtBy(both, "is off");
});

test("P-2.1 a test that Node ended by its own time limit catches the change, and is still an error for a twin", async () => {
  const lane = makeLane({ tests: { slow: 'test("answers in time", { timeout: 300 }, () => on() && new Promise((resolve) => setTimeout(resolve, 2000)));' } });
  caughtBy(await onlyRow(lane), "answers in time");
  const dir = path.join(lane.root, "twins");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "P-1.json"), JSON.stringify({ edits: [{ file: "src/on.mjs", before: "false", after: "true" }] }));
  const [twin] = await runTwins({ ...lane, dir, twins: [{ pin: "P-1", ac: "AC-1", cmd: lane.checks[0].cmd, files: ["src"] }], pathEnv: PATH_ENV, checkTimeoutSec: 60, setupTimeoutSec: 60 });
  assert.equal(twin.outcome, "unchecked");
  assert.match(twin.reason, /a test ended in an error/);
});

describe("time limits", { concurrency: true }, () => {
  test("P-2.1 a second check catches the change that the first one passes, runs no test on, or runs into its limit on", async () => {
    const rows = await Promise.all([UNNOTICED, NO_TEST, ENDLESS].map((first) => onlyRow(makeLane({ tests: { first, second: NOTICED } }), { checkTimeoutSec: SHORT_LIMIT })));
    for (const row of rows) {
      caughtBy(row, "is off");
      assert.match(row.reason, /^AC-2 /);
    }
    assert.deepEqual(rows[2].runs.map(({ ac, timed_out }) => [ac, timed_out]), [["AC-1", true], ["AC-1", true], ["AC-2", false]]);
  });

  test("P-2.2 an endless loop is run again with twice the limit and is timed out, not caught", async () => {
    const row = await onlyRow(makeLane({ tests: { loop: ENDLESS } }), { checkTimeoutSec: SHORT_LIMIT });
    assertRow(row, "timed out");
    assert.deepEqual(row.runs.map(({ limit_sec, timed_out }) => [limit_sec, timed_out]), [[SHORT_LIMIT, true], [2 * SHORT_LIMIT, true]]);
  });

  test("P-2.2 a change that passes every check within twice the limit survived", async () => {
    const row = await onlyRow(makeLane({ tests: { slow: `test("slow", () => { if (on()) block(${SHORT_LIMIT * 1400}); });` } }), { checkTimeoutSec: SHORT_LIMIT });
    assertRow(row, "survived");
    assert.deepEqual(row.runs.map(({ timed_out }) => timed_out), [true, false]);
  });

  test("P-2.2 of two checks that do not catch, a time limit weighs more than a failed load, and that more than a pass", async () => {
    const outcomeOf = async (...bodies) => (await onlyRow(makeLane({ tests: Object.fromEntries(bodies.map((body, i) => [`t${i}`, body])) }), { checkTimeoutSec: SHORT_LIMIT })).outcome;
    const unloaded = `${NOT_LOADED}\n${UNNOTICED}`;
    assert.deepEqual(await Promise.all([outcomeOf(ENDLESS, unloaded), outcomeOf(unloaded, ENDLESS), outcomeOf(UNNOTICED, unloaded), outcomeOf(unloaded, UNNOTICED)]),
      ["timed out", "timed out", "did not load", "did not load"]);
  });
});

test("P-2.2 the limit is four times the time on the unchanged code, at least 20 s and at most the lane's", () => {
  assert.deepEqual([limitOf(1, 600), limitOf(10, 600), limitOf(200, 600), limitOf(1, 5)], [20, 40, 600, 5]);
});

test("P-2.2 a stopped runner, a file that does not load, a mere file error and a run without a test each have their own reason", async () => {
  const cases = {
    stopped: `if (on()) process.kill(process.ppid, "SIGKILL");\n${UNNOTICED}`,
    unloaded: `${NOT_LOADED}\n${UNNOTICED}`,
    fileError: `if (on()) process.exitCode = 1;\n${UNNOTICED}`,
    noTest: `test("needs it off", { skip: on() }, () => {});`,
    error: 'test("loads lazily", async () => { if (on()) await import("./missing.mjs"); });',
  };
  const rows = await Promise.all(Object.values(cases).map((body) => onlyRow(makeLane({ tests: { a: body } }))));
  const expected = [/killed or ended abnormally|no readable report/, /a test file did not load/, /a test file failed, but none of its tests did/, /ran no test/, /a test ended in an error/];
  for (const [i, row] of rows.entries()) assertRow(row, "did not load", expected[i]);
  assert.equal(new Set(rows.map(({ reason }) => reason)).size, rows.length);
});

// A stand-in Vitest: what it reports for each test file while `on` is false, and then while it is true.
const FAILURE = '<failure type="AssertionError" message="expected true to be false"/>';
const OLD_LOG = " FAIL  a.test.mjs > old\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)\n";
const JUNIT = {
  "error.test.mjs": [[["works"]], [["works", '<error message="Class not found"/>']]],
  "failure.test.mjs": [[["works"], ["other"]], [["works", FAILURE], ["other"]]],
  "old.test.mjs": [[["old", FAILURE], ["works"]], [["old", FAILURE], ["works"]]],
};
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, "vitest"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const on = fs.readFileSync("src/on.mjs", "utf8").includes("true");
const cases = ${JSON.stringify(JUNIT)}[args.find((arg) => arg.endsWith(".test.mjs"))][on ? 1 : 0];
const xml = cases.map(([name, child = ""]) => '<testcase classname="a.test.mjs" name="' + name + '">' + child + "</testcase>").join("");
fs.writeFileSync(args.map((arg) => arg.match(/^--outputFile\\.junit=(.+)$/)?.[1]).find(Boolean), '<testsuites><testsuite name="s">' + xml + "</testsuite></testsuites>");
const failed = cases.some(([, child]) => child);
process.stdout.write(failed ? ${JSON.stringify(OLD_LOG)} + (on ? "Error: something else\\n" : "") : " Test Files  1 passed (1)\\n      Tests  2 passed (2)\\n");
process.exitCode = failed ? 1 : 0;
`, { mode: 0o755 });
const vitestCheck = (name) => ({ ac: "AC-1", cmd: `vitest run ${name}.test.mjs`, check_kind: "behavioral_test" });

test("P-2.2 in a JUnit report only a failure of a test that passed before catches the change, not an error", async () => {
  const [error, failure] = await Promise.all(["error", "failure"].map((name) => onlyRow({ ...makeLane({}), checks: [vitestCheck(name)] })));
  assertRow(error, "did not load", /a test ended in an error/);
  assertRow(failure, "caught");
  assert.deepEqual(failure.failed_tests, ['{"name":"s"} > a.test.mjs | works']);
});

test("P-2.2 a check that fails only by a test that failed before, but in a new way, decides nothing", async () => {
  const log = path.join(T.root, "baseline.log");
  fs.writeFileSync(log, OLD_LOG);
  const row = await onlyRow({ ...makeLane({}), checks: [{ ...vitestCheck("old"), delta_of: 0, baseline_sigs: failureSignatures(log) }] });
  assertRow(row, "did not load", /every test that fails with the change also fails without it/);
});

test("P-2.3 a check that fails before the first change is named, and nothing runs", async () => {
  const lane = makeLane({ tests: { good: NOTICED, bad: 'test("never passes", () => assert.fail());' } });
  const { ran, why } = await mutate(lane);
  assert.equal(ran, false);
  assert.ok(why.includes(lane.checks[1].cmd), why);
  assert.doesNotMatch(why, /good\.test/);
  assert.equal(fs.existsSync(path.join(lane.outDir, "mutation-runs", "change-1")), false);
});

test("P-2.3 when the checks do not pass again after the last change, caught rows are unproven and a survivor stays", async () => {
  const src = { "src/on.mjs": "export const on = () => false;\nexport const other = () => false;\n" };
  const counter = path.join(T.root, "unchanged-runs");
  const counted = `const { other } = await import("../src/on.mjs");
if (!on() && !other()) fs.appendFileSync(${JSON.stringify(counter)}, "x");
test("passes once", () => assert.ok(on() || other() || fs.readFileSync(${JSON.stringify(counter)}, "utf8") === "x"));`;
  const outcomes = ({ rows }) => Object.fromEntries(rows.map(({ line, outcome, failed_tests }) => [line, [outcome, failed_tests.length]]));
  const steady = await mutate(makeLane({ src, tests: { a: NOTICED } }));
  assert.equal(steady.unproven, null);
  assert.deepEqual(outcomes(steady), { 1: ["caught", 1], 2: ["survived", 0] });
  const broken = await mutate(makeLane({ src, tests: { a: `${NOTICED}\n${counted}` } }));
  assert.match(broken.unproven, /^the checks do not pass again on the unchanged code/);
  assert.deepEqual(outcomes(broken), { 1: ["unproven", 1], 2: ["survived", 0] });
});

test("no change is run without a test check, on a lane that resolves a conflict, or when no line can be changed", async () => {
  const lane = makeLane({ tests: { a: NOTICED } });
  const nothing = makeLane({ src: { "src/on.mjs": "export const on = (value) => value;\n" }, tests: { a: NOTICED } });
  const results = await Promise.all([
    mutate(lane, { checks: [{ ...lane.checks[0], check_kind: "static_assertion" }, { ac: "AC-2", cmd: "go test ./...", check_kind: "behavioral_test" }] }),
    mutate(lane, { conflict: true }),
    mutate(nothing),
  ]);
  assert.deepEqual(results.map(({ ran }) => ran), [false, false, false]);
  for (const [i, why] of [/no acceptance check is a test/, /merge conflict/, /no line/].entries()) assert.match(results[i].why, why);
});

test("a claim stands beside the survivor it names, and a confirmed one only for the same text and the same change", async () => {
  const lane = makeLane({ tests: { a: UNNOTICED } });
  const id = "boolean@1:25";
  const claimsFile = path.join(lane.root, "claims.json");
  assert.deepEqual(readClaims(claimsFile), { claims: [] });
  fs.writeFileSync(claimsFile, JSON.stringify({ claims: [{ file: "src/on.mjs", change: id, reason: "nobody calls it" }] }));
  const { claims } = readClaims(claimsFile);
  const known = { file: "src/on.mjs", change: id, replacement: "true", file_sha256: createHash("sha256").update(SWITCH["src/on.mjs"]).digest("hex") };
  const claimWith = async (options) => {
    const row = await onlyRow({ ...lane, outDir: path.join(lane.root, `out-${JSON.stringify(options).length}`) }, options);
    assert.equal(row.id, id);
    assertRow(row, "survived");
    return row.claim;
  };
  assert.deepEqual(await claimWith({ claims }), { reason: "nobody calls it" });
  assert.equal((await claimWith({ confirmed: [known] })).confirmed, true);
  assert.equal(await claimWith({ confirmed: [{ ...known, file_sha256: "0" }, { ...known, replacement: "null" }] }), undefined);
  fs.writeFileSync(claimsFile, "{");
  assert.match(readClaims(claimsFile).problem, /cannot be read/);
});
