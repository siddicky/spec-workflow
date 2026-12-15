import assert from "node:assert/strict";
import test from "node:test";
import { declareReviewTarget, gateHolds, newFinding } from "../server/gate-model.mjs";

test("P-5.3 retargeting removes the old diff exemption", () => {
  const state = {
    cycle: 2, monotonic_gate: true, convergence_check: false,
    fix_lock_cycles: { 2: true }, event_seq: 0, findings: [],
  };
  declareReviewTarget(state, 2, { from: "base", to: "first-fix" });
  newFinding(state, {
    id: "F-001", severity: "MAJOR", scope: "outside_diff",
    description: "The save operation drops the last item",
  });
  assert.equal(gateHolds(state).open, true);

  declareReviewTarget(state, 2, { from: "base", to: "replacement-fix" });
  const holds = gateHolds(state);
  assert.equal(holds.defects[0].scope, "in_diff");
  assert.equal(holds.open, false);
});
