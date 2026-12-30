import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CHANGED_FILES_TARGET, deploymentStore } from "../server/orbstack.mjs";
import { containerRuns, reportLines } from "../server/test-lifecycle.mjs";
import { installFakeDocker, tmpRoot, write } from "./helpers/realign.mjs";

function fixture(t) {
  const state = tmpRoot("rt-container-launch-");
  const savedPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = savedPath;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const run = "i-00000000-0000-0000-0000-000000000001";
  const deployment_id = "a".repeat(32);
  const dir = path.join(state, "orbstack", run, deployment_id);
  fs.mkdirSync(path.join(dir, "source"), { recursive: true });
  const list = path.join(dir, "changed-files.txt");
  write(path.join(dir, "deployment.json"), {
    deployment_id, project: "specwf-test", status: "ready", target: "merge:1",
    source: { digest: "same-source" }, recipe_digest: "same-recipe",
    environment_sha256: "e".repeat(64),
  });
  const model = { services: { web: {
    image: "web",
    volumes: [{ type: "bind", source: list, target: CHANGED_FILES_TARGET }],
  } } };
  write(path.join(dir, "compose.json"), model);
  write(list, "first.txt\n");
  const vitestOutput = JSON.stringify({
    testResults: [{
      name: "a.test.ts", status: "passed", startTime: 0, endTime: 500,
      assertionResults: [{ status: "passed" }],
    }],
  });
  const docker = installFakeDocker(state);
  const setImage = (container) => docker.setControl({
    model,
    ps: [{ ID: container, Service: "web", State: "running", Health: "healthy" }],
    exec: [{ when: "vitest run", stdout: vitestOutput }, { when: "echo ok", stdout: "ok\n" }],
  });
  setImage("container-a");
  const store = deploymentStore(state);
  const claim = { deployment_id, service: "web", claim: "AC-1", expected: "ok", observation: "check passed" };
  return {
    list, setImage, calls: docker.calls,
    check: (params, batch) => store.check(run, { ...claim, ...params }, undefined, batch),
    prewarm: (params, batch) =>
      store.prewarmFileBatch(run, { deployment_id, service: "web", checks: [{ ...claim, ...params }] }, batch),
  };
}

function assertFresh(receipts) {
  assert.deepEqual(receipts.map(({ outcome }) => outcome), ["verified", "verified"]);
  const runs = containerRuns(receipts);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].cmd, runs[1].cmd);
  const row = reportLines({ test_lifecycle: true, container_runs: runs })
    .find((line) => line.startsWith("| merge |"));
  assert.match(row, /\| 0 \| 0 s \|$/);
}

test("container process identity is captured at launch", async (t) => {
  await t.test("prewarmed tests use the changed-file list they actually saw", async (t) => {
    const box = fixture(t);
    const params = { runner: "vitest", files: ["a.test.ts"] };
    const batch = new Map();
    await box.prewarm(params, batch);
    write(box.list, "second.txt\n");
    const first = await box.check(params, batch);
    const second = await box.check(params, new Map());
    const launched = box.calls().filter(({ sub, argv }) =>
      sub === "exec" && argv.join(" ").includes("vitest run"));
    assert.deepEqual(launched.map(({ mounted }) => mounted.SPEC_RALPH_CHANGED_FILES),
      ["first.txt\n", "second.txt\n"]);
    assertFresh([first, second]);
  });

  await t.test("a replacement service gets a fresh image identity inside one batch", async (t) => {
    const box = fixture(t);
    const batch = new Map();
    const argv = ["echo", "ok"];
    const first = await box.check({ argv, timeout_sec: 20 }, batch);
    box.setImage("container-b");
    const second = await box.check({ argv, timeout_sec: 21 }, batch);
    assert.equal(box.calls().filter(({ sub, argv }) =>
      sub === "exec" && argv.join(" ") === "echo ok").length, 2);
    assertFresh([first, second]);
  });
});
