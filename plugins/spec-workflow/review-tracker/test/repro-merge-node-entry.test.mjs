import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cmd = 'node --test --test-reporter=tap "tests/repro cases/merge.test.mjs"';

function classify(output, command) {
  const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
    );
    console.log(JSON.stringify(row));
  `, command], { input: output, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test("rejects a Node fallback file entry whose path contains spaces", () => {
  const row = classify(`TAP version 13
1..0
# Subtest: tests/repro cases/merge.test.mjs
ok 1 - tests/repro cases/merge.test.mjs
  ---
  duration_ms: 30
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
# duration_ms 33
`, `${cmd} --test-name-pattern=missing`);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
  assert.match(row.acceptance_reason, /exits without running a test/);
});

test("fixture.test.mjs", () => {
  assert.equal(2 + 2, 4);
});

test("credits a real Node test whose title looks like a filename", () => {
  const file = fileURLToPath(import.meta.url);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [
    "--test", "--test-reporter=tap", "--test-name-pattern=^fixture\\.test\\.mjs$", file,
  ], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ok \d+ - fixture\.test\.mjs$/m);
  const row = classify(run.stdout, `node --test ${JSON.stringify(file)}`);
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});
