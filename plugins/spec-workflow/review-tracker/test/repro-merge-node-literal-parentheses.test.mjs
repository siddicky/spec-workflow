import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rejects a file-only Node TAP result for a quoted filename with parentheses", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const file = "tests/add-negative(merge).test.mjs";
  const cmd = `node --test --test-reporter=tap --test-name-pattern=^unmatched$ '${file}'`;
  // Node 26 file-only TAP shape, with the fixture filename substituted.
  const output = `TAP version 13
1..0
# Subtest: ${file}
ok 1 - ${file}
  ---
  duration_ms: 30.684166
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
# duration_ms 33.5265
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
