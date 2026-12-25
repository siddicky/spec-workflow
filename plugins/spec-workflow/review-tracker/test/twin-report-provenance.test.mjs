import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";
import { twinReportSection } from "../server/twins.mjs";

const ac = "AC-1";
const pin = "P-1.1";
const cmd = "node --test test/value.test.mjs";
const head = "a".repeat(40);
const other = "b".repeat(40);
const file_sha256 = "c".repeat(64);
const check = { ac, cmd };
const acs = [{ ac, check, steps: [1], pins: [{ id: pin, wrong_answer: "returns five" }] }];

function doneLane(id, task_id, snapshot, confirmed) {
  return {
    id, task_id, status: "done", merged: true, last_head_sha: snapshot,
    history: [
      ...(confirmed ? [{ head_sha: snapshot, twins: [{ pin, ac, cmd, head_sha: snapshot, outcome: "rejected", file_sha256, failed_tests: ["returns four"] }] }] : []),
      { attest: "FIXED", snapshot, ...(confirmed ? { twin_answers: [{ pin, answer: "OK", file_sha256 }] } : {}) },
    ],
  };
}

const lineOf = (state) => twinReportSection(state).find((line) => line.startsWith(`- ${pin}: `));

test("P-7.2 a check held elsewhere cannot lend an OK to a manually closed task", async (t) => {
  for (const resolution of ["waived", "on_base", "superseded_by", "landed_by"]) {
    await t.test(resolution, () => {
      const transfer = resolution.endsWith("_by");
      const targetDone = resolution === "landed_by";
      const state = {
        handover: 1, status: "open", wave: 2, wave_cap: 2, twins: true, acs, merge_checks: [],
        tasks: [
          { id: "T-1", source: "pl\u0061n", plan_step: "1", status: "pending", local_checks: [check], ac_refs: [ac], history: [] },
          { id: "T-2", source: "proposed", status: "done", local_checks: [check], ac_refs: [ac], history: [] },
          { id: "T-3", source: "pl\u0061n", plan_step: "2", status: targetDone ? "done" : "pending", local_checks: [], ac_refs: [], history: [] },
        ],
        lanes: [...(targetDone ? [doneLane("L-1", "T-3", other, false)] : []), doneLane("L-2", "T-2", head, true)],
        waves: [{ n: 1, merge: { merged: targetDone ? ["L-1"] : [], already: [] } }, { n: 2, merge: { merged: ["L-2"], already: [] } }],
      };
      const tools = {};
      const noop = () => {};
      registerImplTools(tools, {
        ToolError: Error, loadRun: () => state, requireOpen: noop, requireString: (s) => s,
        nowIso: () => "2026-12-25T00:00:00Z", saveRun: noop, pushEvent: noop,
      });
      const result = tools.resolve_task.run({
        run_id: "fixture", task_id: "T-1", resolution, reason: "operator decision", ...(transfer ? { by_task: "T-3" } : {}),
      });
      assert.equal(result.status, "skipped");
      assert.equal(result.handed.to, transfer ? "T-3" : resolution === "waived" ? "waived" : "run");
      assert.match(lineOf(state), /^- P-1\.1: not run \(/);
    });
  }
});

test("P-7.1 retrying verification preserves which lane landed last", () => {
  const accepted = {
    id: "T-2", source: "proposed", status: "done", local_checks: [check], ac_refs: [ac],
    resolution: { kind: "accepted", head_sha: other, lane: "L-2" },
  };
  const state = {
    status: "closed", outcome: "aborted", twins: true, acs,
    tasks: [{ id: "T-1", source: "pl\u0061n", plan_step: "1", status: "done", local_checks: [check], ac_refs: [ac] }, accepted],
    lanes: [doneLane("L-1", "T-1", head, true), { ...doneLane("L-2", "T-2", other, false), accepted: true, accepted_head: other }],
    waves: [
      { n: 1, merge: { merged: ["L-1"], already: [] } },
      { n: 2, verification_attempts: [{ merge: { merged: ["L-2"], already: [] } }], merge: { merged: [], already: [] } },
    ],
  };
  const beforeRetry = structuredClone(state);
  beforeRetry.waves[1].merge = beforeRetry.waves[1].verification_attempts[0].merge;
  delete beforeRetry.waves[1].verification_attempts;
  assert.match(lineOf(beforeRetry), /^- P-1\.1: not run \(/);
  assert.equal(lineOf(state), lineOf(beforeRetry));
});
