import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const delimiter = (columns) => `|${"---|".repeat(columns)}`;
const plan = (header, rows) => `## Stakes
- Moves money or ownership: yes

## Failure tables
### Charge the card
${header}
${rows.join("\n")}

## Pins
- P-2.1 checks the charge result
  no twin: example
`;

const rows = [
  "| lost | yes | retry returns the original charge | P-2.1 |",
  "| late | yes | the late answer changes nothing | P-2.1 |",
  "| repeated | no | - | only one attempt is allowed |",
  "| after a switch | no | - | the provider cannot switch |",
];

test("each row supplies its own expected result or reason", async (t) => {
  const examples = [
    ["expected result column is empty", "lost",
      "| Case | Possible | Notes | Pin or reason | Expected result |",
      [delimiter(5), ...rows.map((row) => `${row} - |`)]],
    ["reason column is empty", "repeated",
      "| Case | Possible | Expected result | Notes | Pin or reason |",
      [delimiter(5), ...rows.map((row, i) => `${row} ${i < 2 ? "P-2.1" : "-"} |`)]],
    ["a pin is used as an impossible row's reason", "repeated",
      "| Case | Possible | Expected result | Pin or reason |",
      [delimiter(4), ...rows.map((row) => row.replace("only one attempt is allowed", "P-2.1"))]],
  ];
  for (const [name, row, header, body] of examples) {
    await t.test(name, () => {
      const problems = failureTableProblems(plan(header, body));
      assert.ok(problems.some((problem) => problem.includes("Charge the card") && problem.includes(row))
        || problems.some((problem) => /column|header/i.test(problem)), problems.join("\n"));
    });
  }
});
