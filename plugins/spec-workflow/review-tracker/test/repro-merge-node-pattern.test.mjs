import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("fixture.test.mjs", () => {
  assert.equal(2 + 2, 4);
});

test("credits a passing test selected by a quoted alternation", () => {
  const file = fileURLToPath(import.meta.url);
  const pattern = "^fixture\\.test\\.mjs$|^no-such-test$";
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [
    "--test", "--test-reporter=tap", "--test-name-pattern", pattern, file,
  ], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ok \d+ - fixture\.test\.mjs$/m);

  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const cmd = `node --test --test-reporter=tap --test-name-pattern='${pattern}' ${JSON.stringify(file)}`;
  const classified = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
    );
    console.log(JSON.stringify(row));
  `, cmd], { input: run.stdout, encoding: "utf8", env });
  assert.equal(classified.status, 0, classified.stderr);
  const row = JSON.parse(classified.stdout);
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});
