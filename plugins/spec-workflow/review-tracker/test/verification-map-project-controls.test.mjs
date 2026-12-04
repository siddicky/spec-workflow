import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

test("configured Compose results apply only to the named running project", async (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-project-controls-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const docker = installVmapDocker(root);
  t.after(() => docker.restore());

  const first = `specwf-${"a".repeat(32)}`;
  const second = `specwf-${"b".repeat(32)}`;
  const run = (project, ...args) => spawnSync(process.execPath, [
    docker.bin, "compose", "--project-directory", root, "-p", project, ...args,
  ], { encoding: "utf8" });

  for (const project of [first, second]) {
    const up = run(project, "up");
    assert.equal(up.status, 0, up.stderr);
  }

  await t.test("only the configured project gets the exec override", () => {
    docker.setControl({
      exec: { [first]: [{ when: "app", stdout: "first override\n" }] },
    });
    const args = ["exec", "-T", "app", process.execPath, "-e", 'console.log("snapshot")'];
    const configured = run(first, ...args);
    assert.equal(configured.status, 0, configured.stderr);
    assert.equal(configured.stdout, "first override\n");
    const unaffected = run(second, ...args);
    assert.equal(unaffected.status, 0, unaffected.stderr);
    assert.equal(unaffected.stdout, "snapshot\n");
  });

  await t.test("only the configured project gets the injected failure", () => {
    docker.setControl({ fail: { [first]: { ps: { status: 9, stderr: "first failure\n" } } } });
    const configured = run(first, "ps");
    assert.equal(configured.status, 9);
    assert.equal(configured.stderr, "first failure\n");
    const unaffected = run(second, "ps");
    assert.equal(unaffected.status, 0, unaffected.stderr);
    assert.deepEqual(JSON.parse(unaffected.stdout).map((row) => row.Service), ["app"]);
  });

  await t.test("a stopped project does not emit configured logs", () => {
    docker.setControl({ logs: { [first]: "first log\n" } });
    const running = run(first, "logs");
    assert.equal(running.status, 0, running.stderr);
    assert.equal(running.stdout, "first log\n");
    const stop = run(first, "stop");
    assert.equal(stop.status, 0, stop.stderr);
    const stopped = run(first, "logs");
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.equal(stopped.stdout, "");
  });
});
