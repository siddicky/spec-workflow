import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

test("a possible row must name a declared pin by its whole identifier", async (t) => {
  for (const pin of ["AP-2.1", "P-2.1-old"]) {
    await t.test(pin, () => {
      const plan = `## Stakes
- Moves money or ownership: yes

## Failure tables
### Charge the card
| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | retry returns the original charge | ${pin} |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot switch |

## Pins
- P-2.1 checks the original charge
  no twin: example
`;
      assert.match(failureTableProblems(plan).join("\n"), /Charge the card.*\blost\b/i);
    });
  }
});
