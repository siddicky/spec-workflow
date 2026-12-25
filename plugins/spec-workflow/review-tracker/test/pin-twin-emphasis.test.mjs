import assert from "node:assert/strict";
import { test } from "node:test";
import { pinLines } from "../server/contract.mjs";
import { parsePlan } from "../server/impl.mjs";

function readPins(lines) {
  const source = [
    "## Steps", "", "1. **Check the answer.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |", "", "## Pins", "",
    ...lines,
  ].join("\n");
  const parsed = parsePlan(source, "", process.cwd());
  return { readers: [pinLines(source), parsed.acs[0].pins], diagnostics: parsed.twin_problems };
}

test("P-1.1 emphasis and continuation compose in both readers", async (t) => {
  const variants = [
    ["whole wrong answer", ["  **Wrong answer: returns 5**", "  for the same input"],
      { wrong_answer: "returns 5 for the same input" }],
    ["whole no-twin bullet", ["  - **No twin: absence, nothing runs**", "    for this case"],
      { no_twin: "absence, nothing runs for this case" }],
  ];
  for (const [label, lines, fields] of variants) {
    await t.test(label, () => {
      const { readers, diagnostics } = readPins(["- P-1.1 returns 4", ...lines]);
      for (const pins of readers) {
        assert.deepEqual(pins, [{ id: "P-1.1", text: "returns 4", ...fields }]);
      }
      assert.deepEqual(diagnostics, []);
    });
  }
});
