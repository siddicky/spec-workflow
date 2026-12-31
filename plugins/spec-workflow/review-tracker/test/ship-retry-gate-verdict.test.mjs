import { test } from "node:test";
import assert from "node:assert/strict";
import { notConverged } from "../server/ship-record.mjs";

test("a pending retry keeps the verdict of the most recent recorded merge", () => {
  const merge = {
    all_checks_passed: false,
    merge_checks: [{ ac: "AC-1", cmd: "test -f src/feature", exit: 1 }],
  };
  const gate = { cycle: 1, status: "HELD", unresolved: ["F-003(adopted, fix not landed)"] };
  const wave = {
    n: 1,
    verification_attempts: [{ merge, gate }],
    merge_assigned: { attempt_id: "retry" },
  };

  const items = notConverged({ waves: [wave] });
  assert.deepEqual(items.map(({ kind, id }) => [kind, id]), [
    ["check", "AC-1"],
    ["finding", "F-003"],
  ]);
});
