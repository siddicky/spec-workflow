import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, planTwinProblems } from "../server/impl.mjs";
import { pinLines } from "../server/contract.mjs";

test("P-1.1 wrapping an inline literal preserves spaces inside it or names the pin", async (t) => {
  const cases = [
    ["wrong_answer", "Wrong answer", "returns `  x", "y  `"],
    ["no_twin", "no twin", "output is ``  x`", "y  ``"],
  ];
  for (const [field, label, start, end] of cases) {
    await t.test(field, () => {
      const source = [
        "## Steps", "", "1. **Check the answer.** Files: `a.test.mjs`.", "   Depends on: none",
        "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
        "| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |",
        "", "## Pins", "", "- P-1.1 [AC-1.E1] returns 4", `  ${label}: ${start}  `, `  ${end}`,
      ].join("\n");
      const parsed = parsePlan(source, process.env.PATH, process.cwd());
      assert.deepEqual(planTwinProblems(source), parsed.twin_problems);
      if (parsed.twin_problems.length) {
        assert.match(parsed.twin_problems[0], /^P-1\.1:/);
      } else {
        const exact = [`${start}   ${end}`, `${start}  \n${end}`, `${start}  \n  ${end}`];
        for (const [pin] of [pinLines(source), parsed.acs[0].pins]) {
          assert.ok(exact.includes(pin[field]), JSON.stringify(pin[field]));
        }
      }
    });
  }
});
