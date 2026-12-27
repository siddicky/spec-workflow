import test from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "/repo/test/bug.test.ts";
const cmd = "vitest run test/bug.test.ts";

test("Expected-failure results do not earn reproduction credit", async (t) => {
  // States and hook values observed with Vitest 5.1.2.
  for (const [name, phase, exit, state, hooks, source] of [
    ["unexpected pass", "validate", 1, "fail", {},
      'import { test } from "vitest";\ntest.fails("body", () => {});'],
    ["body still fails", "fix", 0, "pass", {},
      'import { test } from "vitest";\ntest.fails("body", () => { throw new Error("wrong result"); });'],
    ["setup still fails", "fix", 0, "pass", { beforeEach: "run" },
      'import { beforeEach, test } from "vitest";\nbeforeEach(() => { throw new Error("db down"); });\ntest.fails("body", () => {});'],
  ]) await t.test(name, () => {
    const outcome = exit ? "failed" : "passed";
    const text = ` Test Files  1 ${outcome} (1)\n      Tests  1 ${outcome} (1)\n`;
    const vitestReport = `${JSON.stringify({ file, title: "body", state, hooks, repeats: 0 })}\n{"end":true}\n`;
    const result = classifyRun({ cmd, file, source, phase, exit, text, vitestReport });
    assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
  });
});
