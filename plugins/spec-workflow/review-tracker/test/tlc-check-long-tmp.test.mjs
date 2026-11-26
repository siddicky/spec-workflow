import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the TLC contract shard passes with a 100-character temp root", (t) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-tlc-long-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const tempRoot = path.join(scratch, "x".repeat(Math.max(1, 99 - scratch.length)));
  fs.mkdirSync(tempRoot);

  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("RT_")) delete env[key];
  }
  Object.assign(env, {
    TMPDIR: tempRoot,
    RT_ONLY: "tlc-check",
    RT_LOGS: path.join(scratch, "logs"),
    TLC_REAL_JAR: path.join(scratch, "absent.jar"),
  });

  const runner = fileURLToPath(new URL("./run-all.sh", import.meta.url));
  const result = spawnSync("zsh", [runner], { env, encoding: "utf8", timeout: 120_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^tlc-check\s+ok\s+\d+s\s+\d+ passed, 0 failed$/m);
});
