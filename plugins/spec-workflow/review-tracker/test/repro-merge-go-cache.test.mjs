import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("a merge reproduction rejects a verbose Go run with only cached test bodies", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const output = [
    "=== RUN   TestCached",
    "--- PASS: TestCached (0.00s)",
    "PASS",
    "ok  \texample.com/cached\t(cached)",
    "testing: warning: no tests to run",
    "PASS",
    "ok  \texample.com/fresh\t0.004s [no tests to run]",
    "",
  ].join("\n");

  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: "go test -v ./...", check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
    );
    console.log(JSON.stringify(row));
  `], { input: output, encoding: "utf8" });

  assert.equal(child.status, 0, child.stderr);
  const row = JSON.parse(child.stdout);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
  assert.match(row.acceptance_reason, /exits without running a test/);
});
