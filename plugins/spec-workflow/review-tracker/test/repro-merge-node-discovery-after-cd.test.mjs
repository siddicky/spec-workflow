import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rejects a Node file-only result when directory discovery follows cd", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const cmd = "cd plugins/spec-workflow/review-tracker && node --test --test-reporter=tap --test-name-pattern=^unmatched$ test";
  // Node 26 TAP captured for the same file with the path passed directly.
  const output = `TAP version 13
1..0
# Subtest: test/repro-merge-node-entry.test.mjs
ok 1 - test/repro-merge-node-entry.test.mjs
  ---
  duration_ms: 29.582083
  type: 'test'
  ...
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 32.3075
`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult, checkPassed } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
      { cwd: process.cwd() },
    );
    console.log(JSON.stringify({ passed: checkPassed(row), count: row.executed_count }));
  `, cmd], { input: output, encoding: "utf8" });

  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { passed: false, count: 0 });
});
