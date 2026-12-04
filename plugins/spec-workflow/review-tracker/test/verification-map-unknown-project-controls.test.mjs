import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

test("unknown-project Compose calls bypass controls and leave project state absent", () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-unknown-controls-"));
  try {
    const docker = installVmapDocker(root, {
      logs: "another deployment's log\n",
      fail: { ps: { status: 7 }, down: { status: 8 } },
    });
    try {
      const project = `specwf-${"2".repeat(32)}`;
      const results = ["ps", "logs", "down", "rm"].map((sub) => {
        const result = spawnSync(process.execPath, [
          docker.bin, "compose", "--project-directory", root, "-p", project, sub,
        ], { encoding: "utf8" });
        return { sub, status: result.status, stdout: result.stdout, stderr: result.stderr };
      });
      assert.equal(fs.existsSync(path.join(docker.dir, "registry.json")), false);
      assert.deepEqual(docker.calls().map(({ sub, status }) => [sub, status]), [
        ["ps", 0], ["logs", 0], ["down", 0], ["rm", 0],
      ], JSON.stringify(results));
      assert.deepEqual(JSON.parse(results[0].stdout), []);
      assert.equal(results[1].stdout, "");
      assert.ok(results.every(({ stderr }) => stderr === ""));
    } finally {
      docker.restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
