import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const oldHead = "1".repeat(40);
const head = "2".repeat(40);
const checker = "plugins/spec-workflow/review-tracker/server/node_modules/acorn/dist/bin";
const actualScript = `${checker}.js`;
const input = "plugins/spec-workflow/review-tracker/server/node_modules/acorn/dist/acorn.js";

for (const args of [[checker, input], ["--", checker, input]]) {
  const cmd = `node ${args.join(" ")}`;
  test(`${cmd} goes stale after a change to the resolved checker script`, async () => {
    const require = createRequire(`${process.cwd()}/package.json`);
    assert.equal(require.resolve(`./${checker}`), require.resolve(`./${actualScript}`));
    execFileSync(process.execPath, args, { stdio: "ignore" });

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
          head_sha: head, conflicts: [], changed_paths: [actualScript],
        } },
      ],
    };
    const tools = {};
    registerImplTools(tools, {
      loadRun: () => state,
      git: () => head,
      nowIso: () => "2026-12-20T00:00:00Z",
    });
    const { contract_obligations: [obligation] } = await tools.impl_status.run({ run_id: state.run_id });
    assert.deepEqual(
      [obligation.status, obligation.revision, obligation.carried],
      ["stale", oldHead, undefined],
    );
  });
}
