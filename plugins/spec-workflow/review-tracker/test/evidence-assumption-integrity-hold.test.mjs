import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

test("an integrity hold still reports a violated dependency for both obligation classes", async () => {
  const head = "1".repeat(40);
  const check = "test -f fixtures/ready";
  const cmd = "node --test test/check.test.mjs";
  const state = {
    run_id: "i-fixture", kind: "implement", status: "closed", layout: 2, run8: "fixture",
    repo: process.cwd(), integration_branch: "fixture", wave: 1, acs: [], verification: [], merge_checks: [],
    contract: {
      snapshot: { "AC-1": { assumes: ["A-1"] } },
      assumptions: { "A-1": { claim: "fixture exists", check } },
    },
    tasks: [{ id: "T-1", status: "done", ac_refs: ["AC-1"], files_line: ["test/check.test.mjs"] }],
    lanes: [{
      id: "L-1", task_id: "T-1", status: "done", last_head_sha: head,
      facts: { iter: 1, integrity_flags: { likely_weakened: [{ file: "test/check.test.mjs" }] } },
      history: [{ attest: "FIXED", reviewed_iter: 1, flags: [] }],
    }],
    contract_obligations: ["machine", "review"].map((verify, i) => ({
      id: "AC-1.E" + (i + 1), acceptance_criterion: "AC-1", verify,
      assumptions: ["A-1"], dependencies: ["test/check.test.mjs"], checker: [cmd],
    })),
    waves: [{ n: 1, task_ids: ["T-1"], lanes: ["L-1"], merge: {
      head_sha: head, conflicts: [], merged: ["L-1"], local_checks: [{ cmd, exit: 0 }],
      assumption_checks: [{ assumption: "A-1", cmd: check, exit: 1 }],
    } }],
  };
  const tools = {};
  registerImplTools(tools, {
    loadRun: () => state,
    git: () => head,
    nowIso: () => "2026-12-20T00:00:00Z",
  });
  const status = await tools.impl_status.run({ run_id: state.run_id });
  assert.equal(status.assumptions[0].status, "violated");
  assert.deepEqual(
    status.contract_obligations.map(({ id, status, reason }) => [id, status, reason.includes("assumption A-1 violated")]),
    [["AC-1.E1", "blocked", true], ["AC-1.E2", "blocked", true]],
  );
});
