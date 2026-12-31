import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const declaration = "- P-2.1 checks the original charge\n  no twin: example\n";
const plan = (reference, pinText) => `## Stakes
- Moves money or ownership: yes

## Failure tables
### Charge the card
| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | retry returns the original charge | ${reference} |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot switch |

## Pins

${pinText}`;

test("P-2.1 a possible row needs the whole ID of an actual pin", async (t) => {
  assert.deepEqual(failureTableProblems(plan("P-2.1", declaration)), []);
  for (const [name, reference, pinText] of [
    ["underscore suffix", "P-2.1_old", declaration],
    ["underscore prefix", "old_P-2.1", declaration],
    ["nested list example", "P-2.1", "- Example from an earlier plan:\n  - P-2.1 checks the original charge\n    no twin: example\n"],
    ["lazy quote continuation", "P-2.1", "> Example from an earlier plan:\nP-2.1 checks the original charge\n  no twin: example\n"],
    ["entire pin in inline code", "P-2.1", "`P-2.1 checks the original charge`\n  no twin: example\n"],
  ]) {
    await t.test(name, () => {
      assert.match(failureTableProblems(plan(reference, pinText)).join("\n"), /Charge the card.*\blost\b/i);
    });
  }
});
