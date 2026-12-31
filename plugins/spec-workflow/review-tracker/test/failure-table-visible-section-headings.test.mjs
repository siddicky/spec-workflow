import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

test("P-2.2 a visibly named Stakes heading activates the check", async (t) => {
  for (const title of ["**Stakes**", "`Stakes`"]) {
    await t.test(title, () => {
      const plan = `## ${title}\n- Moves money or ownership: yes\n`;
      assert.match(failureTableProblems(plan).join("\n"), /Failure tables/i);
    });
  }
});

test("P-2.4 a later visibly named Failure tables section cannot hide a call", () => {
  const plan = `## Stakes
- Moves money or ownership: yes

## Failure tables

None: the work is one database transaction

## Failure **tables**

### Refund the card

| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | no | - | the call runs synchronously |
| late | no | - | expired requests are rejected |
| after a switch | no | - | the provider cannot change |
`;
  assert.match(failureTableProblems(plan).join("\n"), /Refund the card.*\brepeated\b/i);
});
