import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

test("compose exec rejects an exited service in a running project", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-exited-service-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const project = `specwf-${"a".repeat(32)}`;
  const docker = installVmapDocker(root, {
    exec: { [project]: [{ when: "worker", stdout: "worker ready\n" }] },
  });
  t.after(() => docker.restore());
  docker.setRegistry({
    projects: { [project]: {} },
    containers: [
      { id: "web-1", project, service: "web", state: "running" },
      { id: "worker-1", project, service: "worker", state: "exited" },
    ],
  });

  const result = spawnSync(process.execPath, [
    docker.bin, "compose", "--project-directory", root, "-p", project,
    "exec", "-T", "worker", process.execPath, "-e", "process.exit(0)",
  ], { encoding: "utf8" });

  assert.ifError(result.error);
  assert.deepEqual([result.status, result.stdout], [1, ""]);
});
