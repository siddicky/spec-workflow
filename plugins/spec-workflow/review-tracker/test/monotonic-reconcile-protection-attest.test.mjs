import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(process.cwd(), ".reconcile-protection-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.REVIEW_TRACKER_STATE_DIR = root;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const { tools, ToolError, TRACKER_FORMAT } = await import("../server/review-tracker.mjs");

const claim = {
  scope_kind: "requirement", scope_ref: "AC-3", trigger: "a write is retried",
  consequence: "the write is lost", evidence: "observed the retry",
};
const entry = {
  local_id: "D1", severity: "MAJOR", realism: "EXPECTED",
  description: "A retry loses the write", ...claim,
};
const review = (finding) => ({
  schema_version: 1, reviewed_revision: "fixture", findings: [finding],
});
let serial = 0;

function fixture(finding, source = "fallback") {
  const run_id = `r-reconcile-${++serial}`;
  const tracker_file = path.join(root, `${run_id}.json`);
  const output_file = path.join(root, `${run_id}.out`);
  const verdict = ["MAJOR", "CRITICAL"].includes(finding.severity)
    ? "FIX-FIRST (1 must-fix)" : "SHIP";
  const structured = source === "fallback"
    ? `SPEC_FLOW_REVIEW ${JSON.stringify(review(finding))}\n` : "";
  fs.writeFileSync(output_file, `${structured}VERDICT: ${verdict}\n`);
  fs.writeFileSync(path.join(root, "runs-index.json"), JSON.stringify({
    [run_id]: { state_path: tracker_file },
  }));
  fs.writeFileSync(tracker_file, JSON.stringify({
    tracker_format: TRACKER_FORMAT, run_id, tracker_file, name: "scope check",
    base_dir: root, status: "open", cycle: 2, cycle_cap: 3, event_seq: 0,
    mode: "adversary", gate_rule: "consensus", review_contract_version: 1,
    monotonic_gate: true, skeleton_stage: "gate", fix_lock_cycles: { 2: true },
    lanes: {
      codex: {
        role: "verify", status: "assigned", results: [],
        task: { output_file, target: { snapshot: "fixture" } },
      },
      claude: {
        role: "verify", status: "returned",
        results: [{
          cycle: 2, verdict: "SHIP",
          review_reconciliation: { findings: [], resolutions: {} },
        }],
      },
    },
  }));
  const call = (tool, args = {}) => tools[tool].run({ run_id, ...args });
  call("record_result", {
    lane: "codex", ...(source === "argument" ? { review_result: review(finding) } : {}),
  });
  return {
    gate: () => call("gate_status"),
    add: (extra) => call("ledger_add", {
      lane: "codex", severity: "MAJOR", description: entry.description, ...claim, ...extra,
    }),
    resolve: (disposition, finding_id, replacement = source === "repair" ? finding : null) =>
      call("reconcile_review", {
        lane: "codex",
        ...(replacement ? { review_result: review(replacement) } : {}),
        resolutions: [{ local_id: "D1", disposition, finding_id, evidence: "reviewed the retry" }],
      }),
  };
}

function allowRefusal(resolve) {
  try {
    resolve();
  } catch (error) {
    assert.ok(error instanceof ToolError, String(error));
  }
}

for (const source of ["fallback", "argument", "repair"]) {
  test(`P-5.3 an IN-DIFF MAJOR survives equal-severity coverage via ${source}`, () => {
    const r = fixture({ ...entry, coverage: true, diff_scope: "OUTSIDE-DIFF" }, source);
    const production = r.add({ scope: "in_diff" });
    assert.ok(r.gate().unadjudicated_must_fix.includes(production.id));
    allowRefusal(() => r.resolve("new", production.id));
    assert.ok(r.gate().unadjudicated_must_fix.includes(production.id));
  });
}

for (const disposition of ["new", "duplicate"]) {
  test(`P-3.1 stakes protection survives a ${disposition} mapping and a later re-report`, () => {
    const r = fixture({ ...entry, severity: "MINOR", scope_kind: "stakes", coverage: true });
    const target = r.add({ severity: "MINOR", coverage: true });
    allowRefusal(() => r.resolve(disposition, target.id));
    r.add({ lane: "claude", duplicate_of: target.id, coverage: true });
    assert.equal(r.gate().gate, "HELD");
  });
}

test("P-3.1 receipt repair cannot erase a MAJOR stake and open the gate", () => {
  const r = fixture({ ...entry, scope_kind: "stakes", coverage: true });
  const target = r.add({ coverage: true });
  allowRefusal(() => r.resolve("new", target.id, { ...entry, coverage: true }));
  assert.equal(r.gate().gate, "HELD");
});

for (const severity of ["MINOR", "NOTE"]) {
  test(`P-3.1 a ${severity} stake cannot be deferred past the gate`, () => {
    const r = fixture({ ...entry, severity, scope_kind: "stakes", coverage: true });
    allowRefusal(() => r.resolve("deferred"));
    assert.equal(r.gate().gate, "HELD");
  });
}

test("P-3.1 test hardening cannot map as new onto an independently reported stake", () => {
  const r = fixture({ ...entry, severity: "MINOR", test_hardening: true });
  const target = r.add({ severity: "MINOR" });
  r.add({
    lane: "claude", duplicate_of: target.id, severity: "NOTE", scope_kind: "stakes",
  });
  assert.throws(() => r.resolve("new", target.id), ToolError);
});
