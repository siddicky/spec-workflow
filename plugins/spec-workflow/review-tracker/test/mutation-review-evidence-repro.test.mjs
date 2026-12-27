import assert from "node:assert/strict";
import { test } from "node:test";
import { decideMutation, withReview } from "../../skills/spec-guard/scripts/mutation-results.mjs";

test("P-9.4 insufficient or contradictory evidence leaves the result open", async (t) => {
  const file = "Budget.tla";
  const id = "number@9:12.1";
  const key = `${file}:${id}`;
  const changes = [
    { file, id: "number@9:12.2", outcome: "caught" },
    { file, id, outcome: "open" },
  ];
  const places = {
    configurations: ["Normal.cfg", "Broken.cfg"],
    lines: { "Budget.tla": 20, "src/spend.mjs": 4 },
  };
  const harmless = (reason) => `CHANGE ${key}: HARMLESS — ${reason}`;
  const cases = [
    ["bare configuration", harmless("Normal.cfg")],
    ["bare model location", harmless("Budget.tla:9")],
    ["bare code location", harmless("src/spend.mjs:2")],
    ["wrong model path", harmless("archive/Budget.tla:9 caps spending.")],
    ["wrong code path", harmless("legacy/src/spend.mjs:2 rejects overspending.")],
    ["wrong configuration path", harmless("archive/Broken.cfg excludes the action.")],
    ["invalid line token", harmless("Budget.tla:9x caps spending.")],
    ["contradictory second line", [
      harmless("Budget.tla:9 caps spending."),
      `- \`${key}\`: AFFECTS — the spend check no longer runs.`,
    ].join("\n")],
  ];

  for (const [name, answer] of cases) {
    await t.test(name, () => {
      const reviewed = withReview(changes, { answer, places });
      assert.deepEqual([reviewed[1].outcome, decideMutation(reviewed).isComplete], ["open", false]);
    });
  }
});
