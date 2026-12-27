import test from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "/repo/test/bug.test.ts";
const cmd = "vitest run test/bug.test.ts";
const importedFixture = 'import { dbTest } from "./fixtures";';
const failedTitle = "reads a record";
const reportRow = (title, state) => ({ file, title, state, hooks: {}, repeats: 0 });

test("A failed fixture task needs proof from its own registration", async (t) => {
  // In Vitest 5.1.2 the fixture threw before entering each failing body.
  for (const [name, source, passedTitle] of [
    ["same title in different suites", [
      'import { describe, test } from "vitest";', importedFixture,
      'describe("memory", () => test("reads a record", () => {}));',
      'describe("db", () => dbTest("reads a record", ({ db }) => {}));',
    ], failedTitle],
    ["computed title on a different test", [
      'import { test } from "vitest";', importedFixture,
      'const mode = "memory";',
      'test("reads " + mode, () => {});',
      'dbTest("reads a record", ({ db }) => {});',
    ], "reads memory"],
    ["a parameter shadows the test global", [
      importedFixture,
      'function contract(test) { test("reads a record", ({ db }) => {}); }',
      "contract(dbTest);",
    ], null],
  ]) await t.test(name, () => {
    const entries = passedTitle ? [reportRow(passedTitle, "pass")] : [];
    entries.push(reportRow(failedTitle, "fail"), { end: true });
    const vitestReport = entries.map((row) => JSON.stringify(row) + "\n").join("");
    const summary = passedTitle ? "1 failed | 1 passed (2)" : "1 failed (1)";
    const text = ` Test Files  1 failed (1)\n      Tests  ${summary}\n`;
    const result = classifyRun({ cmd, text, file, source: source.join("\n"),
      vitestReport, phase: "validate", exit: 1 });
    assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
  });
});
