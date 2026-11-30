import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("the masked-pipe TAP todo reason cites KI-5 and the known-issues file", () => {
  const suite = fileURLToPath(new URL("./zero-test-property.test.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [
    "--test", "--test-reporter=tap",
    "--test-name-pattern", "^P-6\\.3 P2-masked-pipe",
    suite,
  ], { env: childEnv(), encoding: "utf8", timeout: 30000 });

  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const result = run.stdout.match(
    /^(?:not )?ok \d+ - P-6\.3 P2-masked-pipe \(known issue KI-5\) # TODO([^\r\n]*)$/m,
  );
  assert.ok(result, run.stdout);
  assert.match(result[1], /\bKI-5\b/);
  assert.ok(result[1].includes(".claude/specs/s01-property-reliability.known-issues.md"));
});
