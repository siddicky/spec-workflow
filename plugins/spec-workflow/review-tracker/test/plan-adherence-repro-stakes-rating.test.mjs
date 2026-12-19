import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { test } from "node:test";
import { tmpRoot, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-repro-stakes-rating-");
process.env.REVIEW_TRACKER_STATE_DIR = root;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
const { tools, TRACKER_FORMAT } = await import("../server/review-tracker.mjs");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const runId = "r-gate";
const tracker = path.join(root, "gate.json");
const review = (finding) => ({
  schema_version: 1, reviewed_revision: "rev-1", findings: [finding],
});

for (const monotonic of [true, false]) {
  for (const realism of ["EXPECTED", undefined]) {
    for (const disposition of ["new", "deferred"]) {
      test(`${disposition} preserves ${realism ?? "unrated"} stakes protection (monotonic=${monotonic})`, () => {
        const finding = {
          local_id: "D1", severity: "MAJOR", scope_kind: "stakes", realism,
          scope_ref: "data integrity", trigger: "normal export", consequence: "wrong export",
          description: "the export contains the wrong box", evidence: "observed the export",
          fix: "validate the box", signal: "wrong box in the export",
        };
        write(path.join(root, "runs-index.json"), { [runId]: { state_path: tracker } });
        write(tracker, {
          run_id: runId, tracker_format: TRACKER_FORMAT, tracker_file: tracker,
          status: "open", cycle: 1, revision: 0, finding_seq: 0, events: [], findings: [],
          gate_for: "i-build", skeleton_stage: "gate", plan_adherence: true,
          review_contract_version: 1, monotonic_gate: monotonic,
          lanes: { codex: { role: "verify", status: "returned", results: [{
            cycle: 1, must_fix: 1, target: { snapshot: "rev-1" },
            review_reconciliation: { ...review(finding), resolutions: {} },
          }] } },
        });
        const entry = tools.ledger_add.run({
          run_id: runId, lane: "codex", severity: "MINOR", scope_kind: "stakes",
          description: "[EDGE] the export contains the wrong box",
        });
        const args = {
          run_id: runId, lane: "codex", resolutions: [{
            local_id: "D1", disposition,
            ...(disposition === "new" ? { finding_id: entry.id } : {}),
            evidence: "same wrong export",
            downgrade_evidence: "EDGE: needs an unusual duplicate completion event",
          }],
        };
        assert.throws(() => tools.reconcile_review.run(args), /is a stakes finding/);
        assert.throws(() => tools.reconcile_review.run({
          ...args, review_result: review({ ...finding, realism: "EDGE" }),
        }), /stakes finding|realism/i);
      });
    }
  }
}
