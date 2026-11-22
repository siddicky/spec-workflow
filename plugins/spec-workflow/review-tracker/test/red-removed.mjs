// The red-first phase was removed in 1.15.0. This file covers what replaced it and what is left of it:
//   - create_impl_run refuses red_first: true (one error, before anything is read), accepts red_first: false and a stray
//     red_iter_cap and ignores them; neither is in the schema or the descriptions;
//   - a plan with "## Pins" and "## Test runner" still creates a run: the pins stay on their ACs, "## Test runner" is
//     ignored with one warning, no lane starts a red phase, the wave gate is shown EVERY AC's pins as required coverage;
//   - a tracker that holds red data loads: a closed one reports, an open one (red_first: true) refuses every lane tool
//     with one error, offers only the close in impl_status next[], and closes with a note in its report;
//   - what the red-first suite covered that is not about red (operator guidance, executor budgets, a protected path the
//     step names) now runs here.
// TypeSafe is unconfigured for the whole process (HOME is an empty directory, no key): no model call is made.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-red-removed-"));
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
const RUNNER = "\n## Test runner\n\nRun single test files with `sh {files}`.\n";
const planFile = (name, opts) => { const p = path.join(root, `${name}.plan.md`); write(p, planText(opts)); return p; };

try {
  await test("create_impl_run refuses red_first: true with one clear error, before anything is read or created", async () => {
    const repo = makeRepo("refuse");
    const plan = planFile("refuse", { extra: RUNNER });
    const msg = "red-first was removed in 1.15.0; drop red_first";
    await assert.rejects(create(repo, plan, { red_first: true }), { message: msg });
    assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false, "nothing was created");
    // refused first: not after the plan, the repo or the other arguments were looked at
    await assert.rejects(call("create_impl_run", { plan_path: "/nonexistent/x.plan.md", repo: "/nonexistent", path_env: "", red_first: true }), { message: msg });
    await assert.rejects(call("create_impl_run", { plan_path: plan, workspace: path.join(root, "nowhere"), path_env: process.env.PATH, red_first: true }), { message: msg });
    // a run that is created afterwards is an ordinary run
    const ok = await create(repo, plan);
    assert.match(ok.run_id, /^i-/);
    await call("close_impl_run", { run_id: ok.run_id, outcome: "aborted" });
  });

  await test("red_first: false and a stray red_iter_cap are accepted and ignored; neither is advertised", async () => {
    const repo = makeRepo("ignored");
    const plan = planFile("ignored", { extra: RUNNER });
    const out = await create(repo, plan, { red_first: false, red_iter_cap: 99 });
    assert.match(out.run_id, /^i-/);
    const st = stateOf(out);
    for (const k of ["red_first", "red_iter_cap", "test_runner"]) assert.equal(k in st, false, `the tracker stores no ${k}`);
    assert.deepEqual(Object.keys(out.caps).sort(), ["lane_iter_cap", "max_lanes", "wave_cap"]);
    assert.equal("test_runner" in out, false);
    assert.equal(out.tasks.some((t) => "pins" in t), false, "no task carries pins");
    const board = await call("impl_status", { run_id: out.run_id });
    assert.equal("red_iter_cap" in board, false);
    // a resume with red_first false is a resume
    assert.equal((await create(repo, plan, { red_first: false })).resumed, true);
    await call("close_impl_run", { run_id: out.run_id, outcome: "aborted" });
    const props = tools.create_impl_run.schema.properties;
    assert.equal("red_first" in props || "red_iter_cap" in props, false, "the schema has neither");
    assert.doesNotMatch(props.lane_iter_cap.description, /red/i);
    assert.doesNotMatch(props.executor_timeout_sec.description, /red/i);
    const advertised = ["create_impl_run", "route_wave", "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest", "impl_status", "resolve_task", "open_wave_gate"]
      .map((n) => `${n}: ${tools[n].description} ${JSON.stringify(tools[n].schema)}`).join("\n");
    assert.doesNotMatch(advertised, /red phase|red review|red test|RED-|RED <pin>|DISPUTE|dispute review|red_iter_cap|--phase|red-first|red_first[^ ]* \(default/i, "no tool description or schema describes the removed phase");
  });

  await test("a plan with ## Pins and ## Test runner creates a run: pins stay on their ACs, the runner is ignored with one warning", async () => {
    const repo = makeRepo("pinplan");
    const body = `${PINS}
- \`P-3.1\` — a second pin with the same id and punctuation
- P-9.1 names an AC that is not in the table
- P-1.1 a second pin with the same id
- P-7 an id without a pin number
- P-1.3
- AC-5: no test: because — not one of the kinds
- AC-8: no test: docs — an AC that is not in the table`;
    const plan = planFile("pinplan", { pins: body, extra: "\n## Test runner\n\nRun one file with `sh {files}` or `no-such-runner-xyz {files}`; the suite with `sh tests/all.sh`.\n- [api] `sh {files}`\n" });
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
    const runner = w.filter((x) => /Test runner/.test(x));
    assert.deepEqual(runner, ['"## Test runner" is ignored: it served only the red-first phase, which was removed in 1.15.0 (delete the section)'], "exactly one warning, whatever the section holds");
    assert.equal(w.some((x) => /red phase|no pins:/.test(x)), false, JSON.stringify(w));
    await call("close_impl_run", { run_id: out.run_id, outcome: "aborted" });

    // no ## Pins, and a ## Pins that lists no pin: built as always, with no warning about it
    for (const [name, pins] of [["nopins", null], ["emptypins", "Pins will be added later."]]) {
      const r = makeRepo(name);
      const o = await create(r, planFile(name, { pins }));
      assert.equal(stateOf(o).warnings.some((x) => /pin/i.test(x)), false, `${name}: ${JSON.stringify(stateOf(o).warnings)}`);
      assert.deepEqual(stateOf(o).acs.filter((a) => a.pins).length, 0);
      await call("close_impl_run", { run_id: o.run_id, outcome: "aborted" });
    }
    // a section without {files}, or with a program that does not resolve: the same single warning
    for (const [name, section] of [["runner-nofiles", "\n## Test runner\n\nRun the suite with `sh tests/all.sh`.\n"], ["runner-unresolved", "\n## Test runner\n\nUse `no-such-runner-xyz {files}`.\n"]]) {
      const r = makeRepo(name);
      const o = await create(r, planFile(name, { extra: section }));
      assert.equal(stateOf(o).warnings.filter((x) => /Test runner/.test(x)).length, 1, name);
      await call("close_impl_run", { run_id: o.run_id, outcome: "aborted" });
    }
  });

  await test("preview_plan: every AC's pins are the gate's (gate_pins), no task has pins, no test runner is read", async () => {
    const repo = makeRepo("preview");
    const plan = planFile("preview", { extra: RUNNER });
    const preview = JSON.parse(execFileSync(process.execPath, [path.join(rt, "../skills/spec-flow/scripts/preview_plan.mjs"), plan, repo], { encoding: "utf8" }));
    assert.deepEqual(preview.gate_pins, [
      { ac: "AC-1", pins: ["P-1.1: add(2, 3) returns 5", "P-1.2: add rejects a string argument with a TypeError"] },
      { ac: "AC-3", pins: ["P-3.1: the cli prints the sum of its two arguments"] },
      { ac: "AC-4", pins: ["P-4.1: wire registers add and mul"] },
    ]);
    assert.deepEqual(preview.unpinned_acs, [{ ac: "AC-2", no_test: "refactor — mul is moved, its behaviour does not change" }, { ac: "AC-5", no_test: null }]);
    for (const t of preview.tasks) for (const k of ["pins", "red_first"]) assert.equal(k in t, false, `${t.id} has no ${k}`);
    for (const k of ["merge_pins", "test_runner"]) assert.equal(k in preview, false, `preview has no ${k}`);
    assert.equal(preview.warnings.filter((x) => /Test runner/.test(x)).length, 1);
    assert.equal(preview.problems.length, 0);
  });

  await test("no lane starts a red phase: the assignment, the prompt and the runner command are those of a plain iteration", async () => {
    const repo = makeRepo("plain");
    const plan = planFile("plain", { extra: RUNNER });
    const run = await create(repo, plan);
    // a gate-finding task, as record_wave_gate makes one: with a ## Test runner in the plan it used to start red too
    const st = stateOf(run);
    st.task_seq = 6;
    st.tasks.push({ id: "T-6", title: "Gate finding F-001: docs.md does not mention mul", plan_step: null, step_text: "MAJOR finding F-001 at docs.md from the wave 1 gate review:\ndocs.md does not mention mul\n\nSuggested fix: describe mul", depends_on: [], ac_refs: [], local_checks: [], attest_only: true, status: "pending", source: "gate-finding", finding_id: "F-001", history: [] });
    write(run.state_file, st);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-6" }] });
    for (const task of ["T-1", "T-6"]) {
      const a = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
      for (const k of ["phase", "red_iteration", "red_iter_cap", "red_pins", "red_resumed", "red_skipped"]) assert.equal(k in a, false, `${task}: no ${k} in the answer`);
      for (const flag of ["--phase", "--pins", "--test-runner", "--red-sha", "--red-base", "--red-files"]) assert.equal(a.command.includes(`'${flag}'`), false, `${task}: no ${flag} in the command`);
      const prompt = fs.readFileSync(a.prompt_file, "utf8");
      assert.doesNotMatch(prompt, /red phase|Pins \(one test each\)|red tests|RED-DISPUTE|SPEC_RALPH_DISPUTES_FILE/i, task);
      assert.match(prompt, new RegExp(`^\\(wave 1, lane ${a.lane_id}, iteration 1 of at most 5\\)$`, "m"), `${task}: the footer counts plain iterations`);
      assert.match(a.note, /^launch as a background Bash task; on completion call record_lane_iteration/);
    }
    const board = await call("impl_status", { run_id: run.run_id });
    for (const l of board.lanes) for (const k of ["phase", "red_iterations", "red", "red_skipped"]) assert.equal(k in l, false, `${l.id}: no ${k} on the board`);
    for (const t of board.tasks) assert.equal("pins" in t, false, `${t.id}: no pins on the board`);
    assert.equal(stateOf(run).lanes.some((l) => "phase" in l || "red_iterations" in l || "red" in l), false, "no lane is written with red fields");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    assert.doesNotMatch(reportOf(repo), /Red phase|red-first/i);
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

  // what a tracker created with red_first: true holds, as 1.13 wrote it
  const legacyFields = (st, { laneStatus = "running" } = {}) => {
    st.red_first = true; st.red_iter_cap = 2; st.test_runner = "sh {files}";
    st.tasks[0].pins = [{ id: "P-1.1", ac: "AC-1", text: "add returns the sum" }]; st.tasks[0].pin_from = { "P-1.1": "T-1" };
    const l = st.lanes[0];
    Object.assign(l, {
      phase: "green", red_iterations: 2, red_pins: ["P-1.1"], red_skipped: "the red tests of L-0 are already on the wave base",
      red_feedback: { by: "codex", weak: [{ pin: "P-1.1", reason: "vacuous" }] }, red_problems: [{ rule: "pin-missing", reason: "no test file contains the pin id P-1.1", fix: "write one" }],
      red: {
        sha: "0123456789abcdef", base_sha: "fedcba9876543210", iter: 1, test_files: ["tests/test_add.sh"], pins: [{ id: "P-1.1", ac: "AC-1", text: "add returns the sum" }],
        pins_found: { "P-1.1": ["tests/test_add.sh"] }, pin_matches: { "P-1.1": [{ file: "tests/test_add.sh", line: 1 }] }, review: "WEAK", reviewed_by: "codex",
        weak_pins: [{ pin: "P-1.1", reason: "vacuous" }], checks: [{ ac: "AC-1", cmd: "sh tests/test_add.sh", exit: 1, red_reason: "fails on a test failure (exit 1)" }],
        runner_check: { ac: "F-001", cmd: "sh tests/test_f001.sh" }, corrections: [{ pin: "P-1.1", file: "tests/test_add.sh", old: 3, count: 1, key: "k", snapshot: "s", lines: ["-a", "+b"] }],
        disputes: [{ pin: "P-1.1", ruling: "UPHELD", by: "codex", reason: "wrong value", ruling_reason: "H-1 — spec says 5", iter: 2, corrections: [] }], raised: [{ pin: "P-1.1", reason: "r", source: "sidecar", iter: 2 }],
      },
      dispute: { iter: 2, head_sha: "abc", passed: false, pins: [{ pin: "P-1.1", reason: "r", source: "final_message", files: ["tests/test_add.sh"], changed: [] }], candidates: [] },
    });
    l.facts = { ...(l.facts ?? {}), iter: 1, dispute_errors: ["disputes.json: x"], red_tests_changed: [{ path: "tests/test_add.sh", status: "M", removed_count: 1 }], red_edited_files: ["tests/test_add.sh"], red_integrity_unreviewed: true, disputes: [{ pin: "P-1.1", reason: "r", source: "sidecar" }] };
    l.history.push({ iter: 1, phase: "red", red_ok: true, head_sha: "0123456789abcdef", failing: [] }, { red_review: "WEAK", by: "codex", pins: [{ pin: "P-1.1", answer: "WEAK" }] }, { dispute_review: [{ pin: "P-1.1", ruling: "UPHELD" }], by: "codex" });
    l.status = laneStatus;
    return st;
  };
  const oneStepPlan = (name, extra = "") => {
    const repo = makeRepo(name);
    const plan = path.join(root, `${name}.plan.md`);
    write(plan, `# one\n> Status: APPROVED by user\n\n## Steps\n\n1. **Add a.** Files: \`src/a.txt\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] \`test -f README.md\` |\n\n## Verification\n\n- \`test -f README.md\`\n${extra}`);
    return { repo, plan };
  };

  await test("a CLOSED tracker that holds red data loads and reports: impl_status ignores the red fields", async () => {
    const { repo, plan } = oneStepPlan("legacy-closed");
    const run = await create(repo, plan);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    const before = stateOf(run);
    assert.equal(before.status, "closed");
    write(run.state_file, legacyFields(before, { laneStatus: "interrupted" }));
    const board = await call("impl_status", { run_id: run.run_id });
    assert.equal(board.status, "closed");
    assert.deepEqual(board.next, []);
    assert.equal("red_iter_cap" in board, false);
    assert.deepEqual(Object.keys(board.lanes[0]).filter((k) => /red|phase|dispute/.test(k)), [], "the lane's red data is not shown");
    assert.equal("pins" in board.tasks[0], false);
    await assert.rejects(call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" }), /is closed|not open|closed/, "a closed run takes no lane call");
    assert.equal(stateOf(run).red_first, true, "reading the run rewrote nothing");
  });

  await test("an OPEN run created with red_first: every lane tool refuses with one error, next[] offers only the close, the report says so", async () => {
    const { repo, plan } = oneStepPlan("legacy-open");
    const run = await create(repo, plan);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const a = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    write(run.state_file, legacyFields(stateOf(run)));
    const msg = new RegExp(`^run ${run.run_id} was created with red_first, which was removed in 1\\.15\\.0: close_impl_run it and start a new run \\(its red data is kept in the tracker and ignored\\)$`);
    for (const [tool, args] of [
      ["assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" }],
      ["record_lane_iteration", { run_id: run.run_id, lane_id: a.lane_id }],
      ["assign_lane_attest", { run_id: run.run_id, lane_id: a.lane_id }],
      ["record_lane_attest", { run_id: run.run_id, lane_id: a.lane_id }],
      ["route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }],
      ["assign_wave_merge", { run_id: run.run_id }],
    ]) await assert.rejects(call(tool, args), (e) => msg.test(e.message) || assert.fail(`${tool}: ${e.message}`));
    await assert.rejects(create(repo, plan), (e) => msg.test(e.message) || assert.fail(`resume: ${e.message}`));
    const board = await call("impl_status", { run_id: run.run_id });
    assert.equal(board.status, "open");
    assert.equal(board.next.length, 1);
    assert.match(board.next[0], /^close_impl_run \{"run_id":"i-[^"]+","outcome":"aborted","reason":"red-first was removed in 1\.15\.0: this run was created with red_first and cannot continue"\}$/);
    assert.equal(Object.keys(board.lanes[0]).some((k) => /red|dispute/.test(k)), false);
    // the call it offers works, and the report carries one line about the removed phase and none of the red data
    const closed = await call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "red-first was removed" });
    assert.equal(closed.status ?? "closed", "closed");
    const report = reportOf(repo);
    assert.match(report, /^## Red-first \(removed\)\n\nThis run used the red-first phase, which was removed in 1\.15\.0; its red data is kept in the tracker and not reported here\.$/m);
    assert.doesNotMatch(report, /## Red phase|red tests at|dispute on/);
    assert.equal(stateOf(run).status, "closed");
  });

  // ---- what the red-first suite also covered, and is not about red ----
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
    assert.doesNotMatch(prompt, /red phase|Red phase/i);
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
