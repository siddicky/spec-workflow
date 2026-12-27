import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setupTestEnv } from "./helpers/env.mjs";
import { installFakeDocker, write } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-body-proof-");
const testPath = process.env.PATH;
after(() => { process.env.PATH = testPath; env.cleanup(); });

const { classifyRun, evidenceDigest } = await import("../server/repro-evidence.mjs");
const { deploymentStore } = await import("../server/orbstack.mjs");
const { runSet } = await import("../server/repro-container.mjs");
const { vitestReportFlags } = await import("../server/vitest-reporter.mjs");

const RECORDED = new URL("../../../../.claude/specs/failure-fixes.evidence/setup/", import.meta.url);
const recorded = (name) => fs.readFileSync(new URL(name, RECORDED), "utf8");
const lines = (...rows) => `${rows.join("\n")}\n`;

const NOT_CREDITED = ["unresolved", 0];
const creditOf = ({ class: outcome, executed }) => [outcome, executed];
function assertUnproven(run, reason) {
  const result = classifyRun({ phase: "validate", exit: 1, ...run });
  assert.deepEqual(creditOf(result), NOT_CREDITED, JSON.stringify(result));
  assert.match(result.reason, reason);
}
const assertConfirmed = (run, executed) =>
  assert.deepEqual(classifyRun({ phase: "validate", exit: 1, ...run }), { class: "confirmed", executed });

const VITEST_FILE = "/repo/test/bug.test.ts";
const VITEST = "npx vitest run test/bug.test.ts";
const NO_REPORT = /Vitest report is missing or not complete/;
const VITEST_SOURCE = `import { beforeEach, describe, expect, test } from "vitest";
import { ready } from "../src/db";
beforeEach(() => ready());
test("body", () => expect(1).toBe(2));
`;
const FAILS = { status: 1, stdout: lines(" Test Files  1 failed (1)", "      Tests  1 failed (1)") };
const PASSES = { status: 0, stdout: lines(" Test Files  1 passed (1)", "      Tests  1 passed (1)") };

/** An error as Vitest gives it to a reporter, thrown where `text` stands in the source. */
function errorAt(source, text, message = "expected 1 to be 2 // Object.is equality") {
  const before = source.slice(0, source.indexOf(text)).split("\n");
  const place = `${before.length}:${before.at(-1).length + 1}`;
  return { message, stack: `AssertionError: ${message}\n    at ${VITEST_FILE}:${place}\n    at file:///repo/node_modules/vitest/dist/chunks/run.zBhXlcZQ.js:1695:35` };
}
const BODY_ERROR = errorAt(VITEST_SOURCE, "toBe(2)");

let reports = 0;
/** The report that the shipped reporter writes when Vitest hands it these tests, each in its own file and suite. */
async function vitestReport(tests, via = "onTestRunEnd") {
  const { files: [reporter], report } = vitestReportFlags(VITEST, path.join(env.root, `report-${++reports}`));
  write(reporter.path, reporter.source);
  const { default: Reporter } = await import(pathToFileURL(reporter.path));
  const files = tests.map(({ file = VITEST_FILE, title = "body", state = "fail", hooks, fails, errors = state === "fail" ? [BODY_ERROR] : [], meta = {} }) => ({
    type: "suite", filepath: file, meta,
    tasks: [{ type: "suite", name: "a suite", tasks: [{ type: "test", name: title, mode: "run", fails, result: { state, errors, ...(hooks && { hooks }) } }] }],
  }));
  new Reporter()[via](via === "onTestRunEnd" ? files.map((task) => ({ task })) : files, []);
  return fs.readFileSync(report, "utf8");
}

const vitestRun = async (tests, { source = VITEST_SOURCE, answer = FAILS, ...run } = {}) =>
  ({ cmd: VITEST, file: VITEST_FILE, source, text: answer.stdout, exit: answer.status, vitestReport: await vitestReport(tests), ...run });

test("P-1.3 a Node test is judged from Node's report, whatever other runner's summary it prints", () => {
  const nodeReport = (ok) => lines("TAP version 13", "# Subtest: one", `${ok ? "ok" : "not ok"} 1 - one`, "  ---", "  type: 'test'",
    ...(ok ? [] : ["  failureType: 'testCodeFailure'"]), "  ...", "1..1");
  for (const text of ['{"numTotalTests": 1, "numFailedTests": 1}\n', FAILS.stdout, lines("1 passed in 0.03s", "1 skipped in 0.02s")])
    for (const cmd of ["node --test bug.test.mjs", "npm test"]) {
      const run = { cmd, text, source: 'import test from "node:test";\n', file: "/repo/bug.test.mjs" };
      assertConfirmed({ ...run, report: nodeReport(false) }, 1);
      assert.deepEqual(classifyRun({ ...run, phase: "fix", exit: 0, text: text.replaceAll("failed", "passed"), report: nodeReport(true) }).executed, 1);
    }
});

test("P-2.1 a Vitest test that failed in a hook is not confirmed, and the reason names the hook", async () => {
  assertUnproven(await vitestRun([{ hooks: { beforeEach: "run" } }]), /"body" failed in its beforeEach hook/);
  assertUnproven(await vitestRun([{ hooks: { beforeEach: "pass", afterEach: "run" } }]), /afterEach hook/);
});

test("P-2.1 a failed Vitest test is not confirmed when its source can fail outside the body without a sign in the hook states", async () => {
  for (const [source, reason] of [
    ['import { test as base } from "vitest";\nconst test = base.extend<{ db: Db }>({ db: open });\ntest("body", () => {});\n', /\.extend/],
    ['import { aroundEach, test } from "vitest";\naroundEach(async (run) => run());\ntest("body", () => {});\n', /aroundEach/],
    ['import { onTestFinished as later, test } from "vitest";\ntest("body", () => { later(() => {}); });\n', /onTestFinished/],
    ['import { test } from "vitest";\ntest("body", ({ onTestFailed }) => { onTestFailed(() => {}); });\n', /onTestFailed/],
    ['import { expect } from "vitest";\nimport { test } from "./fixtures";\ntest("body", () => {});\n', /Vitest's own test/],
    ['import { expect, test } from "vitest";\nimport { dbTest } from "./fixtures";\ntest("other", () => {});\ndbTest("body", () => {});\n', /Vitest's own test/],
  ]) assertUnproven(await vitestRun([{ errors: [errorAt(source, "})")] }], { source }), reason);
});

test("P-2.1 a failed body in another file than the reviewer's is not confirmed, also when its path ends the same", async () => {
  for (const file of ["/repo/test/other.test.ts", "/repo/other/test/bug.test.ts"])
    assertUnproven(await vitestRun([{ file }]), /holds no test of \/repo\/test\/bug\.test\.ts/);
});

test("P-2.1 a failed type test is not confirmed, because Vitest never runs its body", async () => {
  assertUnproven(await vitestRun([{ meta: { typecheck: true } }]), /holds no test of/);
});

const RECORDED_SOURCE = `import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbTest } from "./fixtures";
interface Row {
  id: number;
}
const check = (row: Row) => expect(row.id).toBe(2);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = () => { throw new Error("db down"); };
let close: () => unknown;
beforeEach(() => {
  close = () => {};
  return () => close();
});
test("body", () => {
  const row: Row = { id: 1 };
  expect(row.id).toBe(2);
});
test("helper", () => {
  check({ id: 1 });
});
test("after an await", async () => {
  await wait(1);
  expect(1).toBe(2);
});
test("waitFor", async () => {
  await vi.waitFor(() => check({ id: 1 }), { timeout: 60, interval: 20 });
});
test.each([[1]])("each %i", (id: number) => {
  expect(id).toBe(2);
});
describe("hooks", () => {
  beforeEach(({ task }) => {
    if (["beforeEach", "expected failure in a hook"].includes(task.name)) throw new Error("db down");
  });
  afterEach(({ task }) => {
    if (task.name === "afterEach") throw new Error("db down");
  });
  test.each(["beforeEach", "afterEach"])("%s", () => {});
  test.fails("expected failure in a hook", () => {});
});
test("cleanup", () => {
  close = () => fail();
});
test("cleanup with a default argument", () => {
  close = (status = fail()) => status;
});
test("cleanup that waits for a promise", () => {
  const closed = Promise.resolve().then(() => { throw new Error("db down"); });
  close = () => closed;
});
test("timeout", () => wait(60), 20);
test.fails("expected failure in the body", () => expect(1).toBe(2));
test.fails("expected failure that passes", () => {});
dbTest("fixture", ({ db }) => expect(db).toBe(1));
test("shared aroundEach", () => {});
test("passes", () => {});
`;
// What the shipped reporter wrote for each test of that source with Vitest 5.1.2, with the checkout's path shortened. 4.1.11 wrote the
// same, 3.2.4 too apart from aroundEach, which it does not have, and 2.1.9 also named afterEach for every test and wrote no frame for the
// timeout.
const RECORDED_TESTS = [
  ["body", "fail", { message: "expected 1 to be 2 // Object.is equality", frames: ["/repo/test/bug.test.ts:16:18"] }],
  ["helper", "fail", { message: "expected 1 to be 2 // Object.is equality", frames: ["/repo/test/bug.test.ts:6:44", "/repo/test/bug.test.ts:19:3"] }],
  ["after an await", "fail", { message: "expected 1 to be 2 // Object.is equality", frames: ["/repo/test/bug.test.ts:23:13"] }],
  ["waitFor", "fail", { message: "expected 1 to be 2 // Object.is equality", frames: ["/repo/test/bug.test.ts:6:44", "/repo/test/bug.test.ts:26:26"] }],
  ["each 1", "fail", { message: "expected 1 to be 2 // Object.is equality", frames: ["/repo/test/bug.test.ts:29:14"] }],
  ["beforeEach", "fail", { hooks: { beforeEach: "run", afterEach: "pass" }, message: "db down", frames: ["/repo/test/bug.test.ts:33:81"] }],
  ["afterEach", "fail", { hooks: { beforeEach: "pass", afterEach: "run" }, message: "db down", frames: ["/repo/test/bug.test.ts:36:42"] }],
  ["expected failure in a hook", "pass", { hooks: { beforeEach: "run", afterEach: "pass" }, fails: true }],
  ["cleanup", "fail", { message: "db down", frames: ["/repo/test/bug.test.ts:8:28", "/repo/test/bug.test.ts:42:17", "/repo/test/bug.test.ts:12:16"] }],
  ["cleanup with a default argument", "fail", { message: "db down", frames: ["/repo/test/bug.test.ts:8:28", "/repo/test/bug.test.ts:45:21", "/repo/test/bug.test.ts:12:16"] }],
  ["cleanup that waits for a promise", "fail", { message: "db down", frames: ["/repo/test/bug.test.ts:48:55"] }],
  ["timeout", "fail", { message: "Test timed out in 20ms.", frames: ["/repo/test/bug.test.ts:51:1"] }],
  ["expected failure in the body", "pass", { fails: true }],
  ["expected failure that passes", "fail", { fails: true, message: "Expect test to fail" }],
  ["fixture", "fail", { message: "fixture down", frames: ["/repo/test/fixtures.ts:3:84"] }],
  ["shared aroundEach", "fail", { message: "setup db down", frames: ["/repo/setup.ts:7:48"] }],
  ["passes", "pass", {}],
];
const recordedReport = ([title, state, { hooks = { beforeEach: "pass" }, fails = false, message, frames = [] }]) => {
  const places = frames.map((frame) => /^(.+):(\d+):(\d+)$/.exec(frame)).map(([, path, line, column]) => ({ path, line: Number(line), column: Number(column) }));
  return lines(JSON.stringify({ file: VITEST_FILE, title, state, hooks, fails, errors: message ? [{ message, frames: places }] : [] }), '{"end":true}');
};
const judgeRecorded = (entry) => {
  const [phase, answer] = entry[1] === "fail" ? ["validate", FAILS] : ["fix", PASSES];
  return classifyRun({ cmd: VITEST, file: VITEST_FILE, source: RECORDED_SOURCE, vitestReport: recordedReport(entry), phase, exit: answer.status, text: answer.stdout });
};
const FAILING_BODIES = ["body", "helper", "after an await", "waitFor", "each 1"];

test("P-2.1 Vitest's real reports of a failure in a hook, a cleanup, a fixture, a timeout and an expected failure prove nothing", () => {
  for (const entry of RECORDED_TESTS.filter(([title]) => ![...FAILING_BODIES, "passes"].includes(title)))
    assert.deepEqual(creditOf(judgeRecorded(entry)), NOT_CREDITED, entry[0]);
});

test("P-2.2 Vitest's real reports of a failing body are confirmed, directly, through a helper, after an await, in waitFor and with test.each", () => {
  for (const entry of RECORDED_TESTS.filter(([title]) => FAILING_BODIES.includes(title)))
    assert.deepEqual(judgeRecorded(entry), { class: "confirmed", executed: 1 }, entry[0]);
});

test("P-2.1 an error in a function that the body only hands on as a cleanup is not confirmed", async () => {
  const inBody = (code) => `import { test } from "vitest";\nimport { later } from "./cleanups";\ntest("body", () => {\n${code}\n});\n`;
  for (const source of [
    inBody("  later(() => fails());"),
    inBody("  const db = {\n    close(): Promise<{ a: string }> {\n      fails();\n    },\n  };\n  later(db.close);"),
  ]) assertUnproven(await vitestRun([{ errors: [errorAt(source, "fails(")] }], { source }), /no error of the failed test "body" has its outermost frame in \S+ in the body/);
});

test("P-2.1 a script whose Vitest prints only TAP is unresolved for want of a report, because the source imports from vitest", () => {
  const text = lines("TAP version 13", "1..1", "not ok 1 - test/bug.test.ts # time=3.00ms {", "    1..1", "    not ok 1 - body # time=2.00ms", "}");
  assertUnproven({ cmd: "npm test -- test/bug.test.ts", text, file: VITEST_FILE, source: VITEST_SOURCE }, NO_REPORT);
});

const docker = installFakeDocker(env.root);
const HEADS = { ".": "b".repeat(40) };
const ENVIRONMENT = "e".repeat(64);
let containers = 0;
/** One run of a reviewer's Vitest test, from `runSet` to its receipt, with a stand-in for Docker. */
async function runInContainer({ report, answersPath = true }) {
  const run_id = `i-00000000-0000-0000-0000-${String(++containers).padStart(12, "0")}`;
  const deployment_id = "a".repeat(32);
  const file = "test/bug.test.ts";
  const sha256 = evidenceDigest(Buffer.from(VITEST_SOURCE));
  const content_file = path.join(env.root, `stored-${containers}`);
  write(content_file, VITEST_SOURCE);
  const model = { services: { web: { image: "node" } } };
  const deploy = () => {
    const dir = path.join(env.stateDir, "orbstack", run_id, deployment_id);
    const deployment = { deployment_id, project: "specwf-test", status: "ready", environment_sha256: ENVIRONMENT, overlay: { [file]: sha256 }, source: { heads: HEADS } };
    write(path.join(dir, "deployment.json"), deployment);
    write(path.join(dir, "compose.json"), model);
    write(path.join(dir, "source", file), VITEST_SOURCE);
    return deployment;
  };
  docker.setControl({ model, exec: [
    { when: `web sha256sum -- ${file}`, stdout: `${sha256}  ${file}\n` },
    ...(answersPath ? [{ when: `web readlink -f -- ${file}`, stdout: `${VITEST_FILE}\n` }] : []),
    { when: `vitest run ${file} --reporter=default --reporter=/tmp/sr-node-report-`, ...FAILS },
    ...(report ? [{ when: "/vitest.jsonl", stdout: report }] : []),
  ] });
  const git = (_, [command]) => (command === "rev-parse" ? HEADS["."] : "");
  const [result] = await runSet({
    s: { run_id, repro_container: { service: "web" }, check_timeout_sec: 20, claim_check_ceiling_sec: 20 },
    task: "T-1", target: { heads: HEADS, repos: [{ dir: env.root, head: HEADS["."] }] },
    reps: [{ id: "R-1", file, cmd: VITEST, content_file, content_sha256: sha256 }],
    phase: "validate", attempt: 1, outDir: env.root, store: deploymentStore(env.stateDir), git, deploy, environmentHash: ENVIRONMENT,
  });
  return result;
}

test("P-2.1 the container run adds the reporter, reads its report back, and confirms only a body that failed", async () => {
  const body = await runInContainer({ report: await vitestReport([{ hooks: { beforeEach: "pass" } }]) });
  assert.deepEqual([body.class, body.reason], ["confirmed", undefined]);
  for (const [run, reason] of [
    [{ report: await vitestReport([{ hooks: { beforeEach: "run" } }]) }, /beforeEach hook/],
    [{ report: null }, NO_REPORT],
    [{ report: await vitestReport([{}]), answersPath: false }, /absolute path of the test could not be read/],
  ]) {
    const result = await runInContainer(run);
    assert.equal(result.class, "unresolved");
    assert.match(result.reason, reason);
  }
});

test("P-2.2 a failed Vitest body is confirmed after finished hooks and without any, through each of the reporter's entries", async () => {
  for (const via of ["onFinished", "onTestRunEnd"]) for (const hooks of [{ beforeEach: "pass" }, undefined])
    assertConfirmed({ ...await vitestRun([]), vitestReport: await vitestReport([{ hooks }], via) }, 1);
});

test("P-2.2 a failed Vitest body is confirmed however the source names, writes and awaits it", async () => {
  for (const source of [
    'import { it as check } from "vitest";\ncheck("body", () => { fails(); });\n',
    'import * as V from "vitest";\nV.test.concurrent("body", () => { fails(); });\n',
    'import { ready } from "../src/db";\nconst env = { it: ready };\nit("doesn\'t extend(it)", function () { fails(); });\n',
    'import { test } from "vitest";\ntest.runIf(true).each([[1, () => ")"], [2, null]])("adds %i", (n) => fails(n));\n',
    'import { test } from "vitest"\ntest(`body`, async () => {\n  const load = () => open(/["(]/)\n  const db = load() ? open(1) : open(2)\n  if (db) {\n    fails()\n  }\n})\n',
    'import { test, vi } from "vitest";\ntest("body", async () => { await vi.waitFor(() => { fails(); }); });\n',
  ]) assertConfirmed(await vitestRun([{ errors: [errorAt(source, "fails(")] }], { source }), 1);
});

test("P-2.2 a Vitest pass is credited only when the reviewer's own file has a passed test and no failed one", async () => {
  const passed = { state: "pass", hooks: { beforeEach: "pass" } };
  const fixRun = async (tests) => classifyRun(await vitestRun(tests, { phase: "fix", answer: PASSES }));
  assert.deepEqual(await fixRun([passed]), { class: "passed", executed: 1 });
  for (const [tests, reason] of [
    [[{ ...passed, file: "/repo/other/test/bug.test.ts" }], /holds no test/],
    [[{ state: "skip" }], /no passed test/],
    [[{ ...passed, fails: true }], /no passed test/],
    [[{ ...passed, hooks: { beforeEach: "run" } }], /no passed test/],
    [[passed, { title: "other" }], /failed test: "other"/],
  ]) {
    const result = await fixRun(tests);
    assert.deepEqual(creditOf(result), NOT_CREDITED);
    assert.match(result.reason, reason);
  }
});

test("P-2.3 a Vitest run without the tracker's complete report is unresolved, failing and passing", async () => {
  assert.equal(vitestReportFlags("npm test", "/tmp/r"), null);
  const complete = await vitestReport([{}]);
  const json = (failed) => JSON.stringify({ numTotalTests: 1, numPassedTests: 1 - failed, numFailedTests: failed, success: !failed, testResults: [] });
  for (const [cmd, failing, passing, vitestReport] of [
    ["npm test", FAILS.stdout, PASSES.stdout],
    [VITEST, FAILS.stdout, PASSES.stdout],
    [`${VITEST} --reporter=json`, json(1), json(0)],
    ["npm --silent test", json(1), json(0)],
    [VITEST, FAILS.stdout, PASSES.stdout, complete.replace('{"end":true}\n', "")],
  ]) {
    const run = { cmd, vitestReport, file: VITEST_FILE, source: 'test("body", () => {});\n' };
    assertUnproven({ ...run, text: failing }, NO_REPORT);
    assertUnproven({ ...run, phase: "fix", exit: 0, text: passing }, NO_REPORT);
  }
});

const PYTEST = "pytest test_x.py";
const PYTEST_TEST = { cmd: PYTEST, file: "/private/tmp/claude-501/s/523655832053/scratchpad/pt/test_x.py", source: recorded("test_x.py") };
const NO_FRAME = /no failed test has a printed frame in its own function/;
/** A recorded output as the runner prints it when only the given one of its two tests runs. */
const onlyPytest = (output, kept, other) => output.replace(new RegExp(`^_+ ${other} _+\\n[^]*?(?=^_+ [AB]\\.|^=)`, "m"), "")
  .replace(new RegExp(`^FAILED \\S+::${other.replace(".", "::")} .*\\n`, "m"), "").replace("2 failed", "1 failed");
const phpunitCase = (output, test) => new RegExp(`^\\d\\) \\w+::${test}\\n[^]*?(?=\\n\\d\\) |\\nFAILURES!)`, "m").exec(output)[0].replace(/^\d/, "1");
const onlyPhpunit = (output, test) => lines("There was 1 failure:", "", phpunitCase(output, test), "FAILURES!", "Tests: 1, Assertions: 1, Failures: 1.");

test("P-3.1 a unittest case whose setUp raises is not confirmed under pytest, started directly or by a script", () => {
  for (const form of ["long", "short"]) {
    const text = onlyPytest(recorded(`pytest-${form}.txt`), "A.test_a", "B.test_b");
    assert.match(text, /A\.test_a/);
    assert.doesNotMatch(text, /test_b/);
    for (const cmd of [PYTEST, "make test"]) assertUnproven({ ...PYTEST_TEST, cmd, text }, NO_FRAME);
  }
});

test("P-3.1 a failing body is not confirmed when pytest prints no frame of it", () => {
  for (const form of ["line", "no"]) assertUnproven({ ...PYTEST_TEST, text: recorded(`pytest-${form}.txt`) }, NO_FRAME);
});

test("P-3.1 a cleanup that the body registers as a lambda does not confirm a unittest case", () => {
  const source = lines("import unittest", "", "", "class C(unittest.TestCase):", "    def test_cleanup(self):", '        self.addCleanup(lambda: self.fail("late"))');
  const heading = ["=================================== FAILURES ===================================", "________________________________ C.test_cleanup ________________________________"];
  for (const frames of [
    ["test_x.py:6: in <lambda>", '    self.addCleanup(lambda: self.fail("late"))', "E   AssertionError: late"],
    ["", '>   self.addCleanup(lambda: self.fail("late"))', "E   AssertionError: late", "", "test_x.py:6: AssertionError"],
  ]) assertUnproven({ ...PYTEST_TEST, source, text: lines(...heading, ...frames, "=========================== short test summary info ============================",
    "FAILED test_x.py::C::test_cleanup - AssertionError: late", "1 failed in 0.01s") }, NO_FRAME);
});

const PHPUNIT_TESTS = [
  { output: recorded("phpunit9.txt"), cmd: "vendor/bin/phpunit Bug9Test.php", file: "/private/tmp/claude-501/s/523655832053/scratchpad/pu/Bug9Test.php", source: recorded("Bug9Test.php") },
  { output: recorded("phpunit12.txt"), cmd: "vendor/bin/phpunit BugTest.php", file: "/t/BugTest.php", source: recorded("BugTest.php") },
];

test("P-3.2 a PHPUnit test whose setUp fails an assertion in a helper is not confirmed", () => {
  for (const { output, ...run } of PHPUNIT_TESTS) assertUnproven({ ...run, text: onlyPhpunit(output, "testHooked") }, NO_FRAME);
});

const CLOSURES = {
  cmd: "vendor/bin/phpunit CTest.php", file: "/t/CTest.php",
  source: lines("<?php", "final class CTest extends PHPUnit\\Framework\\TestCase", "{", "    private $cleanups = [];", "", "    protected function tearDown(): void", "    {",
    "        foreach ($this->cleanups as $cleanup) $cleanup();", "    }", "", "    public function testCleanup(): void", "    {", "        $this->cleanups[] = function (): void {",
    "            self::assertSame(1, 2);", "        };", "        self::assertSame(1, 1);", "    }", "", "    public function testMapped(): void", "    {",
    "        self::assertSame([1], array_map(fn ($n) => $n + 1, [1]));", "    }", "}"),
};
const closureFailure = (test, ...frames) => lines("There was 1 failure:", "", `1) CTest::${test}`, "Failed asserting that 2 is identical to 1.", "", ...frames, "",
  "FAILURES!", "Tests: 1, Assertions: 2, Failures: 1.");

test("P-3.2 a closure of the body that tearDown runs does not confirm a PHPUnit test", () => {
  assertUnproven({ ...CLOSURES, text: closureFailure("testCleanup", "/t/CTest.php:14", "/t/CTest.php:8") }, NO_FRAME);
});

test("P-3.3 the frame of Composer's launcher on PHP 7 does not change how a PHPUnit failure is judged", () => {
  const launcher = "phpvfscomposer:///app/vendor/phpunit/phpunit/phpunit:106";
  assertConfirmed({ ...CLOSURES, text: closureFailure("testMapped", "/t/RowChecks.php:6", "/t/CTest.php:21", launcher) }, 1);
  assertUnproven({ ...CLOSURES, text: closureFailure("testCleanup", "/t/CTest.php:14", "/t/CTest.php:8", launcher) }, NO_FRAME);
});

test("P-3.3 a failing assertion with a lambda or an arrow function in it is confirmed", () => {
  assertConfirmed({ ...CLOSURES, text: closureFailure("testMapped", "/t/CTest.php:21") }, 1);
  const source = lines("def test_sorted():", "    assert sorted([1, 2], key=lambda n: -n) == [1, 2]");
  const text = lines("=================================== FAILURES ===================================", "_________________________________ test_sorted __________________________________", "",
    "    def test_sorted():", ">       assert sorted([1, 2], key=lambda n: -n) == [1, 2]", "E       assert [2, 1] == [1, 2]", "", "test_x.py:2: AssertionError", "1 failed in 0.01s");
  assertConfirmed({ ...PYTEST_TEST, source, text }, 1);
});

test("P-3.3 a failing body is confirmed under pytest and PHPUnit, alone and beside a failed setUp", () => {
  for (const form of ["long", "short"]) {
    const output = recorded(`pytest-${form}.txt`);
    assertConfirmed({ ...PYTEST_TEST, text: onlyPytest(output, "B.test_b", "A.test_a") }, 1);
    assertConfirmed({ ...PYTEST_TEST, text: output }, 2);
  }
  for (const { output, ...run } of PHPUNIT_TESTS) {
    assertConfirmed({ ...run, text: onlyPhpunit(output, "testBody") }, 1);
    assertConfirmed({ ...run, text: output }, 2);
  }
});

test("P-3.3 a failing PHPUnit body after a heredoc that holds PHP code is confirmed", () => {
  const source = lines("<?php", "final class HTest extends PHPUnit\\Framework\\TestCase", "{", "    public function testBody(): void", "    {", "        $empty = <<<EOT", "EOT;",
    "        $code = <<<'EOT'", "// it's generated", "function setUp() {", "EOT;", "        self::assertSame($empty, $code);", "    }", "}");
  const text = lines("There was 1 failure:", "", "1) HTest::testBody", "Failed asserting that two strings are identical.", "--- Expected", "+++ Actual", "@@ @@", "-''",
    "+'// it's generated", "+function setUp() {'", "", "/t/HTest.php:12", "", "FAILURES!", "Tests: 1, Assertions: 1, Failures: 1.");
  assertConfirmed({ cmd: "vendor/bin/phpunit HTest.php", file: "/t/HTest.php", source, text }, 1);
});

test("P-3.3 a failing body with parameters or a data set is confirmed", () => {
  const pytest = lines("=================================== FAILURES ===================================",
    "________________________________ test_p[a b.c-2] ________________________________", "test_x.py:6: in test_p", "    assert a == 1", "E   assert 2 == 1",
    "=========================== short test summary info ============================", "FAILED test_x.py::test_p[a b.c-2] - assert 2 == 1", "1 failed in 0.01s");
  const source = lines("import pytest", '@pytest.mark.parametrize("a", [2])', "def test_p(", "    a,", "):", "    assert a == 1");
  assertConfirmed({ ...PYTEST_TEST, source, text: pytest }, 1);
  const { output, ...run } = PHPUNIT_TESTS[1];
  for (const dataSet of ['testBody with data set "two" (2)', "testBody with data set #0 (3)", "testBody@two with data (2)", "testBody#0 with data (3)"])
    assertConfirmed({ ...run, text: onlyPhpunit(output, "testBody").replace("testBody", dataSet) }, 1);
});

test("P-3.3 a frame of another file with the same path ending confirms nothing", () => {
  const { output, ...php } = PHPUNIT_TESTS[1];
  const pytest = onlyPytest(recorded("pytest-short.txt"), "B.test_b", "A.test_a");
  assertUnproven({ ...php, text: onlyPhpunit(output, "testBody").replace("/t/BugTest.php", "/other/t/BugTest.php") }, NO_FRAME);
  assertUnproven({ ...PYTEST_TEST, file: "/work/pkg/test_x.py", text: pytest.replaceAll("test_x.py:", "pkg/test_x.py:") }, NO_FRAME);
});

test("P-3.3 a frame in the body of a test that was expected to fail, or that is only risky, confirms no other test", () => {
  const xfail = lines("=================================== FAILURES ===================================",
    "___________________________________ A.test_a ___________________________________", "test_x.py:8: in setUp", "    connect()", "E   RuntimeError: db down",
    "================================== XFAILURES ===================================",
    "___________________________________ B.test_b ___________________________________", "test_x.py:15: in test_b", "    self.assertEqual(1, 2)", "E   AssertionError: 1 != 2",
    "=========================== short test summary info ============================", "XFAIL test_x.py::B::test_b", "1 failed, 1 xfailed in 0.02s");
  assertUnproven({ ...PYTEST_TEST, text: xfail }, NO_FRAME);
  const { output, ...run } = PHPUNIT_TESTS[1];
  const risky = lines("There was 1 failure:", "", phpunitCase(output, "testHooked"), "--", "", "There was 1 risky test:", "", phpunitCase(output, "testBody"),
    "FAILURES!", "Tests: 2, Assertions: 1, Failures: 1, Risky: 1.");
  assertUnproven({ ...run, text: risky }, NO_FRAME);
});

test("P-4.1 closing lines that disagree prove nothing in either phase, and the reason names the disagreement", () => {
  const { output, ...php } = PHPUNIT_TESTS[1];
  for (const [run, exit, one, two] of [
    [PYTEST_TEST, 0, "web | 1 failed in 0.02s\n", "1 passed in 0.03s\n"],
    [PYTEST_TEST, 1, "web | 1 passed in 0.03s\n", onlyPytest(recorded("pytest-short.txt"), "B.test_b", "A.test_a")],
    [php, 0, "[2/2] Tests: 1, Assertions: 0, Skipped: 1.\n", "OK (1 test, 1 assertion)\n"],
    [php, 1, "[2/2] OK (1 test, 1 assertion)\n", onlyPhpunit(output, "testBody")],
  ]) for (const phase of ["validate", "fix"]) for (const text of [one + two, two + one])
    assertUnproven({ ...run, exit, phase, text }, /closing lines .* disagree/);
});
