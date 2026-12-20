import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const oldHead = "1".repeat(40);
const head = "2".repeat(40);
const cases = [
  { name: "shell changes directory", cmd: "cd fixtures && test -f ./data.json", changed: "fixtures/data.json" },
  { name: "nested host shell", cmd: "sh -c 'test -f fixtures/data.json'", changed: "fixtures/data.json" },
  { name: "root directory operand", cmd: "node test/check-data.mjs .", changed: "fixtures/data.json" },
  { name: "nested receipt shell", argv: ["sh", "-c", "cd fixtures && test -f data.json"], changed: "fixtures/data.json" },
  { name: "root directory in receipt argv", argv: ["node", "test/check-data.mjs", "."], changed: "fixtures/data.json" },
];

for (const { name, cmd, argv, changed } of cases) {
  test(name + " cannot carry after a checker input changes", async () => {
    const procedure = argv && { argv, service: "web", expected: "probe: ok", observation: "the fixture was read" };
    const claim = "AC-1";
    const state = {
      run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture", status: "closed",
      repo: process.cwd(), wave: 2, integration_branch: "fixture",
      tasks: [], lanes: [], acs: [], verification: [], merge_checks: [],
      contract: { snapshot: {}, assumptions: {} },
      ...(procedure ? { runtime: { checks: { [claim]: procedure } } } : {}),
      contract_obligations: [{
        id: "AC-1.E1", acceptance_criterion: claim, verify: "machine",
        dependencies: ["test/check-data.mjs"], checker: [cmd ?? "receipt:AC-1"],
      }],
      waves: [
        { n: 1, task_ids: [], lanes: [], merge: {
          head_sha: oldHead, conflicts: [], local_checks: cmd ? [{ cmd, exit: 0 }] : [],
        } },
        { n: 2, task_ids: [], lanes: [], merge: { head_sha: head, conflicts: [], changed_paths: [changed] } },
      ],
    };
    const tools = {};
    registerImplTools(tools, {
      loadRun: () => state, git: () => head, nowIso: () => "2026-12-20T00:00:00Z",
      runtimeStore: { receipts: () => procedure ? [{
        ...procedure, claim, evidence_id: "E-fixture", target: "merge:1:-",
        source: { heads: { ".": oldHead } }, outcome: "verified", finished_at: "2026-12-20T00:00:00Z",
      }] : [] },
    });
    const { contract_obligations: [obligation] } = await tools.impl_status.run({ run_id: state.run_id });
    assert.equal(obligation.revision, oldHead);
    assert.equal(obligation.status, "stale", JSON.stringify(obligation));
  });
}
