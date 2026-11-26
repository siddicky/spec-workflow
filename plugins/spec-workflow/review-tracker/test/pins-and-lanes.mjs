// Plan pins and lane rules:
//   - a plan's "## Pins" stay on their ACs, are linted, and the wave gate is shown EVERY AC's pins as required coverage;
//   - operator guidance, executor budgets, checks that run no test, harness facts for the attester, and a protected
//     path the step names.
// TypeSafe is unconfigured for the whole process (HOME is an empty directory, no key): no model call is made.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pins-lanes-"));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 6).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const makeRepo = (name) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const create = (repo, plan, extra = {}) => call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
const stateOf = (run) => read(run.state_file);
const reportOf = (repo) => fs.readFileSync(path.join(repo, ".spec-ralph", "report.md"), "utf8");

// The toy plan: five steps. AC-1 is delivered by step 1 alone (pins P-1.1, P-1.2), AC-2 by step 2 (no test: refactor),
// AC-3 by steps 3 and 4 (pin P-3.1), AC-4 by step 4 alone (pin P-4.1, on a check that runs no test), AC-5 by step 5.
const PINS = `- P-1.1 add(2, 3) returns 5
- **P-1.2**: add rejects a string argument
    with a TypeError
- P-3.1 the cli prints the sum of its two arguments
- P-4.1 wire registers add and mul
- AC-2: no test: refactor — mul is moved, its behaviour does not change`;
const planText = ({ pins = PINS, extra = "" } = {}) => `# pin plan
> Status: APPROVED by user on 2026-11-09

## Steps

1. **Write add.** Create \`src/add.py\` with add().
   Depends on: none
2. **Move mul.** Move mul() to \`src/mul.py\`.
   Depends on: none
3. **Write cli.** Create \`src/cli.py\`.
   Depends on: none
4. **Wire it up.** Create \`src/wire.py\`.
   Depends on: step 3
5. **Write docs.** Describe the project in \`docs.md\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh tests/test_add.sh\` |
| AC-2 | 2 | \`sh tests/test_mul.sh\` |
| AC-3 | 3, 4 | \`sh tests/test_cli.sh\` |
| AC-4 | 4 | \`test -f src/wire.py\` |
| AC-5 | 5 | \`sh tests/test_docs.sh\` |

## Verification

- \`test -f README.md\` exists.
${pins === null ? "" : `\n## Pins\n\n${pins}\n`}${extra}`;
const planFile = (name, opts) => { const p = path.join(root, `${name}.plan.md`); write(p, planText(opts)); return p; };

try {
  await test("a plan with ## Pins creates a run: pins stay on their ACs and are linted", async () => {
    const repo = makeRepo("pinplan");
    const body = `${PINS}
- \`P-3.1\` — a second pin with the same id and punctuation
- P-9.1 names an AC that is not in the table
- P-1.1 a second pin with the same id
- P-7 an id without a pin number
- P-1.3
- AC-5: no test: because — not one of the kinds
- AC-8: no test: docs — an AC that is not in the table`;
    const plan = planFile("pinplan", { pins: body });
    const out = await create(repo, plan);
    assert.match(out.run_id, /^i-/);
    const st = stateOf(out);
    const pinsOf = (ac) => st.acs.find((a) => a.ac === ac).pins?.map((p) => p.id);
    assert.deepEqual(pinsOf("AC-1"), ["P-1.1", "P-1.2"], "an AC one step delivers keeps its pins");
    assert.deepEqual(pinsOf("AC-3"), ["P-3.1"], "…and so does one several steps deliver");
    assert.deepEqual(st.acs.find((a) => a.ac === "AC-2").no_test, { kind: "refactor", reason: "mul is moved, its behaviour does not change" });
    assert.equal(st.tasks.some((t) => "pins" in t || "pin_from" in t), false, "no task holds pins");
    const w = st.warnings;
    for (const re of [
      /^pins: P-9\.1 names AC-9, which is not in the AC trace table; ignored$/,
      /^pins: duplicate pin id P-1\.1 \(the first one is kept\)$/,
      /^AC-5: its check `sh tests\/test_docs\.sh` runs tests, but the AC has no pin and no "no test:" line under "## Pins"$/,
      /^AC-4: it has pins, but its check `test -f src\/wire\.py` runs no test/,
      /"no test:" needs a kind of refactor \| absence \| docs/,
    ]) assert.ok(w.some((x) => re.test(x)), `${re}: ${JSON.stringify(w)}`);
    assert.equal(w.some((x) => /no pins:/.test(x)), false, JSON.stringify(w));
    await call("close_impl_run", { run_id: out.run_id, outcome: "aborted" });

    // no ## Pins, and a ## Pins that lists no pin: built as always, with no warning about it
    for (const [name, pins] of [["nopins", null], ["emptypins", "Pins will be added later."]]) {
      const r = makeRepo(name);
      const o = await create(r, planFile(name, { pins }));
      assert.equal(stateOf(o).warnings.some((x) => /pin/i.test(x)), false, `${name}: ${JSON.stringify(stateOf(o).warnings)}`);
      assert.deepEqual(stateOf(o).acs.filter((a) => a.pins).length, 0);
      await call("close_impl_run", { run_id: o.run_id, outcome: "aborted" });
    }
  });

  await test("preview_plan: every AC's pins are the gate's (gate_pins), no task has pins", async () => {
    const repo = makeRepo("preview");
    const plan = planFile("preview");
    const preview = JSON.parse(execFileSync(process.execPath, [path.join(rt, "../skills/spec-flow/scripts/preview_plan.mjs"), plan, repo], { encoding: "utf8" }));
    assert.deepEqual(preview.gate_pins, [
      { ac: "AC-1", pins: ["P-1.1: add(2, 3) returns 5", "P-1.2: add rejects a string argument with a TypeError"] },
      { ac: "AC-3", pins: ["P-3.1: the cli prints the sum of its two arguments"] },
      { ac: "AC-4", pins: ["P-4.1: wire registers add and mul"] },
    ]);
    assert.deepEqual(preview.unpinned_acs, [{ ac: "AC-2", no_test: "refactor — mul is moved, its behaviour does not change" }, { ac: "AC-5", no_test: null }]);
    for (const t of preview.tasks) assert.equal("pins" in t, false, `${t.id} has no pins`);
    assert.equal(preview.problems.length, 0);
  });

  // a build to the wave gate with the real runners: T-1 runs one lane (a fake executor writes a.txt), T-2 is resolved on_base
  const GATE_PLAN = `# gate plan
> Status: APPROVED by user on 2026-11-09

## Steps

1. **A.** Files: \`a.txt\`.
   Depends on: none
2. **B.** Files: \`b.txt\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [new] \`test -f a.txt\` |
| AC-2 | 2 | [static_assertion] [existing] \`test -s README.md\` |
| AC-3 | 1, 2 | [static_assertion] [existing] \`test -r README.md\` |
| AC-4 | 2 | [static_assertion] [existing] \`test -e README.md\` |

## Verification

- \`test -f README.md\`

## Pins

- P-1.1 a.txt carries the first line
- P-3.1 a and b ship together
- P-3.2 b.txt is listed in the index
- AC-2: no test: docs — a text file
`;
  await test("the wave gate is shown every AC's pins as required coverage, whoever delivers the AC", async () => {
    const repo = makeRepo("gate");
    const plan = path.join(root, "gate.plan.md"); write(plan, GATE_PLAN);
    // the AC's own words come from the spec beside the plan
    write(path.join(root, "gate.md"), "- **AC-1**: a.txt carries the first line\n");
    const run = await create(repo, plan);
    await call("resolve_task", { run_id: run.run_id, task_id: "T-2", resolution: "on_base", reason: "fixture" });
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 60000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "echo first line > a.txt" } });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal((await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id })).lane_status, "attesting");
    const at0 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    write(at0.output_file, "ATTEST T-1: FIXED — a.txt exists\n");
    assert.equal((await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id })).stance, "FIXED");
    const a = await call("assign_wave_merge", { run_id: run.run_id });
    const merge = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 60000 });
    assert.equal(merge.status, 0, merge.stderr);
    await call("record_wave_merge", { run_id: run.run_id });
    const g = await call("open_wave_gate", { run_id: run.run_id });
    const lines = g.ac_list.split("\n");
    const REQ = "  - REQUIRED COVERAGE (no lane writes these tests first; each pin needs a test on the merged head, and a pin without one is a finding):";
    const at = (ac) => lines.findIndex((l) => l.startsWith(`- ${ac}: `));
    assert.deepEqual(lines.slice(at("AC-1") + 1, at("AC-1") + 3), [REQ, "    - P-1.1: a.txt carries the first line"], "AC-1: one step delivers it, and its pins are still required coverage");
    assert.match(lines[at("AC-1")], /^- AC-1: a\.txt carries the first line — check: `test -f a\.txt` \(plan step 1\)$/, `the AC's own words and check come before the pins: ${lines[at("AC-1")]}`);
    assert.deepEqual(lines.slice(at("AC-3") + 1, at("AC-3") + 4), [REQ, "    - P-3.1: a and b ship together", "    - P-3.2: b.txt is listed in the index"], "AC-3: two steps deliver it");
    assert.equal(lines[at("AC-2") + 1], "  - no test planned (docs: a text file)", "an AC with a no-test line shows its reason");
    assert.match(lines[at("AC-4")], /^- AC-4: AC-4, delivered by plan step 2: B — check: `test -e README\.md` \(plan step 2\)$/);
    assert.equal(lines[at("AC-4") + 1], undefined, "an AC with neither pins nor a no-test line lists nothing under it");
    assert.equal(lines.filter((l) => l.includes("REQUIRED COVERAGE")).length, 2);
    assert.doesNotMatch(g.ac_list, /written first|several steps|lane of T-/);
    const verify = g.gate_lanes.find((l) => l.role === "verify").prompt_skeleton;
    assert.match(verify, /Where the AC list marks pins as REQUIRED COVERAGE \(no lane writes a pin's tests first\): once the code that delivers the AC is on this head, name for each pin the test on the merged head that would fail if the pinned behaviour were missing/);
    assert.doesNotMatch(verify, /no lane wrote|several steps deliver/);
    assert.match(tools.open_wave_gate.description, /and its pins as REQUIRED COVERAGE \(no lane writes those tests first: the verify lane must find a test for each pin on the merged head, a pin without one is a finding\)/);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  const oneStepPlan = (name, extra = "") => {
    const repo = makeRepo(name);
    const plan = path.join(root, `${name}.plan.md`);
    write(plan, `# one\n> Status: APPROVED by user\n\n## Steps\n\n1. **Add a.** Files: \`src/a.txt\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] \`test -f README.md\` |\n\n## Verification\n\n- \`test -f README.md\`\n${extra}`);
    return { repo, plan };
  };

  const result = (lane, o) => write(path.join(lane.out_dir, "result.json"), { iter: lane.iteration ?? 1, executor_exit: 0, committed: true, base_sha: "b", head_sha: "h1", setup: [], diff_base: "b", checks: [], all_passed: true, changed_files: [], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, ...o });
  const promptOf = (a) => fs.readFileSync(a.prompt_file ?? path.join(a.out_dir, "prompt.md"), "utf8");
  await test("operator guidance and the executor budget: validated, persisted, shown to the executor and the attester, kept in the report", async () => {
    const { repo, plan } = oneStepPlan("guidance");
    for (const bad of [0, -1, 1.5, 86401, "slow"]) await assert.rejects(create(repo, plan, { executor_timeout_sec: bad }), /executor_timeout_sec/, `budget ${JSON.stringify(bad)}`);
    const run = await create(repo, plan, { executor_timeout_sec: 3600 });
    assert.equal(run.executor_timeout_sec, 3600);
    assert.equal(stateOf(run).executor_timeout_sec, 3600);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    await assert.rejects(call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1", operator_note: "x".repeat(8001) }), /operator_note/);
    assert.equal(stateOf(run).lane_seq, 0, "a refused note creates no lane");
    const a1 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1", operator_note: "Use canonical IDs in attached Rust comments." });
    assert.match(a1.command, /'--executor-timeout-sec' '3600'/);
    assert.match(promptOf(a1), /## Operator guidance for this assignment\nUse canonical IDs in attached Rust comments\./);
    assert.deepEqual(stateOf(run).lanes[0].operator_notes.map((n) => [n.iter, n.text]), [[1, "Use canonical IDs in attached Rust comments."]]);
    result(a1, { executor_exit: 124, executor_timed_out: true, checks: [{ ac: "AC-1", cmd: "test -f README.md", exit: 1, log: "/dev/null" }], all_passed: false });
    const r1 = await call("record_lane_iteration", { run_id: run.run_id, lane_id: a1.lane_id });
    assert.equal(r1.executor_timed_out, true);
    assert.equal(stateOf(run).lanes[0].history.at(-1).executor_timed_out, true, "a timeout is kept in the history even when the checks fail");
    const a2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1", operator_note: "Keep the plan-required guard edit." });
    assert.doesNotMatch(promptOf(a2), /Use canonical IDs in attached Rust comments\./, "guidance applies to its own assignment only");
    assert.match(promptOf(a2), /Keep the plan-required guard edit\./);
    result(a2, { iter: 2, executor_exit: 124, executor_timed_out: true, head_sha: "h2", checks: [{ ac: "AC-1", cmd: "test -f README.md", exit: 0, log: "/dev/null" }] });
    const r2 = await call("record_lane_iteration", { run_id: run.run_id, lane_id: a2.lane_id });
    assert.equal(r2.lane_status, "attesting");
    const board = await call("impl_status", { run_id: run.run_id });
    assert.deepEqual([board.lanes[0].operator_notes.length, board.lanes[0].executor_timed_out, board.executor_timeout_sec], [2, true, 3600]);
    const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: a2.lane_id });
    const ap = fs.readFileSync(at.prompt_file, "utf8");
    for (const s of ["Use canonical IDs in attached Rust comments.", "Keep the plan-required guard edit.", "Executor timed out in iteration 1", "Executor timed out in iteration 2"])
      assert.ok(ap.includes(s), `the attester sees: ${s}`);
    write(at.output_file, "ATTEST T-1: FIXED — behaviour and tests pass\n");
    assert.equal((await call("record_lane_attest", { run_id: run.run_id, lane_id: a2.lane_id })).stance, "FIXED");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    const report = reportOf(repo);
    assert.match(report, /## Executor timeouts and operator guidance/);
    for (const s of ["Use canonical IDs in attached Rust comments.", "Keep the plan-required guard edit.", "Executor timed out in iteration 2"]) assert.ok(report.includes(s), `the report keeps: ${s}`);
    // a run written before the budget existed uses the old default
    const legacy = oneStepPlan("guidance-legacy");
    const run2 = await create(legacy.repo, legacy.plan);
    const st2 = stateOf(run2); delete st2.executor_timeout_sec; write(run2.state_file, st2);
    await call("route_wave", { run_id: run2.run_id, candidates: [{ task_id: "T-1" }] });
    assert.match((await call("assign_lane_iteration", { run_id: run2.run_id, task_id: "T-1" })).command, /'--executor-timeout-sec' '1800'/);
    await call("close_impl_run", { run_id: run2.run_id, outcome: "aborted" });
  });

  await test("a check that exits 0 without running a test does not pass the iteration: the lane iterates and the next prompt names the check", async () => {
    const { repo, plan } = oneStepPlan("nonrun");
    const run = await create(repo, plan);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const a = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const row = { ac: "AC-1", cmd: "node --test tests/a.test.mjs", exit: 0, log: "/dev/null", non_run: 'no tests found ("No tests found")', acceptance_valid: false, acceptance_reason: 'exits without running a test: no tests found ("No tests found")' };
    result(a, { checks: [row], all_passed: false, changed_files: [{ status: "A", path: "src/a.txt" }] });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: a.lane_id });
    assert.equal(out.lane_status, "checking", "not attested: the check did not run a test");
    assert.equal(stateOf(run).lanes[0].iterations, 1);
    const prompt = promptOf(await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" }));
    assert.match(prompt, /## Previous attempt \(iteration 1\) failed these checks\n### AC-1 `node --test tests\/a\.test\.mjs` \(exit 0\)\nNot accepted: exits without running a test: no tests found/);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("harness facts for the attester: a check that failed before the change is not called proof that a test fails without the behaviour", async () => {
    const { repo, plan } = oneStepPlan("facts");
    const run = await create(repo, plan);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const a = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    result(a, { checks: [{ ac: "AC-1", cmd: "test -f README.md", exit: 0, log: "/dev/null" }], base_checks: [{ ac: "AC-1", cmd: "sh tests/test_add.sh", exit: 127 }] });
    assert.equal((await call("record_lane_iteration", { run_id: run.run_id, lane_id: a.lane_id })).lane_status, "attesting");
    const prompt = fs.readFileSync((await call("assign_lane_attest", { run_id: run.run_id, lane_id: a.lane_id })).prompt_file, "utf8");
    assert.match(prompt, /^- AC-1 `sh tests\/test_add\.sh` failed before the change \(exit 127\); this does not show that a test fails without the behaviour \(the check may only have had nothing to run yet\)$/m);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a protected file a step names is exempt from the tamper stop, one it does not name fails the iteration (no model judges intent)", async () => {
    const { repo, plan } = oneStepPlan("protected", "\n## Protected paths\n\n- `fixtures/**` golden outputs\n");
    write(plan, fs.readFileSync(plan, "utf8").replace("Files: `src/a.txt`.", "Files: `src/a.txt`. Regenerate the golden outputs; `fixtures/named.json` is the one to edit."));
    const run = await create(repo, plan);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const a = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    result(a, { checks: [{ ac: "AC-1", cmd: "test -f README.md", exit: 0, log: "/dev/null" }], changed_files: [{ status: "M", path: "fixtures/golden.json" }, { status: "M", path: "fixtures/named.json" }] });
    const out = await call("record_lane_iteration", { run_id: run.run_id, lane_id: a.lane_id });
    assert.deepEqual(out.failing.filter((f) => f.exit === "protected-path").map((f) => f.path), ["fixtures/golden.json"]);
    assert.equal(out.lane_status, "checking");
    assert.match(promptOf(await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" })), /changed files it must not change[\s\S]*protected file fixtures\/golden\.json was modified\. Restore it: `git checkout [0-9a-f]{40} -- fixtures\/golden\.json`/);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
