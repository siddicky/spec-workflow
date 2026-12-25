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

test("P-1.1 twin metadata stays within its pin", async (t) => {
  const variants = [
    ["sibling declaration", ["  - P-1.1 returns 4", "  - Wrong answer: returns 5"]],
    ["detached paragraph", ["  - P-1.1 returns 4", "", "  no twin: nothing runs"]],
    ["sibling text cannot fill an empty declaration", [
      "  - P-1.1 returns 4", "    no twin:", "  - Keep this as a separate note",
    ]],
    ["Covers closes a twin field", [
      "- P-1.1 [property: model] returns 4", "  Wrong answer:", "  Covers: `a.mjs`", "  for every input",
    ]],
  ];
  for (const [label, lines] of variants) {
    await t.test(label, () => {
      const { readers, diagnostics } = readPins(lines);
      assert.equal(diagnostics.length, 1);
      assert.match(diagnostics[0], /^P-1\.1:/);
      for (const pins of readers) {
        assert.deepEqual(pins.map(({ id }) => id), ["P-1.1"]);
        assert.equal(pins[0].wrong_answer, undefined);
        assert.equal(pins[0].no_twin, undefined);
      }
    });
  }
  for (const content of ["P-1.2 instead of P-1.1", "AC-1: no test: absence"]) {
    await t.test(`indented continuation: ${content}`, () => {
      const { readers, diagnostics } = readPins([
        "- P-1.1 reports the actual ID", "  - Wrong answer: prints", `    ${content}`,
      ]);
      for (const pins of readers) {
        assert.deepEqual(pins, [
          { id: "P-1.1", text: "reports the actual ID", wrong_answer: `prints ${content}` },
        ]);
      }
      assert.deepEqual(diagnostics, []);
    });
  }
});
