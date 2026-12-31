import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const plan = (body) => `## Stakes
- Moves money or ownership: yes

## Failure tables

${body}
`;
const none = "None: the work is one database transaction";
const table = `### Charge the card

| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | no | - | the call is local and synchronous |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot switch |`;

test("P-2.2 a no-call declaration must stand on its own and agree with the section", async (t) => {
  assert.deepEqual(failureTableProblems(plan(none)), []);
  for (const [name, body] of [
    ["nested under an example", "- Example only:\n  - " + none],
    ["appended after a call", table + "\n\n" + none],
  ]) {
    await t.test(name, () => {
      assert.notDeepEqual(failureTableProblems(plan(body)), []);
    });
  }
});
