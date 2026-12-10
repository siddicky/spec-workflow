// Perf sprint 1, item 2: one batched `docker inspect` per snapshot, concurrent callers share one in-flight snapshot, and a 2 second down timeout.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("concurrent checks on two services of one deployment share one snapshot and one inspect call", async (t) => {
  const root = tmpRoot("orb-snap-");
  const pathBefore = process.env.PATH;
  t.after(() => { process.env.PATH = pathBefore; fs.rmSync(root, { recursive: true, force: true }); });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    model: { services: { web: { build: { context: "." } }, db: { image: "postgres:16" } } },
    exec: [{ when: "echo ok", stdout: "ok\n" }],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-11111111-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const before = dock.calls().filter(({ sub }) => sub === "inspect").length;
    const mk = (service, claim) => ({ deployment_id: dep.deployment_id, service, claim, argv: ["echo", "ok"], expected: "ok", observation: "prints ok", lifecycle: false });
    const receipts = await Promise.all([store.check(run, mk("web", "P-1.1"), 600), store.check(run, mk("db", "P-1.2"), 600)]);
    assert.equal(receipts.length, 2);
    const inspects = dock.calls().filter(({ sub }) => sub === "inspect").slice(before);
    assert.equal(inspects.length, 1, "one inspect call for both services");
    assert.deepEqual(inspects[0].ids.slice().sort(), ["c-db", "c-web"]);
  } finally {
    await store.stop(run, dep.deployment_id);
  }
  const down = dock.calls().find(({ sub }) => sub === "down");
  assert.ok(down.args.join(" ").includes("--timeout 2"), "down waits 2 seconds, not 10");
});
