import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";
import { pinLines } from "../server/contract.mjs";

test("P-1.1 inline code retains the literal wrong result", async (t) => {
  for (const value of ["returns `  x  `", "`*`"]) {
    await t.test(value, () => {
      const source = [
        "## Steps", "", "1. **Check the result.** Files: `a.test.mjs`.", "   Depends on: none",
        "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
        "| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |",
        "", "## Pins", "", "- P-1.1 returns 4", "  Wrong answer: " + value,
      ].join("\n");
      const parsed = parsePlan(source, process.env.PATH, process.cwd());
      for (const [pin] of [pinLines(source), parsed.acs[0].pins]) {
        assert.equal(pin.wrong_answer, value);
      }
      assert.deepEqual(parsed.twin_problems, []);
    });
  }
});
