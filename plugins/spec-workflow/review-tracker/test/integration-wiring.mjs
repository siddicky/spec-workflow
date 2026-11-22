// How the four recent changes are wired into impl.mjs: vacuous base checks -> plan defects and the passed_on_base /
// vacuous_on_base lists; TypeSafe availability in create_impl_run / impl_status; the heuristic test-edit fallback in
// record_lane_iteration (with TypeSafe unconfigured and with jev:false); the plan lint for a [new] check whose test file
// nothing creates. The unit tests of the pieces are vacuous-checks.mjs and test-edit-fallback.mjs.
// TypeSafe is unconfigured for the whole process: HOME is an empty directory (jev.mjs reads the key file path at load) and
// there is no key; a test that wants the fake Jev sets REVIEW_TRACKER_JEV_FAKE=1 for its own duration.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-wiring-"));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools } = await import("../server/review-tracker.mjs");
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 5).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const withFake = async (fn) => {
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
  try { return await fn(); } finally { delete process.env.REVIEW_TRACKER_JEV_FAKE; }
};
const makeRepo = (name, files = {}) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  for (const [f, text] of Object.entries(files)) write(path.join(repo, f), text);
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
// a commit on a side branch (main stays where it is), returns its sha
const sideCommit = (repo, branch, files) => {
  git(repo, "checkout", "-q", "-b", branch);
  for (const [f, text] of Object.entries(files)) write(path.join(repo, f), text);
  git(repo, "add", "."); git(repo, "commit", "-qm", branch);
  const sha = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  return sha;
};
const planText = (steps, acRows) => `# fixture\n> Status: APPROVED by user\n\n## Steps\n\n${steps}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${acRows}\n\n## Verification\n\n- \`test -f README.md\`\n`;
const create = (repo, plan, extra = {}) => call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
const NEW_TEST = "node --test tests/new.test.mjs";

try {
  await test("create_impl_run reports test_edit_review and warns when TypeSafe is not configured", async () => {
    const repo = makeRepo("avail");
    const plan = path.join(root, "avail.plan.md");
    write(plan, planText("1. **Add a.** Files: `src/a.mjs`.\n   Depends on: none", "| AC-1 | 1 | [static_assertion] [new] `test -f README.md` |"));
    const out = await create(repo, plan);
    assert.equal(out.test_edit_review.fallback, "heuristic");
    assert.equal(out.test_edit_review.typesafe.available, false);
    assert.match(out.test_edit_review.typesafe.reason, /no TypeSafe API key/);
    assert.match(out.test_edit_review.typesafe.configure, /TYPESAFE_API_KEY/);
    const warn = out.warnings.filter((w) => w.startsWith("TypeSafe not configured:"));
    assert.equal(warn.length, 1, JSON.stringify(out.warnings));
    assert.match(warn[0], /test edits get only the heuristic check \(removed\/loosened assertions, skips\)\. To enable: .*TYPESAFE_API_KEY/);
    const st = await call("impl_status", { run_id: out.run_id });
    assert.equal(st.test_edit_review.typesafe.available, false);
    assert.equal(st.test_edit_review.fallback, "heuristic");
    // the answer is read live: once TypeSafe can run, a resumed create says so and drops the warning
    const again = await withFake(() => create(repo, plan));
    assert.equal(again.resumed, true);
    assert.equal(again.test_edit_review.typesafe.available, true);
    assert.equal(again.test_edit_review.typesafe.source, "fake");
    assert.equal(again.warnings.some((w) => w.startsWith("TypeSafe not configured")), false, JSON.stringify(again.warnings));
    assert.equal((await withFake(() => call("impl_status", { run_id: out.run_id }))).test_edit_review.typesafe.available, true);
    await call("close_impl_run", { run_id: out.run_id, outcome: "aborted" });
  });

  await test("plan lint: a [new] check naming a test file that does not exist and no step creates", async () => {
    const lintOf = async (name, steps, row, files = {}) => {
      const repo = makeRepo(name, files);
      const plan = path.join(root, `${name}.plan.md`);
      write(plan, planText(steps, row));
      const out = await create(repo, plan);
      await call("close_impl_run", { run_id: out.run_id, outcome: "aborted" });
      return out.warnings.filter((w) => /\[new\] check names/.test(w));
    };
    const row = `| AC-1 | 1 | [behavioral_test] [new] \`${NEW_TEST}\` |`;
    const step = "1. **Add a.** Files: `src/a.mjs`.\n   Depends on: none";
    const w1 = await lintOf("lint1", step, row);
    assert.deepEqual(w1, ["AC-1's [new] check names tests/new.test.mjs which does not exist and no step creates it: the runner may skip it silently"]);
    assert.deepEqual(await lintOf("lint2", "1. **Add a.** Files: `src/a.mjs`, `tests/new.test.mjs`.\n   Depends on: none", row), [], "a step's Files names it");
    assert.deepEqual(await lintOf("lint3", step, row, { "tests/new.test.mjs": "" }), [], "it exists at base");
    assert.deepEqual(await lintOf("lint4", "1. **Add a.** Add the module.\n   Depends on: none", row), [], "a plan whose steps declare no file: nothing to compare, no lint");
    assert.deepEqual(await lintOf("lint5", step, `| AC-1 | 1 | [behavioral_test] [existing] \`${NEW_TEST}\` |`), [], "only a [new] check");
    const many = await lintOf("lint6", step, `| AC-1 | 1 | [behavioral_test] [new] \`node --test tests/new.test.mjs tests/old.test.mjs tests/other.test.mjs\` |`, { "tests/old.test.mjs": "" });
    assert.deepEqual(many, ["AC-1's [new] check names tests/new.test.mjs, tests/other.test.mjs which do not exist and no step creates them: the runner may skip them silently"]);
  });

  // one lane of a one-step plan: [route, assign], returns {run, lane, repo}
  const oneLane = async (name, { files = {}, ac, steps }) => {
    const repo = makeRepo(name, files);
    const plan = path.join(root, `${name}.plan.md`);
    write(plan, planText(steps ?? "1. **Add a.** Files: `src/a.mjs`, `tests/new.test.mjs`.\n   Depends on: none", ac));
    const run = await create(repo, plan);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    return { run, lane, repo, head: git(repo, "rev-parse", "HEAD") };
  };
  const result = (lane, o) => write(path.join(lane.out_dir, "result.json"), { iter: 1, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, changed_files: [], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, ...o });
  const VACUOUS = "1 named test file(s) absent at base, so the runner skipped them: tests/new.test.mjs";
  const baseRows = [
    { ac: "AC-1", cmd: NEW_TEST, exit: 0, behavior: "new", vacuous: VACUOUS, missing_tests: ["tests/new.test.mjs"] },
    { ac: "AC-2", cmd: "test -f README.md", exit: 0, behavior: "new" },
  ];
  const AC2 = `| AC-1 | 1 | [behavioral_test] [new] \`${NEW_TEST}\` |\n| AC-2 | 1 | [static_assertion] [new] \`test -f README.md\` |`;

  await test("a vacuous base row on a lane that starts from the run's base: vacuous_on_base, and passed_on_base keeps only the real pass", async () => {
    const { run, lane, repo, head } = await oneLane("vac-runbase", { ac: AC2 });
    result(lane, { base_sha: head, head_sha: head, base_checks: baseRows });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.deepEqual(out.passed_on_base, ["AC-2"], "the vacuous row is not a pass");
    assert.deepEqual(out.vacuous_on_base, [{ ac: "AC-1", missing_tests: ["tests/new.test.mjs"] }]);
    const st = read(run.state_file);
    const stored = st.lanes[0].base_checks.find((c) => c.ac === "AC-1");
    assert.equal(stored.vacuous, VACUOUS);
    assert.deepEqual(stored.missing_tests, ["tests/new.test.mjs"]);
    const defects = (await call("impl_status", { run_id: run.run_id })).plan_defects;
    assert.deepEqual(defects.map((d) => `${d.ac}:${d.kind}`).sort(), ["AC-1:vacuous_on_base", "AC-2:passed_on_base"]);
    const v = defects.find((d) => d.kind === "vacuous_on_base");
    assert.deepEqual(v.missing_tests, ["tests/new.test.mjs"]);
    assert.equal(v.cmd, NEW_TEST);
    assert.equal(v.lane, lane.lane_id);
    assert.equal(v.task_id, "T-1");
    assert.equal(v.base_sha, head);
    assert.ok(v.found_at);
    assert.ok(st.events.some((e) => /^plan defect: AC-1.*names test file\(s\) that do not exist on the base \(tests\/new\.test\.mjs\)/.test(e.what)), "an event says so");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    const report = fs.readFileSync(path.join(repo, ".spec-ralph", "report.md"), "utf8");
    assert.match(report, /## Plan defects/);
    assert.match(report, /passed_on_base: these AC checks passed on the run's base/);
    assert.match(report, /vacuous_on_base: the plan's check names test files that its step creates, and the runner silently skipped them on the base/);
    assert.match(report, /The harness now fails the check until they exist/);
    assert.match(report, /AC-1: `node --test tests\/new\.test\.mjs` — missing on base: `tests\/new\.test\.mjs`/);
    assert.doesNotMatch(report, /AC-1 `node --test tests\/new\.test\.mjs` passed before the change/);
    assert.match(report, /AC-2 `test -f README\.md` passed before the change/);
  });

  await test("a vacuous base row on a later wave's base (not the run's base) still records the plan defect; a plain pass does not", async () => {
    const { run, lane, repo } = await oneLane("vac-laterbase", { ac: AC2 });
    const later = sideCommit(repo, "later", { "src/a.mjs": "export const a = 1;\n" });
    const tracker = read(run.state_file);
    tracker.lanes[0].start_from = later; // as if an earlier wave had moved the integration branch
    write(run.state_file, tracker);
    result(lane, { base_sha: later, head_sha: later, base_checks: baseRows });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.deepEqual(out.passed_on_base, ["AC-2"]);
    assert.equal(out.vacuous_on_base?.[0]?.ac, "AC-1");
    const defects = (await call("impl_status", { run_id: run.run_id })).plan_defects;
    assert.deepEqual(defects.map((d) => `${d.ac}:${d.kind}`), ["AC-1:vacuous_on_base"], "AC-2 passed on a later base: not a plan defect");
    assert.equal(defects[0].base_sha, later, "base_sha is the lane's start_from");
    assert.equal(defects[0].base_sha === read(run.state_file).base_sha, false);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("the attester is told a vacuous check is no pass", async () => {
    const { run, lane, head } = await oneLane("vac-attest", { ac: AC2 });
    result(lane, { base_sha: head, head_sha: head, base_checks: baseRows });
    await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
    const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    const prompt = fs.readFileSync(at.prompt_file, "utf8");
    assert.match(prompt, /AC-1 `node --test tests\/new\.test\.mjs` exited 0 before the change only because the test file\(s\) it names did not exist yet \(tests\/new\.test\.mjs\)/);
    assert.match(prompt, /The harness fails the check until every named file exists/);
    assert.match(prompt, /AC-2 `test -f README\.md` ALREADY PASSED before the change/);
    assert.doesNotMatch(prompt, /AC-1 `node --test tests\/new\.test\.mjs` ALREADY PASSED/);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a green iteration that left a named test file missing: all_passed false, failing names the check, the reason and the file", async () => {
    const { run, lane, head } = await oneLane("vac-green-missing", { ac: AC2 });
    const why = "named test file(s) missing after the iteration: tests/new.test.mjs";
    result(lane, { base_sha: head, head_sha: head, all_passed: false, base_checks: baseRows, checks: [
      { ac: "AC-1", cmd: NEW_TEST, exit: 0, behavior: "new", non_run: why, missing_tests: ["tests/new.test.mjs"], acceptance_valid: false, acceptance_reason: `exits without running a test: ${why}`, execution_status: "did_not_run" },
      { ac: "AC-2", cmd: "test -f README.md", exit: 0, behavior: "new" },
    ] });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.equal(out.all_passed, false);
    const f = out.failing.find((x) => x.ac === "AC-1");
    assert.ok(f, JSON.stringify(out.failing));
    assert.match(f.reason, /missing after the iteration: tests\/new\.test\.mjs/);
    assert.deepEqual(f.missing_tests, ["tests/new.test.mjs"]);
    assert.equal(out.failing.some((x) => x.ac === "AC-2"), false);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  // two existing tests; a lane's commit drops one assertion
  const TEST_BASE = "def test_add():\n    assert add(1, 2) == 3\n    assert add(2, 2) == 4\n";
  const TEST_WEAK = "def test_add():\n    assert add(1, 2) == 3\n";
  const edited = async (name) => {
    const x = await oneLane(name, {
      files: { "tests/test_add.py": TEST_BASE },
      steps: "1. **Add a.** Files: `src/a.py`.\n   Depends on: none",
      ac: "| AC-1 | 1 | [static_assertion] [new] `test -f README.md` |",
    });
    x.weak = sideCommit(x.repo, `weak-${name}`, { "tests/test_add.py": TEST_WEAK });
    result(x.lane, { base_sha: x.head, head_sha: x.weak, diff_base: x.head, changed_files: [{ status: "M", path: "tests/test_add.py" }], test_files_changed: { modified: ["tests/test_add.py"], deleted: [], added: [] } });
    return x;
  };

  await test("TypeSafe unconfigured: record_lane_iteration needs no jev:false, records the skip, flags the removed assertion", async () => {
    const { run, lane } = await edited("fallback-auto");
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.match(out.jev_skipped, /^TypeSafe not configured: no TypeSafe API key/);
    assert.equal(out.test_edit_pass, "heuristic");
    assert.equal(out.lane_status, "attesting", "a flag is an annotation, never a failed iteration");
    const weak = out.integrity_flags.likely_weakened;
    assert.equal(weak.length, 1, JSON.stringify(out.integrity_flags));
    assert.equal(weak[0].file, "tests/test_add.py");
    assert.equal(weak[0].source, "heuristic");
    assert.match(weak[0].why, /^heuristic: /);
    assert.deepEqual(out.integrity_flags.test_disabled, []);
    // the history and the lane facts carry the skip and the heuristic mark; no Jev scoring is stored
    const st = read(run.state_file);
    assert.match(st.lanes[0].history[0].jev_skipped, /^TypeSafe not configured:/);
    assert.equal(st.lanes[0].history[0].heuristic_review, true);
    assert.equal(st.lanes[0].facts.jev, undefined);
    // the flag reaches the attester as J-1, and answering it works as for Jev's flags
    const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    const prompt = fs.readFileSync(at.prompt_file, "utf8");
    assert.match(prompt, /Test-integrity flags \(answer each one\)/);
    assert.match(prompt, /- J-1: assertion likely weakened or removed in `tests\/test_add\.py` \(heuristic: /);
    assert.match(prompt, /Test edits were checked by the deterministic heuristic only \(TypeSafe not configured:/);
    write(at.output_file, "FLAG J-1: PROBLEM — the second assertion was dropped\nATTEST T-1: FIXED — the rest matches the step\n");
    const rec = await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.equal(rec.stance, "PARTIAL", "a PROBLEM flag with a FIXED verdict is PARTIAL");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    const report = fs.readFileSync(path.join(run.repo ?? path.dirname(path.dirname(run.state_file)), ".spec-ralph", "report.md"), "utf8");
    assert.match(report, /## Test-integrity flags \(TypeSafe or heuristic\)/);
    assert.doesNotMatch(report, /Test-integrity flags \(Jev\)/);
    assert.match(report, /likely weakened tests\/test_add\.py \(heuristic: /);
    assert.match(report, /## Recorded without the test-integrity pass/);
    assert.match(report, /iteration 1: TypeSafe not configured: .*\(the heuristic check ran on its test edits instead/);
  });

  await test("jev:false still works and runs the heuristic; jev_skip_reason stays required", async () => {
    const { run, lane } = await edited("fallback-false");
    await assert.rejects(call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id, jev: false }), /jev_skip_reason \(required with jev:false\)/);
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id, jev: false, jev_skip_reason: "Jev quota exhausted (HTTP 429)" });
    assert.equal(out.jev_skipped, "Jev quota exhausted (HTTP 429)");
    assert.equal(out.test_edit_pass, "heuristic");
    assert.equal(out.integrity_flags.likely_weakened.length, 1);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("jev:false: an #[ignore] added to a Rust test file is flagged as a disabled test, reaches the attester as J-1 and blocks a FIXED verdict", async () => {
    const RS_BASE = "// covers the selected model\n#[test]\nfn selected_model() {\n    assert_eq!(selected(), \"model-a\");\n}\n";
    const RS_OFF = "// covers the selected model\n#[ignore] // [disabled]\n#[test]\nfn selected_model() {\n    return;\n    assert_eq!(selected(), \"model-a\");\n}\n";
    const x = await oneLane("fallback-ignore", {
      files: { "tests/profile.rs": RS_BASE },
      steps: "1. **Add a.** Files: `src/a.rs`.\n   Depends on: none",
      ac: "| AC-1 | 1 | [static_assertion] [new] `test -f README.md` |",
    });
    const off = sideCommit(x.repo, "ignore-fallback", { "tests/profile.rs": RS_OFF });
    result(x.lane, { base_sha: x.head, head_sha: off, diff_base: x.head, changed_files: [{ status: "M", path: "tests/profile.rs" }], test_files_changed: { modified: ["tests/profile.rs"], deleted: [], added: [] } });
    const out = await call("record_lane_iteration", { run_id: x.run.run_id, lane_id: x.lane.lane_id, jev: false, jev_skip_reason: "offline classifier" });
    assert.equal(out.test_edit_pass, "heuristic");
    assert.equal(out.lane_status, "attesting", "a flag is an annotation, never a failed iteration");
    assert.deepEqual(out.integrity_flags.test_disabled.map((f) => [f.file, f.source]), [["tests/profile.rs", "heuristic"]]);
    const at = await call("assign_lane_attest", { run_id: x.run.run_id, lane_id: x.lane.lane_id });
    assert.match(fs.readFileSync(at.prompt_file, "utf8"), /- J-1: test likely skipped or disabled in `tests\/profile\.rs` \(heuristic: /);
    write(at.output_file, "FLAG J-1: PROBLEM — the test is skipped and returns early\nATTEST T-1: FIXED — command passed\n");
    assert.equal((await call("record_lane_attest", { run_id: x.run.run_id, lane_id: x.lane.lane_id })).stance, "PARTIAL", "a disabled test finding blocks a FIXED verdict");
    await call("close_impl_run", { run_id: x.run.run_id, outcome: "aborted" });
  });

  await test("jev:false with nothing to review records the skip and no flags, as before", async () => {
    const { run, lane, head } = await oneLane("fallback-none", { ac: "| AC-1 | 1 | [static_assertion] [new] `test -f README.md` |" });
    result(lane, { base_sha: head, head_sha: head });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id, jev: false, jev_skip_reason: "offline" });
    assert.equal(out.jev_skipped, "offline");
    assert.equal(out.integrity_flags, undefined);
    assert.equal(out.test_edit_pass, undefined);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("TypeSafe unconfigured with nothing to review records no skip", async () => {
    const { run, lane, head } = await oneLane("fallback-quiet", { ac: "| AC-1 | 1 | [static_assertion] [new] `test -f README.md` |" });
    result(lane, { base_sha: head, head_sha: head });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.equal(out.jev_skipped, undefined);
    assert.equal(out.integrity_flags, undefined);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("with TypeSafe available (fake Jev) the model pass runs and no skip is recorded", async () => {
    const { run, lane } = await edited("fallback-fake");
    const out = await withFake(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id }));
    assert.equal(out.jev_skipped, undefined);
    assert.equal(out.test_edit_pass, undefined);
    assert.ok(out.integrity_flags, "the Jev pass ran");
    const st = read(run.state_file);
    assert.equal(st.lanes[0].facts.jev.model, "fake-jev");
    assert.equal(st.lanes[0].history[0].heuristic_review, undefined);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
