import assert from "node:assert/strict";
import { test } from "node:test";
import {
  gateHolds,
  newFinding,
  recordAdjudication,
  recordAttestation,
} from "../server/gate-model.mjs";

test("the final diff-review cycle releases an independently attested new fix", () => {
  const state = {
    cycle: 3,
    cycle_cap: 3,
    confirmation_scope: "diff",
    findings: [],
    lanes: {},
    event_seq: 0,
  };
  const finding = newFinding(state, {
    id: "F-001",
    cycle_added: 3,
    severity: "CRITICAL",
    scope: "in_diff",
    lane: "reviewer",
    description: "fixture",
  });
  recordAdjudication(state, finding, "ADOPTED", 3);
  recordAttestation(state, finding, {
    lane: "verifier",
    stance: "FIXED",
    cycle: 3,
  });

  const gate = gateHolds(state);
  assert.equal(gate.open, true);
  assert.deepEqual(gate.not_blind_reviewed.map((defect) => defect.id), ["F-001"]);
});
