import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { test } from "node:test";
import { tmpRoot, read, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-repro-nonmonotonic-stakes-");
process.env.REVIEW_TRACKER_STATE_DIR = root;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
const { tools, TRACKER_FORMAT } = await import("../server/review-tracker.mjs");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("a flagged gate retains the stakes classification with monotonic_gate false", () => {
  const runId = "r-gate";
  const tracker = path.join(root, "gate.json");
  write(path.join(root, "runs-index.json"), { [runId]: { state_path: tracker } });
  write(tracker, {
    run_id: runId, tracker_file: tracker, tracker_format: TRACKER_FORMAT,
    status: "open", cycle: 1, revision: 0, finding_seq: 0, findings: [], events: [],
    gate_for: "i-build", skeleton_stage: "gate", review_contract_version: 1,
    plan_adherence: true, monotonic_gate: false,
    lanes: { codex: { role: "verify", status: "returned", results: [{
      cycle: 1, must_fix: 1, target: { snapshot: "rev-1" },
      review_reconciliation: {
        schema_version: 1, reviewed_revision: "rev-1", resolutions: {},
        findings: [{
          local_id: "D1", severity: "MAJOR", scope_kind: "stakes", realism: "EDGE",
          scope_ref: "data integrity", trigger: "duplicate completion event",
          consequence: "wrong box", description: "the export contains the wrong box",
          evidence: "inspected the export", signal: "wrong box in the export",
          fix: "validate the box",
        }],
      },
    }] } },
  });
  const entry = tools.ledger_add.run({
    run_id: runId, lane: "codex", severity: "MINOR", scope_kind: "stakes",
    description: "[EDGE] the export contains the wrong box",
  });
  const result = tools.reconcile_review.run({
    run_id: runId, lane: "codex", resolutions: [{
      local_id: "D1", disposition: "new", finding_id: entry.id, evidence: "same export defect",
      downgrade_evidence: "EDGE: needs a duplicate completion event",
    }],
  });
  assert.deepEqual(result.pending, []);
  const stored = read(tracker).findings.find((finding) => finding.id === entry.id);
  assert.equal(stored.severity, "MINOR");
  assert.equal(stored.scope_kind ?? stored.claim?.scope_kind, "stakes");
});
