import assert from "node:assert/strict";
import { relative } from "node:path";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "tests/one.test.js";
const source = 'test("reviewer reproduction", () => { throw new Error("bug"); });';
const packageDir = "/app/packages/api";
const packageFile = packageDir + "/" + file;
const reported = relative(packageDir, packageFile);

for (const [phase, exit, output] of [
  ["fix", 0, [
    "PASS " + reported,
    "Test Suites: 1 passed, 1 total",
    "Tests:       1 passed, 1 total",
  ]],
  ["validate", 1, [
    "FAIL " + reported, "  ● package check", "", "    Database unavailable", "",
    "      at Object.<anonymous> (" + reported + ":1:50)", "",
    "Test Suites: 1 failed, 1 total",
    "Tests:       1 failed, 1 total",
  ]],
]) {
  test("package working directory cannot credit the root oracle in " + phase, () => {
    const cmd = "npm --silent --prefix packages/api test -- " + file;
    const { class: outcome, executed } = classifyRun({
      phase, exit, cmd, text: output.join("\n"), file, source,
    });
    assert.deepEqual({ outcome, executed }, { outcome: "unresolved", executed: 0 });
  });
}
