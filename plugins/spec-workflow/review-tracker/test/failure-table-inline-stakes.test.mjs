import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

test("P-2.3 an inline code example does not declare the Stakes answer", async (t) => {
  for (const [name, answer] of [["no answer", ""], ["explicit no", "- Moves money or ownership: no\n\n"]]) {
    await t.test(name, () => {
      const plan = "## Stakes\n\n" + answer + "Earlier draft:\n\n`Moves money or ownership: yes`\n";
      assert.deepEqual(failureTableProblems(plan), []);
    });
  }
});
