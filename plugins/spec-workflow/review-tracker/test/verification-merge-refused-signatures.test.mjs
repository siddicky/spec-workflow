import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { environmentReceipt } from "../bin/check-delta.mjs";
import { baselineDigest, deploymentStore } from "../server/orbstack.mjs";
import { drivers, git, installFakeDocker, makeRepo, read, recipeFor, write } from "./helpers/realign.mjs";

test("P-6.2 host and container report the same new signatures when the environment changes", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".rt-merge-refused-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  Object.assign(process.env, {
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_JEV_FAKE: "1",
  });
  const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
  setLegacyRules(true);
  const { call, assignMerge } = drivers(tools);
  const line = "src/a.ts(1,1): error TS2304: Cannot find name x.";
  const red = line + "\n";
  const command = "sh -c 'printf \"%s\\n\" \"" + line + "\"; exit 2'";
  const repo = makeRepo(root, "repo", { stateDir });
  const plan = path.join(root, "fixture.plan.md");
  write(plan, `# Fixture
> Status: APPROVED by user

## Steps

1. **Keep the readme.** Files: \`README.md\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`${command}\`
`);
  const build = await call("create_impl_run", {
    plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null },
  });
  await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "fixture" });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  const assigned = await assignMerge(build);
  const runnerResult = read(assigned.result_path);
  runnerResult.baseline[0].environment = environmentReceipt(repo, process.env.PATH, ["true"]);
  write(assigned.result_path, runnerResult);
  const merged = await call("record_wave_merge", { run_id: build.run_id });
  const host = read(build.state_file).waves.at(-1).merge.verification[0];
  assert.equal(merged.all_checks_passed, false);
  assert.equal(host.delta_refused, "environment changed");

  installFakeDocker(root, { exec: [{ when: "typecheck", status: 2, stdout: red }] });
  const containerRepo = makeRepo(root, "container-repo", { stateDir });
  const container = deploymentStore(path.join(root, "container-state"));
  const deployment = await container.start(
    build.run_id,
    { key: "merge:1", repos: [{ dir: containerRepo }] },
    { approved: { ...recipeFor(), environment_sha256: "a".repeat(64) } },
  );
  try {
    const fields = {
      claim: "AC-1", base_commit: git(containerRepo, "rev-parse", "HEAD"),
      sigs: ["compiler:src/a.ts:TS2304:Cannot find name x."],
      capped: false, truncated: false, environment: "b".repeat(64), comparator: 1,
    };
    const receipt = await container.check(build.run_id, {
      deployment_id: deployment.deployment_id, claim: fields.claim, service: "web",
      argv: ["sh", "-c", "typecheck"], expected: "typecheck passed", observation: "compiler check",
      lifecycle: true, strategy: "baseline-delta", baseline: { ...fields, digest: baselineDigest(fields) },
    }, 600);
    assert.equal(receipt.outcome, "blocked");
    assert.equal(receipt.reason, "environment changed");
    assert.deepEqual(host.new_sigs ?? [], receipt.new_signatures ?? []);
  } finally {
    await container.stop(build.run_id, deployment.deployment_id);
  }
});
