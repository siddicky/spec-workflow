import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

test("rejects a file-only Node TAP result after tilde expansion", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const file = "plugins/spec-workflow/review-tracker/test/repro-merge-node-entry.test.mjs";
  const cmd = `node --test --test-reporter=tap --test-name-pattern=^unmatched$ ~/${file}`;
  const expanded = path.resolve(file).replace(/[\\#]/g, "\\$&");
  const output = `TAP version 13
1..0
# Subtest: ${expanded}
ok 1 - ${expanded}
  ---
  duration_ms: 30.573083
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
# duration_ms 33.962584
`;

  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const result = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
      { cwd: process.cwd() },
    );
    console.log(JSON.stringify(result));
  `, cmd], {
    env: { ...process.env, HOME: process.cwd() },
    input: output,
    encoding: "utf8",
  });

  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.acceptance_valid, false, JSON.stringify(result));
  assert.equal(result.executed_count, 0);
});
