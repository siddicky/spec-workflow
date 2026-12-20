import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import { approvalFile, recipePath } from "../server/environment.mjs";
import { registerImplTools } from "../server/impl.mjs";
import { approvedEnvironment } from "../server/orbstack.mjs";

const oldHead = "1".repeat(40);
const head = "2".repeat(40);
const procedure = {
  service: "web",
  argv: ["node", "scripts/probe.mjs", "fixtures/r.json"],
  expected: "probe: ok",
  observation: "the fixture is valid",
};

for (const relativeDir of ["", "packages/web"]) {
  test(`P-5.8 a changed service-relative fixture invalidates its receipt (${relativeDir || "repo root"})`, async (t) => {
    const repo = process.cwd();
    const priorStateDir = process.env.REVIEW_TRACKER_STATE_DIR;
    process.env.REVIEW_TRACKER_STATE_DIR = repo;
    t.after(() => {
      if (priorStateDir === undefined) delete process.env.REVIEW_TRACKER_STATE_DIR;
      else process.env.REVIEW_TRACKER_STATE_DIR = priorStateDir;
    });

    const recipe = {
      version: 1,
      base_branch: "main",
      setup_cmds: [],
      services: ["web"],
      tools: [],
      secret_files: [],
      compose: { services: { web: {
        image: "node:22",
        working_dir: relativeDir ? `/source/${relativeDir}` : "/source",
        volumes: [".:/source:ro"],
      } } },
    };
    const recipeBytes = Buffer.from(JSON.stringify(recipe));
    const hash = createHash("sha256").update(recipeBytes).digest("hex");
    const recipeFile = recipePath(repo);
    const approval = approvalFile(repo, repo);
    const readFileSync = fs.readFileSync;
    t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (file === recipeFile) return recipeBytes;
      if (file === approval) return JSON.stringify({ sha256: hash });
      return readFileSync(file, ...args);
    });
    const environment = approvedEnvironment(repo, [{ alias: "repo", repo, rel: "." }]);
    assert.equal(environment.approved, true, JSON.stringify(environment));

    const input = relativeDir ? `${relativeDir}/fixtures/r.json` : "fixtures/r.json";
    const state = {
      run_id: "i-fixture", kind: "implement", layout: 2, rules: 2,
      run8: "fixture", status: "closed", repo, wave: 2, integration_branch: "fixture",
      tasks: [], lanes: [], acs: [], verification: [], merge_checks: [],
      environment: environment.hashes,
      runtime: { checks: { "AC-1": procedure } },
      contract: { snapshot: {}, assumptions: {} },
      contract_obligations: [{
        id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine",
        dependencies: ["docs/contract.md"], checker: ["receipt:AC-1"],
      }],
      waves: [
        { n: 1, task_ids: [], lanes: [], merge: { head_sha: oldHead, conflicts: [] } },
        { n: 2, task_ids: [], lanes: [], merge: { head_sha: head, conflicts: [], changed_paths: [input] } },
      ],
    };
    const tools = {};
    registerImplTools(tools, {
      loadRun: () => state,
      git: () => head,
      nowIso: () => "2026-12-20T00:00:00Z",
      runtimeStore: { receipts: () => [{
        ...procedure,
        claim: "AC-1",
        evidence_id: "E-fixture",
        target: "merge:1:-",
        source: { heads: { ".": oldHead } },
        outcome: "verified",
        environment_sha256: environment.environment_sha256,
      }] },
    });
    const { contract_obligations: [ob] } = await tools.impl_status.run({ run_id: state.run_id });
    assert.deepEqual(
      [ob.status, ob.revision, Object.hasOwn(ob, "carried")],
      ["stale", oldHead, false],
      JSON.stringify(ob),
    );
  });
}
