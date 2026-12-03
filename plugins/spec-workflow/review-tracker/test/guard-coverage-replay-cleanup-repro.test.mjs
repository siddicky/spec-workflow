import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("a failed Git setup removes the replay-alias fixture", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), ".replay-fixture-repro-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const tmp = path.join(scratch, "tmp");
  const emptyBin = path.join(scratch, "bin");
  fs.mkdirSync(tmp);
  fs.mkdirSync(emptyBin);

  const target = fileURLToPath(new URL("./guard-coverage-replay-alias-type.test.mjs", import.meta.url));
  const env = { ...process.env, PATH: emptyBin, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", target], { env, encoding: "utf8" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /spawnSync git ENOENT/);
  assert.deepEqual(fs.readdirSync(tmp), [], "failed fixture setup left a directory behind");
});
