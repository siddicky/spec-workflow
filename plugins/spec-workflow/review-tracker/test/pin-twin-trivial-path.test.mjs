import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

test("P-1.2 an explicit path or negated command cannot be replaced by a later example", async (t) => {
  for (const command of ["./tools/echo checking", "../tools/true", "! true"]) {
    await t.test(command, () => {
      const source = [
        "## Steps", "", "1. **Check the answer.** Files: `a.test.mjs`.", "   Depends on: none",
        "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
        `| AC-1 | 1 | [behavioral_test] \`${command}\` (example: \`node --test a.test.mjs\`) |`,
        "", "## Pins", "", "- P-1.1 [AC-1.E1] returns 4", "  Wrong answer: returns 5",
      ].join("\n");
      assert.match(planTwinProblems(source)[0] ?? "", /^P-1\.1:.*no twin:/);
    });
  }
});
