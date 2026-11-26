import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rejects a file-only Node result for a discovered filename with a space", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  // Node 26 spec-reporter output for an unmatched name pattern,
  // with the file title changed to a discoverable filename containing a space.
  const output = `✔ fixtures/a case.test.mjs (32.590333ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 35.585084
`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult, checkPassed } from ${JSON.stringify(classifier)};
    const row = checkResult(
      {
        cmd: "node --test --test-reporter=spec --test-name-pattern=^unmatched$",
        check_kind: "behavioral_test",
        require_ran: true,
      },
      { exit: 0, log: 0 },
    );
    console.log(JSON.stringify({ passed: checkPassed(row), count: row.executed_count }));
  `], { input: output, encoding: "utf8" });

  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { passed: false, count: 0 });
});
