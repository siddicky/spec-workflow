import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rejects a file-only result from the second Node invocation", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const dir = "plugins/spec-workflow/review-tracker/test";
  const first = `${dir}/repro-merge-node-entry.test.mjs`;
  const second = `${dir}/repro-merge-node-pattern.test.mjs`;
  const cmd = `node --test --test-name-pattern=^unmatched$ ${first} >/dev/null && node --test --test-reporter=spec --test-name-pattern=^unmatched$ ${second}`;
  const output = `✔ ${second} (28.886125ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 31.767667
`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
    );
    console.log(JSON.stringify(row));
  `, cmd], { input: output, encoding: "utf8" });

  assert.equal(child.status, 0, child.stderr);
  const row = JSON.parse(child.stdout);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
});
