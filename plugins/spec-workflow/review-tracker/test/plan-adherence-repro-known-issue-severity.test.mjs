import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { test } from "node:test";
import { tmpRoot, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-repro-known-issue-severity-");
process.env.REVIEW_TRACKER_STATE_DIR = root;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
const { tools, TRACKER_FORMAT } = await import("../server/review-tracker.mjs");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

for (const severity of ["MINOR", "NOTE"]) {
  test(`${severity} to MINOR gives no downgrade eligible for linkage`, () => {
    const buildId = "i-build";
    const gateId = "r-gate";
    const build = path.join(root, "build.json");
    const gate = path.join(root, "gate.json");
    const common = { tracker_format: TRACKER_FORMAT, status: "open",
      revision: 0, events: [], plan_adherence: true };
    write(path.join(root, "runs-index.json"), {
      [buildId]: { state_path: build }, [gateId]: { state_path: gate },
    });
    write(build, {
      ...common, run_id: buildId, tracker_file: build, kind: "implement", handover: 1,
      slug: "demo", gate_run_id: gateId,
    });
    write(gate, {
      ...common, run_id: gateId, tracker_file: gate, cycle: 1, finding_seq: 0,
      findings: [], gate_for: buildId, monotonic_gate: true, review_contract_version: 1,
      lanes: { codex: { role: "verify", status: "returned", results: [{
        cycle: 1, must_fix: 0, target: { snapshot: "rev-1" },
        review_reconciliation: {
          schema_version: 1, reviewed_revision: "rev-1", resolutions: {},
          findings: [{
            local_id: "D1", severity, scope_kind: "stakes", realism: "EDGE",
            description: "wrong box on retry", evidence: "read the export path",
            signal: "wrong box in the export", fix: "validate the box",
          }],
        },
      }] } },
    });
    const entry = tools.ledger_add.run({
      run_id: gateId, lane: "codex", severity: "MINOR",
      scope_kind: "stakes", description: "[EDGE] wrong box on retry",
    });
    try {
      tools.reconcile_review.run({
        run_id: gateId, lane: "codex", resolutions: [{
          local_id: "D1", disposition: "new", finding_id: entry.id,
          evidence: "same defect", downgrade_evidence: "EDGE: needs a duplicate completion event",
        }],
      });
    } catch (err) {
      assert.match(err.message, /downgrad|severity/i);
    }
    tools.adjudicate.run({
      run_id: gateId, finding_id: entry.id, disposition: "ADOPTED",
      evidence: "confirmed the wrong box",
    });
    assert.throws(() => tools.record_build_known_issue.run({
      run_id: buildId, expected_revision: 0, finding_id: entry.id, known_issue_id: "KI-1",
      trigger: "duplicate completion event", consequence: "wrong box", owner: "operator",
      reason: "record the reviewed risk", evidence: "wave gate review",
    }), /only an adopted non-required finding can be linked/);
  });
}
