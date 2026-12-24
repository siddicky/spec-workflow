import { test } from "node:test";
import assert from "node:assert/strict";
import { registerImplTools } from "../server/impl.mjs";

const first = "1".repeat(40);
const staleHead = "2".repeat(40);
const reviewed = "3".repeat(40);
const accepted = "4".repeat(40);
const current = "5".repeat(40);

test("a FIXED attestation for a superseded iteration cannot credit a changed operator-accepted lane", async () => {
  const state = {
    run_id: "i-fixture", kind: "implement", status: "closed", layout: 2, run8: "fixture",
    repo: process.cwd(), integration_branch: "fixture", wave: 3, acs: [{ ac: "AC-1", steps: [1, 3] }], verification: [], merge_checks: [],
    contract: { snapshot: {}, assumptions: {} },
    contract_obligations: [{
      id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review",
      dependencies: ["src/a.mjs"], checker: [],
    }],
    tasks: [
      { id: "T-1", source: "plan", plan_step: "1", status: "done", ac_refs: ["AC-1"], files_line: ["src/a.mjs"] },
      { id: "T-3", source: "plan", plan_step: "3", status: "done", ac_refs: ["AC-1"], resolution: { kind: "accepted", lane: "L-3", head_sha: accepted } },
    ],
    lanes: [
      {
        id: "L-1", task_id: "T-1", status: "done", merged: true, last_head_sha: first,
        history: [{ iter: 1, head_sha: first }, { attest: "FIXED", snapshot: first, reviewed_iter: 1 }],
      },
      {
        id: "L-3", task_id: "T-3", status: "done", merged: true, accepted: true,
        accepted_head: accepted, last_head_sha: accepted,
        history: [
          { iter: 1, head_sha: reviewed },
          { attest: "FIXED", snapshot: reviewed, reviewed_iter: 1, plan_hold: { reason: "checker changed", would: "done" } },
          { plan_hold_answer: "back_to_plan", head: reviewed, status: "checking" },
          { iter: 2, head_sha: accepted },
          { retired: "reset_lane while attesting" },
        ],
      },
    ],
    waves: [
      { n: 1, task_ids: ["T-1"], lanes: ["L-1"], merge: { head_sha: first, conflicts: [], merged: ["L-1"] } },
      { n: 2, task_ids: [], lanes: [], merge: { head_sha: staleHead, conflicts: [], changed_paths: ["src/a.mjs"] } },
      { n: 3, task_ids: ["T-3"], lanes: ["L-3"], merge: {
        head_sha: current, conflicts: [], merged: ["L-3"], changed_paths: ["src/a.mjs"],
      } },
    ],
  };
  const tools = {};
  registerImplTools(tools, { loadRun: () => state, git: () => current, nowIso: () => "2026-12-20T00:00:00Z" });
  const [ob] = (await tools.impl_status.run({ run_id: state.run_id })).contract_obligations;
  assert.deepEqual([ob.status, ob.evidence_class, ob.revision], ["operator_accepted", null, current]);
});
