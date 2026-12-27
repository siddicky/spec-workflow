import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { classifyRun } from "../server/repro-evidence.mjs";
import { vitestReportFlags } from "../server/vitest-reporter.mjs";

const file = "/repo/test/bug.test.ts";
const cmd = "vitest run test/bug.test.ts";
const text = " Test Files  1 failed (1)\n      Tests  1 failed (1)\n";

test("A Vitest hook failure cannot supply a failing body", async (t) => {
  // Vitest 5.1.2 reports fail in both cases, with these hook states.
  for (const [name, source, hooks, location] of [
    ["shared aroundEach",
      'import { test } from "vitest";\ntest("body", () => {});',
      {}, "/repo/test/setup.ts:2:30"],
    ["beforeEach cleanup",
      'import { beforeEach, test } from "vitest";\nbeforeEach(() => () => { throw new Error("cleanup failed"); });\ntest("body", () => {});',
      { beforeEach: "pass" }, `${file}:2:33`],
  ]) await t.test(name, async (tc) => {
    const { files: [reporter], report } = vitestReportFlags(cmd, "/tmp/rt-hook-origin");
    const { default: Reporter } = await import(`data:text/javascript;base64,${Buffer.from(reporter.source).toString("base64")}`);
    let vitestReport;
    tc.mock.method(fs, "writeFileSync", (destination, data) => {
      assert.equal(destination, report);
      vitestReport = data;
    });
    const message = name === "shared aroundEach" ? "setup db down" : "cleanup failed";
    const errors = [{ name: "Error", message, stack: `Error: ${message}\n    at ${location}` }];
    new Reporter().onTestRunEnd([{ task: {
      type: "suite", filepath: file, tasks: [{
        type: "test", name: "body", mode: "run",
        result: { state: "fail", hooks, errors, repeatCount: 0 },
      }],
    } }]);
    const result = classifyRun({ cmd, text, file, source, vitestReport, phase: "validate", exit: 1 });
    assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
  });
});
