import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { headsSnapshot, registerImplTools } from "../server/impl.mjs";
import { approvedEnvironment } from "../server/orbstack.mjs";
import { initContractEnv, makeWorkspace } from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-workspace-evidence-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { ws, repos } = makeWorkspace(root, "ws", ["api", "web"], { stateDir });
const environment = approvedEnvironment(
  stateDir,
  Object.entries(repos).map(([alias, repo]) => ({ alias, repo, rel: alias })),
  { workspace: true },
);
const oldHeads = { api: "1".repeat(40), web: "2".repeat(40) };
const heads = { ...oldHeads, web: "3".repeat(40) };
const procedure = {
  service: "web-web", argv: ["node", "scripts/probe.mjs", "fixtures/r.json"],
  expected: "probe: ok", observation: "the probe reads the fixture",
};

for (const key of ["checks", "manual_checks"]) {
  test("a workspace receipt takes the head rule after a merge changes its service repo, for " + key, async () => {
    assert.equal(environment.approved, true);
    assert.equal(environment.service_repos[procedure.service], "web");
    const state = {
      run_id: "i-fixture", kind: "implement", layout: 3, rules: 2, status: "closed",
      workspace: ws, state_root: path.join(ws, ".spec-ralph"), wave: 2,
      environment: environment.hashes,
      repos: Object.fromEntries(Object.entries(repos).map(([alias, repo]) =>
        [alias, { path: repo, rel: alias, integration_branch: "fixture" }])),
      tasks: [{ id: "T-1", status: "done", repo: "api", ac_refs: ["AC-1"], files_line: ["src/a.mjs"], local_checks: [] }],
      lanes: [], acs: [], verification: [], merge_checks: [],
      runtime: { [key]: { "AC-1": procedure } },
      contract: { snapshot: {}, assumptions: {} },
      contract_obligations: [{
        id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine",
        dependencies: ["src/a.mjs"], checker: ["receipt:AC-1"],
      }],
      waves: [
        { n: 1, task_ids: [], lanes: [], merge: { head_sha: headsSnapshot(oldHeads), conflicts: [] } },
        { n: 2, task_ids: [], lanes: [], merge: {
          head_sha: headsSnapshot(heads), conflicts: [], changed_paths: ["web:fixtures/r.json"],
        } },
      ],
    };
    const tools = {};
    registerImplTools(tools, {
      loadRun: () => state, git: (repo) => repo === repos.api ? heads.api : heads.web,
      nowIso: () => "2026-12-20T00:00:00Z",
      runtimeStore: { receipts: () => [{
        ...procedure, evidence_id: "E-fixture", claim: "AC-1", target: "merge:1:-",
        source: { heads: oldHeads }, outcome: "verified", environment_sha256: environment.environment_sha256,
      }] },
    });
    const { contract_obligations: [obligation] } = await tools.impl_status.run({ run_id: state.run_id });
    assert.deepEqual(
      [obligation.status, obligation.revision, obligation.carried, obligation.head_rule],
      ["stale", headsSnapshot(oldHeads), undefined, "receipt evidence counts only at the head it was taken at"],
    );
  });
}
