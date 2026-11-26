import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

for (const cmd of ["npm t", "npm run unit"]) {
  test(`${cmd} rejects a file-only Node report without an explicit check kind`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-untagged-zero-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const log = path.join(dir, "result.log");
    fs.writeFileSync(log, [
      "TAP version 13",
      "ok 1 - tests/a.test.mjs",
      "1..1",
      "# tests 1",
      "# pass 1",
      "# fail 0",
      "",
    ].join("\n"));

    const result = checkResult({ cmd }, { exit: 0, log });
    assert.equal(result.executed_count, 0);
    assert.equal(result.acceptance_valid, false);
  });
}
