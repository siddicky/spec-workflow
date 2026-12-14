import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nestedLeafPasses, testIsolationFlag } from "./monotonic-pins.mjs";

const here = (file) => fileURLToPath(new URL(file, import.meta.url));

const fileOnlyPoint = [
  "# Subtest: /repo/test/repro-handover.test.mjs",
  "ok 1 - /repo/test/repro-handover.test.mjs",
  "  ---",
  "  duration_ms: 39.4",
  "  type: 'test'",
  "  ...",
  "1..1",
  "# tests 1",
  "# pass 1",
  "# fail 0",
];

test("nested passing leaves are credited, parents, skipped and TODO tests are not", () => {
  const tap = [
    "TAP version 13",
    "# ▶ outer",
    "#   ✔ inner a (0.186083ms)",
    "#   ✔ inner b (0.027042ms)",
    "# ✔ outer (0.530375ms)",
    "# ﹣ skipped (0.017917ms) \\# SKIP",
    "# ✔ todo (0.030667ms) \\# TODO",
    "# ✔ P-23.5 node --test with a name pattern that matches no test fails (0.045917ms)",
    "# ℹ tests 6",
    "# ℹ pass 4",
    "# ℹ fail 0",
    ...fileOnlyPoint,
  ].join("\n");
  assert.deepEqual(nestedLeafPasses(tap), [
    "inner a",
    "inner b",
    "P-23.5 node --test with a name pattern that matches no test fails",
  ]);
});

test("a nested failure credits nothing", () => {
  const tap = [
    "TAP version 13",
    "# ✔ ok one (0.21575ms)",
    "# ✖ bad one (0.068334ms)",
    "# ℹ fail 1",
    ...fileOnlyPoint,
  ].join("\n");
  assert.deepEqual(nestedLeafPasses(tap), []);
});

test("a file point with no nested results credits nothing", () => {
  assert.deepEqual(nestedLeafPasses(["TAP version 13", ...fileOnlyPoint].join("\n")), []);
});

test("--verify-files still refuses a baseline file whose own run reports only the file point", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [here("./monotonic-pins.mjs"), "--verify-files", here("./repro-merge-strict.test.mjs")], { env, encoding: "utf8" });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /repro-merge-strict\.test\.mjs: no passing test/);
});

const NESTED_PRELUDE = 'import { describe, it, test } from "node:test";\ndelete process.env.NODE_TEST_CONTEXT;\n';
const PLAIN_PASS = 'import test from "node:test";\ntest("passes", () => {});\n';

function verifyCoreFamily(nestedBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monotonic-family-nested-"));
  try {
    const testDir = path.join(dir, "test");
    fs.mkdirSync(path.join(dir, "server"), { recursive: true });
    fs.mkdirSync(testDir);
    fs.symlinkSync(here("../server/node_modules"), path.join(dir, "server/node_modules"));
    const script = path.join(testDir, "monotonic-pins.mjs");
    fs.copyFileSync(here("./monotonic-pins.mjs"), script);
    fs.writeFileSync(path.join(testDir, "adaptive-empty-wave.test.mjs"), NESTED_PRELUDE + nestedBody);
    for (const name of ["discretionary-budget.test.mjs", "release.test.mjs"]) fs.writeFileSync(path.join(testDir, name), PLAIN_PASS);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [script, "--verify-family", "core"], { env, encoding: "utf8" });
    assert.ifError(run.error);
    return run;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const familyControls = [
  {
    name: "--verify-family refuses a nested baseline file that only prints pass-shaped stdout lines",
    body: 'console.log("✔ fake leaf (0.1ms)");\nconsole.log("  ✔ fake child (0.1ms)");\n',
  },
  {
    name: "--verify-family refuses a nested baseline suite whose children are all skipped",
    body: 'describe("suite", () => {\n  it.skip("a", () => {});\n  it.skip("b", () => {});\n});\n',
  },
  {
    name: "--verify-family refuses a nested baseline test wrapper whose subtests are all skipped",
    body: 'test("wrapper", async (t) => {\n  await t.test("a", { skip: true }, () => {});\n  await t.test("b", { skip: true }, () => {});\n});\n',
  },
];

for (const control of familyControls) {
  test(control.name, () => {
    const run = verifyCoreFamily(control.body);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /adaptive-empty-wave\.test\.mjs: no passing test/);
  });
}

test("--verify-family credits a nested baseline file from the leaf tests its runner reports", () => {
  const run = verifyCoreFamily('describe("suite", () => {\n  it("runs", () => {});\n  it.skip("skipped", () => {});\n});\ntest("passes", () => {});\n');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /adaptive-empty-wave\.test\.mjs \(2 tests\)/);
});

test("--verify-family fails a nested baseline file whose runner reports a failing leaf", () => {
  const run = verifyCoreFamily('test("passes", () => {});\ntest("fails", () => { throw new Error("boom"); });\n');
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /adaptive-empty-wave\.test\.mjs/);
});

test("--verify-family picks the test isolation flag the Node version accepts", () => {
  assert.equal(testIsolationFlag("none", "22.23.5"), "--experimental-test-isolation=none");
  assert.equal(testIsolationFlag("none", "23.5.0"), "--experimental-test-isolation=none");
  assert.equal(testIsolationFlag("none", "23.6.0"), "--test-isolation=none");
  assert.equal(testIsolationFlag("none", "24.22.2"), "--test-isolation=none");
  assert.equal(testIsolationFlag("none", "26.13.0"), "--test-isolation=none");
  const probe = spawnSync(process.execPath, [testIsolationFlag("none"), "-e", "0"], { encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
});
