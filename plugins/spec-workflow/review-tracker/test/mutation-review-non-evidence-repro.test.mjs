import assert from "node:assert/strict";
import { test } from "node:test";
import { decideMutation, withReview } from "../../skills/spec-guard/scripts/mutation-results.mjs";

test("P-9.4 a HARMLESS line needs a reason and a valid citation", async (t) => {
  const file = "Budget.tla";
  const id = "number@9:12.1";
  const changes = [
    { file, id: "number@8:4.1", outcome: "caught" },
    { file, id, outcome: "open" },
  ];
  const places = {
    configurations: ["Normal.cfg"],
    lines: { [file]: 20 },
  };

  for (const evidence of [
    "See the line at Budget.tla:9.",
    "Normal.cfg: evidence unavailable.",
    "`archive/old Budget.tla:9` caps spending.",
  ]) {
    await t.test(evidence, () => {
      const answer = `CHANGE ${file}:${id}: HARMLESS — ${evidence}`;
      const reviewed = withReview(changes, { answer, places });
      assert.deepEqual(
        [reviewed[1].outcome, decideMutation(reviewed).isComplete],
        ["open", false],
      );
    });
  }
});
