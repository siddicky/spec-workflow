import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import {
  installFakeDocker,
  makeRepo,
  tmpRoot,
} from "./helpers/realign.mjs";

test("P-3.2 lifecycle receipts and deployment logs redact a Compose secret-file value", async (t) => {
  const root = tmpRoot("rt-secret-file-redaction-");
  const stateDir = path.join(root, "state");
  const secret = "fixture-coral-42";
  const output = `Error: lookup failed for ${secret}\n`;
  const model = {
    services: {
      web: {
        build: { context: "." },
        secrets: ["api_secret"],
      },
    },
    secrets: {
      api_secret: { file: "./deploy.secret" },
    },
  };
  const dock = installFakeDocker(root, {
    model,
    logs: output,
    exec: [{ when: "secret-check", status: 2, stdout: output }],
  });
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { "deploy.secret": `${secret}\n` },
  });
  const store = deploymentStore(stateDir);
  const run = "i-33333333-3333-4333-8333-333333333333";
  const deployment = await store.start(
    run,
    { key: "merge:1", repos: [{ dir: repo }] },
    {
      approved: {
        compose: model,
        services: ["web"],
        environment_sha256: "a".repeat(64),
      },
    },
  );
  t.after(async () => {
    await store.stop(run, deployment.deployment_id).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  });

  dock.setControl({
    model,
    logs: output,
    exec: [{ when: "secret-check", status: 2, stdout: output }],
  });
  const receipt = await store.check(run, {
    deployment_id: deployment.deployment_id,
    claim: "AC-1",
    service: "web",
    argv: ["sh", "-c", "secret-check"],
    expected: "AC-1: holds",
    observation: "verification using a secret",
    lifecycle: true,
  }, 600);
  const status = await store.status(run, deployment.deployment_id, "web");

  assert.equal(JSON.stringify(receipt).includes(secret), false);
  assert.equal(status.logs.includes(secret), false);
});
