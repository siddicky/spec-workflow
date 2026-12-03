// The repro-merge Node cases: how check-delta classifies a Node report when the command names files in
// every spelling a shell can produce. One case per distinct fault path, folded from the nine former
// repro-merge-node-*.test.mjs files (same setups, same captured outputs, same assertions).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const classifier = new URL("../bin/check-delta.mjs", import.meta.url).href;
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;

// Runs checkResult on `output` as if the row's command had been `command`; `extra` adds the third
// checkResult argument (e.g. { cwd }), `childEnv` overrides the child's environment.
function classify(output, command, { extra, childEnv } = {}) {
  const third = extra ? `, ${JSON.stringify(extra)}` : "";
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 }${third},
    );
    console.log(JSON.stringify(row));
  `, command], { input: output, encoding: "utf8", env: childEnv ?? env });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

// The one test a `--test-name-pattern=^fixture\.test\.mjs$` run of this file selects and credits.
test("fixture.test.mjs", () => {
  assert.equal(2 + 2, 4);
});

// entry: a file-only fallback entry whose path contains spaces is a zero-run, never a pass
test("rejects a Node fallback file entry whose path contains spaces", () => {
  const cmd = 'node --test --test-reporter=tap "tests/repro cases/merge.test.mjs"';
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

// entry: a real run of this file whose credited title merely looks like a filename is accepted
test("credits a real Node test whose title looks like a filename", () => {
  const run = spawnSync(process.execPath, [
    "--test", "--test-reporter=tap", "--test-name-pattern=^fixture\\.test\\.mjs$", SELF,
  ], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ok \d+ - fixture\.test\.mjs$/m);
  const row = classify(run.stdout, `node --test ${JSON.stringify(SELF)}`);
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// pattern: a quoted alternation selects the real test and is credited
test("credits a passing test selected by a quoted alternation", () => {
  const pattern = "^fixture\\.test\\.mjs$|^no-such-test$";
  const run = spawnSync(process.execPath, [
    "--test", "--test-reporter=tap", "--test-name-pattern", pattern, SELF,
  ], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ok \d+ - fixture\.test\.mjs$/m);
  const row = classify(run.stdout, `node --test --test-reporter=tap --test-name-pattern='${pattern}' ${JSON.stringify(SELF)}`);
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// adjacent-redirection: an input redirection glued to the last file argument
test("rejects a Node TAP file-only result with an adjacent input redirection", () => {
  const file = `${HERE}/fixture.test.mjs`;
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
  const row = classify(output, cmd);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
  assert.equal(row.executed_count, 0);
});

// chain: the report belongs to the second of two node invocations
test("rejects a file-only result from the second Node invocation", () => {
  const dir = "plugins/spec-workflow/review-tracker/test";
  const first = `${dir}/repro-merge-node.test.mjs`;
  const second = `${dir}/repro-merge-node.test.mjs`;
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
  const row = classify(output, cmd);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
});

// discovery-after-cd: a directory argument discovered after a cd, judged with a cwd
test("rejects a Node file-only result when directory discovery follows cd", () => {
  const cmd = "cd plugins/spec-workflow/review-tracker && node --test --test-reporter=tap --test-name-pattern=^unmatched$ test";
  // Node 26 TAP captured for the same file with the path passed directly.
  const output = `TAP version 13
1..0
# Subtest: test/repro-merge-node.test.mjs
ok 1 - test/repro-merge-node.test.mjs
  ---
  duration_ms: 29.582083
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
# duration_ms 32.3075
`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkResult, checkPassed } from ${JSON.stringify(classifier)};
    const row = checkResult(
      { cmd: process.argv[1], check_kind: "behavioral_test", require_ran: true },
      { exit: 0, log: 0 },
      { cwd: process.cwd() },
    );
    console.log(JSON.stringify({ passed: checkPassed(row), count: row.executed_count }));
  `, cmd], { input: output, encoding: "utf8", env });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { passed: false, count: 0 });
});

// discovery-space: a spec-reporter result for a discovered filename containing a space
test("rejects a file-only Node result for a discovered filename with a space", () => {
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
  `], { input: output, encoding: "utf8", env });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { passed: false, count: 0 });
});

// literal-parentheses: a quoted filename with parentheses
test("rejects a file-only Node TAP result for a quoted filename with parentheses", () => {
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
  const row = classify(output, cmd);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
  assert.equal(row.executed_count, 0);
});

// tap-escaped-path: an escaped `#` in the reported filename
test("rejects a file-only Node TAP result with an escaped filename", () => {
  const command =
    'node --test --test-reporter=tap --test-name-pattern=^missing$ "tests/repro#case.test.mjs"';
  const output = String.raw`TAP version 13
1..0
# Subtest: tests/repro\#case.test.mjs
ok 1 - tests/repro\#case.test.mjs
  ---
  duration_ms: 1.2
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
# duration_ms 20
`;
  const row = classify(output, command);
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
  assert.equal(row.executed_count, 0);
});

// tilde-path: a report after shell tilde expansion (HOME pointed at the cwd)
test("rejects a file-only Node TAP result after tilde expansion", () => {
  const rel = "plugins/spec-workflow/review-tracker/test/repro-merge-node.test.mjs";
  const cmd = `node --test --test-reporter=tap --test-name-pattern=^unmatched$ ~/${rel}`;
  const expanded = path.resolve(rel).replace(/[\\#]/g, "\\$&");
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
  const result = classify(output, cmd, { extra: { cwd: process.cwd() }, childEnv: { ...env, HOME: process.cwd() } });
  assert.equal(result.acceptance_valid, false, JSON.stringify(result));
  assert.equal(result.executed_count, 0);
});
