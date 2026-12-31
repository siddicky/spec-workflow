import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const table = `## Failure tables
### Charge the card
| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | retry returns the first charge | P-2.1 |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot change |
`;

test("P-2.3 paragraph examples do not declare Stakes or pins", async (t) => {
  for (const [kind, open, close] of [
    ["code span", "`", "`"],
    ["comment", "<!--", "-->"],
  ]) {
    for (const stakes of ["", "- Moves money or ownership: no\n\n"]) {
      await t.test(kind + " in Stakes " + (stakes ? "with no" : "without an answer"), () => {
        const plan = `## Stakes\n\n${stakes}Earlier draft: ${open}\nMoves money or ownership: yes\n${close}\n`;
        assert.deepEqual(failureTableProblems(plan), []);
      });
    }
    await t.test(kind + " in Pins", () => {
      const plan = "## Stakes\n- Moves money or ownership: yes\n\n" + table +
        `\n## Pins\n\nEarlier draft: ${open}\nP-2.1 checks the charge\n${close}\n`;
      assert.match(failureTableProblems(plan).join("\n"), /Charge the card.*\blost\b/i);
    });
  }
});
