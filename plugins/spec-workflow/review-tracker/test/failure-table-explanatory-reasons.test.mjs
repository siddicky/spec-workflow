import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const plan = (body) => `## Stakes
- Moves money or ownership: yes

## Failure tables

${body}
`;

test("P-2.1 an unexplained number supplies no reason", async (t) => {
  await t.test("no outbound calls", () => {
    assert.notDeepEqual(failureTableProblems(plan("None: 123")), []);
  });
  await t.test("impossible repeated response", () => {
    const body = `### Charge the card

| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | no | - | the call is local and synchronous |
| late | no | - | requests expire before retry |
| repeated | no | - | 123 |
| after a switch | no | - | the provider cannot switch |`;
    assert.match(failureTableProblems(plan(body)).join("\n"), /Charge the card.*\brepeated\b/i);
  });
});
