import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const oldHead = "1".repeat(40);
const head = "2".repeat(40);
const cases = [
  ["one directory switch", "git -C fixtures ls-files --error-unmatch -- ./data.json", "fixtures/data.json"],
  ["shell builtin wrapper", "command git -C fixtures ls-files --error-unmatch -- ./data.json", "fixtures/data.json"],
  ["two directory switches", "git -C fixtures -C nested ls-files --error-unmatch -- ./data.json", "fixtures/nested/data.json"],
];

test("a checker that changes directory cannot carry past an edit to its explicit file operand", async (t) => {
  for (const [name, cmd, changedPath] of cases) {
    await t.test(name, async () => {
      const state = {
        run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture", status: "closed",
        repo: process.cwd(), integration_branch: "fixture", wave: 2,
        tasks: [], lanes: [], acs: [], verification: [], merge_checks: [],
        contract: { snapshot: {}, assumptions: {} },
        contract_obligations: [{
          id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine",
          dependencies: ["src/a.mjs"], checker: [cmd],
        }],
        waves: [
          { n: 1, task_ids: [], lanes: [], merge: {
            head_sha: oldHead, conflicts: [], local_checks: [{ cmd, exit: 0 }],
          } },
          { n: 2, task_ids: [], lanes: [], merge: {
            head_sha: head, conflicts: [], changed_paths: [changedPath],
          } },
        ],
      };
      const tools = {};
      registerImplTools(tools, {
        loadRun: () => state, git: () => head, nowIso: () => "2026-12-20T00:00:00Z",
      });
      const { contract_obligations: [obligation] } = await tools.impl_status.run({ run_id: state.run_id });
      assert.equal(obligation.status, "stale", JSON.stringify(obligation));
      assert.equal(obligation.revision, oldHead);
      assert.equal(obligation.carried, undefined);
    });
  }
});
