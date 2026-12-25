import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

function diagnostics(check, ...pins) {
  return planTwinProblems([
    "## Steps", "", "1. **Check the answer.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    `| AC-1 | 1 | ${check} |`, "", "## Pins", "", ...pins,
  ].join("\n"));
}

test("P-1.2 the checker classifies the command written for the criterion", async (t) => {
  const pins = ["- P-1.1 returns 4", "  Wrong answer: returns 5"];
  for (const [file, command] of [
    ["./test/a.test.ts", "encore test test/a.test.ts"],
    ["./tests/ExampleTest.php", "php artisan test --filter Example"],
  ]) {
    await t.test(command, () => {
      assert.deepEqual(diagnostics(`[behavioral_test] \`${file}\`: \`${command}\``, ...pins), []);
    });
  }
  await t.test("an example command cannot stand in for the actual wrapper", () => {
    const found = diagnostics(
      "[behavioral_test] `scripts/check-return` (replaces `node --test a.test.mjs`)", ...pins,
    );
    assert.equal(found.length, 1);
    assert.match(found[0], /^P-1\.1:/);
  });
});
