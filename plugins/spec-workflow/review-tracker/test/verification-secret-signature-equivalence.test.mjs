import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { baselineDigest, deploymentStore } from "../server/orbstack.mjs";
import { drivers, git, installFakeDocker, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";

test("P-3.1 host and container report the same redacted new signature", async (t) => {
  const root = tmpRoot("rt-secret-signature-equivalence-");
  const stateDir = path.join(root, "state");
  const secret = "fixture-coral-42";
  const before = `Error: lookup failed for ${secret}\n`;
  const after = `Error: connection refused for ${secret}\n`;
  const model = {
    services: { web: { build: { context: "." }, secrets: ["login"] } },
    secrets: { login: { file: "./deploy.secret" } },
  };
  const command = "sh verify.sh";
  const script = [
    'value=$(cat deploy.secret)',
    'if [ -e "$RT_PARITY_HOST_MARKER" ]; then',
    '  printf "Error: connection refused for %s\\n" "$value"',
    'else',
    '  : > "$RT_PARITY_HOST_MARKER"',
    '  printf "Error: lookup failed for %s\\n" "$value"',
    'fi',
    'exit 2',
  ].join("\n");
  Object.assign(process.env, {
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_JEV_FAKE: "1",
    RT_PARITY_HOST_MARKER: path.join(root, "host-ran"),
  });
  installFakeDocker(root, {
    model,
    exec: [
      { when: "baseline-run", status: 2, stdout: before },
      { when: "candidate-run", status: 2, stdout: after },
    ],
  });
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { "deploy.secret": `${secret}\n`, "verify.sh": script },
  });
  const store = deploymentStore(stateDir);
  const deployments = [];
  t.after(async () => {
    for (const [run, id] of deployments.reverse()) {
      await store.stop(run, id).catch(() => {});
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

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
  const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
  setLegacyRules(true);
  const { call, merge } = drivers(tools);
  const build = await call("create_impl_run", {
    repo, plan_path: plan, path_env: process.env.PATH, setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("resolve_task", {
    run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "fixture",
  });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  const merged = await merge(build);
  assert.equal(merged.all_checks_passed, false);
  const host = read(build.state_file).waves.at(-1).merge.verification[0];

  async function start(run, key) {
    const deployment = await store.start(run, { key, repos: [{ dir: repo }] }, {
      approved: { compose: model, services: ["web"], environment_sha256: "a".repeat(64) },
    });
    deployments.push([run, deployment.deployment_id]);
    return deployment.deployment_id;
  }

  const preflight = "i-11111111-1111-4111-8111-111111111111";
  const candidate = "i-22222222-2222-4222-8222-222222222222";
  const def = { claim: "AC-1", service: "web", expected: "verification passed", observation: "verify source" };
  const captured = await store.probe(preflight, await start(preflight, "preflight"), {
    ...def, argv: ["sh", "-c", "baseline-run"],
  }, 600);
  assert.equal(captured.disposition, "baseline-captured");
  const fields = {
    claim: def.claim, base_commit: git(repo, "rev-parse", "HEAD"),
    sigs: captured.sigs, capped: captured.capped, truncated: captured.truncated,
    environment: captured.environment, comparator: captured.comparator,
  };
  const receipt = await store.check(candidate, {
    ...def, deployment_id: await start(candidate, "merge:1"), argv: ["sh", "-c", "candidate-run"],
    lifecycle: true, strategy: "baseline-delta", baseline: { ...fields, digest: baselineDigest(fields) },
  }, 600);
  assert.equal(receipt.outcome, "blocked");
  assert.deepEqual(receipt.new_signatures, ["Error: connection refused for [redacted]"]);
  assert.deepEqual(host.new_sigs, receipt.new_signatures);
});
