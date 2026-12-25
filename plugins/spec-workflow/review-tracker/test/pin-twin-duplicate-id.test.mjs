import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

function diagnostics(check, ...pins) {
  return planTwinProblems([
    "## Steps", "", "1. **Check the answer.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    `| AC-1 | 1 | ${check} |`, "", "## Pins", "", ...pins,
  ].join("\n"));
}

test("P-1.2 each written pin needs usable twin metadata even if an ID is reused", async (t) => {
  for (const [label, extra] of [["missing", []], ["empty", ["  no twin:"]]]) {
    await t.test(label, () => {
      const found = diagnostics("[behavioral_test] `node --test a.test.mjs`",
        "- P-1.1 returns 4 for zero", "  Wrong answer: returns 5",
        "- P-1.1 returns 4 for one", ...extra,
      );
      assert.equal(found.length, 1);
      assert.match(found[0], /^P-1\.1:/);
    });
  }
});
