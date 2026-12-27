import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, planTwinProblems } from "../server/impl.mjs";
import { pinLines } from "../server/contract.mjs";

function fixture(...lines) {
  return [
    "## Steps", "", "1. **Check the result.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |",
    "", "## Pins", "", "- P-1.1 returns 4", ...lines,
  ].join("\n");
}

test("P-1.2 a second declaration or a Markdown table cannot fill an empty declaration", async (t) => {
  const cases = [
    ["table with no outer pipes", ["  Wrong answer:", "  Input | Output", "  --- | ---", "  zero | 5"]],
    ["table under a nested item", ["  - no twin:", "    Input | Output", "    --- | ---", "    zero | 5"]],
    ["emphasis within a second label", ["  Wrong answer:", "  no t**win**: absence"]],
    ["entity in a second label", ["  no twin:", "  Wrong answer&#58; returns 5"]],
  ];
  for (const [name, lines] of cases) {
    await t.test(name, () => {
      const source = fixture(...lines);
      const parsed = parsePlan(source, process.env.PATH, process.cwd());
      const diagnostics = planTwinProblems(source);
      assert.match(diagnostics[0] ?? "", /^P-1\.1:/);
      assert.deepEqual(parsed.twin_problems, diagnostics);
      const empty = lines[0].includes("no twin") ? "no_twin" : "wrong_answer";
      for (const [pin] of [pinLines(source), parsed.acs[0].pins]) {
        assert.equal(pin[empty], undefined);
      }
    });
  }
});
