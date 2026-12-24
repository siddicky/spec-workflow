import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const waveBase = "1".repeat(40);
const landed = "2".repeat(40);
const retried = "3".repeat(40);

for (const verify of ["review", "machine"]) {
  test(`${verify} evidence goes stale when a different-head retry reverts its dependency`, async () => {
    const dependency = "src/a.mjs";
    const cmd = "node checks/exists.mjs src/a.mjs";
    const state = {
      run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture",
      status: "closed", repo: process.cwd(), integration_branch: "fixture", wave: 2,
      acs: [{ ac: "AC-1", steps: [1] }], verification: [], merge_checks: [],
      contract: { snapshot: {}, assumptions: {} },
      contract_obligations: [{
        id: "AC-1.E1", acceptance_criterion: "AC-1", verify,
        dependencies: [dependency], checker: verify === "machine" ? [cmd] : [],
      }],
      tasks: [{ id: "T-1", source: "plan", plan_step: "1", status: "done", ac_refs: ["AC-1"], files_line: [dependency] }],
      lanes: [{
        id: "L-1", task_id: "T-1", status: "done", merged: true, last_head_sha: landed,
        history: [{ iter: 1, head_sha: landed }, { attest: "FIXED", snapshot: landed }],
      }],
      waves: [
        { n: 1, task_ids: [], lanes: [], merge: { head_sha: waveBase, conflicts: [], changed_paths: [] } },
        {
          n: 2, task_ids: ["T-1"], lanes: ["L-1"],
          verification_attempts: [{ merge: {
            head_sha: landed, merged: ["L-1"], conflicts: [], changed_paths: [dependency],
            local_checks: [{ cmd, exit: 0 }],
          } }],
          // The retry is diffed from wave 1. The file was absent at both ends.
          merge: { head_sha: retried, merged: [], conflicts: [], changed_paths: ["docs/repair.md"] },
        },
      ],
    };
    const tools = {};
    registerImplTools(tools, { loadRun: () => state, git: () => retried, nowIso: () => "2026-12-20T00:00:00Z" });
    const [obligation] = (await tools.impl_status.run({ run_id: state.run_id })).contract_obligations;
    assert.equal(obligation.revision, landed);
    assert.equal(obligation.status, "stale", JSON.stringify(obligation));
    assert.equal(obligation.carried, undefined);
  });
}
