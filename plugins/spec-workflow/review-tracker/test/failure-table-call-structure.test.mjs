import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const header = "| Case | Possible | Expected result | Pin or reason |\n|---|---|---|---|";
const rows = [
  "| lost | no | - | the call is local and synchronous |",
  "| late | no | - | requests expire before retry |",
  "| repeated | no | - | only one attempt is allowed |",
  "| after a switch | no | - | the provider cannot switch |",
];
const table = (...body) => [header, ...body].join("\n");
const heading = "### Charge the card";
const complete = table(...rows);
const quote = (text) => text.split("\n").map((line) => `> ${line}`).join("\n");
const plan = (body) => `## Stakes\n- Moves money or ownership: yes\n\n## Failure tables\n\n${body}\n`;

test("each call needs one complete failure table in its own section", async (t) => {
  assert.deepEqual(failureTableProblems(plan(`${heading}\n\n${complete}`)), []);
  const examples = {
    "rows split between tables": `${heading}\n\n${table(...rows.slice(0, 2))}\n\n${table(...rows.slice(2))}`,
    "rows borrowed from an appendix": `${heading}\n\n${table(rows[0], ...rows.slice(2))}\n\nAppendix\n--------\n\n${table(rows[1])}`,
    "table shown only as an example": `${heading}\n\nIllustration only:\n\n${quote(complete)}`,
    "call and table shown only as an example": `Illustration only:\n\n${quote(`${heading}\n\n${complete}`)}`,
    "unnamed call": `###\n\n${complete}`,
    "same call declared twice": `${heading}\n\n${complete}\n\n${heading}\n\n${complete}`,
  };
  for (const [name, body] of Object.entries(examples)) {
    await t.test(name, () => assert.ok(failureTableProblems(plan(body)).length > 0));
  }
});
