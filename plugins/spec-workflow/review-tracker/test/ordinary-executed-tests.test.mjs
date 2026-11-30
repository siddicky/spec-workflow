import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCheckRow } from "../bin/lane-iter.mjs";
import { checkPassed, checkResult } from "../bin/check-delta.mjs";

for (const [runner, empty, mixed] of [
  ["unittest", "Ran 1 test\nOK (skipped=1)", "Ran 2 tests\nOK (skipped=1)"],
  ["rspec", "1 example, 0 failures, 1 pending", "2 examples, 0 failures, 1 pending"],
  ["go test -v", "--- PASS: TestCached (0s)\nok pkg/a (cached)", "--- PASS: TestCached (0s)\nok pkg/a (cached)\n--- PASS: TestFresh (0s)\nok pkg/b 0.003s"],
]) {
  test(`ordinary and reproduction checks count executed bodies for ${runner}`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-executed-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const log = path.join(dir, "check.log");
    for (const require_ran of [false, true]) {
      const check = { cmd: runner, check_kind: "behavioral_test", require_ran };
      fs.writeFileSync(log, empty);
      assert.equal(checkPassed(checkResult(check, { log, exit: 0 })), false);
      fs.writeFileSync(log, mixed);
      const result = checkResult(check, { log, exit: 0 });
      assert.equal(result.executed_count, 1);
      assert.equal(checkPassed(result), true);
    }
  });
}

test("a failed Node test remains a failure when a downstream pipe exits successfully", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-masked-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "check.log");
  const check = { cmd: "node --test example.test.mjs | cat", check_kind: "behavioral_test" };
  for (const failed of [1, 0]) {
    fs.writeFileSync(log, `TAP version 13\n1..1\n# tests 1\n# pass ${1 - failed}\n# fail ${failed}\n`);
    const row = checkResult(check, { log, exit: 0 });
    assert.equal(row.executed_count, 1);
    assert.equal(checkPassed(row), failed === 0);
  }
});

test("the behavioral runner preserves upstream failure even when output is discarded", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pipe-status-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "check.log");
  const options = { cwd: dir, pathEnv: process.env.PATH, timeoutSec: 5, log };
  for (const [cmd, exit] of [["false | cat", 1], ["true | cat", 0]]) {
    const row = await runCheckRow({ cmd, check_kind: "behavioral_test" }, options);
    assert.equal(row.exit, exit);
  }
  const staticRow = await runCheckRow({ cmd: "false | cat", check_kind: "static_assertion" }, options);
  assert.equal(staticRow.exit, 0);
});
