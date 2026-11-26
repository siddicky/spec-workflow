import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("a failed Node TAP file entry after an empty plan counts as zero tests", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-tap-file-entry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "result.log");
  fs.writeFileSync(log, [
    "TAP version 13",
    "1..0",
    "# Subtest: unit",
    "not ok 1 - unit",
    "1..1",
    "# tests 1",
    "# pass 0",
    "# fail 1",
    "",
  ].join("\n"));

  for (const require_ran of [false, true]) {
    const result = checkResult({ cmd: "npm run unit", require_ran }, { exit: 1, log });
    assert.equal(result.executed_count, 0, `require_ran=${require_ran}`);
    assert.equal(result.acceptance_valid, false, `require_ran=${require_ran}`);
  }
});
