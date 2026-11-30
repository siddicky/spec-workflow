import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { captureExperiment, enrollExperiment, exportExperiment, prepareCapture, drainCapture } from "../server/experiment.mjs";
import { checkResult, checkPassed, failureEvidence, signatureDelta, applyDelta, environmentReceipt } from "../bin/check-delta.mjs";
import { assignStudy, analyzeStudy, blindEpisode, validateEvaluation } from "../bin/study.mjs";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-reliability-"));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };
const call = async (name, args) => tools[name].run(args);
const protocol = { schema_version: 1, study_id: "reliability", episode_id: "capture", task_id: "capture", arm: "standard", hypothesis: "capture", primary_metric: "delivery and defects", evaluation_protocol: "blind-v1", assignment_method: "fixture", workflow: { light: false } };
try {
  await test("capture failure preserves a successful assignment and repairs after restart", async () => {
    const manifest = path.join(root, "manifest.json"); write(manifest, protocol);
    const run = await call("create_run", { name: "capture", lanes: ["codex"], base_dir: path.join(root, "capture"), experiment_manifest: manifest });
    const prompt = path.join(root, "prompt.md"); write(prompt, "review");
    const link = fs.linkSync;
    fs.linkSync = () => { throw Object.assign(new Error("injected disk failure"), { code: "EIO" }); };
    let assignment;
    try { assignment = await call("assign_task", { run_id: run.run_id, lane: "codex", prompt_file: prompt }); } finally { fs.linkSync = link; }
    const state = read(run.tracker_file);
    assert.equal(state.lanes.codex.status, "assigned");
    assert.equal(state.capture_status.status, "degraded"); assert.equal(state.capture_pending.length, 1);
    const assignedId = state.lanes.codex.task.attempt_id;
    const retried = await call("retry_experiment_capture", { run_id: run.run_id });
    assert.equal(retried.capture.status, "ok");
    const repaired = read(run.tracker_file);
    assert.equal(repaired.lanes.codex.task.attempt_id, assignedId);
    assert.equal(repaired.revision, state.revision);
    assert.equal(repaired.lanes.codex.results.length, 0);
    await call("retry_experiment_capture", { run_id: run.run_id });
    assert.equal(exportExperiment(run.experiment.root).calls.length, 1);
    assert.ok(assignment.command);
  });
  await test("evidence follows artifact-relative schemas and ignores arbitrary path fields", () => {
    const manifest = path.join(root, "evidence-manifest.json"); write(manifest, { ...protocol, episode_id: "evidence" });
    const experiment = enrollExperiment(manifest, process.env.REVIEW_TRACKER_STATE_DIR);
    const result = path.join(root, "owned", "result.json");
    write(result, { checks: [{ log: "checks/check.log" }], surprise_path: path.join(root, "secret.txt") });
    write(path.join(root, "owned", "checks", "check.log"), "expected"); write(path.join(root, "secret.txt"), "must not be followed");
    captureExperiment({ experiment, run_id: "evidence", base_dir: root, revision: 0, result_path: result });
    const data = exportExperiment(experiment.root), artifacts = data.histories[0][0].artifacts;
    assert.ok(artifacts.some((a) => a.path.endsWith("owned/checks/check.log") && a.status === "captured"));
    assert.ok(!artifacts.some((a) => a.path.endsWith("secret.txt")));
    write(path.join(experiment.root, "runs", "evidence", "corrupt.json"), "{");
    assert.ok(exportExperiment(experiment.root).diagnostics.some((d) => d.status === "corrupt_or_missing"));
    const capturedLog = artifacts.find((a) => a.path.endsWith("checks/check.log"));
    fs.rmSync(path.join(experiment.root, capturedLog.blob));
    assert.ok(exportExperiment(experiment.root).diagnostics.some((d) => d.status === "corrupt_or_missing_blob"));
  });
  for (const role of ["verify", "discover", "attack"]) await test(`${role}: FIX-FIRST with an empty ledger cannot complete; rejection is idempotent`, async () => {
    const run = await call("create_run", { name: role, lanes: [{ lane: "codex", role }], mode: role === "attack" ? "advisory" : "adversary", base_dir: path.join(root, role), snapshot: "revision-1", confirmation_scope: "full" });
    const prompt = path.join(root, `${role}.md`); write(prompt, "review");
    const assignment = await call("assign_task", { run_id: run.run_id, lane: "codex", prompt_file: prompt });
    write(assignment.output_file, "There are two important issues\nVERDICT: FIX-FIRST (2 must-fix)\n");
    await call("record_result", { run_id: run.run_id, lane: "codex" });
    assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD");
    assert.equal((await call("next_action", { run_id: run.run_id })).phase, "reconcile");
    const findings = [1, 2].map((n) => ({ local_id: `R${n}`, severity: "MAJOR", description: `claim ${n}`, evidence: "file:1", scope_kind: "requirement", scope_ref: "AC-1", trigger: "input", consequence: "wrong output" }));
    const review_result = { schema_version: 1, reviewed_revision: "revision-1", findings };
    const resolutions = findings.map((f) => ({ local_id: f.local_id, disposition: "rejected", evidence: "reproduction disproves claim" }));
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", review_result, resolutions });
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions });
    const state = read(run.tracker_file); assert.equal(state.findings.length, 0); assert.ok(state.lanes.codex.results[0].raw_output.includes("two important"));
    assert.equal((await call("next_action", { run_id: run.run_id })).phase === "reconcile", false);
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", review_result });
    assert.notEqual((await call("next_action", { run_id: run.run_id })).phase, "reconcile");
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", review_result: { ...review_result, findings: findings.map((f) => ({ ...f, evidence: "revised evidence" })) } });
    assert.equal((await call("next_action", { run_id: run.run_id })).phase, "reconcile");
    await assert.rejects(call("reconcile_review", { run_id: run.run_id, lane: "codex", review_result: { ...review_result, findings: [] } }), /count/);
  });
  await test("blocking findings need scope; new scope needs approval and attests retain original claim", async () => {
    const run = await call("create_run", { name: "scope", lanes: ["codex", "claude"], base_dir: path.join(root, "scope") });
    const common = { run_id: run.run_id, lane: "codex", severity: "MAJOR", description: "claim" };
    await assert.rejects(call("ledger_add", common), /scope_kind/);
    const f = await call("ledger_add", { ...common, scope_kind: "new_scope", scope_ref: "proposal-1", trigger: "input", consequence: "risk", evidence: "file:1" });
    await assert.rejects(call("adjudicate", { run_id: run.run_id, finding_id: f.id, disposition: "ADOPTED", evidence: "checked" }), /approve_review_scope/);
    await call("approve_review_scope", { run_id: run.run_id, finding_id: f.id, evidence: "explicit accepted scope extension" });
    await call("adjudicate", { run_id: run.run_id, finding_id: f.id, disposition: "ADOPTED", evidence: "checked", cycle_fixed: 1 });
    await call("attest", { run_id: run.run_id, lane: "claude", attestations: [{ finding_id: f.id, stance: "FIXED", evidence: "original input returns agreed output" }] });
    const stored = read(run.tracker_file).findings[0]; assert.equal(stored.claim_sha256, f.claim_sha256); assert.equal(stored.attestations[0].claim_sha256, f.claim_sha256);
  });
  // The runner adapters and check classification, tested in-process in one place (test-runners.sh covers them through lane-iter and the non-run matcher).
  await test("runner adapters and check classification: empty or unrecognised success is no pass, static and wrapped-runner checks are classified right", () => {
    const log = path.join(root, "adapter.log");
    // [cmd, output of an exit-0 run, valid, reason that must be surfaced when invalid]
    const samples = [
      ["test -f result.txt", "", true], ["test -f vitest.config.ts", "", true], ["test -f pytest.ini", "", true], ["grep -q jest package.json", "", true],
      ["grep Error log.txt", "Error: Cannot connect to the Docker daemon", true],
      ["node --test", "# tests 0\n", false], ["pytest -k absent", "collected 4 items / 4 deselected / 0 selected\n", false],
      ["npx jest --passWithNoTests", '{"numTotalTests":0,"numPassedTests":0,"numFailedTests":0}', false],
      ["npx vitest run", '{"numTotalTests":2,"numPassedTests":2,"numFailedTests":0}', true],
      ["npx playwright test", '{"stats":{"expected":2,"unexpected":0,"flaky":0,"skipped":0}}', true],
      ["cargo test", "test result: ok. 0 passed; 0 failed; 0 ignored\n", false],
      ["python -m unittest", "Ran 0 tests\n", false], ["bundle exec rspec", "0 examples, 0 failures\n", false],
      ["go test ./...", "ok  \tgithub.com/x/y\t0.003s\nok  \tgithub.com/x/z\t0.004s\n", true],
      ["go test ./...", "ok  \tgithub.com/x/y\t(cached)\n", false],
      ["go test -v ./...", "=== RUN   TestA\n--- PASS: TestA (0.00s)\nPASS\nok  \tgithub.com/x/y\t0.003s\n", true],
      ["go test ./...", "ok  \tgithub.com/x/y\t0.003s [no tests to run]\n?   \tgithub.com/x/z\t[no test files]\n", false],
      ["go test -list . ./...", "TestA\nTestB\nok  \tgithub.com/x/y\t0.002s\n", false],
      ["dotnet test", "Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5, Duration: 10 ms - x.dll (net8.0)\n", true],
      ["dotnet test", "Passed!  - Failed:     0, Passed:     0, Skipped:     2, Total:     2, Duration: 10 ms - x.dll (net8.0)\n", false],
      ["dotnet test", "Test run summary: Passed! - bin/x.dll (net9.0|arm64)\n  total: 4\n  failed: 0\n  succeeded: 4\n  skipped: 0\n  duration: 1s\n", true],
      ["npx jest", "Tests:       1 skipped, 4 passed, 5 total\n", true],
      ["npx vitest run", " Test Files  1 passed (1)\n      Tests  1 skipped | 3 passed (4)\n", true],
      ["npm test", "opaque output\n", false, /adapter|runner/],
    ];
    for (const [cmd, output, valid, reason] of samples) {
      write(log, output);
      const r = checkResult({ cmd, ac: "AC-1", behavior: "existing" }, { exit: 0, log }, { revision: "r1" });
      assert.equal(checkPassed(r), valid, `${cmd} :: ${output.slice(0, 40)} -> ${JSON.stringify(r)}`);
      assert.equal(r.evidence_revision, "r1");
      if (!valid) assert.ok(r.acceptance_reason, `${cmd}: reason surfaced`);
      if (reason) assert.match(r.acceptance_reason, reason, cmd);
    }
    // a runner wrapped in env/npx/pnpm/cd stays a behavioral test; a command that only mentions a runner is a static assertion
    write(log, "");
    for (const cmd of ["env CI=1 pytest -qq", "npx --no-install jest --silent", "pnpm dlx vitest run --silent", "cd web && npm test"])
      assert.equal(checkResult({ cmd }, { exit: 0, log }).check_kind, "behavioral_test", cmd);
    for (const cmd of ["grep -q 'go test' README.md", "test -f jest.config.js && cat pytest.ini"])
      assert.equal(checkResult({ cmd }, { exit: 0, log }).check_kind, "static_assertion", cmd);
    write(log, "Cannot connect to the Docker daemon");
    assert.equal(checkResult({ cmd: "npm test" }, { exit: 1, log }).execution_status, "infrastructure_failure");
  });
  await test("baseline comparison preserves multiplicity and refuses truncated/infrastructure evidence", () => {
    const log = path.join(root, "fail.log"); write(log, "FAIL duplicate\nFAIL duplicate\n");
    assert.equal(signatureDelta(["FAIL duplicate"], failureEvidence(log).sigs).length, 1);
    write(log, Array.from({ length: 201 }, (_, n) => `FAIL item ${n}`).join("\n"));
    assert.equal(failureEvidence(log).truncated, true);
    assert.notEqual(applyDelta({ baseline_sigs: failureEvidence(log).sigs }, { exit: 1, log }).delta_ok, true);
    write(log, "Error: Cannot connect to the Docker daemon\n");
    assert.notEqual(applyDelta({ baseline_sigs: failureEvidence(log).sigs }, { exit: 1, log }).delta_ok, true);
    // 199 warning lines plus two failure lines is over the cap as well
    write(log, `${Array.from({ length: 199 }, (_, n) => `src/w${n}.ts(1,1): warning TS6133: unused ${n}`).join("\n")}\nFAIL base\npanic: new failure\n`);
    assert.equal(failureEvidence(log).truncated, true);
    // a pretty-printed JSON report still yields signatures
    const json = path.join(root, "pretty.json");
    write(json, JSON.stringify({ meta: Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`k${n}`, n])), failure: "boom" }, null, 2));
    assert.ok(failureEvidence(json).sigs.some((s) => s.includes("failure")));
  });
  await test("matched assignment and analysis include non-deliveries and explicit missing evaluation", () => {
    const protocol2 = { ...protocol, study_id: "pilot", evaluation_window_days: 7, missing_measurement_policy: "retain all assigned; unknown defects", harness_version: "1.13.0" };
    const study = assignStudy(protocol2, [{ task_id: "a", pair_id: "pair", base_sha: "a1" }, { task_id: "b", pair_id: "pair", base_sha: "b1" }], path.join(root, "study"));
    assert.deepEqual(study.episodes.map((e) => e.arm).sort(), ["reduced", "standard"]);
    const report = analyzeStudy(study); assert.equal(report.episodes.length, 2);
    assert.equal(report.arms.standard.verified_delivery_rate, 0); assert.equal(report.arms.reduced.missing_evaluations, 1);
    const blind = blindEpisode(path.join(process.env.REVIEW_TRACKER_STATE_DIR, "experiments", "pilot", study.episodes[0].episode_id));
    assert.equal(blind.arm, undefined); assert.equal(blind.delivered, false);
  });
  const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const makeBuild = async (name, { verification = "test -f README.md", setup = [], remote = false, policy = "standard", executor } = {}) => {
    const repo = path.join(root, name); fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
    write(path.join(repo, "README.md"), "base"); git(repo, "add", "."); git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
    let remotePath;
    if (remote) { remotePath = path.join(root, `${name}-remote`); fs.mkdirSync(remotePath); git(remotePath, "init", "--bare", "-q"); git(remotePath, "fetch", repo, "main:main"); git(repo, "remote", "add", "origin", remotePath); }
    const plan = path.join(root, `${name}.plan.md`);
    write(plan, `# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Preserve existing readme.** Files: \`README.md\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`${verification}\`\n`);
    const build = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: setup, review_policy: policy, ...(executor ? { executor } : {}), qa_mcp_servers: { playwright: null } });
    await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await call("route_wave", { run_id: build.run_id, candidates: [] });
    return { build, repo, remotePath };
  };
  await test("Codex execution defaults to Claude task attestation", async () => {
    const { build } = await makeBuild("codex-execution", { executor: "codex" });
    assert.equal(build.executor, "codex");
    assert.equal(build.attester, "claude");
    assert.equal(build.executor_effort, "low");
    assert.equal(build.attester_effort, "xhigh");
    assert.equal(build.executor_advisor_model, null);
  });
  await test("interrupted assignments retain the retry result and audit attempt-specific budgets", async () => {
    const repo = path.join(root, "lane-retry");
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    write(path.join(repo, "README.md"), "base");
    git(repo, "add", ".");
    git(repo, "-c", "user.email=fixture@localhost", "-c", "user.name=fixture", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
    const plan = path.join(root, "lane-retry.plan.md");
    write(plan, "# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Write a marker.** Files: `README.md`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] `test -f marker` |\n");
    const create = { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } };
    const build = await call("create_impl_run", create);
    assert.equal((await call("create_impl_run", { ...create, executor_timeout_sec: 1800 })).resumed, true);
    assert.deepEqual(build.gate_lanes, ["codex:verify@low", "claude-blind:discover@xhigh"]);
    await assert.rejects(call("create_impl_run", { ...create, gate_lanes: [{ lane: "codex", role: "verify" }, { lane: "muse", role: "discover" }] }), /gate_lanes cannot change on resume/);
    assert.equal((await call("create_impl_run", { ...create, gate_lanes: [
      { lane: "codex", role: "verify", lens: "plan ACs vs merged diff", effort: "low", light_effort: "medium" },
      { lane: "claude-blind", role: "discover", effort: "xhigh" },
    ] })).resumed, true);
    await assert.rejects(call("create_impl_run", { ...create, executor_timeout_sec: 3600 }), /cannot change on resume/);
    const args = { run_id: build.run_id, task_id: "T-1" };
    await call("route_wave", { run_id: build.run_id, candidates: [{ task_id: "T-1" }] });
    await assert.rejects(call("assign_lane_iteration", { ...args, executor_timeout_sec: 3600 }), /executor_timeout_reason/);
    const initial = await call("assign_lane_iteration", args);
    const lane = { run_id: build.run_id, lane_id: initial.lane_id };
    assert.match(initial.command, /'--executor-effort' 'xhigh'/);
    assert.match(initial.command, /'--executor-advisor-model' 'claude-opus-5-5'/);
    assert.match(initial.command, /'--executor-timeout-sec' '1800'/);
    await assert.rejects(call("assign_lane_iteration", { ...args, executor_timeout_sec: 3600, executor_timeout_reason: "compile" }), /running|already|in flight/);
    await call("reset_lane", lane);
    const retry = await call("assign_lane_iteration", { ...args, executor_timeout_sec: 3600, executor_timeout_reason: "slow compile" });
    assert.equal(retry.iteration, initial.iteration);
    assert.notEqual(retry.attempt_id, initial.attempt_id);
    assert.match(path.basename(retry.out_dir), /^iter-1-/);
    assert.match(retry.command, /'--executor-timeout-sec' '3600'/);
    const log = path.join(retry.out_dir, "check-1.log");
    write(log, "distinctive evidence from retried iteration");
    const result = { iter: 1, head_sha: git(repo, "rev-parse", "HEAD"), checks: [{ cmd: "test -f marker", exit: 1, log }], all_passed: false };
    const resultPath = path.join(retry.out_dir, "result.json");
    write(resultPath, result);
    await call("record_lane_iteration", { ...lane, jev: false, jev_skip_reason: "offline fixture" });
    const saved = read(path.join(repo, ".spec-ralph", "tracker.json")).lanes[0];
    assert.deepEqual(saved.attempts.map((a) => a.executor_timeout_sec), [1800, 3600]);
    assert.equal(saved.history.at(-1).attempt_id, retry.attempt_id);
    assert.equal(saved.history.at(-1).result_path, resultPath);
    assert.equal(saved.history.at(-1).executor_timeout_reason, "slow compile");
    fs.unlinkSync(resultPath);
    await assert.rejects(call("assign_lane_iteration", args), /previous iteration result not readable/);
    write(resultPath, { ...result, checks: [] });
    await assert.rejects(call("assign_lane_iteration", args), /does not match recorded attempt/);
    write(resultPath, result);
    const next = await call("assign_lane_iteration", args);
    assert.match(next.command, /'--executor-timeout-sec' '1800'/);
    assert.match(fs.readFileSync(next.prompt_file, "utf8"), /distinctive evidence from retried iteration/);
  });
  const runMerge = async (build, assignment = null) => {
    const a = assignment ?? await call("assign_wave_merge", { run_id: build.run_id });
    const run = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 60000 });
    assert.equal(run.status, 0, fs.readFileSync(path.join(path.dirname(a.result_path), "wave-merge.err"), "utf8"));
    return { assignment: a, recorded: await call("record_wave_merge", { run_id: build.run_id }), result: read(a.result_path) };
  };
  await test("transient verification retries at the same revision and preserves attempts", async () => {
    const marker = path.join(root, "docker-ready");
    const verification = `sh -c 'test -f ${marker} || { echo Cannot connect to the Docker daemon; exit 1; }'`;
    const { build } = await makeBuild("retry", { verification });
    const first = await runMerge(build); assert.equal(first.recorded.all_checks_passed, false);
    assert.equal(read(build.state_file).tasks.length, 1); // no fabricated repair task
    assert.ok((await call("impl_status", { run_id: build.run_id })).next[0].includes("retry_wave_verification"));
    write(marker, "ready");
    const retry = await call("retry_wave_verification", { run_id: build.run_id });
    const second = await runMerge(build, retry);
    assert.equal(second.recorded.all_checks_passed, true); assert.equal(second.result.head_sha, first.result.head_sha);
    const state = read(build.state_file); assert.equal(state.wave, 1); assert.equal(state.waves[0].verification_attempts.length, 1);
    assert.ok(fs.existsSync(first.assignment.result_path)); assert.notEqual(first.assignment.result_path, retry.result_path);
    await call("open_wave_gate", { run_id: build.run_id }); await call("record_wave_gate", { run_id: build.run_id });
    const closed = await call("close_impl_run", { run_id: build.run_id, outcome: "complete" }); assert.ok(closed);
  });
  await test("failed environment setup cannot produce a baseline receipt", async () => {
    const { build } = await makeBuild("bad-setup", { setup: ["sh -c 'exit 1'"] });
    const a = await call("assign_wave_merge", { run_id: build.run_id });
    const run = spawnSync("/bin/sh", ["-c", a.command], { timeout: 30000 }); assert.notEqual(run.status, 0);
    const result = read(a.result_path); assert.match(result.error, /setup failed/); assert.equal(result.baseline, undefined);
  });
  await test("remote movement is attributable, deduplicated and recoverable without a rebuild", async () => {
    const { build, repo, remotePath } = await makeBuild("remote", { remote: true });
    const tree = git(repo, "rev-parse", "HEAD^{tree}");
    const unrelated = git(repo, "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", build.base_sha, "-m", "external");
    git(repo, "update-ref", "refs/heads/external", unrelated); git(remotePath, "fetch", repo, "external:external");
    const first = await runMerge(build); assert.equal(first.recorded.abort, false);
    let state = read(build.state_file); const external = state.remote_incidents[0];
    await call("resolve_remote_hold", { run_id: build.run_id, incident_id: external.id, resolution: "external_movement", evidence: "external fixture branch fetched from a separate actor" });
    assert.equal(read(build.state_file).remote_incidents[0].resolution.kind, "external_movement");
    const owned = git(repo, "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", build.base_sha, "-m", "run work");
    git(repo, "update-ref", `refs/heads/${build.integration_branch}`, owned);
    git(remotePath, "fetch", repo, `${build.integration_branch}:unrelated-publication-name`);
    const retry = await call("retry_wave_verification", { run_id: build.run_id });
    const second = await runMerge(build, retry); assert.equal(second.recorded.abort, false);
    state = read(build.state_file); const incident = state.remote_incidents.find((r) => r.classification === "possible_publication" && !r.resolution); assert.ok(incident);
    await assert.rejects(call("open_wave_gate", { run_id: build.run_id }), /resolve_remote_hold/);
    await call("resolve_remote_hold", { run_id: build.run_id, incident_id: incident.id, resolution: "acknowledged_publication", evidence: "fixture publication acknowledged; risk retained" });
    const resolution = read(build.state_file).remote_incidents.find((r) => r.id === incident.id).resolution; assert.equal(resolution.retained_risk, true);
    const again = await call("retry_wave_verification", { run_id: build.run_id }); await runMerge(build, again);
    assert.equal(read(build.state_file).remote_incidents.filter((r) => r.id === incident.id).length, 1);
    await assert.rejects(call("retry_wave_verification", { run_id: build.run_id }), /budget exhausted/);
  });
  await test("historical teammate-push aborts reopen the same build with closure history intact", async () => {
    const history = read(fileURLToPath(new URL("./fixtures/historical-reliability.json", import.meta.url)));
    for (const [n, incident] of history.remote_incidents.entries()) {
      const { build } = await makeBuild(`historical-remote-${n}`);
      await call("close_impl_run", { run_id: build.run_id, outcome: "aborted", reason: incident.close_reason });
      const state = read(build.state_file);
      state.abort_reason = incident.abort_reason;
      const taskCount = state.tasks.length, revision = state.revision;
      write(build.state_file, state);
      const restored = await call("resume_remote_held_run", { run_id: build.run_id, evidence: incident.close_reason });
      assert.equal(restored.run_id, build.run_id);
      const after = read(build.state_file);
      assert.equal(after.status, "open"); assert.equal(after.tasks.length, taskCount);
      assert.equal(after.closure_history[0].outcome, "aborted"); assert.ok(after.revision > revision);
      assert.equal(after.remote_incidents[0].legacy_abort_reason, incident.abort_reason);
      assert.equal(after.remote_incidents[0].resolution.kind, "external_movement");
      await call("close_impl_run", { run_id: build.run_id, outcome: "aborted", reason: "fixture done" });
    }
    const log = path.join(root, "historical-dependency.log"); write(log, history.dependency_baseline.log);
    const evidence = failureEvidence(log); assert.equal(evidence.truncated, true);
    assert.equal(applyDelta({ baseline_sigs: evidence.sigs, baseline_complete: false }, { exit: 1, log }).delta_ok, undefined);
  });
  await test("generated reconciliation sequences retain every local finding until an explicit decision", async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const run = await call("create_run", { name: `generated-${seed}`, lanes: ["codex"], base_dir: path.join(root, `generated-${seed}`), snapshot: `r${seed}`, confirmation_scope: "full" });
      const prompt = path.join(root, `generated-${seed}.md`); write(prompt, "review");
      const a = await call("assign_task", { run_id: run.run_id, lane: "codex", prompt_file: prompt });
      const findings = Array.from({ length: seed % 4 + 1 }, (_, n) => ({ local_id: `L${n}`, severity: "MINOR", description: `claim ${n}`, evidence: `file:${n + 1}` }));
      write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: `r${seed}`, findings })}\nVERDICT: SHIP\n`);
      await call("record_result", { run_id: run.run_id, lane: "codex" });
      for (const f of seed % 2 ? findings : [...findings].reverse()) {
        assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD");
        const disposition = Number(f.local_id.slice(1)) % 2 ? "deferred" : "rejected";
        const resolutions = [{ local_id: f.local_id, disposition, evidence: "explicit decision with evidence" }];
        await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions });
        await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions });
      }
      assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "OPEN");
    }
  });
  await test("unavailable remote verification stays held across status reads and can recover", async () => {
    const { build, remotePath } = await makeBuild("offline-remote", { remote: true });
    fs.renameSync(remotePath, `${remotePath}-offline`);
    await runMerge(build);
    let state = read(build.state_file); const incident = state.remote_incidents.find((r) => r.classification === "verification_unavailable"); assert.ok(incident);
    await assert.rejects(call("resolve_remote_hold", { run_id: build.run_id, incident_id: incident.id, resolution: "verification_restored", evidence: "attempted reconnect" }), /unavailable/);
    assert.ok((await call("impl_status", { run_id: build.run_id })).next[0].includes("resolve_remote_hold"));
    fs.renameSync(`${remotePath}-offline`, remotePath);
    await call("resolve_remote_hold", { run_id: build.run_id, incident_id: incident.id, resolution: "verification_restored", evidence: "same refs available again" });
    const retry = await call("retry_wave_verification", { run_id: build.run_id }); await runMerge(build, retry);
    assert.equal(read(build.state_file).remote_incidents.length, 1);
  });
  await test("historical superseded and already-landed tasks hand checks over and await verification", async () => {
    const { build } = await makeBuild("historical-handover");
    const state = read(build.state_file), template = state.tasks[0];
    state.tasks = [
      { ...template, id: "T-41", status: "pending", local_checks: [{ ac: "AC-14", cmd: "test -s README.md" }] },
      { ...template, id: "T-60", status: "done", local_checks: [{ ac: "AC-14", cmd: "test -f README.md" }] },
      { ...template, id: "T-62", status: "pending", finding_id: "F-124", local_checks: [{ ac: "F-124", cmd: "test -r README.md" }] },
      { ...template, id: "T-63", status: "done", local_checks: [] },
    ];
    state.task_seq = 63; write(build.state_file, state);
    await call("resolve_task", { run_id: build.run_id, task_id: "T-41", resolution: "superseded_by", by_task: "T-60", reason: "historical T-60 delivered T-41" });
    await call("resolve_task", { run_id: build.run_id, task_id: "T-62", resolution: "landed_by", by_task: "T-63", reason: "historical T-63 landed F-124" });
    const after = read(build.state_file);
    assert.equal(after.tasks.find((t) => t.id === "T-41").resolution.held_by, "T-60");
    assert.ok(after.tasks.find((t) => t.id === "T-63").local_checks.some((c) => c.cmd === "test -r README.md"));
    await assert.rejects(call("close_impl_run", { run_id: build.run_id, outcome: "complete" }), /no recorded merge and gate|not been verified/);
    const merged = await runMerge(build); assert.equal(merged.recorded.all_checks_passed, true);
  });
  await test("independent scoring rejects stale evaluations and missing delivery claims", () => {
    const packet = { evaluator_id: "anonymous", evaluation_protocol: "blind-v1", delivered: false, final_revisions: [] };
    const evaluation = { schema_version: 1, evaluator_id: "anonymous", protocol: "blind-v1", important_defects: 0, verified_delivery: false, final_revisions: [], evidence: "no artifact delivered" };
    assert.equal(validateEvaluation(packet, evaluation), evaluation);
    assert.throws(() => validateEvaluation(packet, { ...evaluation, verified_delivery: true }), /missing delivery/);
    assert.throws(() => validateEvaluation(packet, { ...evaluation, final_revisions: ["stale"] }), /stale/);
  });
  await test("reduced policy uses focused reviews between boundaries and broad cumulative final review", async () => {
    const { build, repo } = await makeBuild("policy", { policy: "reduced" });
    const state = read(build.state_file);
    state.tasks.push({ ...state.tasks[0], id: "T-2", status: "pending", local_checks: [], ac_refs: [], resolution: undefined }); state.task_seq = 2; write(build.state_file, state);
    write(path.join(repo, "README.md"), "changed behavior fixture"); git(repo, "add", "README.md"); git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "change");
    const head = git(repo, "rev-parse", "HEAD"); git(repo, "update-ref", `refs/heads/${build.integration_branch}`, head);
    await runMerge(build);
    const finishGate = async (gate) => {
      for (const lane of gate.gate_lanes) {
        const prompt = path.join(root, `policy-${gate.cycle}-${lane.lane}.md`);
        write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
        const a = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt });
        const effort = lane.lane === "codex" ? (gate.gate_scope.scope === "light" ? "medium" : "low") : "xhigh";
        assert.equal(lane.effort, effort);
        assert.match(a.command, new RegExp(`--effort ${effort}\\b`));
        write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`);
        await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane });
      }
      const result = await call("record_wave_gate", { run_id: build.run_id }); assert.equal(result.gate, "OPEN");
    };
    const first = await call("open_wave_gate", { run_id: build.run_id }); assert.equal(first.gate_scope.scope, "light"); assert.deepEqual(first.gate_lanes.map((l) => l.lane), ["codex"]); await finishGate(first);
    await call("resolve_task", { run_id: build.run_id, task_id: "T-2", resolution: "on_base", reason: "fixture existing behavior" });
    await call("route_wave", { run_id: build.run_id, candidates: [] }); await runMerge(build);
    const final = await call("open_wave_gate", { run_id: build.run_id }); assert.equal(final.gate_scope.scope, "full"); assert.deepEqual(final.gate_lanes.map((l) => [l.lane, l.role]), [["codex", "verify"], ["claude-blind", "discover"]]);
    assert.ok(final.diff_cmd.includes(build.base_sha)); assert.ok(final.diff_cmd.includes(head)); await finishGate(final);
    const verificationCwd = read(build.state_file).waves.at(-1).merge.verification[0].cwd;
    write(path.join(verificationCwd, "package.json"), { name: "environment-drift" });
    await assert.rejects(call("close_impl_run", { run_id: build.run_id, outcome: "complete" }), /environment changed/);
    fs.rmSync(path.join(verificationCwd, "package.json"));
    // A later integration change invalidates the earlier receipt and its paid gate cycle.
    write(path.join(repo, "README.md"), "changed after gate"); git(repo, "add", "README.md"); git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "later change");
    git(repo, "update-ref", `refs/heads/${build.integration_branch}`, git(repo, "rev-parse", "HEAD"));
    await assert.rejects(call("close_impl_run", { run_id: build.run_id, outcome: "complete" }), /receipt is stale/);
    const retry = await call("retry_wave_verification", { run_id: build.run_id }); await runMerge(build, retry);
    const revised = await call("open_wave_gate", { run_id: build.run_id }); assert.ok(revised.cycle > final.cycle);
    assert.notEqual(revised.snapshot, final.snapshot); await finishGate(revised);
    await call("close_impl_run", { run_id: build.run_id, outcome: "complete" });
  });
  await test("nested dependency installation drift invalidates unchanged failure comparisons", () => {
    const repo = path.join(root, "dependency-fingerprint"); fs.mkdirSync(repo); git(repo, "init", "-q");
    write(path.join(repo, "console/app/package.json"), { name: "nested", dependencies: {} }); git(repo, "add", "console/app/package.json");
    const before = environmentReceipt(repo, process.env.PATH, ["npm --prefix console/app ci"]);
    write(path.join(repo, "console/app/node_modules/.package-lock.json"), { packages: { example: { version: "1" } } });
    const after = environmentReceipt(repo, process.env.PATH, ["npm --prefix console/app ci"]);
    assert.notEqual(before.fingerprint, after.fingerprint);
    const log = path.join(root, "same-failure.log"); write(log, "FAIL same application issue");
    const compared = applyDelta({ baseline_sigs: failureEvidence(log).sigs, baseline_complete: true, baseline_environment: before.fingerprint }, { exit: 1, log, environment: after });
    assert.notEqual(compared.delta_ok, true); assert.equal(compared.delta_incomplete, true);
  });
  console.log(`${passed} passed, 0 failed`);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
