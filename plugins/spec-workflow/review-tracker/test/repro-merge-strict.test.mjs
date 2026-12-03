// F-013: a reproduction whose command is already a merge check makes that row strict (require_ran), and a node --test row of
// any kind counts a file-only TAP result as zero tests run. Builds are created under old rules, like repro-handover's. No model call.
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-repro-strict-")));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.NODE_TEST_CONTEXT;
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true);
const { checkResult } = await import("../bin/check-delta.mjs");

const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const call = (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// ---- unit: the classifier
const FILE_ONLY = (file) => `TAP version 13\nok 1 - ${file}\n  ---\n  duration_ms: 1.2\n  type: 'test'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n`;
const classify = (check, text) => {
  const log = path.join(root, `log-${Math.random().toString(36).slice(2)}.txt`);
  fs.writeFileSync(log, text);
  return checkResult(check, { exit: 0, log });
};

test("an ordinary behavioral node --test row whose only TAP entry is the file fails as a non-run", () => {
  for (const check_kind of ["behavioral_test", "regression_check"]) {
    const row = classify({ cmd: "node --test tests/a.test.mjs", check_kind }, FILE_ONLY("tests/a.test.mjs"));
    assert.equal(row.acceptance_valid, false, JSON.stringify(row));
    assert.match(row.acceptance_reason, /exits without running a test/);
  }
});

test("an ordinary node --test row with no kind given and a file-only result fails too", () => {
  const row = classify({ cmd: "node --test tests/a.test.mjs" }, FILE_ONLY("tests/a.test.mjs"));
  assert.equal(row.acceptance_valid, false, JSON.stringify(row));
});

test("a real passing node --test run still passes, as an ordinary row and as a strict one", () => {
  const file = path.join(root, "real.test.mjs");
  write(file, 'import test from "node:test";\ntest("one", () => {});\ntest("two", () => {});\n');
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], { encoding: "utf8", env: process.env });
  assert.equal(run.status, 0, run.stderr);
  for (const strict of [false, true]) {
    const row = classify({ cmd: `node --test ${file}`, check_kind: "behavioral_test", ...(strict ? { require_ran: true } : {}) }, run.stdout);
    assert.equal(row.acceptance_valid, true, `${strict}: ${row.acceptance_reason}`);
    assert.equal(row.executed_count, 2);
  }
});

// F-014: the rule follows the output, not the command: an npm script runs node --test too
const SPEC_FILE_ONLY = (file) => `✔ ${file} (1.2ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 20\n`;

test("an ordinary npm-wrapped node test row whose only entry is the file fails as a non-run", () => {
  for (const cmd of ["npm test", "npm run test", "npm t", "npx some-wrapper"]) {
    for (const output of [FILE_ONLY("tests/a.test.mjs"), SPEC_FILE_ONLY("tests/a.test.mjs")]) {
      const row = classify({ cmd, check_kind: "behavioral_test" }, output);
      assert.equal(row.acceptance_valid, false, `${cmd}: ${JSON.stringify(row)}`);
      assert.match(row.acceptance_reason, /exits without running a test/);
    }
  }
});

test("an untagged npm alias or named script rejects a file-only Node report", () => {
  for (const cmd of ["npm t", "npm run unit"]) {
    for (const output of [FILE_ONLY("tests/a.test.mjs"), SPEC_FILE_ONLY("tests/a.test.mjs")]) {
      const row = classify({ cmd }, output);
      assert.equal(row.executed_count, 0, `${cmd}: ${JSON.stringify(row)}`);
      assert.equal(row.acceptance_valid, false, `${cmd}: ${JSON.stringify(row)}`);
    }
  }
});

// What Node prints for a test file in which no test ran (observed with --test-name-pattern matching nothing): the file's own
// "1..0" plan, its "# Subtest:" line, then the file entry. The marker is structural: the entry's name and the command are not.
const NO_TEST_RAN = (title) => `TAP version 13\n1..0\n# Subtest: ${title}\nok 1 - ${title}\n  ---\n  duration_ms: 30.29\n  type: 'test'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 40\n`;
const REAL_TEST = "TAP version 13\n# Subtest: real one\nok 1 - real one\n  ---\n  duration_ms: 0.3\n  type: 'test'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n";

test("a file entry after an unindented 1..0 counts zero tests whatever the command, check kind or file name", () => {
  for (const title of ["unit", "tests/a.test.mjs", "run tests", "spec/Suite.js", "dir with space/check"]) {
    for (const check of [{ cmd: "npm run unit" }, { cmd: "npm t" }, { cmd: "make check" }, { cmd: "node --test tests/", check_kind: "behavioral_test" }, { cmd: "npm test", check_kind: "regression_check" }]) {
      for (const require_ran of [false, true]) {
        const row = classify({ ...check, require_ran }, NO_TEST_RAN(title));
        assert.equal(row.executed_count, 0, `${title} / ${JSON.stringify(check)}: ${JSON.stringify(row)}`);
        assert.equal(row.acceptance_valid, false, `${title} / ${JSON.stringify(check)}`);
      }
    }
  }
});

// a failed (not ok) file entry after an unindented 1..0 is a file entry too: no test body ran
const NO_TEST_RAN_FAILED = (title) => `TAP version 13\n1..0\n# Subtest: ${title}\nnot ok 1 - ${title}\n1..1\n# tests 1\n# pass 0\n# fail 1\n`;
test("a not ok file entry after an unindented 1..0 counts zero tests whatever the command", () => {
  for (const check of [{ cmd: "npm run unit" }, { cmd: "make check" }, { cmd: "node --test tests/", check_kind: "behavioral_test" }]) {
    for (const require_ran of [false, true]) {
      const row = classify({ ...check, require_ran }, NO_TEST_RAN_FAILED("unit"));
      assert.equal(row.executed_count, 0, `${JSON.stringify(check)} require_ran=${require_ran}: ${JSON.stringify(row)}`);
      assert.equal(row.acceptance_valid, false, JSON.stringify(check));
    }
  }
});

test("an extensionless file in a plain node --test row, with no npm, counts zero tests", () => {
  const file = path.join(root, "extensionless-unit");
  write(file, "// registers no test\n");
  const cmd = `node --test --test-reporter=tap ${file}`;
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], { encoding: "utf8", env: process.env });
  assert.equal(run.status, 0, run.stderr);
  for (const c of [{ cmd }, { cmd, check_kind: "behavioral_test" }, { cmd: "node --test --test-reporter=tap", check_kind: "behavioral_test" }]) {
    const row = classify(c, run.stdout);
    assert.deepEqual({ executed: row.executed_count, accepted: row.acceptance_valid }, { executed: 0, accepted: false }, JSON.stringify(c));
  }
});

test("an npm-script row rejects a file-only Node TAP report for an extensionless file", () => {
  const file = path.join(root, "npm-extensionless-unit");
  write(file, "// registers no test\n");
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], { encoding: "utf8", env: process.env });
  assert.equal(run.status, 0, run.stderr);
  const row = classify({ cmd: "npm run unit" }, run.stdout);
  assert.deepEqual({ executed: row.executed_count, accepted: row.acceptance_valid }, { executed: 0, accepted: false });
});

test("guard: a real test whose title looks like a file, with no 1..0 before it, still counts", () => {
  const output = REAL_TEST.replaceAll("real one", "unit");
  for (const cmd of ["npm run unit", "npm test"]) {
    const row = classify({ cmd }, output);
    assert.equal(row.executed_count, 1, cmd);
    assert.equal(row.acceptance_valid, true, cmd);
  }
  assert.equal(classify({ cmd: "npm test" }, REAL_TEST).executed_count, 1);
});

test("a 1..0 file entry next to a real test discounts only the file entry", () => {
  const mixed = "TAP version 13\n# Subtest: real one\nok 1 - real one\n  ---\n  type: 'test'\n  ...\n1..0\n# Subtest: other\nok 2 - other\n  ---\n  type: 'test'\n  ...\n1..2\n# tests 2\n# suites 0\n# pass 2\n# fail 0\n";
  const row = classify({ cmd: "npm test" }, mixed);
  assert.equal(row.executed_count, 1);
  assert.equal(row.acceptance_valid, true);
});

test("an ordinary npm-wrapped node test row with a real passing test passes", () => {
  const file = path.join(root, "npm-real.test.mjs");
  write(file, 'import test from "node:test";\ntest("one", () => {});\n');
  for (const reporter of ["tap", "spec"]) {
    const run = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, file], { encoding: "utf8", env: process.env });
    assert.equal(run.status, 0, run.stderr);
    const row = classify({ cmd: "npm test", check_kind: "behavioral_test" }, run.stdout);
    assert.equal(row.acceptance_valid, true, `${reporter}: ${row.acceptance_reason}`);
    assert.equal(row.executed_count, 1);
  }
});

test("guard: a non-node command whose output is not Node's report keeps the ordinary result", () => {
  // no TAP header and no Node summary: a file-named entry is not recognised as a file entry on an ordinary row
  const output = "ok 1 - tests/a.test.mjs\n# tests 1\n# pass 1\n# fail 0\n";
  const row = classify({ cmd: "./run-suite.sh", check_kind: "behavioral_test" }, output);
  assert.equal(row.acceptance_valid, true, JSON.stringify(row));
  assert.equal(row.executed_count, 1);
  // the same output on a strict row is still refused
  const strict = classify({ cmd: "./run-suite.sh", check_kind: "behavioral_test", require_ran: true }, output);
  assert.equal(strict.acceptance_valid, false);
});

// ---- end to end: one real reproduction through the lane, attest and merge machinery; its command is then made an AC's check
const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const REPRO_FILE = "tests/add-negative.test.mjs";
const REPRO_CMD = `node --test ${REPRO_FILE}`;
const reproTest = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("add keeps the sign of a negative operand", () => {\n  assert.equal(add(-1, 1), 0);\n});\n`;
const block = `REPRO R-1: add drops the sign\nFILE: ${REPRO_FILE}\nCMD: ${REPRO_CMD}\n\`\`\`js\n${reproTest}\`\`\`\n`;
const verdict = (task, stance) => `ATTEST ${task}: ${stance} — checked the diff and ran it\n`;
const sh = (text) => `printf '${text.replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;

const makeRepo = (name) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, "src/add.mjs"), BUGGY);
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const plan = `# strict plan\n> Status: APPROVED by user on 2026-11-20\n\n## Steps\n\n1. **Refactor add.** Files: \`src/add.mjs\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`test -f README.md\`\n`;
const runShell = (command, env = {}) => { const r = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } }); assert.equal(r.status, 0, r.stderr); };
const attest = async (run, laneId, text) => {
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, text);
  return call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
};
const iterate = async (run, executor, route) => {
  if (route) await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return lane;
};

// reproCmds: the commands the task's reproductions end up with; acCmd: the command the plan's AC-1 merge check is changed to
const scenario = async (name, { reproCmds, acCmd }) => {
  const repo = makeRepo(name);
  const planFile = path.join(root, `${name}.plan.md`); write(planFile, plan);
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, repro_citations: false });
  const one = await iterate(run, "echo '// refactored' >> src/add.mjs", true);
  await attest(run, one.lane_id, `${block}${verdict("T-1", "PARTIAL")}`);
  const two = await iterate(run, `printf '${FIXED}' > src/add.mjs`);
  assert.equal((await attest(run, two.lane_id, verdict("T-1", "FIXED"))).stance, "FIXED");
  const st = read(run.state_file);
  const [orig] = st.tasks[0].repros;
  assert.ok(orig.passed, "the reproduction passed on the lane");
  st.tasks[0].repros = reproCmds.map((cmd, i) => ({ ...orig, id: `R-${i + 1}`, cmd }));
  // the plan's merge check for AC-1, as a plan with a new behavioral check for it would hold it once the task is done
  st.merge_checks = [].concat(acCmd).map((cmd, i) => ({ ac: `AC-${i + 1}`, cmd, check_kind: "behavioral_test" }));
  write(run.state_file, st);
  const a = await call("assign_wave_merge", { run_id: run.run_id });
  runShell(a.command);
  const rec = await call("record_wave_merge", { run_id: run.run_id });
  const after = read(run.state_file);
  return { manifest: read(a.manifest_file), rec, merged: after.waves[0].merge.merge_checks, task: after.tasks[0] };
};
const rowsOf = (cmd, rows) => rows.filter((r) => r.cmd === cmd);

test("a reproduction whose command equals an AC's check makes that row strict, keeps its ac, and a file-only result fails it", async () => {
  const cmd = sh(FILE_ONLY(REPRO_FILE));
  const { manifest, rec, merged, task } = await scenario("strict-fail", { reproCmds: [cmd], acCmd: cmd });
  const rows = rowsOf(cmd, manifest.checks.merge);
  assert.equal(rows.length, 1, "one row, not a second one");
  assert.equal(rows[0].ac, "AC-1");
  assert.equal(rows[0].require_ran, true);
  assert.deepEqual(rows[0].repros.map((r) => r.id), ["T-1/R-1"]);
  const result = rowsOf(cmd, merged);
  assert.equal(result.length, 1);
  assert.equal(result[0].exit, 0, "the command itself exited 0");
  assert.notEqual(result[0].acceptance_valid, true, JSON.stringify(result[0]));
  assert.match(result[0].acceptance_reason ?? "", /exits without running a test/);
  assert.equal(rec.all_checks_passed, false);
  assert.equal(task.repros[0].merge.passed, false, "the reproduction is reported as run, and failed");
});

test("a reproduction that shares an AC check's command and really runs passes, and the merge result names it", async () => {
  const { manifest, rec, merged, task } = await scenario("strict-pass", { reproCmds: [REPRO_CMD], acCmd: REPRO_CMD });
  const rows = rowsOf(REPRO_CMD, manifest.checks.merge);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].require_ran, true);
  const result = rowsOf(REPRO_CMD, merged);
  assert.equal(result[0].acceptance_valid, true, result[0].acceptance_reason);
  assert.ok(result[0].executed_count >= 1);
  assert.deepEqual(result[0].repros.map((r) => r.id), ["T-1/R-1"]);
  assert.equal(rec.all_checks_passed, true);
  assert.equal(task.repros[0].merge.passed, true);
});

test("two reproductions with the same command as an AC check make one strict row that names both", async () => {
  const { manifest, merged, task } = await scenario("strict-two", { reproCmds: [REPRO_CMD, REPRO_CMD], acCmd: REPRO_CMD });
  const rows = rowsOf(REPRO_CMD, manifest.checks.merge);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ac, "AC-1");
  assert.deepEqual(rows[0].repros.map((r) => r.id), ["T-1/R-1", "T-1/R-2"]);
  assert.equal(rowsOf(REPRO_CMD, merged).length, 1);
  assert.deepEqual(task.repros.map((r) => r.merge?.passed), [true, true]);
});

// F-015: every row that shares the reproduction's command is strict, not only the first
test("two AC checks sharing a reproduction's command are both strict and both name it; a file-only result fails both", async () => {
  const cmd = sh(FILE_ONLY(REPRO_FILE));
  const { manifest, rec, merged } = await scenario("strict-shared", { reproCmds: [cmd], acCmd: [cmd, cmd] });
  const rows = rowsOf(cmd, manifest.checks.merge);
  assert.deepEqual(rows.map((r) => r.ac), ["AC-1", "AC-2"]);
  for (const r of rows) {
    assert.equal(r.require_ran, true, JSON.stringify(r));
    assert.deepEqual(r.repros.map((x) => x.id), ["T-1/R-1"]);
  }
  const results = rowsOf(cmd, merged);
  assert.equal(results.length, 2);
  for (const r of results) assert.notEqual(r.acceptance_valid, true, JSON.stringify(r));
  assert.equal(rec.all_checks_passed, false);
});
