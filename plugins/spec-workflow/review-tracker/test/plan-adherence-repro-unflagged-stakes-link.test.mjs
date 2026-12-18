import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpRoot, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-unflagged-stakes-link-");
process.env.REVIEW_TRACKER_STATE_DIR = root;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
const { tools, TRACKER_FORMAT } = await import("../server/review-tracker.mjs");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("unflagged MINOR stakes entry is ineligible with monotonic gating off", () => {
  const build = path.join(root, "build.json");
  const gate = path.join(root, "gate.json");
  const common = { tracker_format: TRACKER_FORMAT, status: "open", revision: 0 };
  write(path.join(root, "runs-index.json"), {
    "i-build": { state_path: build }, "r-gate": { state_path: gate },
  });
  write(build, {
    ...common, run_id: "i-build", tracker_file: build, kind: "implement",
    repo: root, handover: 1, slug: "demo", gate_run_id: "r-gate",
    tasks: [], waves: [], lanes: [], acs: [], verification: [],
  });
  write(gate, {
    ...common, run_id: "r-gate", tracker_file: gate, cycle: 1,
    gate_for: "i-build", monotonic_gate: false, review_contract_version: 1, lanes: {},
  });

  const { id } = tools.ledger_add.run({
    run_id: "r-gate", severity: "MINOR", scope_kind: "stakes",
    description: "The export contains an incorrect box after retry",
  });
  tools.adjudicate.run({
    run_id: "r-gate", finding_id: id, disposition: "ADOPTED", evidence: "Observed the export",
  });
  const status = tools.impl_status.run({ run_id: "i-build" });

  let refusal;
  try {
    tools.record_build_known_issue.run({
      run_id: "i-build", expected_revision: status.revision,
      finding_id: id, known_issue_id: "KI-1", trigger: "retry",
      consequence: "incorrect export box", owner: "operator",
      reason: "retain the export risk", evidence: "Observed the export",
    });
  } catch (error) {
    refusal = error.message;
  }
  assert.deepEqual(
    [status.eligible_known_issue_findings?.includes(id), /only an adopted non-required finding can be linked/.test(refusal ?? "")],
    [false, true],
  );
});
