import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

test("P-2.3 Only the plan’s own Stakes line decides", async (t) => {
  for (const [shape, example] of [
    ["link label", "[Moves money or ownership: yes](history.md)"],
    ["image alt text", "![Moves money or ownership: yes](history.png)"],
    ["a line continuing another list item", "- Example from an earlier draft:\n  Moves money or ownership: yes"],
  ]) {
    for (const [answer, declaration] of [
      ["no declaration", ""],
      ["explicit no", "- Moves money or ownership: no\n\n"],
    ]) {
      await t.test(shape + " with " + answer, () => {
        const plan = "## Stakes\n\n" + declaration + example + "\n";
        assert.deepEqual(failureTableProblems(plan), []);
      });
    }
  }
});
