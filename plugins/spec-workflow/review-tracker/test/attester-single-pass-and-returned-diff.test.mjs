import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-single-pass-diff-"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");

const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true);
const { resolveDiffBase, changedFiles, diffFacts } = await import("../bin/lane-iter.mjs");

const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v));
};
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) =>
  execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const makeRepo = (name, files = {}) => {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base\n");
  write(path.join(repo, "src/one.mjs"), "export const one = () => 1;\n");
  write(path.join(repo, "src/two.mjs"), "export const two = () => 2;\n");
  write(
    path.join(repo, "tests/two.test.mjs"),
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { two } from "../src/two.mjs";\ntest("two", () => { assert.equal(two(), 2); });\n',
  );
  for (const [f, text] of Object.entries(files)) write(path.join(repo, f), text);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  return repo;
};

const planText = ({ stakes = true, protectedPaths = false } = {}) => `# test plan
> Status: APPROVED by user on 2026-12-14

## Steps

1. **Update one.** Files: \`src/one.mjs\`, \`tests/one.test.mjs\`.
   Depends on: none
2. **Update two.** Files: \`src/two.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f src/one.mjs\` |
| AC-2 | 2 | [static_assertion] [existing] \`test -f src/two.mjs\` |

## Verification

- \`test -f README.md\`
${stakes ? "\n## Stakes\n\n- Routine builds must converge without false test-deletion flags.\n" : ""}${protectedPaths ? "\n## Protected paths\n\n- `config/*.json`\n" : ""}`;

const runLane = (lane, executor) => {
  const ran = spawnSync("/bin/sh", ["-c", lane.command], {
    encoding: "utf8",
    timeout: 120000,
    env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor },
  });
  assert.equal(ran.status, 0, ran.stderr);
};

const mergeWave = async (run) => {
  const a = await call("assign_wave_merge", { run_id: run.run_id });
  const ran = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 120000 });
  assert.equal(ran.status, 0, ran.stderr);
  return call("record_wave_merge", { run_id: run.run_id });
};

const openGate = (run) => {
  const st = read(run.state_file);
  const w = st.waves[st.waves.length - 1];
  w.gate = { cycle: w.n, status: "OPEN", no_review: "test fixture" };
  write(run.state_file, st);
};

test("resolveDiffBase, changedFiles, and diffFacts use merge-base when diffBase is not an ancestor of head", () => {
  const repo = makeRepo("unit-merge-base");
  const w1 = git(repo, "rev-parse", "HEAD");

  git(repo, "checkout", "-q", "-b", "integration", w1);
  write(path.join(repo, "tests/wave1.test.mjs"), 'import test from "node:test";\ntest("w1", () => {});\n');
  write(path.join(repo, "README.md"), "wave 1 landed\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "wave 1 merged");
  const w2 = git(repo, "rev-parse", "HEAD");

  git(repo, "checkout", "-q", "-b", "task2-l2", w1);
  write(path.join(repo, "src/two.mjs"), "export const two = () => 22;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "task2 iter");
  const l5Head = git(repo, "rev-parse", "HEAD");

  assert.equal(resolveDiffBase(repo, w2, l5Head), w1);
  assert.equal(resolveDiffBase(repo, w1, l5Head), w1);
  // changedFiles stays direct two-dot endpoint diff (preserving --changed-from / SPEC_RALPH_CHANGED_FILES),
  // while diffFacts resolves via merge-base for lane review facts!
  assert.ok(changedFiles(repo, w2, l5Head).some((f) => f.path === "tests/wave1.test.mjs"), "changedFiles preserves explicit endpoint diff");

  const facts = diffFacts(repo, w2, l5Head, [{ ac: "AC-1", cmd: "node --test tests/wave1.test.mjs" }]);
  assert.equal(facts.diff_base, w1);
  assert.deepEqual(facts.changed_files, [{ status: "M", path: "src/two.mjs" }]);
  assert.deepEqual(facts.test_files_changed, { modified: [], deleted: [], added: [] });
  assert.deepEqual(facts.check_inputs_modified, []);

  // Unrelated history fails closed instead of silently falling back to two-dot diff
  git(repo, "checkout", "-q", "--orphan", "orphan-branch");
  git(repo, "rm", "-rfq", ".");
  write(path.join(repo, "orphan.txt"), "unrelated\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "orphan");
  const orphanSha = git(repo, "rev-parse", "HEAD");
  assert.throws(() => resolveDiffBase(repo, w2, orphanSha), /could not resolve merge-base/);

  // Criss-cross merge (2 best merge-bases) fails closed instead of attributing shared files
  git(repo, "checkout", "-q", "-b", "cc-a", w1);
  write(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "cc-a");
  const ccA = git(repo, "rev-parse", "HEAD");

  git(repo, "checkout", "-q", "-b", "cc-b", w1);
  write(path.join(repo, "b.txt"), "b\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "cc-b");
  const ccB = git(repo, "rev-parse", "HEAD");

  git(repo, "checkout", "-q", "-b", "cc-m1", ccA);
  git(repo, "merge", "-q", "--no-edit", ccB);
  const ccM1 = git(repo, "rev-parse", "HEAD");

  git(repo, "checkout", "-q", "-b", "cc-m2", ccB);
  git(repo, "merge", "-q", "--no-edit", ccA);
  const ccM2 = git(repo, "rev-parse", "HEAD");

  assert.throws(() => resolveDiffBase(repo, ccM1, ccM2), /ambiguous merge-base/);
});

test("assign_lane_attest tailors single-pass audit scope across modes and preserves review handoff across resets", async () => {
  const planFile = path.join(root, "attest-prompt.plan.md");
  write(planFile, planText({ stakes: true }));

  // 1. Default run (AC + Stakes, no pins): names only "criteria and Stakes listed below" (not absent "pins")
  const repoOn = makeRepo("attest-prompt-on");
  const runOn = await call("create_impl_run", {
    plan_path: planFile,
    repo: repoOn,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("route_wave", { run_id: runOn.run_id, candidates: [{ task_id: "T-1" }] });
  const l1 = await call("assign_lane_iteration", { run_id: runOn.run_id, task_id: "T-1" });
  runLane(l1, "echo '// touch' >> src/one.mjs");
  await call("record_lane_iteration", { run_id: runOn.run_id, lane_id: l1.lane_id });
  const at1 = await call("assign_lane_attest", { run_id: runOn.run_id, lane_id: l1.lane_id });
  const prompt1 = fs.readFileSync(at1.prompt_file, "utf8");

  assert.match(prompt1, /## Exhaustive single-pass audit \(do not stop at the first defect\)/);
  assert.match(prompt1, /plus the criteria and Stakes listed below/);
  assert.doesNotMatch(prompt1, /plus the pins, criteria, and Stakes listed below/);
  assert.match(prompt1, /NEVER stop investigating after finding the first bug/);
  assert.match(prompt1, /ONE parameterized `REPRO` test/);
  assert.match(prompt1, /Follow the `CITES` and `REALISM` rules in the Reproductions section below/);
  assert.match(prompt1, /do not attach note-only `REPRO` blocks on a `PARTIAL` or `NOT-FIXED` verdict unless you also attach a blocking `REPRO` block/);
  assert.ok(
    prompt1.indexOf("## Exhaustive single-pass audit") < prompt1.indexOf("Decide whether the task is FIXED"),
    "audit guidance appears before the verdict instruction",
  );
  assert.doesNotMatch(prompt1, /effective merge-base/);

  // Record PARTIAL rejection, run iter 2, start attest-2 (overwriting lane.attest with stance: null), then simulate
  // a reset back to checking and verify lanePrompt STILL hands off attest-1's full review output from history!
  write(at1.output_file, "Defect 1: missing check A\nDefect 2: missing check B\nATTEST T-1: PARTIAL — missing checks A and B\n");
  const recAt1 = await call("record_lane_attest", { run_id: runOn.run_id, lane_id: l1.lane_id });
  assert.equal(recAt1.lane_status, "checking");

  const l1Iter2 = await call("assign_lane_iteration", { run_id: runOn.run_id, task_id: "T-1" });
  const l1Iter2Prompt = fs.readFileSync(l1Iter2.prompt_file, "utf8");
  assert.ok(
    l1Iter2Prompt.includes(`Full review output (read in full so every blocking defect is addressed; ignore any non-blocking EDGE / CITES: none operator notes): ${at1.output_file}`),
    "same-lane retry executor gets full review output file path scoped to blocking defects",
  );
  runLane(l1Iter2, "echo '// touch 2' >> src/one.mjs");
  await call("record_lane_iteration", { run_id: runOn.run_id, lane_id: l1.lane_id });
  await call("assign_lane_attest", { run_id: runOn.run_id, lane_id: l1.lane_id });
  // Simulate resetting the lane after pending attestation overwrote lane.attest.stance with null
  {
    const st = read(runOn.state_file);
    const ln = st.lanes.find((l) => l.id === l1.lane_id);
    assert.equal(ln.attest.stance, null);
    ln.status = "checking";
    write(runOn.state_file, st);
  }
  const l1Iter3 = await call("assign_lane_iteration", { run_id: runOn.run_id, task_id: "T-1" });
  const l1Iter3Prompt = fs.readFileSync(l1Iter3.prompt_file, "utf8");
  assert.match(l1Iter3Prompt, /## Latest full review output \(L-1, /);
  assert.ok(l1Iter3Prompt.includes(at1.output_file), "reset during attestation still preserves latest recorded rejection output path");
  await call("close_impl_run", { run_id: runOn.run_id, outcome: "aborted" });

  // 2. repro_handoff: true, repro_citations: false — keeps parameterized REPRO, omits listed contract and REALISM
  const repoNoCite = makeRepo("attest-prompt-no-cite");
  const runNoCite = await call("create_impl_run", {
    plan_path: planFile,
    repo: repoNoCite,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
    repro_citations: false,
  });
  await call("route_wave", { run_id: runNoCite.run_id, candidates: [{ task_id: "T-1" }] });
  const lnc = await call("assign_lane_iteration", { run_id: runNoCite.run_id, task_id: "T-1" });
  runLane(lnc, "echo '// touch' >> src/one.mjs");
  await call("record_lane_iteration", { run_id: runNoCite.run_id, lane_id: lnc.lane_id });
  const atNc = await call("assign_lane_attest", { run_id: runNoCite.run_id, lane_id: lnc.lane_id });
  const promptNc = fs.readFileSync(atNc.prompt_file, "utf8");
  assert.match(promptNc, /ONE parameterized `REPRO` test/);
  assert.doesNotMatch(promptNc, /listed below/);
  assert.doesNotMatch(promptNc, /Follow the `CITES` and `REALISM` rules/);
  await call("close_impl_run", { run_id: runNoCite.run_id, outcome: "aborted" });

  // 3. repro_handoff: false + review_rule — routes unrelated discoveries to DISCOVERY lines instead of blocking ATTEST
  const repoOff = makeRepo("attest-prompt-no-repro");
  const runOff = await call("create_impl_run", {
    plan_path: planFile,
    repo: repoOff,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
    repro_handoff: false,
  });
  {
    const st = read(runOff.state_file);
    st.tasks[0].review_rule = { rule: "always keep export one", command: "test -f src/one.mjs", fails_with: "missing", passes_with: "ok" };
    write(runOff.state_file, st);
  }
  await call("route_wave", { run_id: runOff.run_id, candidates: [{ task_id: "T-1" }] });
  const lOff = await call("assign_lane_iteration", { run_id: runOff.run_id, task_id: "T-1" });
  const headOff = git(repoOff, "rev-parse", "HEAD");
  write(path.join(lOff.out_dir, "result.json"), {
    iter: 1,
    executor_exit: 0,
    committed: true,
    base_sha: headOff,
    head_sha: headOff,
    diff_base: headOff,
    setup: [],
    checks: [{ ac: "AC-1", cmd: "test -f src/one.mjs", exit: 0, timed_out: false, log: "/dev/null" }],
    all_passed: true,
    changed_files: [{ status: "M", path: "src/one.mjs" }],
    check_inputs_modified: [],
    test_files_changed: { modified: [], deleted: [], added: [] },
  });
  await call("record_lane_iteration", { run_id: runOff.run_id, lane_id: lOff.lane_id });
  const atOff = await call("assign_lane_attest", { run_id: runOff.run_id, lane_id: lOff.lane_id });
  const promptOff = fs.readFileSync(atOff.prompt_file, "utf8");

  assert.match(promptOff, /Finish auditing the agreed review rule, the ENTIRE diff, and every changed file and sibling code path for regressions/);
  assert.match(promptOff, /put independent out-of-scope discoveries on separate DISCOVERY lines so they are recorded separately without blocking this repair/);
  assert.doesNotMatch(promptOff, /Report EVERY independent defect you find in this single attestation/);
  assert.doesNotMatch(promptOff, /ONE parameterized `REPRO` test/);
  assert.doesNotMatch(promptOff, /Follow the `CITES` and `REALISM` rules/);
  // 4. Task with textless AC and no Stakes: must cite AC id without demanding a 12-char quote or STAKES exception
  const noAcPlan = path.join(root, "no-ac-no-stakes.plan.md");
  write(
    noAcPlan,
    `# no-ac plan\n> Status: APPROVED by user on 2026-12-14\n\n## Steps\n\n1. **Update one.** Files: \`src/one.mjs\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f src/one.mjs\` |\n\n## Verification\n\n- \`test -f README.md\`\n`,
  );
  const repoNoAc = makeRepo("attest-no-ac-no-stakes");
  const runNoAc = await call("create_impl_run", {
    plan_path: noAcPlan,
    repo: repoNoAc,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("route_wave", { run_id: runNoAc.run_id, candidates: [{ task_id: "T-1" }] });
  const lNoAc = await call("assign_lane_iteration", { run_id: runNoAc.run_id, task_id: "T-1" });
  runLane(lNoAc, "echo '// touch' >> src/one.mjs");
  await call("record_lane_iteration", { run_id: runNoAc.run_id, lane_id: lNoAc.lane_id });
  const atTextlessAc = await call("assign_lane_attest", { run_id: runNoAc.run_id, lane_id: lNoAc.lane_id });
  const promptTextlessAc = fs.readFileSync(atTextlessAc.prompt_file, "utf8");
  assert.doesNotMatch(promptTextlessAc, /quoting at least 12 characters/);
  assert.match(promptTextlessAc, /Follow the `CITES` and `REALISM` rules in the Reproductions section below/);
  // Superseded valid output on attest-1.out.md (reassigned before recording), recorded legacy rejection on
  // attest-2.out.md (with bare CR and a trailing verdict for another task), unrecorded attest-3.out.md, and pending
  // attest-4.out.md on SAME SHA -> reset -> executor prompt must recover attest-2.out.md!
  write(atTextlessAc.output_file, "Superseded review\nATTEST T-1: PARTIAL — superseded attest-1\n");

  // Strip AC refs from T-1 (no AC and no Stakes) and assign attest-2
  {
    const st = read(runNoAc.state_file);
    st.tasks[0].ac_refs = [];
    st.tasks[0].delivers_acs = [];
    write(runNoAc.state_file, st);
  }
  const atNoAc = await call("assign_lane_attest", { run_id: runNoAc.run_id, lane_id: lNoAc.lane_id });
  const promptNoAc = fs.readFileSync(atNoAc.prompt_file, "utf8");
  assert.doesNotMatch(promptNoAc, /12 characters/);
  assert.doesNotMatch(promptNoAc, /listed below/);
  assert.doesNotMatch(promptNoAc, /or file note blocks on a `FIXED` verdict/);

  // Pre-output_file legacy history row (missing output_file) + pending re-attestation on SAME SHA:
  // safely omits the extra link rather than guessing from disk or pointing at a superseded/pending file!
  write(atNoAc.output_file, "Legacy rejection details in attest-2\nATTEST T-1: PARTIAL — legacy issue\n");
  await call("record_lane_attest", { run_id: runNoAc.run_id, lane_id: lNoAc.lane_id });
  {
    const st = read(runNoAc.state_file);
    const ln = st.lanes.find((l) => l.id === lNoAc.lane_id);
    delete ln.history.findLast((h) => h.attest !== undefined).output_file;
    ln.status = "attesting";
    write(runNoAc.state_file, st);
  }
  const atNoAc3 = await call("assign_lane_attest", { run_id: runNoAc.run_id, lane_id: lNoAc.lane_id });
  {
    const st = read(runNoAc.state_file);
    const ln = st.lanes.find((l) => l.id === lNoAc.lane_id);
    ln.status = "checking";
    write(runNoAc.state_file, st);
  }
  const lNoAc2 = await call("assign_lane_iteration", { run_id: runNoAc.run_id, task_id: "T-1" });
  const lNoAc2Prompt = fs.readFileSync(lNoAc2.prompt_file, "utf8");
  assert.doesNotMatch(lNoAc2Prompt, /## Latest full review output/);
  assert.ok(!lNoAc2Prompt.includes(atTextlessAc.output_file), "never points to superseded attest-1.out.md");
  assert.ok(!lNoAc2Prompt.includes(atNoAc3.output_file), "never points to pending attest-3.out.md");
  await call("close_impl_run", { run_id: runNoAc.run_id, outcome: "aborted" });
});

test("returned task in Wave 2 handles merge-base diffs, real test-edit flags, full-review handoff, tamper quoting, stale/legacy receipts, and pre-upgrade receipts", async () => {
  const repo = makeRepo("returned-wave2", { "config/old settings.json": '{"v":1}\n' });
  const w1Base = git(repo, "rev-parse", "HEAD");
  const planFile = path.join(root, "returned-wave2.plan.md");
  write(planFile, planText({ stakes: true, protectedPaths: true }));

  const run = await call("create_impl_run", {
    plan_path: planFile,
    repo,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
    lane_iter_cap: 1,
    repro_citations: false,
  });

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });

  const l1 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  runLane(
    l1,
    "mkdir -p tests && printf 'import test from \"node:test\";\\nimport assert from \"node:assert/strict\";\\ntest(\"one\", () => assert.equal(1, 1));\\n' > tests/one.test.mjs && echo '// t1' >> src/one.mjs",
  );
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id });
  const at1 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l1.lane_id });
  write(at1.output_file, "ATTEST T-1: FIXED — verified tests/one.test.mjs and src/one.mjs\n");
  await call("record_lane_attest", { run_id: run.run_id, lane_id: l1.lane_id });

  const l2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  runLane(l2, "echo '// t2 w1' >> src/two.mjs");
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: l2.lane_id });
  const at2 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l2.lane_id });
  write(at2.output_file, "Detailed defect list:\n- Defect A in src/two.mjs\n- Defect B in src/two.mjs\nATTEST T-2: PARTIAL — defects A and B in src/two.mjs\n");
  const recAt2 = await call("record_lane_attest", { run_id: run.run_id, lane_id: l2.lane_id });
  assert.equal(recAt2.lane_status, "returned");

  const m1 = await mergeWave(run);
  const w2Base = m1.head_sha;
  assert.notEqual(w2Base, w1Base, "Wave 1 merge advanced integration head");
  openGate(run);

  {
    const st = read(run.state_file);
    st.lane_iter_cap = 5;
    write(run.state_file, st);
  }

  // Wave 2: T-2 gets fresh lane L-3 starting from task.last_branch (branched from w1Base, before tests/one.test.mjs)
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const l3 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  assert.notEqual(l3.lane_id, l2.lane_id);
  assert.equal(l3.start_from, read(run.state_file).tasks.find((t) => t.id === "T-2").last_branch);
  const l3Prompt = fs.readFileSync(l3.prompt_file, "utf8");
  assert.match(l3Prompt, /## Latest full review output \(L-2, /);
  assert.ok(l3Prompt.includes(at2.output_file));

  // Iter 1: tamper with BOTH an existing protected file with spaces AND a newly added protected file with spaces;
  // also spoof result.json.diff_base === head_sha to verify record_lane_iteration derives expectedDiffBase from
  // server-recorded waveBase rather than trusting r.diff_base!
  runLane(
    l3,
    `echo '{"v":2}' > "config/old settings.json" && echo '{"v":3}' > "config/new settings.json"`,
  );
  {
    const rTamper = read(path.join(l3.out_dir, "result.json"));
    write(path.join(l3.out_dir, "result.json"), {
      ...rTamper,
      diff_base: rTamper.head_sha,
      changed_files: [],
    });
  }
  const rec3Tamper = await call("record_lane_iteration", { run_id: run.run_id, lane_id: l3.lane_id });
  assert.equal(rec3Tamper.lane_status, "checking", "spoofed diff_base === head_sha cannot bypass tamper detection");
  const l3Iter2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  const l3Iter2Prompt = fs.readFileSync(l3Iter2.prompt_file, "utf8");
  assert.ok(
    l3Iter2Prompt.includes(`git --literal-pathspecs checkout '${w1Base}' -- 'config/old settings.json'`),
    "existing protected path with space uses literal-pathspecs shell-quoted checkout",
  );
  assert.ok(
    l3Iter2Prompt.includes(`git --literal-pathspecs rm -f -- 'config/new settings.json'`),
    "newly added protected path with space uses literal-pathspecs shell-quoted rm -f",
  );

  // Iter 2: undo protected edits, make real code edit + real test.skip edit in tests/two.test.mjs
  runLane(
    l3Iter2,
    `git --literal-pathspecs checkout '${w1Base}' -- 'config/old settings.json' && git --literal-pathspecs rm -f -- 'config/new settings.json' && echo '// t2 w2' >> src/two.mjs && printf 'import test from "node:test";\\ntest.skip("two", () => {});\\n' > tests/two.test.mjs`,
  );
  const result3 = read(path.join(l3Iter2.out_dir, "result.json"));
  assert.equal(result3.diff_base, w1Base, "lane-iter resolves diff_base to merge-base W1, not W2");
  assert.deepEqual(
    result3.changed_files.map((f) => f.path).sort(),
    ["src/two.mjs", "tests/two.test.mjs"],
  );
  assert.deepEqual(result3.test_files_changed, { modified: ["tests/two.test.mjs"], deleted: [], added: [] });

  // Simulate a pre-upgrade runner receipt (diff_base = w2Base, Wave 1's tests/one.test.mjs and protected file falsely deleted)
  const preUpgradeReceipt = {
    ...result3,
    diff_base: w2Base,
    changed_files: [
      ...result3.changed_files,
      { status: "D", path: "tests/one.test.mjs" },
      { status: "D", path: "config/old settings.json" },
    ],
    test_files_changed: { modified: ["tests/two.test.mjs"], deleted: ["tests/one.test.mjs"], added: [] },
  };
  write(path.join(l3Iter2.out_dir, "result.json"), preUpgradeReceipt);

  const rec3 = await call("record_lane_iteration", { run_id: run.run_id, lane_id: l3.lane_id });
  assert.equal(rec3.lane_status, "attesting", "recomputed diff avoids false tamper stop from Wave 1 protected/test files");
  assert.deepEqual(rec3.test_files_changed, { modified: ["tests/two.test.mjs"], deleted: [], added: [] });
  assert.equal(rec3.integrity_flags.test_disabled.length, 1, "genuine test.skip in tests/two.test.mjs IS flagged");
  assert.equal(rec3.integrity_flags.test_disabled[0].file, "tests/two.test.mjs");
  assert.ok(
    !rec3.integrity_flags.likely_weakened.some((f) => f.file === "tests/one.test.mjs"),
    "Wave 1 tests/one.test.mjs is NOT flagged",
  );

  // Tamper with result.json on disk AFTER recording (spoofing diff_base === head_sha and wrong iter)
  // to prove assign_lane_attest computes diff_base from server state AND rejects mismatched iter/head_sha!
  write(path.join(l3Iter2.out_dir, "result.json"), {
    ...result3,
    iter: 99,
    diff_base: result3.head_sha,
    checks: result3.checks.map((c) => ({ ...c, exit: 99 })),
  });

  const at3 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id });
  const prompt3 = fs.readFileSync(at3.prompt_file, "utf8");
  assert.ok(prompt3.includes(`git diff ${w1Base}..${result3.head_sha}`), "attester prompt diffs against merge-base W1 despite tampered result.json");
  assert.ok(prompt3.includes(`git diff --stat ${w1Base}..${result3.head_sha}`), "attester stat command diffs against merge-base W1");
  assert.ok(!prompt3.includes(`git diff ${result3.head_sha}..${result3.head_sha}`), "tampered result.json cannot collapse diff to head..head");
  assert.ok(!prompt3.includes("-> exit 99"), "stale iter result.json is ignored");
  assert.ok(prompt3.includes("-> exit ?"), "stale receipt renders unknown exit ?");
  assert.match(prompt3, /effective merge-base is/);

  // Also verify non-array checks in result.json do not crash prompt generation
  write(path.join(l3Iter2.out_dir, "result.json"), {
    ...result3,
    checks: "corrupted",
  });
  const at3BadChecks = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id });
  assert.ok(fs.readFileSync(at3BadChecks.prompt_file, "utf8").includes("-> exit ?"));

  // Verify a pre-upgrade pending attestation (missing diff_base on a divergent lane whose facts ARE migrated)
  // is flagged by impl_status for re-assignment and refused by record_lane_attest until re-assigned!
  {
    const st = read(run.state_file);
    const ln = st.lanes.find((l) => l.id === l3.lane_id);
    delete ln.attest.diff_base;
    write(run.state_file, st);
  }
  const stPreAttest = await call("impl_status", { run_id: run.run_id });
  assert.ok(
    stPreAttest.next.some((n) => n.includes(`assign_lane_attest ${l3.lane_id}`) && n.includes("merge-base")),
    "impl_status directs re-assigning a pre-upgrade pending attestation on a divergent lane",
  );
  write(at3BadChecks.output_file, "ATTEST T-2: FIXED — stale pre-upgrade review\n");
  await assert.rejects(
    () => call("record_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id }),
    /assigned before the merge-base diff fix/,
  );

  // Verify a pre-upgrade divergent lane whose facts were recorded BEFORE the merge-base fix (missing facts.diff_base)
  // is cleanly directed to reset_lane by impl_status, refused by assign_lane_attest and record_lane_attest, AND
  // refused by resolve_task accepted (no side-door bypass)!
  {
    const st = read(run.state_file);
    const ln = st.lanes.find((l) => l.id === l3.lane_id);
    delete ln.facts.diff_base;
    write(run.state_file, st);
  }
  const stPreFacts = await call("impl_status", { run_id: run.run_id });
  assert.ok(
    stPreFacts.next.some((n) => n.includes(`reset_lane ${l3.lane_id}`)),
    "impl_status directs reset_lane for a pre-upgrade divergent lane with stale facts",
  );
  await assert.rejects(
    () => call("assign_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id }),
    /recorded before the merge-base diff fix/,
  );
  await assert.rejects(
    () => call("record_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id }),
    /recorded before the merge-base diff fix/,
  );
  // Even after reset_lane (with matching recorded receipt), resolve_task accepted refuses the pre-upgrade divergent lane!
  write(path.join(l3Iter2.out_dir, "result.json"), preUpgradeReceipt);
  await call("reset_lane", { run_id: run.run_id, lane_id: l3.lane_id });
  await assert.rejects(
    () => call("resolve_task", { run_id: run.run_id, task_id: "T-2", resolution: "accepted", reason: "try to accept pre-upgrade lane" }),
    /recorded before the merge-base diff fix/,
  );

  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});

test("tamper recovery uses checkout + submodule update (not rm -f) for a tracked gitlink/submodule whose commit is absent from ODB", async () => {
  const repo = makeRepo("gitlink-tamper");
  const fakeSubSha = "1111111111111111111111111111111111111111";
  fs.mkdirSync(path.join(repo, "vendor/sub*1"), { recursive: true });
  git(repo, "update-index", "--add", "--cacheinfo", "160000", fakeSubSha, "vendor/sub*1");
  git(repo, "commit", "-qm", "add protected gitlink");
  const baseSha = git(repo, "rev-parse", "HEAD");
  // Verify cat-file -e really fails on the missing submodule commit while ls-tree detects the gitlink entry
  assert.notEqual(spawnSync("git", ["-C", repo, "cat-file", "-e", `${baseSha}:vendor/sub*1`]).status, 0);
  const planFile = path.join(root, "gitlink-tamper.plan.md");
  write(
    planFile,
    `# gitlink plan\n> Status: APPROVED by user on 2026-12-14\n\n## Steps\n\n1. **Update one.** Files: \`src/one.mjs\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f src/one.mjs\` |\n\n## Verification\n\n- \`test -f README.md\`\n\n## Protected paths\n\n- \`vendor/**\`\n`,
  );
  const run = await call("create_impl_run", {
    plan_path: planFile,
    repo,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const l1 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  // Even with diff.ignoreSubmodules=all set on the primary repo, authoritative diffFacts must still catch gitlink edits!
  git(repo, "config", "diff.ignoreSubmodules", "all");
  // Create a genuine commit modifying the gitlink SHA so authoritative Git diffFacts detects the protected edit
  git(repo, "checkout", "-qb", "gitlink-edit");
  git(repo, "update-index", "--cacheinfo", "160000", "2222222222222222222222222222222222222222", "vendor/sub*1");
  git(repo, "commit", "-qm", "bump protected gitlink");
  const editedSha = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  write(path.join(l1.out_dir, "result.json"), {
    iter: 1,
    executor_exit: 0,
    committed: true,
    base_sha: baseSha,
    head_sha: editedSha,
    diff_base: baseSha,
    setup: [],
    checks: [{ ac: "AC-1", cmd: "test -f src/one.mjs", exit: 0, timed_out: false, log: "/dev/null" }],
    all_passed: true,
    // Even with empty changed_files in result.json, server derives diffFacts authoritatively from Git!
    changed_files: [],
    check_inputs_modified: [],
    test_files_changed: { modified: [], deleted: [], added: [] },
  });
  const rec1 = await call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id });
  assert.equal(rec1.lane_status, "checking");
  const l1Iter2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  const prompt2 = fs.readFileSync(l1Iter2.prompt_file, "utf8");
  assert.ok(
    prompt2.includes(`git --literal-pathspecs checkout '${baseSha}' -- 'vendor/sub*1' && git --literal-pathspecs submodule update --force --checkout -- 'vendor/sub*1'`),
    "tracked gitlink with wildcard uses --literal-pathspecs on both checkout and submodule update",
  );
  assert.ok(!prompt2.includes("rm -f -- 'vendor/sub*1'"));
  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});

test("ancestry gate rejects annotated tags / malformed heads on real branches, missing head_sha or bad receipts do not strand, and interrupted lane advances to assign_lane_iteration", async () => {
  const repo = makeRepo("ancestry-and-reset");
  const baseSha = git(repo, "rev-parse", "HEAD");
  git(repo, "tag", "-a", "v-annot", "-m", "annotated tag");
  const tagOid = git(repo, "rev-parse", "v-annot");
  assert.equal(git(repo, "cat-file", "-t", tagOid), "tag");
  // resolveDiffBase rejects annotated tag OIDs, symbolic refs like HEAD, and mutable hex-only branch names
  assert.throws(() => resolveDiffBase(repo, baseSha, tagOid), /git tag, not a commit/);
  assert.throws(() => resolveDiffBase(repo, baseSha, "HEAD"), /invalid head commit OID/);
  git(repo, "branch", "deadbeef", baseSha);
  assert.throws(() => resolveDiffBase(repo, baseSha, "deadbeef"), /ref name rather than a commit OID/);

  const planFile = path.join(root, "ancestry-and-reset.plan.md");
  write(
    planFile,
    `# ancestry plan\n> Status: APPROVED by user on 2026-12-14\n\n## Steps\n\n1. **Update one.** Files: \`src/one.mjs\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f src/one.mjs\` |\n\n## Verification\n\n- \`test -f README.md\`\n`,
  );
  const run = await call("create_impl_run", {
    plan_path: planFile,
    repo,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const l1 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  const st0 = read(run.state_file);
  const branch = st0.lanes.find((l) => l.id === l1.lane_id).branch;
  git(repo, "branch", branch, baseSha);

  const writeReceipt = (extra) =>
    write(path.join(l1.out_dir, "result.json"), {
      iter: 1,
      executor_exit: 0,
      committed: true,
      base_sha: baseSha,
      diff_base: baseSha,
      setup: [],
      checks: [{ ac: "AC-1", cmd: "test -f src/one.mjs", exit: 0, timed_out: false, log: "/dev/null" }],
      all_passed: true,
      changed_files: [],
      check_inputs_modified: [],
      test_files_changed: { modified: [], deleted: [], added: [] },
      ...extra,
    });

  // 1. Annotated tag OID on real branch is rejected
  writeReceipt({ head_sha: tagOid });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /git tag, not a commit/);

  // 2. Non-hex head_sha on real branch is rejected (not treated as synthetic)
  writeReceipt({ head_sha: "not-a-sha" });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /invalid commit sha/);
  writeReceipt({ head_sha: "HEAD" });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /invalid commit sha/);

  // 3. NUL byte in head_sha and checks: [null] never throw inside spawnSync/checkOk or strand the lane
  writeReceipt({ head_sha: "abc\0def" });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /invalid head_sha/);
  const stNul = await call("impl_status", { run_id: run.run_id });
  assert.equal(stNul.next_actions[0]?.tool, "reset_lane");

  writeReceipt({ head_sha: baseSha, checks: [null] });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /checks entries must be objects/);
  const stNullCheck = await call("impl_status", { run_id: run.run_id });
  assert.equal(stNullCheck.next_actions[0]?.tool, "reset_lane");

  writeReceipt({ head_sha: baseSha, repros: [null] });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /repros entries must be objects/);
  const stNullRepro = await call("impl_status", { run_id: run.run_id });
  assert.equal(stNullRepro.next_actions[0]?.tool, "reset_lane");

  // Mutable hex-only branch name and receipt head != live branch tip are both rejected
  writeReceipt({ head_sha: "deadbeef" });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /ref name, not a commit OID/);
  git(repo, "checkout", "-q", branch);
  write(path.join(repo, "src/one.mjs"), "export const one = () => 11;\n");
  git(repo, "add", "src/one.mjs");
  git(repo, "commit", "-qm", "advance lane branch");
  git(repo, "checkout", "-q", "main");
  writeReceipt({ head_sha: baseSha });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /does not match branch/);
  const stMismatch = await call("impl_status", { run_id: run.run_id });
  assert.equal(stMismatch.next_actions[0]?.tool, "reset_lane");

  // 4. Missing head_sha does NOT strand the lane: record refuses, impl_status directs reset_lane, reset_lane succeeds
  writeReceipt({ head_sha: "" });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /no head_sha/);
  const stMissing = await call("impl_status", { run_id: run.run_id });
  assert.ok(stMissing.next.some((h) => h.startsWith(`reset_lane ${l1.lane_id} then assign_lane_iteration T-1`)), JSON.stringify(stMissing.next));
  assert.equal(stMissing.next_actions[0]?.tool, "reset_lane");

  // 5. After reset_lane on a nonexistent hex OID, impl_status advertises assign_lane_iteration (NOT another reset_lane)
  writeReceipt({ head_sha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" });
  await assert.rejects(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id }), /could not resolve commit/);
  const resetOut = await call("reset_lane", { run_id: run.run_id, lane_id: l1.lane_id });
  assert.equal(resetOut.status, "interrupted");
  const stAfterReset = await call("impl_status", { run_id: run.run_id });
  assert.ok(stAfterReset.next.includes("assign_lane_iteration T-1"), JSON.stringify(stAfterReset.next));
  assert.equal(stAfterReset.next_actions[0]?.tool, "assign_lane_iteration");
  assert.deepEqual(stAfterReset.next_actions[0]?.args, { run_id: run.run_id, task_id: "T-1" });

  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});

test("stale_facts reset preserves same-wave rerun and assign_wave_merge blocks pre-upgrade divergent done lanes until reset", async () => {
  const repo = makeRepo("stale-merge-guard");
  const planFile = path.join(root, "stale-merge-guard.plan.md");
  write(
    planFile,
    `# stale merge plan\n> Status: APPROVED by user on 2026-12-14\n\n## Steps\n\n1. **Step one.** Files: \`src/one.mjs\`.\n   Depends on: none\n\n2. **Step two.** Files: \`src/two.mjs\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f src/one.mjs\` |\n| AC-2 | 2 | [static_assertion] [existing] \`test -f src/two.mjs\` |\n\n## Verification\n\n- \`test -f README.md\`\n`,
  );
  const run = await call("create_impl_run", {
    plan_path: planFile,
    repo,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  // Wave 1: T-1 merges, T-2 returns
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const l1 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  runLane(l1, "echo '// w1' >> src/one.mjs");
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id });
  const at1 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l1.lane_id });
  write(at1.output_file, "ATTEST T-1: FIXED — ok\n");
  await call("record_lane_attest", { run_id: run.run_id, lane_id: l1.lane_id });

  const l2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  runLane(l2, "echo '// w1 t2' >> src/two.mjs");
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: l2.lane_id });
  await call("reset_lane", { run_id: run.run_id, lane_id: l2.lane_id });

  await mergeWave(run);
  openGate(run);

  // Wave 2: T-2 runs from Wave 1 branch (divergent from Wave 2 base) and finishes FIXED
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const l3 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  runLane(l3, "echo '// w2 t2' >> src/two.mjs");
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: l3.lane_id });
  const at3 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id });
  write(at3.output_file, "ATTEST T-2: FIXED — ok\n");
  await call("record_lane_attest", { run_id: run.run_id, lane_id: l3.lane_id });

  // Simulate pre-upgrade done unmerged lane WITH an already-assigned wave merge AND a legacy operator acceptance
  // that had retired a failing reproduction
  const m2Pre = await call("assign_wave_merge", { run_id: run.run_id });
  assert.equal(spawnSync("/bin/sh", ["-c", m2Pre.command], { encoding: "utf8" }).status, 0);
  const acceptAt = "2026-12-14T00:00:00.000Z";
  {
    const st = read(run.state_file);
    const ln = st.lanes.find((l) => l.id === l3.lane_id);
    const tk = st.tasks.find((t) => t.id === "T-2");
    delete ln.facts.diff_base;
    delete ln.attest.diff_base;
    ln.accepted = true;
    ln.accepted_head = ln.last_head_sha;
    tk.resolution = { kind: "accepted", reason: "legacy accept", at: acceptAt, seq: 1, head_sha: ln.last_head_sha, lane: ln.id };
    tk.repros = [{ id: "R-1", status: "retired", retirement: { prior_status: "verified", reason: "accepted: legacy accept", decision_ref: "resolve_task accepted", at: acceptAt } }];
    tk.repro_notes = [{ id: "N-1", from_repro: "R-1", filed_at: acceptAt, why: "open when accepted" }];
    write(run.state_file, st);
  }
  // Even with wave.merge_assigned already present, record_wave_merge refuses and impl_status directs reset_lane!
  await assert.rejects(() => call("record_wave_merge", { run_id: run.run_id }), /pre-upgrade divergent diff evidence/);
  const stPreAssigned = await call("impl_status", { run_id: run.run_id });
  assert.ok(stPreAssigned.next.some((h) => h.startsWith(`reset_lane ${l3.lane_id} then assign_lane_iteration T-2`)), JSON.stringify(stPreAssigned.next));
  assert.equal(stPreAssigned.next_actions[0]?.tool, "reset_lane");

  // Resetting the stale done lane returns T-2, clears merge_assigned, restores R-1 to verified, and blocks premature merge!
  const rst = await call("reset_lane", { run_id: run.run_id, lane_id: l3.lane_id });
  assert.equal(rst.status, "returned");
  assert.equal(rst.task_status, "returned");
  {
    const st = read(run.state_file);
    assert.equal(st.waves.at(-1).merge_assigned, undefined, "reset_lane cleared pending merge_assigned");
    const tk = st.tasks.find((t) => t.id === "T-2");
    assert.equal(tk.repros[0].status, "verified", "reproduction retired by revoked acceptance was restored");
    assert.equal(tk.repro_notes.length, 0, "note filed by revoked acceptance was removed");
  }
  await assert.rejects(() => call("assign_wave_merge", { run_id: run.run_id }), /still need a rerun: T-2/);
  const stAfterReset = await call("impl_status", { run_id: run.run_id });
  assert.ok(stAfterReset.next.includes("assign_lane_iteration T-2"), JSON.stringify(stAfterReset.next));
  assert.equal(stAfterReset.next_actions[0]?.tool, "assign_lane_iteration");

  // Ancestry reset on a same-wave done lane ALSO preserves same-wave rerun (blocks empty assign_wave_merge)
  {
    const st = read(run.state_file);
    const ln = st.lanes.find((l) => l.id === l3.lane_id);
    const tk = st.tasks.find((t) => t.id === "T-2");
    ln.status = "done";
    ln.last_head_sha = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
    tk.status = "done";
    write(run.state_file, st);
  }
  await call("reset_lane", { run_id: run.run_id, lane_id: l3.lane_id });
  await assert.rejects(() => call("assign_wave_merge", { run_id: run.run_id }), /still need a rerun: T-2/);
  const stAfterAncReset = await call("impl_status", { run_id: run.run_id });
  assert.equal(stAfterAncReset.next_actions[0]?.tool, "assign_lane_iteration");
  assert.equal(stAfterAncReset.next_actions[0]?.mechanical, false);

  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});
