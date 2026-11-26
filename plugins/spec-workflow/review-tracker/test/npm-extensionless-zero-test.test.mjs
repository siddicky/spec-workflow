import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("an npm-script row rejects a file-only Node TAP report for an extensionless file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-extensionless-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fixture = path.join(dir, "unit");
  fs.writeFileSync(fixture, "// This file registers no tests.\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", fixture], {
    encoding: "utf8",
    env,
  });
  assert.equal(run.status, 0, run.stderr);

  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, run.stdout);
  const result = checkResult({ cmd: "npm run unit" }, { exit: run.status, log });
  assert.deepEqual(
    { executed: result.executed_count, accepted: result.acceptance_valid },
    { executed: 0, accepted: false },
  );
});
