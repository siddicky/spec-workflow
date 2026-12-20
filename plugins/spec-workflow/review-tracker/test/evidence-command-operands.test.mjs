import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const oldHead = "1".repeat(40);
const head = "2".repeat(40);
const cases = [
  ["quoted path", 'node test/check-data.mjs "fixtures/test data.json"', "fixtures/test data.json"],
  ["escaped space", "node test/check-data.mjs fixtures/test\\ data.json", "fixtures/test data.json"],
  ["adjacent shell operator", "node test/check-data.mjs fixtures/data.json; true", "fixtures/data.json"],
  ["repo root directory", "node test/check-data.mjs ./", "fixtures/data.json"],
  ["glob after a quoted path segment", 'node test/check-data.mjs "fixtures/test data"*.json', "docs/guide.md"],
];

for (const [label, cmd, changed] of cases) {
  test("machine evidence goes stale for " + label, async () => {
    const state = {
      run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture",
      status: "closed", repo: process.cwd(), wave: 2,
      integration_branch: "fixture", tasks: [], lanes: [], acs: [], verification: [],
      merge_checks: [], contract: { snapshot: {}, assumptions: {} },
      contract_obligations: [{
        id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine",
        dependencies: ["test/check-data.mjs"], checker: [cmd],
      }],
      waves: [
        { n: 1, task_ids: [], lanes: [], merge: { head_sha: oldHead, conflicts: [], local_checks: [{ cmd, exit: 0 }] } },
        { n: 2, task_ids: [], lanes: [], merge: { head_sha: head, conflicts: [], changed_paths: [changed] } },
      ],
    };
    const tools = {};
    registerImplTools(tools, { loadRun: () => state, git: () => head, nowIso: () => "2026-12-20T00:00:00Z" });
    const { contract_obligations: [obligation] } = await tools.impl_status.run({ run_id: state.run_id });
    if (label === "glob after a quoted path segment") {
      assert.deepEqual([obligation.status, obligation.head_rule], ["stale", "no dependency set"]);
      return;
    }
    assert.deepEqual(
      [obligation.status, obligation.revision, obligation.invalidated_by],
      ["stale", oldHead, [{ wave: 2, paths: [changed] }]],
    );
  });
}
