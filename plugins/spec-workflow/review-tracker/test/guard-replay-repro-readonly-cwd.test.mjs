import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the replay cleanup regression runs from a read-only worktree", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "guard-replay-readonly-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const temp = fs.realpathSync(scratch);
  const env = { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };
  delete env.NODE_TEST_CONTEXT;

  const target = fileURLToPath(new URL(
    "./guard-coverage-replay-cleanup-repro.test.mjs", import.meta.url,
  ));
  const result = spawnSync(process.execPath, [
    "--permission",
    "--allow-fs-read=*",
    `--allow-fs-write=${temp}/*`,
    "--allow-child-process",
    "--test",
    "--test-isolation=none",
    target,
  ], {
    cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
    env,
    encoding: "utf8",
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
