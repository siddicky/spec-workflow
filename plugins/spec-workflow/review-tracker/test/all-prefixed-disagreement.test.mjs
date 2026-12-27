import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const pytest = "pytest test_x.py";
const phpunit = "vendor/bin/phpunit BugTest.php";
const pytestPass = "web | 1 passed in 0.03s";
const phpunitPass = "[1/2] OK (1 test, 1 assertion)";

test("AC-4: disagreeing closing lines count nothing when both are prefixed", async (t) => {
  const cases = [
    [pytest, 0, "web | 1 failed in 0.02s", pytestPass],
    [pytest, 0, "web | 1 error in 0.02s", pytestPass],
    [pytest, 0, "web | 1 skipped in 0.02s", pytestPass],
    [pytest, 0, "web | 2 passed in 0.02s", pytestPass],
    [pytest, 1, "web | 1 failed in 0.02s", pytestPass],
    [phpunit, 0, "[2/2] Tests: 1, Assertions: 1, Failures: 1.", phpunitPass],
    [phpunit, 0, "[2/2] Tests: 1, Assertions: 0, Errors: 1.", phpunitPass],
    [phpunit, 0, "[2/2] Tests: 1, Assertions: 0, Skipped: 1.", phpunitPass],
  ];

  for (const [cmd, exit, first, second] of cases) {
    for (const phase of ["validate", "fix"]) {
      for (const rows of [[first, second], [second, first]]) {
        await t.test(`${phase}, exit ${exit}: ${rows.join(" / ")}`, () => {
          const text = rows.join("\n") + "\n";
          const { class: outcome, executed } = classifyRun({ cmd, phase, exit, text });
          assert.deepEqual([outcome, executed], ["unresolved", 0]);
        });
      }
    }
  }
});
