import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const plan = (pin) => `## Stakes
- Moves money or ownership: yes

## Failure tables
### Charge the card
| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | retry returns the first charge | P-9.9 |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot change |

## Pins
- ${pin} checks the charge
  no twin: example
`;

test("P-2.1 a declaration must name the whole pin identifier", async (t) => {
  assert.deepEqual(failureTableProblems(plan("P-9.9")), []);
  for (const pin of ["P-9.9-old", "P-9.9/P-9.10"]) {
    await t.test(pin, () => {
      assert.match(failureTableProblems(plan(pin)).join("\n"), /Charge the card.*\blost\b.*P-9\.9/i);
    });
  }
});
