import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

test("down after a failed up leaves the registry absent", () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-noop-"));
  try {
    const docker = installVmapDocker(root, { fail: { up: { status: 1 } } });
    try {
      const project = `specwf-${"1".repeat(32)}`;
      const call = (sub) => spawnSync(process.execPath, [
        docker.bin, "compose", "--project-directory", root, "-p", project, sub,
      ], { encoding: "utf8" });
      const registry = path.join(docker.dir, "registry.json");

      const up = call("up");
      assert.equal(up.status, 1, up.stderr);
      assert.equal(fs.existsSync(registry), false);

      const down = call("down");
      assert.equal(down.status, 0, down.stderr);
      assert.deepEqual(docker.calls().map(({ sub, status }) => [sub, status]), [
        ["up", 1],
        ["down", 0],
      ]);
      assert.equal(fs.existsSync(registry), false, "down must leave the registry absent");
    } finally {
      docker.restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
