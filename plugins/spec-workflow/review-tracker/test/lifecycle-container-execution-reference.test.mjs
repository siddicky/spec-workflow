import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CHANGED_FILES_TARGET, deploymentStore } from "../server/orbstack.mjs";
import { containerRuns } from "../server/test-lifecycle.mjs";
import { installFakeDocker, tmpRoot, write } from "./helpers/realign.mjs";

test("both file proofs reference the recorded shared process", async (t) => {
  const root = tmpRoot("rt-execution-reference-");
  const savedPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = savedPath;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const run = "i-00000000-0000-0000-0000-000000000001";
  const deployment_id = "a".repeat(32);
  const dir = path.join(root, "orbstack", run, deployment_id);
  fs.mkdirSync(path.join(dir, "source"), { recursive: true });
  const list = path.join(dir, "changed.txt");
  write(list, "a.txt\n");
  const model = { services: { web: { image: "web",
    volumes: [{ type: "bind", source: list, target: CHANGED_FILES_TARGET }],
  } } };
  write(path.join(dir, "compose.json"), model);
  write(path.join(dir, "deployment.json"), {
    deployment_id, project: "specwf-test", status: "ready", target: "merge:1",
    source: { digest: "source" }, recipe_digest: "recipe",
  });
  const stdout = JSON.stringify({ testResults: [{
    name: "a.test.ts", status: "passed", startTime: 0, endTime: 200,
    assertionResults: [{ status: "passed" }],
  }] });
  installFakeDocker(root, { model,
    ps: [{ ID: "web1", Service: "web", State: "running", Health: "healthy" }],
    exec: [{ when: "vitest run", stdout }],
  });

  const store = deploymentStore(root);
  const batch = new Map();
  const check = (claim) => store.check(run, {
    deployment_id, service: "web", claim, runner: "vitest", files: ["a.test.ts"],
    expected: "ok", observation: "check passed",
  }, undefined, batch);
  const receipts = [await check("AC-1"), await check("AC-2")];
  assert.deepEqual(receipts.map(({ outcome }) => outcome), ["verified", "verified"]);
  const runs = containerRuns(receipts);
  assert.equal(runs.length, 1);
  for (const receipt of receipts) {
    assert.equal(receipt.file_proofs[0].batch_execution_id, runs[0].run);
    assert.equal(receipt.duration_ms, runs[0].duration_ms);
  }
});
