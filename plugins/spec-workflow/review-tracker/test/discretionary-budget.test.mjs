import assert from "node:assert/strict";
import test from "node:test";
import * as Gate from "../server/gate-model.mjs";

test("optional capacity never hides a required finding or consumes a held slot", () => {
  const state = { cycle: 1, findings: [], lanes: {}, event_seq: 0 };
  for (const [id, severity, scope_kind] of [
    ["F-001", "NOTE", "new_scope"], ["F-002", "MINOR", "new_scope"],
    ["F-003", "MAJOR", "stakes"], ["F-004", "MINOR", "requirement"],
  ]) {
    Gate.newFinding(state, { id, severity, scope_kind, disposition: "ADOPTED" });
  }
  assert.deepEqual(Gate.discretionaryFindings(state, 0).map(({ finding_id, disposition }) => [finding_id, disposition]), [
    ["F-002", "deferred"], ["F-001", "deferred"],
  ]);
  assert.deepEqual(Gate.discretionaryFindings(state, 1).map(({ finding_id, disposition }) => [finding_id, disposition]), [
    ["F-002", "scheduled"], ["F-001", "deferred"],
  ]);
  assert.deepEqual(Gate.discretionaryFindings(state, 1, new Set(["F-002"])).map(({ finding_id }) => finding_id), ["F-001"]);
  assert.equal(Gate.defectOf(state, "F-003").must_fix, true);
  assert.equal(Gate.defectOf(state, "F-004").disposition, "ADOPTED");
});
