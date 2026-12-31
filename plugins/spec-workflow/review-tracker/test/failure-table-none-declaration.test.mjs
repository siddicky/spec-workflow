import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const none = "None: the work is one database transaction";
const table = `### Charge the card

| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | no | - | the call is local and synchronous |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot switch |`;
const plan = (body) => `## Stakes\n- Moves money or ownership: yes\n\n## Failure tables\n\n${body}\n`;

test("a no-call declaration is an alternative to failure tables", async (t) => {
  assert.deepEqual(failureTableProblems(plan(none)), []);
  const examples = {
    "quoted example": `Example only:\n\n> ${none}`,
    "literal example": `Example only:\n\`${none}\``,
    "contradicted by an outbound call": `${none}\n\n${table}`,
  };
  for (const [name, body] of Object.entries(examples)) {
    await t.test(name, () => assert.ok(failureTableProblems(plan(body)).length > 0));
  }
});
