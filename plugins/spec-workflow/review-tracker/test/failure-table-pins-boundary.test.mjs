import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const table = `## Stakes
- Moves money or ownership: yes

## Failure tables
### Charge the card

| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | retry returns the original charge | P-2.1 |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot switch |

## Pins

`;
const pin = "- P-2.1 checks the original charge\n  no twin: example\n";

test("P-2.1 a pin outside the Pins section cannot satisfy a possible row", async (t) => {
  assert.deepEqual(failureTableProblems(table + pin), []);
  for (const heading of ["# Appendix", "Appendix\n--------"]) {
    await t.test(heading, () => {
      const problems = failureTableProblems(table + heading + "\n\n" + pin);
      assert.match(problems.join("\n"), /Charge the card.*\blost\b/i);
    });
  }
});
