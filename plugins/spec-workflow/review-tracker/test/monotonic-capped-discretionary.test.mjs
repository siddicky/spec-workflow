import assert from "node:assert/strict";
import test from "node:test";
import {
  discretionaryFindings, gateHolds, newFinding, recordAdjudication,
} from "../server/gate-model.mjs";

test("P-6.1 an adopted capped defect remains visible in the discretionary list", () => {
  const state = {
    cycle: 2, monotonic_gate: true, convergence_check: false,
    fix_lock_cycles: { 2: true }, event_seq: 0, findings: [],
  };
  const finding = newFinding(state, { id: "F-001", severity: "MAJOR", coverage: true });
  recordAdjudication(state, finding, "ADOPTED");
  const holds = gateHolds(state);
  assert.equal(holds.open, true);
  assert.equal(holds.defects[0].must_fix, false);
  assert.deepEqual(
    discretionaryFindings(state, 0).map(({ finding_id, disposition }) => [finding_id, disposition]),
    [["F-001", "deferred"]],
  );
});
