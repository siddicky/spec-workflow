import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rejects a Go package footer without evidence that a test ran", () => {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: "go test ./...", check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
    );
    console.log(JSON.stringify(row));
  `], { input: "ok  \texample.com/skipped\t0.004s\n", encoding: "utf8" });

  assert.equal(child.status, 0, child.stderr);
  const row = JSON.parse(child.stdout);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
});
