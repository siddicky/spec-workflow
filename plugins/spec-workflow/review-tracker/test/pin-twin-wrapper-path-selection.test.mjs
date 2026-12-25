import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

function diagnostics(check) {
  return planTwinProblems([
    "## Steps", "", "1. **Check the result.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    `| AC-1 | 1 | [behavioral_test] ${check} |`,
    "", "## Pins", "", "- P-1.1 returns 4", "  Wrong answer: returns 5",
  ].join("\n"));
}

test("P-1.2 the written check decides even when the cell includes file paths and examples", async (t) => {
  for (const check of [
    "run `./scripts/check.test.mjs`: `node --test a.test.mjs`",
    "run `scripts/check.test.mjs` (example: `node --test a.test.mjs`)",
  ]) {
    await t.test(check, () => {
      assert.match(diagnostics(check)[0] ?? "", /^P-1\.1:.*no twin:/);
    });
  }
  await t.test("the source filename is a label", () => {
    assert.deepEqual(diagnostics("source file `src/answer.mjs`: `node --test a.test.mjs`"), []);
  });
});
