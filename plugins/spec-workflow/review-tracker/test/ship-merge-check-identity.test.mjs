import { test } from "node:test";
import assert from "node:assert/strict";
import { notConverged } from "../server/ship-record.mjs";

const cmd = "node --test test/feature.test.mjs";
const storedTest = {
  ac: null,
  cmd,
  exit: 1,
  acceptance_valid: false,
  repro: "T-1/R-1",
  repros: [{ id: "T-1/R-1", lane: "L-1" }],
};

test("identical commands can belong to distinct merge checks", async (t) => {
  const cases = [
    {
      name: "a deferred verification check does not hide a failing stored test",
      merge: {
        merge_checks: [storedTest],
        deferred_verification: [{ claim: "verification-feature", cmd, waiting_on: ["T-2"] }],
      },
      failures: 1,
      deferrals: 1,
    },
    {
      name: "a verification failure and a stored test failure both appear",
      merge: {
        merge_checks: [storedTest],
        verification: [{ cmd, exit: 1 }],
      },
      failures: 2,
      deferrals: 0,
    },
  ];

  for (const { name, merge, failures, deferrals } of cases) {
    await t.test(name, () => {
      const items = notConverged({
        waves: [{
          n: 1,
          merge: { ...merge, all_checks_passed: false },
          gate: { unresolved: [] },
        }],
      });
      assert.equal(items.filter(({ kind }) => kind === "check").length, failures);
      assert.equal(items.filter(({ kind }) => kind === "deferred").length, deferrals);
    });
  }
});
