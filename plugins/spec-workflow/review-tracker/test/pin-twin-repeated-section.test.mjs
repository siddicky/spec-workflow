import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

function fixture(...pins) {
  return [
    "## Steps", "", "1. **Check the result.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |",
    "", "## Pins", "", ...pins,
  ].join("\n");
}

test("P-1.2 pin declarations are checked across repeated Pins headings", async (t) => {
  const cases = [
    ["later Pins group", ["- P-1.1 returns 4", "  Wrong answer: returns 5", "", "## Pins for edge cases", "", "- P-1.2 returns 6"]],
    ["earlier Pins group", ["- P-1.2 returns 6", "", "## Pins", "", "- P-1.1 returns 4", "  Wrong answer: returns 5"]],
  ];
  for (const [name, pins] of cases) {
    await t.test(name, () => {
      const diagnostics = planTwinProblems(fixture(...pins));
      assert.ok(diagnostics.some((message) => /^P-1\.2:/.test(message)), diagnostics.join("\n"));
    });
  }
});
