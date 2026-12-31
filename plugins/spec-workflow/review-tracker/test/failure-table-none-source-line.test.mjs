import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const section = "## Stakes\n- Moves money or ownership: yes\n\n## Failure tables\n\n";

test("P-2.2 a no-call reason must be on the declaration line", () => {
  assert.deepEqual(failureTableProblems(section + "None: `one database transaction`\n"), []);
  assert.match(
    failureTableProblems(section + "None: `\none database transaction`\n").join("\n"),
    /None/i,
  );
});
