import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore, proofBatchKey } from "../server/orbstack.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("the batch key changes with HEAD even if snapshot bytes do not", () => {
  const info = { target: "merge:1", source: { heads: { ".": "head-1" }, digest: "same" } };
  const images = { "container-1": { image: "sha256:img", service: "web" } };
  const check = { service: "web", argv: ["node", "--test"], timeout_sec: 120, level: "unit" };
  assert.notEqual(proofBatchKey(info, images, check), proofBatchKey({
    ...info, source: { ...info.source, heads: { ".": "head-2" } },
  }, images, check));
});

test("one deterministic output can prove two claims but cannot invent a third", async (t) => {
  const root = tmpRoot("rt-proof-batch-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, { exec: [{
    when: "node --test suite.mjs",
    stdout: "TAP version 13\nok 1 - behavior\n1..1\n# tests 1\n# pass 1\n# fail 0\nAC-1: shown\nAC-2: shown\n",
  }] });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-963d8b5a-41de-4425-a399-075f93b6c750";
  const deployment = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const check = (claim) => store.check(run, {
      deployment_id: deployment.deployment_id, service: "web", argv: ["node", "--test", "suite.mjs"],
      expected: `${claim}: shown`, observation: "suite assertion", claim, level: "unit", reuse: "deterministic",
    }, 600, batch);
    const one = await check("AC-1");
    const two = await check("AC-2");
    const missing = await check("AC-3");
    assert.equal(one.outcome, "verified");
    assert.equal(two.outcome, "verified");
    assert.equal(two.reused_from, one.evidence_id);
    assert.equal(missing.outcome, "blocked");
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 1);
  } finally {
    await store.stop(run, deployment.deployment_id);
  }
});
