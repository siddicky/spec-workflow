import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { baselineDigest, deploymentStore } from "../server/orbstack.mjs";
import { git, installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("P-3.1 a redacted preflight baseline matches the identical failure in the build's container run", async (t) => {
  const root = tmpRoot("rt-redacted-baseline-");
  const stateDir = path.join(root, "state");
  const secret = "hunter2zz";
  const output = `Error: login refused for ${secret}\n`;
  const model = {
    services: {
      web: {
        build: { context: "." },
        environment: { API_TOKEN: secret },
      },
    },
  };
  const dock = installFakeDocker(root, { model });
  const repo = makeRepo(root, "repo", { stateDir });
  const store = deploymentStore(stateDir);
  const baseRun = "i-11111111-1111-4111-8111-111111111111";
  const buildRun = "i-22222222-2222-4222-8222-222222222222";
  const approved = {
    compose: model,
    services: ["web"],
    environment_sha256: "a".repeat(64),
  };
  const deployments = [];
  t.after(async () => {
    for (const [run, id] of deployments.reverse()) {
      await store.stop(run, id).catch(() => {});
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const start = async (run, key) => {
    const deployment = await store.start(
      run,
      { key, repos: [{ dir: repo }] },
      { approved },
    );
    deployments.push([run, deployment.deployment_id]);
    return deployment;
  };

  dock.setControl({
    model,
    exec: [
      { when: "baseline-run", status: 2, stdout: output },
      { when: "candidate-run", status: 2, stdout: output },
    ],
  });

  const baselineDeployment = await start(baseRun, "preflight");
  const definition = {
    claim: "AC-1",
    service: "web",
    argv: ["sh", "-c", "baseline-run"],
    expected: "AC-1: holds",
    observation: "verification on the base",
  };
  const probed = await store.probe(
    baseRun,
    baselineDeployment.deployment_id,
    definition,
    600,
  );
  assert.deepEqual(probed.sigs, ["Error: login refused for [redacted]"]);

  const fields = {
    claim: definition.claim,
    base_commit: git(repo, "rev-parse", "HEAD"),
    sigs: probed.sigs,
    capped: probed.capped,
    truncated: probed.truncated,
    environment: probed.environment,
    comparator: 1,
  };
  const baseline = { ...fields, digest: baselineDigest(fields) };

  const candidateDeployment = await start(buildRun, "merge:1");
  const receipt = await store.check(buildRun, {
    ...definition,
    deployment_id: candidateDeployment.deployment_id,
    argv: ["sh", "-c", "candidate-run"],
    lifecycle: true,
    strategy: "baseline-delta",
    baseline,
  }, 600);

  assert.equal(receipt.outcome, "verified", JSON.stringify(receipt));
  assert.equal(receipt.reason, "pre-existing failures only");
  assert.deepEqual(receipt.new_signatures, []);
});
