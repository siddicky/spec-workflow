import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { TRACKER_ROOT, cleanChildEnv, initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { failureSignatures } from "../bin/check-delta.mjs";
import { runTwins } from "../bin/twin-run.mjs";
import { readJUnit, twinRunner } from "../server/test-reports.mjs";

const T = setupTestEnv("rt-twin-refusals-");
after(T.cleanup);

const FIXTURE = fs.readFileSync(path.join(TRACKER_ROOT, "test", "fixtures", "junit", "vitest.xml"), "utf8");
const BIN = path.join(T.root, "bin");
const PATH_ENV = [BIN, path.dirname(process.execPath), process.env.PATH].join(path.delimiter);
const program = (name, body) => {
  fs.mkdirSync(BIN, { recursive: true });
  fs.writeFileSync(path.join(BIN, name), body, { mode: 0o755 });
};

const testcase = (attributes, child = "") => `<testcase ${attributes}>${child}</testcase>`;
const report = (...cases) => `<?xml version="1.0"?>\n<testsuites><testsuite name="s">${cases.join("")}</testsuite></testsuites>\n`;
const vitestCase = (name, child) => testcase(`classname="a.test.mjs" name="${name}"`, child);
const FAILURE = '<failure message="expected 5 to be 4">AssertionError</failure>';

const [healthySuite, brokenSuite] = [FIXTURE.replace(/<failure[\s\S]*?<\/failure>/g, ""), FIXTURE];
const loadedB = healthySuite.replace('name="b.test.mjs" time="0">\n', 'name="gives b" time="0">\n');
const unloadedB = healthySuite.slice(0, healthySuite.indexOf('<testsuite name="b.test.mjs"')) + brokenSuite.slice(brokenSuite.indexOf('<testsuite name="b.test.mjs"'));

const phpCase = (name, child) => testcase(`file="/app/tests/ATest.php" classname="Tests.ATest" name="${name}"`, child);
const pyCase = (classname, name, child) => testcase(`classname="${classname}" name="${name}"`, child);
const FAKE_LOG = "Tests  1 failed, 2 passed\n✕ gives 4\n";
const VITEST_OK = " Test Files  1 passed (1)\n      Tests  2 passed (2)\n";
const OLD_FAILURE = " FAIL  a.test.mjs > gives 3\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)\n";
const SKIPS = "<skipped/>";
// Per test file, the [title, child] pairs of the control's report and of the patched run's.
const COMPARED = {
  "new.test.mjs": [[["ok"]], [["ok"], ["gives 4", FAILURE]]],
  "skipped.test.mjs": [[["gives 4", SKIPS], ["ok"]], [["gives 4", FAILURE], ["ok"]]],
  "twice.test.mjs": [[["gives 4"], ["gives 4", SKIPS]], [["gives 4"], ["gives 4", FAILURE]]],
  "more.test.mjs": [[["gives 4"], ["ok"]], [["gives 4"], ["gives 4", FAILURE], ["ok"]]],
  "old.test.mjs": [[["gives 3", FAILURE], ["ok"]], [["gives 3", FAILURE], ["ok"]]],
  "old-and-new.test.mjs": [[["gives 3", FAILURE], ["ok"]], [["gives 3", FAILURE], ["ok", FAILURE]]],
};
const comparedRun = (cases) => {
  const failed = cases.some(([, child]) => child === FAILURE);
  return { exit: failed ? 1 : 0, console: failed ? OLD_FAILURE : VITEST_OK, xml: report(...cases.map(([title, child]) => vitestCase(title, child))) };
};

// What each stand-in program does for src/answer.txt "4" (the lane's code) and for any other answer (the wrong one).
const RUNS = {
  "vitest value.test.mjs": {
    right: { exit: 0, console: VITEST_OK, xml: report(vitestCase("gives 4"), vitestCase("ok")) },
    wrong: { exit: 1, console: FAKE_LOG, xml: report(vitestCase("gives 4", FAILURE), vitestCase("ok")) },
  },
  "vitest weak.test.mjs": {
    right: { exit: 0, console: VITEST_OK, xml: report(vitestCase("is a number"), vitestCase("ok")) },
    wrong: { exit: 0, console: VITEST_OK, xml: report(vitestCase("is a number"), vitestCase("ok")) },
  },
  "vitest load.test.mjs": { right: { exit: 0, console: VITEST_OK, xml: loadedB }, wrong: { exit: 1, console: FAKE_LOG, xml: unloadedB } },
  "vitest silent.test.mjs": {
    right: { exit: 0, console: VITEST_OK, xml: report(vitestCase("gives 4")) },
    wrong: { exit: 1, console: FAKE_LOG, xml: null },
  },
  "vitest cut.test.mjs": {
    right: { exit: 0, console: VITEST_OK, xml: report(vitestCase("gives 4")) },
    wrong: { exit: 1, console: FAKE_LOG, xml: report(vitestCase("gives 4", FAILURE)).slice(0, -20) },
  },
  ...Object.fromEntries(Object.entries(COMPARED).map(([file, [right, wrong]]) => [`vitest ${file}`, { right: comparedRun(right), wrong: comparedRun(wrong) }])),
  phpunit: {
    right: { exit: 0, console: "OK (2 tests, 2 assertions)\n", xml: report(phpCase("gives4"), phpCase("ok")) },
    wrong: { exit: 2, console: FAKE_LOG, xml: report(phpCase("gives4", '<error type="ParseError">syntax error</error>'), phpCase("ok")) },
  },
  pytest: {
    right: { exit: 0, console: "===== 2 passed in 0.01s =====\n", xml: report(pyCase("a", "test_gives_4"), pyCase("a", "test_ok")) },
    wrong: { exit: 2, console: FAKE_LOG, xml: report(pyCase("", "a", '<error message="collection failure">SyntaxError</error>')) },
  },
};
const STAND_IN = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const name = require("node:path").basename(process.argv[1]);
const runs = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(T.root, "runs.json"))}, "utf8"));
const run = (runs[name + " " + args.find((a) => a.endsWith(".test.mjs"))] ?? runs[name])[fs.readFileSync("src/answer.txt", "utf8").trim() === "4" ? "right" : "wrong"];
const at = args.findIndex((a) => a === "--log-junit");
const file = at >= 0 ? args[at + 1] : args.map((a) => a.match(/^--(?:outputFile\\.junit|junitxml)=(.+)$/)?.[1]).find(Boolean);
if (run.xml !== null) fs.writeFileSync(file, run.xml);
process.stdout.write(run.console);
process.exitCode = run.exit;
`;
fs.writeFileSync(path.join(T.root, "runs.json"), JSON.stringify(RUNS));
for (const name of ["vitest", "phpunit", "pytest"]) program(name, STAND_IN);
for (const name of ["npm", "make"]) program(name, "#!/bin/sh\nexec node --test test/calc.test.mjs\n");

const CALC = "export const four = () => 4;\nexport const label = () => \"four\";\n";
const CALC_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/calc.mjs";
test("gives 4", () => assert.equal(four(), 4));
test("ok", () => assert.ok(true));
`;
let laneNo = 0;
function makeLane(files) {
  const root = path.join(T.root, `case-${++laneNo}`);
  const repo = initGitRepo(path.join(root, "repo"), { "src/calc.mjs": CALC, "test/calc.test.mjs": CALC_TEST, "src/answer.txt": "4\n", ".gitignore": "cache/\n", ...files });
  const worktree = path.join(root, "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  const dir = path.join(root, "twins");
  fs.mkdirSync(dir);
  return { root, repo: repo.dir, git: repo.git, worktree, headSha: repo.head(), dir, outDir: path.join(root, "out") };
}
const FOUR_IS_FIVE = { file: "src/calc.mjs", before: "=> 4;", after: "=> 5;" };
const ANSWER_IS_FIVE = { file: "src/answer.txt", before: "4", after: "5" };
const CHECK = "node --test test/calc.test.mjs";

async function run(lane, twins, options = {}) {
  const listed = twins.map(({ pin, edits, text, cmd = CHECK, files = ["src"] }) => {
    const content = text ?? (edits && JSON.stringify({ edits }));
    if (content !== undefined) fs.writeFileSync(path.join(lane.dir, `${pin}.json`), content);
    return { pin, ac: "AC-1", wrong_answer: "returns 5", cmd, files };
  });
  const checks = [...new Set(listed.map((t) => t.cmd))].map((cmd) => ({ ac: "AC-1", cmd, check_kind: "behavioral_test" }));
  const rows = await runTwins({ ...lane, twins: listed, checks, pathEnv: PATH_ENV, checkTimeoutSec: 60, setupTimeoutSec: 60, ...options });
  assert.deepEqual(rows.map((row) => row.pin), listed.map((t) => t.pin));
  for (const [i, row] of rows.entries()) {
    assert.equal(row.cmd, listed[i].cmd);
    assert.equal(row.head_sha, lane.headSha);
  }
  return Object.fromEntries(rows.map((row) => [row.pin, row]));
}
const assertRow = (row, outcome, reason) => {
  assert.equal(row.outcome, outcome, `${row.pin}: ${row.reason}`);
  if (reason) assert.match(row.reason, reason);
};

test("P-4.1 a twin file that is missing, unreadable or changes nothing is refused before any check runs", async () => {
  const marker = path.join(T.root, "p41-ran");
  const lane = makeLane({ "src/twice.mjs": "// again again\n" });
  const cmd = `touch ${marker} && ${CHECK}`;
  const rows = await run(lane, [
    { pin: "missing", cmd },
    { pin: "not-json", cmd, text: "{ edits: 5" },
    { pin: "empty", cmd, edits: [] },
    { pin: "same", cmd, edits: [{ file: "src/calc.mjs", before: "4", after: "4" }] },
    { pin: "absent", cmd, edits: [{ file: "src/calc.mjs", before: "=> 7;", after: "=> 5;" }] },
    { pin: "twice", cmd, edits: [{ file: "src/twice.mjs", before: "again", after: "once" }] },
    { pin: "undone", cmd, edits: [FOUR_IS_FIVE, { file: "src/calc.mjs", before: "=> 5;", after: "=> 4;" }] },
    { pin: "used-up", cmd, edits: [FOUR_IS_FIVE, FOUR_IS_FIVE] },
  ]);
  assertRow(rows.missing, "refused", /missing/);
  assertRow(rows["not-json"], "refused", /not JSON/);
  assertRow(rows.empty, "refused", /no edit/);
  assertRow(rows.same, "refused", /no edit that changes something/);
  assertRow(rows.absent, "refused", /not found/);
  assertRow(rows.twice, "refused", /more than once/);
  assertRow(rows.undone, "refused", /change nothing/);
  assertRow(rows["used-up"], "refused", /edit 2: before is not found/);
  assert.equal(fs.existsSync(marker), false);
  for (const row of Object.values(rows)) assert.deepEqual([row.control_log, row.log, row.confirm_log], [null, null, null]);
});

test("P-4.2 a twin may only edit production files that decide nothing about the check", async () => {
  const target = "// colour: right\n";
  const lane = makeLane({
    "src/near.mjs": target,
    "src/deploy.sh": "#!/bin/sh\n# colour: right\n",
    "lib/unlisted.mjs": target,
    "test/found.test.mjs": `${target}import test from "node:test";\ntest("found", () => {});\n`,
    "scripts/named.mjs": target,
    "scripts/check.mjs": target,
    "scripts/recipe.mjs": target,
    "package.json": JSON.stringify({ name: "x", description: "colour: right", scripts: { test: "node scripts/check.mjs" } }),
    Makefile: "# colour: right\ncheck:\n\t@node scripts/recipe.mjs\n",
    ".claude/specs/x.md": "colour: right\n",
  });
  fs.symlinkSync("near.mjs", path.join(lane.worktree, "src", "link.mjs"));
  const inLane = (...args) => assert.equal(spawnSync("git", ["-C", lane.worktree, ...args], { env: cleanChildEnv() }).status, 0);
  inLane("add", "src/link.mjs");
  inLane("commit", "-qm", "link");
  lane.headSha = spawnSync("git", ["-C", lane.worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(lane.worktree, "src", "untracked.mjs"), target);
  fs.writeFileSync(path.join(lane.root, "outside"), target);

  const cases = [
    ["found-test", "test/found.test.mjs", "node --test", /is a test file/],
    ["named-script", "scripts/named.mjs", `node scripts/named.mjs && ${CHECK}`, /named by a check/],
    ["package", "package.json", "npm test", /says how checks run/],
    ["makefile", "Makefile", "make check", /says how checks run/],
    ["unlisted", "lib/unlisted.mjs", CHECK, /not among the files this twin may edit/, ["src", "src/near.mjs"]],
    ["npm-script", "scripts/check.mjs", "npm test", /stands in package\.json/],
    ["recipe", "scripts/recipe.mjs", "make check", /stands in Makefile/],
    ["claude", ".claude/specs/x.md", CHECK, /under \.claude\//],
    ["outside", "../outside", CHECK, /leaves the repo/],
    ["absolute", path.join(lane.worktree, "src/near.mjs"), CHECK, /absolute path/],
    ["untracked", "src/untracked.mjs", CHECK, /not a regular file tracked/],
    ["link", "src/link.mjs", CHECK, /symbolic link/],
  ];
  const change = (file) => [{ file, before: "colour: right", after: "colour: wrong" }];
  const twins = cases.flatMap(([pin, file, cmd, , files = [file, "src/near.mjs"]]) => [
    { pin, cmd, files, edits: change(file) },
    { pin: `${pin}-near`, cmd, files, edits: change("src/near.mjs") },
  ]);
  const rows = await run(lane, [...twins, { pin: "shell-script", files: ["src/deploy.sh"], edits: change("src/deploy.sh") }]);
  for (const [pin, , , reason] of cases) {
    assertRow(rows[pin], "refused", reason);
    assert.equal(rows[pin].control_log, null);
    assertRow(rows[`${pin}-near`], "accepted");
    assert.ok(fs.existsSync(rows[`${pin}-near`].log), pin);
  }
  assertRow(rows["shell-script"], "accepted");
});

test("P-4.2 every file that says how checks run is refused, and so is a file a setup command names", async () => {
  const names = ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "composer.lock", "web/Makefile", "GNUmakefile", "justfile",
    "composer.json", "pyproject.toml", "setup.cfg", "tox.ini", "pytest.ini", "py/conftest.py", "Cargo.toml", "go.mod", "phpunit.xml", "phpunit.xml.dist",
    ".mocharc.cjs", ".babelrc", ".babelrc.json", ".rspec", "Rakefile", "pom.xml", "build.gradle", "build.gradle.kts", "web/vitest.config.ts", "tsconfig.json", "tsconfig.build.json"];
  const lane = makeLane({ ...Object.fromEntries(names.map((name) => [name, "right\n"])), "tools/prepare.sh": "right\n", "web/gen/build.mjs": "right\n" });
  const twins = [...names, "tools/prepare.sh", "web/gen/build.mjs"].map((file, i) => ({ pin: `f${i}`, files: ["."], edits: [{ file, before: "right", after: "wrong" }] }));
  const rows = Object.values(await run(lane, twins, { setup: ["sh tools/prepare.sh", "cd web && node gen/build.mjs"] }));
  for (const [i, name] of names.entries()) assertRow(rows[i], "refused", new RegExp(`^${name.replaceAll(".", "\\.")} says how checks run`));
  for (const row of rows.slice(names.length)) assertRow(row, "refused", /named by a check or setup command/);
});

test("P-4.3 a Node run in which no assertion failed anew proves nothing", async () => {
  const lane = makeLane({
    "test/broken.test.mjs": CALC_TEST.replace("four(), 4)", "four(), 6)"),
    "test/guarded.test.mjs": `import test from "node:test";\nimport { four } from "../src/calc.mjs";\nif (four() === 4) test("only when right", () => {});\n`,
  });
  const rows = await run(lane, [
    { pin: "syntax", edits: [{ file: "src/calc.mjs", before: "() => 4;", after: "() => ;" }] },
    { pin: "import", edits: [{ file: "src/calc.mjs", before: "export const four", after: 'import "./nope.mjs";\nexport const four' }] },
    { pin: "hang", edits: [{ file: "src/calc.mjs", before: "() => 4;", after: "() => { for (;;) {} };" }] },
    { pin: "no-test", cmd: CHECK.replace("--test", "--test --test-name-pattern=nothing-has-this-name"), edits: [FOUR_IS_FIVE] },
    { pin: "no-test-left", cmd: "node --test test/guarded.test.mjs", edits: [FOUR_IS_FIVE] },
    { pin: "red-before", cmd: "node --test test/broken.test.mjs", edits: [FOUR_IS_FIVE] },
    { pin: "no-report", cmd: "go test ./...", edits: [FOUR_IS_FIVE] },
  ], { checkTimeoutSec: 8 });
  assertRow(rows.syntax, "unchecked", /did not load/);
  assertRow(rows.import, "unchecked", /did not load/);
  assertRow(rows.hang, "unchecked", /timed out/);
  assertRow(rows["no-test"], "unchecked", /control run/);
  assertRow(rows["no-test-left"], "unchecked", /ran no test/);
  assertRow(rows["red-before"], "unchecked", /^the check does not pass without the wrong answer: control run/);
  assertRow(rows["no-report"], "unchecked", /no test report/);
  assert.equal(rows["red-before"].log, null);
  for (const pin of ["syntax", "import", "hang", "no-test-left"]) assert.ok(fs.existsSync(rows[pin].control_log) && fs.existsSync(rows[pin].log), pin);
});

test("P-4.3 a module that does not load inside a test body proves nothing, while a wrong value or a runtime error there rejects", async () => {
  const lazyTest = (load) => `import test from "node:test";
import assert from "node:assert/strict";
test("gives 4", async () => {
  const { four } = await ${load};
  assert.equal(four(), 4);
});
`;
  const lane = makeLane({
    "test/lazy.test.mjs": lazyTest('import("../src/calc.mjs")'),
    "test/wrapped.test.mjs": lazyTest('import("../src/calc.mjs").catch((cause) => { throw new Error("calc is not available", { cause }); })'),
  });
  const commands = {
    lazy: "node --test test/lazy.test.mjs",
    "one-process": "node --test --test-isolation=none test/lazy.test.mjs",
    wrapped: "node --test test/wrapped.test.mjs",
  };
  const edits = {
    syntax: { ...FOUR_IS_FIVE, after: "=> ;" },
    missing: { file: "src/calc.mjs", before: "export const four = () => 4;", after: 'export { four } from "./nope.mjs";' },
    value: FOUR_IS_FIVE,
    runtime: { ...FOUR_IS_FIVE, after: "=> null.four;" },
  };
  const rows = await run(lane, Object.entries(commands).flatMap(([name, cmd]) =>
    Object.entries(edits).map(([kind, edit]) => ({ pin: `${name}-${kind}`, cmd, edits: [edit] }))));
  for (const name of Object.keys(commands)) {
    for (const kind of ["syntax", "missing"]) {
      assertRow(rows[`${name}-${kind}`], "unchecked", /must make an assertion fail/);
      assert.deepEqual(rows[`${name}-${kind}`].failed_tests, []);
    }
    for (const kind of ["value", "runtime"]) {
      assertRow(rows[`${name}-${kind}`], "rejected");
      assert.match(rows[`${name}-${kind}`].failed_tests[0], /gives 4$/);
    }
  }
});

test("P-4.3 a check that exits 0 when only a hook ran proves nothing", async () => {
  const lane = makeLane({
    "test/hook.test.mjs": `import test, { beforeEach } from "node:test";
import { four } from "../src/calc.mjs";
beforeEach(() => { if (four() !== 4) throw new Error("fixture setup failed"); });
test("needs the fixture", () => {});
`,
  });
  const { hook } = await run(lane, [{ pin: "hook", cmd: "node --test test/hook.test.mjs || true", edits: [FOUR_IS_FIVE] }]);
  assertRow(hook, "unchecked", /ran no test/);
  assert.deepEqual(hook.failed_tests, []);
});

test("P-4.3 a JUnit report without a newly failed assertion proves nothing, whatever the console prints", async () => {
  const lane = makeLane({});
  const rows = await run(lane, [
    { pin: "unloaded", cmd: "vitest run load.test.mjs", edits: [ANSWER_IS_FIVE] },
    { pin: "php-error", cmd: "phpunit", edits: [ANSWER_IS_FIVE] },
    { pin: "py-collection", cmd: "pytest", edits: [ANSWER_IS_FIVE] },
    { pin: "no-report", cmd: "vitest run silent.test.mjs", edits: [ANSWER_IS_FIVE] },
    { pin: "cut-report", cmd: "vitest run cut.test.mjs", edits: [ANSWER_IS_FIVE] },
  ]);
  assertRow(rows.unloaded, "unchecked", /new, skipped or unclear in the control run: b\.test\.mjs/);
  assertRow(rows["php-error"], "unchecked", /must make an assertion fail/);
  assertRow(rows["py-collection"], "unchecked", /must make an assertion fail/);
  assertRow(rows["no-report"], "unchecked", /no readable report/);
  assertRow(rows["cut-report"], "unchecked", /no readable report/);
  for (const row of Object.values(rows)) {
    assert.match(fs.readFileSync(row.log, "utf8"), /1 failed, 2 passed\n✕ gives 4/);
    assert.deepEqual(row.failed_tests, []);
  }
});

test("P-4.3 a failed test that is new, skipped or unclear in the control proves nothing", async () => {
  const pins = ["new", "skipped", "twice", "more"];
  const rows = await run(makeLane({}), pins.map((pin) => ({ pin, cmd: `vitest run ${pin}.test.mjs`, edits: [ANSWER_IS_FIVE] })));
  for (const pin of pins) assertRow(rows[pin], "unchecked", /new, skipped or unclear in the control run: a\.test\.mjs \| gives 4/);
});

test("P-4.3 a check that passes on its baseline failures rejects only by a test that did not fail before", async () => {
  const log = path.join(T.root, "baseline.log");
  fs.writeFileSync(log, OLD_FAILURE);
  const pins = ["old", "old-and-new"];
  const checks = pins.map((pin) => ({ ac: "AC-1", cmd: `vitest run ${pin}.test.mjs`, check_kind: "behavioral_test", delta_of: 0, baseline_sigs: failureSignatures(log) }));
  const rows = await run(makeLane({}), pins.map((pin, i) => ({ pin, cmd: checks[i].cmd, edits: [ANSWER_IS_FIVE] })), { checks });
  assertRow(rows.old, "accepted", /also fails without it/);
  assertRow(rows["old-and-new"], "rejected");
  assert.deepEqual(rows["old-and-new"].failed_tests, ["a.test.mjs | ok"]);
});

test("P-4.3 a check that does not pass again once the edits are out proves nothing", async () => {
  const counter = path.join(T.root, "outside-counter");
  const once = `import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
test("first run only", () => {
  fs.appendFileSync(${JSON.stringify(counter)}, "x");
  assert.equal(fs.readFileSync(${JSON.stringify(counter)}, "utf8"), "x");
});
`;
  const rows = await run(makeLane({ "test/once.test.mjs": once }), [{ pin: "once", cmd: "node --test test/once.test.mjs", edits: [FOUR_IS_FIVE] }]);
  assertRow(rows.once, "unchecked", /^the check does not pass again without the wrong answer/);
  assert.deepEqual(rows.once.failed_tests, []);
  assert.ok(fs.existsSync(rows.once.confirm_log));
});

test("P-4.3 a test of the same title in another file does not vouch for the one that fails", async () => {
  const titled = (when) => `import test from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/calc.mjs";
if (four() ${when} 4) test("gives 4", () => assert.equal(four(), 4));
test("ok", () => {});
`;
  const lane = makeLane({ "test/a.test.mjs": titled("==="), "test/b.test.mjs": titled("!==") });
  const rows = await run(lane, [{ pin: "moved", cmd: "node --test test/a.test.mjs test/b.test.mjs", edits: [FOUR_IS_FIVE] }]);
  assertRow(rows.moved, "unchecked", /new, skipped or unclear in the control run: test\/b\.test\.mjs:4:/);
});

test("P-4.5 twinRunner names the report of each runner, and nothing for a command flags cannot be appended to", () => {
  const vitest = ["--reporter=default", "--reporter=junit", "--outputFile.junit=/r/x.xml"];
  const php = ["--log-junit", "/r/x.xml"];
  const junit = [
    ...["vitest run a.test.ts", "npx vitest run a.test.ts", "pnpm vitest run a.test.ts", "pnpm exec vitest run a.test.ts", "yarn vitest run a.test.ts", "bunx vitest run a.test.ts", "encore test a.test.ts"].map((cmd) => [cmd, vitest]),
    ...["phpunit tests/ATest.php", "vendor/bin/phpunit", "vendor/bin/pest", "php artisan test --filter Example"].map((cmd) => [cmd, php]),
    ["pytest a.py", ["--junitxml=/r/x.xml"]],
  ];
  for (const [cmd, flags] of junit) {
    for (const line of [cmd, `SR_REPO=web ${cmd}`, `cd web && ${cmd}`, `SR_REPO=web cd web && CI=1 ${cmd}`]) {
      const runner = twinRunner(line);
      assert.equal(runner?.kind, "junit", line);
      assert.deepEqual(runner.flags("/r/x.xml"), flags, line);
    }
  }
  for (const cmd of ["node --test a.test.mjs", "npm test", "npm run check", "pnpm test", "yarn test", "bun run test", "make check", "just check"])
    assert.deepEqual(twinRunner(cmd), { kind: "node" }, cmd);
  for (const cmd of ["go test ./...", "vitest run a.test.ts | tee log", "vitest run a.test.ts || true", "pytest a.py; echo done", "npx vitest run -- a.test.ts",
    "vitest run a.test.ts &", "vitest run a.test.ts > log", "vitest run $(cat list)", "vitest run a.test.ts # all", "! vitest run a.test.ts", "bun test", "npx jest", "cargo test", ""])
    assert.equal(twinRunner(cmd), null, cmd);
});

test("P-4.5 readJUnit reads the recorded Vitest report, and nothing from a broken one", () => {
  const tests = readJUnit(FIXTURE);
  assert.deepEqual(tests.map((t) => t.result), ["failed", "passed", "skipped", "failed", "failed"]);
  assert.match(FIXTURE, /&lt;\/testcase&gt;/);
  assert.match(tests[0].name, /a\.test\.mjs.*s > gives 4/);
  assert.deepEqual(readJUnit(report(phpCase("gives4", "<error/>")))[0], { name: "/app/tests/ATest.php | Tests.ATest | gives4", result: "error" });
  for (const text of ["", "no xml", "<testsuites></testsuites>", FIXTURE.slice(0, -5), `${FIXTURE}trailing`, "<a><testcase name=1/></a>"]) assert.equal(readJUnit(text), null, text.slice(0, 40));
});

test("P-4.5 readJUnit reads nothing from a report with a character or reference that XML 1.0 forbids", () => {
  const read = (output, name = "gives 4") => readJUnit(report(testcase(`name="${name}"`, `<system-out>${output}</system-out>`)));
  for (const allowed of ["tab\t, line\r\n", "\u{1F600}", "&#9;&#10;&#xD;&#x1F600;", "&lt;&amp;&gt;", "<![CDATA[&#0; & &#x1b;]]>", "<!-- &#0; -->"])
    assert.deepEqual(read(allowed), [{ name: "gives 4", result: "passed" }], JSON.stringify(allowed));
  for (const forbidden of ["\u001b[31m", "\u0000", "\uFFFE", "\uD800", "&#0;", "&#27;", "&#x1b;", "&#x1B;", "&#xD800;", "&#x110000;", "&#;", "a & b"]) {
    assert.equal(read(forbidden), null, JSON.stringify(forbidden));
    assert.equal(read("", forbidden), null, `in a name: ${JSON.stringify(forbidden)}`);
  }
  for (const text of ["<![CDATA[\u001b[31m]]>", "<![CDATA[x]]>&#0;<![CDATA[y]]>"]) assert.equal(read(text), null, JSON.stringify(text));
});

test("P-4.6 a wrong answer a test rejects is rejected, one no test notices is accepted, and each run starts clean", async () => {
  const lane = makeLane({
    "test/calc.test.mjs": `import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/calc.mjs";
test("gives 4", () => {
  console.log(fs.existsSync("cache/left") ? "LEFTOVER" : "CLEAN");
  fs.mkdirSync("cache", { recursive: true });
  fs.writeFileSync("cache/left", "x");
  assert.equal(four(), 4);
});
`,
  });
  const rows = await run(lane, [
    { pin: "node-rejected", edits: [FOUR_IS_FIVE] },
    { pin: "node-accepted", edits: [{ file: "src/calc.mjs", before: '"four"', after: '"five"' }] },
    { pin: "vitest-rejected", cmd: "vitest run value.test.mjs", edits: [ANSWER_IS_FIVE] },
    { pin: "vitest-accepted", cmd: "vitest run weak.test.mjs", edits: [ANSWER_IS_FIVE] },
  ]);
  assertRow(rows["node-rejected"], "rejected");
  assert.deepEqual(rows["node-rejected"].failed_tests, ["test/calc.test.mjs:5:1 gives 4"]);
  assertRow(rows["node-accepted"], "accepted", /passes with the wrong answer/);
  assertRow(rows["vitest-rejected"], "rejected");
  assert.deepEqual(rows["vitest-rejected"].failed_tests, ["a.test.mjs | gives 4"]);
  assertRow(rows["vitest-accepted"], "accepted", /passes with the wrong answer/);
  assert.deepEqual(rows["node-rejected"].edits, [FOUR_IS_FIVE]);
  assert.match(rows["node-rejected"].file_sha256, /^[0-9a-f]{64}$/);
  const nodeLogs = [rows["node-rejected"], rows["node-accepted"]].flatMap((row) => [row.control_log, row.log, row.confirm_log]).filter(Boolean);
  assert.equal(nodeLogs.length, 5);
  for (const log of nodeLogs) {
    const text = fs.readFileSync(log, "utf8");
    assert.match(text, /CLEAN/);
    assert.doesNotMatch(text, /LEFTOVER/);
  }
});

function laneIter(lane, { outDir, iter = "1", executor = "true", checks, twins, extra = [] }) {
  const file = (name, data) => {
    const p = path.join(lane.root, name);
    fs.writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
    return p;
  };
  const args = ["--repo", lane.repo, "--worktree", lane.worktree, "--branch", "lane", "--base", lane.headSha, "--iter", iter, "--path-env", PATH_ENV,
    "--hooks-dir", path.join(TRACKER_ROOT, "hooks", "no-push"), "--prompt-file", file("prompt.md", "do it"), "--checks-file", file("checks.json", checks),
    "--twins-file", file("twins.json", { dir: lane.dir, twins }), "--qa-dir", path.join(lane.root, "qa"), "--out-dir", outDir, ...extra];
  const r = spawnSync(process.execPath, [path.join(TRACKER_ROOT, "bin", "lane-iter.mjs"), ...args], { encoding: "utf8", env: cleanChildEnv({ SPEC_RALPH_EXECUTOR_CMD: executor }) });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(path.join(outDir, "result.json"), "utf8"));
}

test("P-4.4 lane-iter writes the rows of a refused, an unchecked and a rejected twin to result.json", () => {
  const lane = makeLane({});
  fs.writeFileSync(path.join(lane.dir, "P-2.json"), JSON.stringify({ edits: [{ file: "src/calc.mjs", before: "() => 4;", after: "() => ;" }] }));
  fs.writeFileSync(path.join(lane.dir, "P-3.json"), JSON.stringify({ edits: [FOUR_IS_FIVE] }));
  const twins = ["P-1", "P-2", "P-3"].map((pin) => ({ pin, ac: "AC-1", wrong_answer: "returns 5", cmd: CHECK, files: ["src/calc.mjs"] }));
  const checks = [{ ac: "AC-1", cmd: CHECK, check_kind: "behavioral_test" }];
  const assertRows = (result) => {
    assert.equal(result.all_passed, true);
    assert.deepEqual(result.twins.map((row) => [row.pin, row.outcome, row.head_sha]), [["P-1", "refused", result.head_sha], ["P-2", "unchecked", result.head_sha], ["P-3", "rejected", result.head_sha]]);
    assert.match(result.twins[0].reason, /missing/);
    assert.match(result.twins[1].reason, /did not load/);
    assert.match(result.twins[2].reason, /passes without the wrong answer and fails with it: .*gives 4$/);
    assert.match(result.twins[2].failed_tests[0], /gives 4$/);
  };
  const first = laneIter(lane, { outDir: path.join(lane.root, "i1"), checks, twins, executor: "echo done > src/notes.txt" });
  assert.notEqual(first.head_sha, lane.headSha);
  assertRows(first);
  assertRows(laneIter(lane, { outDir: path.join(lane.root, "rerun"), checks, twins, extra: ["--checks-only", "1", "--expect-head", first.head_sha] }));

  const failing = laneIter(lane, { outDir: path.join(lane.root, "i2"), iter: "2", checks: [...checks, { ac: "AC-2", cmd: "false", check_kind: "static_assertion" }], twins });
  assert.equal(failing.all_passed, false);
  assert.equal("twins" in failing, false);
});
