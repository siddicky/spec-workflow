import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const plan = (body) => `## Stakes
- Moves money or ownership: yes

## Failure tables
### Charge the card

${body}
`;
const header = "| Case | Possible | Expected result | Pin or reason |";
const rows = [
  "| lost | no | - | the call is local and synchronous |",
  "| late | no | - | requests expire before retry |",
  "| repeated | no | - | only one attempt is allowed |",
  "| after a switch | no | - | the provider cannot switch |",
];
const table = [header, "|---|---|---|---|", ...rows].join("\n");

test("P-2.1 each call needs its own table with unambiguous required fields", async (t) => {
  assert.deepEqual(failureTableProblems(plan(table)), []);
  const examples = {
    "table nested in an example": "- Example only:\n\n" + table.split("\n").map((line) => "  " + line).join("\n"),
    "duplicate reason header masks blank reasons": [
      header + " Pin or reason |",
      "|---|---|---|---|---|",
      ...rows.map((row) => row + " - |"),
    ].join("\n"),
  };
  for (const [name, body] of Object.entries(examples)) {
    await t.test(name, () => {
      assert.match(failureTableProblems(plan(body)).join("\n"), /Charge the card/i);
    });
  }
  await t.test("absent pin column reports the affected possible row", () => {
    const body = [
      "| Case | Possible | Expected result |",
      "|---|---|---|",
      "| lost | yes | retry returns the original charge |",
      "| late | no | - |",
      "| repeated | no | - |",
      "| after a switch | no | - |",
    ].join("\n");
    assert.match(failureTableProblems(plan(body)).join("\n"), /Charge the card.*\blost\b/i);
  });
});
