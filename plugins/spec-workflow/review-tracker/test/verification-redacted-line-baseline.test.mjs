import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { baselineDigest, deploymentStore } from "../server/orbstack.mjs";
import { git, installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("P-2.1 a fully redacted diagnostic can repeat across preflight and merge", async (t) => {
  const root = tmpRoot("rt-redacted-line-baseline-");
  const stateDir = path.join(root, "state");
  const secret = "fixture-coral-42";
  const output = `Error: credential rejected for ${secret}\n`;
  const model = {
    services: { web: { build: { context: "." }, secrets: ["login"] } },
    secrets: { login: { file: "./deploy.secret" } },
  };
  installFakeDocker(root, {
    model,
    exec: [{ when: "check-login", status: 2, stdout: output }],
  });
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { "deploy.secret": `${secret}\n` },
  });
  const store = deploymentStore(stateDir);
  const approved = {
    compose: model, services: ["web"], environment_sha256: "a".repeat(64),
  };
  const deployments = [];
  t.after(async () => {
    for (const [run, id] of deployments.reverse()) {
      await store.stop(run, id).catch(() => {});
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function start(run, key) {
    const deployment = await store.start(run, { key, repos: [{ dir: repo }] }, { approved });
    deployments.push([run, deployment.deployment_id]);
    return deployment.deployment_id;
  }

  const preflight = "i-11111111-1111-4111-8111-111111111111";
  const build = "i-22222222-2222-4222-8222-222222222222";
  const def = {
    claim: "AC-1", service: "web", argv: ["sh", "-c", "check-login"],
    expected: "login check passed", observation: "login check",
  };
  const captured = await store.probe(preflight, await start(preflight, "preflight"), def, 600);
  assert.equal(captured.disposition, "baseline-captured");
  assert.equal(JSON.stringify(captured.sigs).includes(secret), false);

  const fields = {
    claim: def.claim, base_commit: git(repo, "rev-parse", "HEAD"),
    sigs: captured.sigs, capped: captured.capped, truncated: captured.truncated,
    environment: captured.environment, comparator: captured.comparator,
  };
  const receipt = await store.check(build, {
    ...def,
    deployment_id: await start(build, "merge:1"),
    lifecycle: true,
    strategy: "baseline-delta",
    baseline: { ...fields, digest: baselineDigest(fields) },
  }, 600);
  assert.equal(receipt.outcome, "verified", receipt.reason);
  assert.deepEqual(receipt.new_signatures, []);
});
