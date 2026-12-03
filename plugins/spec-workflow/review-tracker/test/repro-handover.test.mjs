// Step 12: reproductions follow the task (resolve_task landed_by / superseded_by hand them over; on_base / waived do not), and a
// reproduction's merge row passes only when the command exits 0 and the check runner read a count of at least one test that ran.
// Builds are created under old rules (no runtime, no recipe), like the reproduction suite's. No model call is made.
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-repro-handover-")));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.NODE_TEST_CONTEXT; // the reproduction commands run `node --test` themselves
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true);

const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const call = (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// ---- fixtures
const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const REPRO_FILE = "tests/add-negative.test.mjs";
const REPRO_CMD = `node --test ${REPRO_FILE}`;
const reproTest = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("add keeps the sign of a negative operand", () => {\n  assert.equal(add(-1, 1), 0);\n});\n`;
const BEHAVIOUR = "add drops the sign of a negative operand";
const block = `REPRO R-1: ${BEHAVIOUR}\nFILE: ${REPRO_FILE}\nCMD: ${REPRO_CMD}\n\`\`\`js\n${reproTest}\`\`\`\n`;
const verdict = (task, stance) => `ATTEST ${task}: ${stance} — checked the diff and ran it\n`;
const EXEC_CHANGE = "echo '// refactored' >> src/add.mjs";
const EXEC_FIX = `printf '${FIXED}' > src/add.mjs`;
const EXEC_NOOP = "echo noted >> notes.txt";

const makeRepo = (name) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, "src/add.mjs"), BUGGY);
  write(path.join(repo, "tests/existing.test.mjs"), 'import test from "node:test";\ntest("existing", () => {});\n');
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const STEP = (n, title, file) => `${n}. **${title}.** Files: \`${file}\`.\n   Depends on: none`;
const planText = (steps) =>
  `# handover plan\n> Status: APPROVED by user on 2026-11-20\n\n## Steps\n\n${steps.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n` +
  steps.map((_, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [existing] \`test -f README.md\` |`).join("\n") + "\n\n## Verification\n\n- `test -f README.md`\n";
const TWO = [STEP(1, "Refactor add", "src/add.mjs"), STEP(2, "Refactor add again", "src/other.mjs")];
const mk = async (name, steps) => {
  const repo = makeRepo(name);
  const planFile = path.join(root, `${name}.plan.md`); write(planFile, planText(steps));
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, repro_citations: false });
  return { run, repo };
};
const stateOf = (run) => read(run.state_file);
const task = (run, id) => stateOf(run).tasks.find((t) => t.id === id);

const runLane = (lane, executor) => {
  const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor } });
  assert.equal(ran.status, 0, ran.stderr);
};
const iterate = async (run, executor, { task: id = "T-1", route = false } = {}) => {
  if (route) await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: id }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: id });
  runLane(lane, executor);
  const rec = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return { lane, rec, effective: () => fs.readFileSync(path.join(lane.out_dir, "prompt.effective.md"), "utf8") };
};
const attest = async (run, laneId, text) => {
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, text);
  return call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
};
const gateOpen = (run) => { const st = stateOf(run); const w = st.waves[st.waves.length - 1]; w.gate = { cycle: w.n, status: "OPEN", no_review: "test fixture" }; write(run.state_file, st); };
const merge = async (run) => {
  const a = await call("assign_wave_merge", { run_id: run.run_id });
  const ran = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 120000 });
  assert.equal(ran.status, 0, ran.stderr);
  return { manifest: read(a.manifest_file), rec: await call("record_wave_merge", { run_id: run.run_id }) };
};

// T-1 and T-2 in one wave; T-1's attester answers PARTIAL with a reproduction, then T-1 is reset and resolved by `resolution` in favour of T-2.
// For landed_by, T-2 is first taken to done (its attester says FIXED).
const resolved = async (name, resolution) => {
  const { run } = await mk(name, TWO);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const one = await iterate(run, EXEC_CHANGE, { task: "T-1" });
  assert.equal(one.rec.lane_status, "attesting");
  const stored = await attest(run, one.lane.lane_id, `${block}${verdict("T-1", "PARTIAL")}`);
  assert.deepEqual(stored.repros.stored.map((r) => r.id), ["R-1"]);
  if (resolution === "landed_by") {
    const two = await iterate(run, "echo second > second.txt", { task: "T-2" });
    await attest(run, two.lane.lane_id, verdict("T-2", "FIXED"));
    assert.equal(task(run, "T-2").status, "done");
  }
  await call("reset_lane", { run_id: run.run_id, lane_id: one.lane.lane_id });
  const out = await call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution, ...(resolution === "waived" || resolution === "on_base" ? {} : { by_task: "T-2" }), reason: "test: the work is elsewhere" });
  return { run, out };
};

// ---------------------------------------------------------------------------------------------------------- P-22

test("P-22.1 landed_by and superseded_by move the closed task's reproductions to the receiving task and name them in handed.repros", async () => {
  for (const kind of ["superseded_by", "landed_by"]) {
    const { run, out } = await resolved(`p221-${kind}`, kind);
    assert.deepEqual(out.handed.repros, ["R-1"], kind);
    assert.equal(out.handed.to, "T-2");
    assert.deepEqual((task(run, "T-1").repros ?? []), [], `${kind}: nothing stays on the closed task`);
    const held = task(run, "T-2").repros;
    assert.deepEqual(held.map((r) => [r.id, r.file, r.cmd, r.behaviour]), [["R-1", REPRO_FILE, REPRO_CMD, BEHAVIOUR]], kind);
    assert.deepEqual(task(run, "T-1").resolution.handed.repros, ["R-1"], "the record on the closed task names them");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  }
});

test("P-22.2 the receiving task's next executor prompt lists each handed reproduction's file and command as its own", async () => {
  const { run } = await resolved("p222", "superseded_by");
  const it = await iterate(run, EXEC_NOOP, { task: "T-2" });
  const prompt = it.effective();
  assert.match(prompt, /## Reproductions of defects a reviewer demonstrated/);
  assert.ok(prompt.includes("- R-1: " + BEHAVIOUR), prompt);
  assert.ok(prompt.includes(`file: \`${REPRO_FILE}\``), prompt);
  assert.ok(prompt.includes(`cmd: \`${REPRO_CMD}\``), prompt);
  assert.deepEqual(it.lane.repros.to_verify.concat(it.lane.repros.carried), ["R-1"]);
  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});

test("P-22.3 a waived task keeps its reproductions, and the report lists them as not handed over (on_base the same)", async () => {
  for (const kind of ["waived", "on_base"]) {
    const { run, out } = await resolved(`p223-${kind}`, kind);
    assert.deepEqual(out.handed.repros, [], kind);
    assert.deepEqual(out.handed.repros_not_handed, ["T-1/R-1"], kind);
    assert.deepEqual(task(run, "T-1").repros.map((r) => r.id), ["R-1"], `${kind}: stays on the closed task`);
    assert.deepEqual(task(run, "T-2").repros ?? [], [], `${kind}: nothing reaches T-2`);
    const closed = await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    const reportFile = closed.report_file ?? closed.report ?? closed.report_path;
    const text = reportFile ? fs.readFileSync(reportFile, "utf8") : JSON.stringify(closed);
    const line = text.split("\n").find((l) => l.startsWith("- T-1 R-1"));
    assert.ok(line, `the report lists T-1 R-1:\n${text.slice(0, 1500)}`);
    assert.match(line, new RegExp(`not handed over \\(T-1 was resolved ${kind}`));
  }
});

// ---------------------------------------------------------------------------------------------------------- P-23
// One real reproduction goes through the real lane, attest and merge machinery; the rows under test are copies of its record whose
// command prints what the named runner prints (or is a real `node --test`), written into the tracker's state before the merge.

const clones = async (name, cmds) => {
  const { run, repo } = await mk(name, [STEP(1, "Refactor add", "src/add.mjs")]);
  const it1 = await iterate(run, EXEC_CHANGE, { route: true });
  await attest(run, it1.lane.lane_id, `${block}${verdict("T-1", "PARTIAL")}`);
  const it2 = await iterate(run, EXEC_FIX);
  assert.equal(it2.rec.lane_status, "attesting");
  const fixed = await attest(run, it2.lane.lane_id, verdict("T-1", "FIXED"));
  assert.equal(fixed.stance, "FIXED");
  const st = stateOf(run);
  const t = st.tasks[0];
  const [orig] = t.repros;
  assert.equal(orig.status, "verified");
  assert.ok(orig.passed, "the reproduction passed on the lane");
  t.repros = Object.keys(cmds).map((id) => ({ ...orig, id, cmd: cmds[id] }));
  write(run.state_file, st);
  const m = await merge(run);
  const rows = new Map(stateOf(run).waves[0].merge.merge_checks.filter((c) => c.repro).map((c) => [c.repro.split("/")[1], c]));
  return { run, repo, m, rows };
};
const sh = (text) => `printf '${text.replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
const failedFor = (row, re) => {
  assert.ok(row, "the row is in the merge");
  assert.notEqual(row.acceptance_valid, true);
  assert.equal(row.exit, 0, "the command itself exited 0");
  assert.match(row.acceptance_reason ?? "", re);
};
const passedRow = (row) => {
  assert.ok(row, "the row is in the merge");
  assert.equal(row.exit, 0);
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.ok(row.executed_count >= 1, `executed_count ${row.executed_count}`);
};

let badSet;
const bad = () => (badSet ??= clones("p23-bad", {
  "R-1": sh("============ no tests ran in 0.01s ============\n"),
  "R-2": "true",
  "R-3": "echo all good",
  "R-4": sh("Ran 1 test in 0.000s\n\nOK (skipped=1)\n"),
  "R-5": sh("=== RUN   TestX\n--- PASS: TestX (0.00s)\nPASS\nok  \texample.com/x\t(cached)\n"),
  "R-6": sh("Finished in 0.01 seconds (files took 0.1 seconds to load)\n1 example, 0 failures, 1 pending\n"),
  // node --test with a name pattern that matches nothing, as the two Node lines print it (canned, so the result does not depend on the installed node)
  "R-7": sh(`TAP version 13\nok 1 - ${REPRO_FILE}\n  ---\n  duration_ms: 1.2\n  type: 'test'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n`),
  "R-9": sh("TAP version 13\n1..0\n# tests 0\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n"),
  "R-10": sh("TAP version 13\n1..0\n"),
  "R-8": sh("Passed!  - Failed:     0, Passed:     0, Skipped:     1, Total:     1, Duration: 1 ms\n"),
}));
let goodSet;
const good = () => (goodSet ??= clones("p23-good", {
  "R-1": REPRO_CMD,
  "R-2": sh("Ran 2 tests in 0.001s\n\nOK (skipped=1)\n"),
  "R-3": `node --test --test-name-pattern='keeps the sign' ${REPRO_FILE}`,
  "R-4": sh("=== RUN   TestX\n--- PASS: TestX (0.00s)\nPASS\nok  \texample.com/x\t0.004s\n"),
  "R-5": sh("2 examples, 0 failures, 1 pending\n"),
}));

test("P-23.1 a merge reproduction row that exits 0 with output showing no test ran fails with the non-run reason, and the merge fails", async () => {
  const { rows, m } = await bad();
  failedFor(rows.get("R-1"), /exits without running a test: /);
  assert.equal(m.rec.all_checks_passed, false);
});

test("P-23.2 a row that exits 0 with no output, or with output that has no test count, fails for lack of evidence that a test ran", async () => {
  const { rows } = await bad();
  failedFor(rows.get("R-2"), /no runner adapter recognised, so the number of executed tests is unknown/);
  failedFor(rows.get("R-3"), /no runner adapter recognised, so the number of executed tests is unknown/);
});

test("P-23.3 a row that exits 0 after running at least one test, with a count the runner reads, passes", async () => {
  const { rows, m } = await good();
  passedRow(rows.get("R-1"));
  assert.equal(m.rec.all_checks_passed, true);
});

test("P-23.4 an all-skipped unittest summary, an all-cached go test and a pending-only RSpec example fail; one that ran passes", async () => {
  const b = await bad();
  failedFor(b.rows.get("R-4"), /exits without running a test: zero executed tests/);
  failedFor(b.rows.get("R-5"), /exits without running a test: zero executed tests/);
  failedFor(b.rows.get("R-6"), /exits without running a test: zero executed tests/);
  failedFor(b.rows.get("R-8"), /exits without running a test: /);
  const g = await good();
  passedRow(g.rows.get("R-2")); // one skipped, one ran
  assert.equal(g.rows.get("R-2").executed_count, 1);
  passedRow(g.rows.get("R-4")); // an uncached package
  passedRow(g.rows.get("R-5")); // two examples, one pending: one ran
});

test("P-23.5 node --test with a name pattern that matches no test, the file reported as one passing test, fails; a matching pattern passes", async () => {
  const b = await bad();
  failedFor(b.rows.get("R-7"), /exits without running a test: zero executed tests/); // the newer Node shape: the file as one passing entry
  failedFor(b.rows.get("R-9"), /exits without running a test: zero executed tests/); // the older Node shape: an empty plan, "1..0", with Node's summary: a Node report with no executed test
  failedFor(b.rows.get("R-10"), /exits without running a test: zero tests ran/); // the same with no summary lines
  const g = await good();
  passedRow(g.rows.get("R-3"));
});

// ---- verbose go test across packages: a cached package's --- PASS lines are replayed, so they do not count as run
const { checkResult } = await import("../bin/check-delta.mjs");
const goRow = (output) => {
  const log = path.join(root, `go-${Math.random().toString(36).slice(2)}.log`);
  fs.writeFileSync(log, output);
  return checkResult({ cmd: "go test -v ./...", check_kind: "behavioral_test", require_ran: true }, { exit: 0, log });
};

test("a verbose go test whose only passing test is in a cached package, next to a package with no tests to run, fails the merge check", () => {
  const row = goRow("=== RUN   TestCached\n--- PASS: TestCached (0.00s)\nPASS\nok  \texample.com/cached\t(cached)\ntesting: warning: no tests to run\nPASS\nok  \texample.com/fresh\t0.004s [no tests to run]\n");
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /exits without running a test/);
});

test("a verbose go test with a cached package and a fresh package that ran a passing test passes, counting only the fresh test", () => {
  const row = goRow("=== RUN   TestCached\n--- PASS: TestCached (0.00s)\nPASS\nok  \texample.com/cached\t(cached)\n=== RUN   TestFresh\n--- PASS: TestFresh (0.00s)\nPASS\nok  \texample.com/fresh\t0.004s\n");
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// ---- node --test: a top-level entry is a file entry only when its name is one of the files the command runs
const nodeRow = (cmd, output) => {
  const log = path.join(root, `node-${Math.random().toString(36).slice(2)}.log`);
  fs.writeFileSync(log, output);
  return checkResult({ cmd, check_kind: "behavioral_test", require_ran: true }, { exit: 0, log });
};
const tap = (title) => `TAP version 13\nok 1 - ${title}\n  ---\n  duration_ms: 1.2\n  type: 'test'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n`;

test("a node --test file with a space in its path, reported as one passing entry named after the file, fails the merge check", () => {
  const row = nodeRow(`node --test "tests/repro cases/merge.test.mjs"`, tap("tests/repro cases/merge.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /exits without running a test/);
});

test("a real node --test test whose title looks like a filename counts as one executed test", () => {
  const row = nodeRow("node --test tests/other.test.mjs", tap("fixture.test.mjs"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// ---- the row's command is split into simple commands outside quotes: a `|` in a quoted name pattern is not a pipe
test("a node --test command with a quoted alternation in its name pattern keeps its file argument, so a real test titled like that file counts", () => {
  for (const q of ["'", '"']) {
    const cmd = `node --test --test-name-pattern=${q}^fixture\\.test\\.mjs$|^no-such-test$${q} tests/other.test.mjs`;
    const row = nodeRow(cmd, tap("fixture.test.mjs"));
    assert.equal(row.acceptance_valid, true, row.acceptance_reason);
    assert.equal(row.executed_count, 1);
  }
  // the file entry of that same command, with the pattern as a separate word, is still refused
  const zero = nodeRow(`node --test --test-name-pattern '^a$|^b$' tests/other.test.mjs`, tap("tests/other.test.mjs"));
  assert.equal(zero.acceptance_valid, false);
  assert.match(zero.acceptance_reason, /exits without running a test/);
});

test("an unquoted pipe still ends the node --test command", () => {
  const row = nodeRow("node --test tests/other.test.mjs | cat", tap("tests/other.test.mjs"));
  assert.equal(row.acceptance_valid, false);
});

// ---- a chain of node --test invocations: the file arguments of every one are file entries
test("a chained node --test whose second file reports only its file entry fails the merge check", () => {
  const cmd = "node --test tests/a.test.mjs >/dev/null && node --test --test-reporter=spec tests/b.test.mjs";
  const row = nodeRow(cmd, tap("tests/b.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /exits without running a test/);
});

test("a chained node --test whose last invocation ran a real test passes", () => {
  const row = nodeRow("node --test tests/a.test.mjs >/dev/null && node --test tests/b.test.mjs", tap("a real test"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// ---- a plain go test footer carries no test count
test("a plain go test package footer, with no --- PASS line, fails the merge check for lack of a count", () => {
  const log = path.join(root, `go-plain-${Math.random().toString(36).slice(2)}.log`);
  fs.writeFileSync(log, "ok  \texample.com/pkg\t0.012s\n");
  const row = checkResult({ cmd: "go test ./...", check_kind: "behavioral_test", require_ran: true }, { exit: 0, log });
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /no runner adapter recognised|unknown/);
});

test("a verbose go test that ran one passing test in an uncached package passes", () => {
  const row = goRow("=== RUN   TestOne\n--- PASS: TestOne (0.00s)\nPASS\nok  \texample.com/pkg\t0.012s\n");
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// ---- node's TAP reporter escapes "\" and "#" in a title; a file named with either is still a file entry
test("a TAP file-only result for a test file whose name contains # fails the merge check", () => {
  const row = nodeRow(`node --test --test-reporter=tap tests/repro#case.test.mjs`, tap("tests/repro\\#case.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /exits without running a test/);
});

test("a TAP file-only result for a test file whose name contains a backslash fails the merge check", () => {
  const row = nodeRow(`node --test --test-reporter=tap 'tests/a\\b.test.mjs'`, tap("tests/a\\\\b.test.mjs"));
  assert.equal(row.acceptance_valid, false);
});

test("a real TAP test in a file whose name contains # passes the merge check", () => {
  const row = nodeRow(`node --test --test-reporter=tap tests/repro#case.test.mjs`, tap("a real test"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

test("a real TAP test titled like the escaped file entry, not the file itself, still counts", () => {
  const row = nodeRow(`node --test --test-reporter=tap tests/other.test.mjs`, tap("tests/repro\\#case.test.mjs"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
});

// the file entry is matched by basename, so a ./ relative, an absolute or a symlinked spelling of the same file all match
test("a TAP file-only result printed with an absolute path fails the merge check when the command spells the file ./relative", () => {
  const row = nodeRow(`node --test --test-reporter=tap --test-name-pattern=^none$ ./tests/a.test.mjs`, tap(`${path.resolve("tests/a.test.mjs")}`));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

test("a TAP file-only result printed relative fails the merge check when the command spells the file with an absolute path", () => {
  const row = nodeRow(`node --test --test-reporter=tap --test-name-pattern=^none$ ${path.resolve("tests/a.test.mjs")}`, tap("tests/a.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

// ---- a redirection attached to the file name is not part of the name: the entry is still the file's
test("a TAP file-only result fails the merge check when the command attaches an input redirection to the file name", () => {
  const row = nodeRow(`node --test --test-reporter=tap --test-name-pattern=^none$ tests/a.test.mjs</dev/null`, tap("tests/a.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

test("a TAP file-only result fails the merge check when the command attaches an output redirection to the file name", () => {
  const row = nodeRow(`node --test --test-reporter=tap --test-name-pattern=^none$ file.test.mjs>out.txt`, tap("file.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

test("a real TAP test passes the merge check when the command attaches a redirection to its file name", () => {
  const row = nodeRow(`node --test --test-reporter=tap tests/a.test.mjs</dev/null`, tap("a real test"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// ---- a quoted file name with literal parentheses is one word: its parentheses are part of the basename node reports
test("a TAP file-only result fails the merge check for a quoted test file whose name contains parentheses", () => {
  const row = nodeRow(`node --test --test-reporter=tap --test-name-pattern=^none$ "tests/a (1).test.mjs"`, tap("tests/a (1).test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

test("a real TAP test passes the merge check when the quoted test file name contains parentheses", () => {
  const row = nodeRow(`node --test --test-reporter=tap "tests/a (1).test.mjs"`, tap("a real test"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

// ---- a command that names no file: node discovers the files, so a top-level entry ending in a test-file extension is a file entry
test("a discovered file with a space in its name, reported as one passing entry, fails the merge check", () => {
  const row = nodeRow(`node --test --test-reporter=tap --test-name-pattern=^none$`, tap("fixtures/a case.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

test("a discovered file entry with no directory and a space in its name fails the merge check", () => {
  const row = nodeRow(`node --test --test-name-pattern=^none$`, tap("a case.test.mjs"));
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.executed_count, 0);
});

test("a real test passes the merge check when the command names no file and its title is not a file name", () => {
  const row = nodeRow(`node --test --test-reporter=tap`, tap("adds a case"));
  assert.equal(row.acceptance_valid, true, row.acceptance_reason);
  assert.equal(row.executed_count, 1);
});

test("a file-only result fails the merge check when directory discovery follows a cd, and a real test there passes", () => {
  const cmd = `cd sub && node --test --test-reporter=tap --test-name-pattern=^none$ tests/`;
  const fileOnly = nodeRow(cmd, tap("tests/a.test.mjs"));
  assert.equal(fileOnly.acceptance_valid, false);
  assert.equal(fileOnly.executed_count, 0);
  const real = nodeRow(cmd, tap("adds a case"));
  assert.equal(real.acceptance_valid, true, real.acceptance_reason);
  assert.equal(real.executed_count, 1);
});
