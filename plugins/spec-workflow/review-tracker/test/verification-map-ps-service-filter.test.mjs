import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

test("compose ps returns only the named service and its own state", () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-ps-service-"));
  try {
    const docker = installVmapDocker(root);
    try {
      const project = `specwf-${"a".repeat(32)}`;
      docker.setRegistry({
        projects: { [project]: {} },
        containers: [
          { id: "web-1", project, service: "web", state: "running", health: "healthy" },
          { id: "worker-1", project, service: "worker", state: "exited" },
        ],
      });
      const result = spawnSync(process.execPath, [
        docker.bin, "compose", "--project-directory", root, "-p", project,
        "ps", "--all", "--format", "json", "worker",
      ], { encoding: "utf8" });

      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      const rows = JSON.parse(result.stdout);
      assert.deepEqual(
        rows.map(({ Service, State }) => [Service, State]),
        [["worker", "exited"]],
      );
    } finally {
      docker.restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
