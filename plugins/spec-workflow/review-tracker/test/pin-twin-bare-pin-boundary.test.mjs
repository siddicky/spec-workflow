import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

test("P-1.2 a separately written pin needs its own declaration", async (t) => {
  for (const entry of ["  P-1.2: returns 6", "  P-1.2 [AC-1.E1] returns 6"]) {
    await t.test(entry.trim(), () => {
      const source = [
        "## Steps", "", "1. Check the answer. Files: `a.test.mjs`.", "   Depends on: none",
        "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
        "| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |",
        "", "## Pins", "", "- P-1.1 [AC-1.E1] returns 4", "  Wrong answer: returns 5", entry,
      ].join("\n");
      assert.ok(planTwinProblems(source).some((message) => /^P-1\.2:/.test(message)));
    });
  }
});
