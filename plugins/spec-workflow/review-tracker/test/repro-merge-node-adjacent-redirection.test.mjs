import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rejects a Node TAP file-only result with an adjacent input redirection", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const file = "plugins/spec-workflow/review-tracker/test/repro-merge-node-entry.test.mjs";
  const cmd = `node --test --test-reporter=tap --test-name-pattern=^unmatched$ ${file}</dev/null`;
  // Captured from Node 26.13.0 running this command through /bin/sh.
  const output = `TAP version 13
1..0
# Subtest: ${file}
ok 1 - ${file}
  ---
  duration_ms: 32.548417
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
# duration_ms 35.6455
`;

  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    console.log(JSON.stringify(checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
    )));
  `, cmd], { input: output, encoding: "utf8" });

  assert.equal(child.status, 0, child.stderr);
  const row = JSON.parse(child.stdout);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
  assert.equal(row.executed_count, 0);
});
