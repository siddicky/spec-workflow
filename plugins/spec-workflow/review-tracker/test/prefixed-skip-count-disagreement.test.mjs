import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

test("AC-4: different skipped counts veto equal pass counts", async (t) => {
  const cases = [
    ["pytest test_x.py", "web | 1 passed, 1 skipped in 0.02s", "1 passed in 0.03s", "web | "],
    ["vendor/bin/phpunit BugTest.php", "[2/2] Tests: 2, Assertions: 1, Skipped: 1.", "OK (1 test, 1 assertion)", "[1/2] "],
  ];
  for (const [cmd, skipped, pass, passPrefix] of cases) {
    for (const passingLine of [pass, passPrefix + pass]) {
      for (const phase of ["validate", "fix"]) {
        for (const rows of [[skipped, passingLine], [passingLine, skipped]]) {
          await t.test(`${cmd}, ${phase}: ${rows.join(" / ")}`, () => {
            const text = rows.join("\n") + "\n";
            const { class: outcome, executed } = classifyRun({ cmd, phase, exit: 0, text });
            assert.deepEqual([outcome, executed], ["unresolved", 0]);
          });
        }
      }
    }
  }
});
