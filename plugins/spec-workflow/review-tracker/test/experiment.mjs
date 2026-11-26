import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { enrollExperiment, exportExperiment, recordObservation, captureExperiment } from "../server/experiment.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-experiment-"));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
let checks = 0;
async function check(name, fn) { await fn(); checks++; console.log(`PASS: ${name}`); }
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const manifestPath = path.join(root, "episode.json");
const manifest = { schema_version: 1, study_id: "review-v1", episode_id: "episode-1", task_id: "task-1", arm: "standard", hypothesis: "An extra reviewer reduces escaped defects", primary_metric: "held-out failures per task", evaluation_protocol: "external-v1", assignment_method: "preassigned matched pairs", workflow: { light: false } };
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
try {
  write(manifestPath, manifest);
  await check("invalid enrollment fails before a review is created", () => {
    write(path.join(root, "bad.json"), { ...manifest, arm: "../escape" });
    assert.throws(() => tools.create_run.run({ name: "bad", lanes: ["codex"], experiment_manifest: path.join(root, "bad.json") }), /arm/);
  });
  const experiment = enrollExperiment(manifestPath, process.env.REVIEW_TRACKER_STATE_DIR);
  await check("arm/protocol cannot be relabeled within an episode", () => {
    write(manifestPath, { ...manifest, arm: "light" });
    assert.throws(() => enrollExperiment(manifestPath, process.env.REVIEW_TRACKER_STATE_DIR), /cannot be written or changed/);
    write(manifestPath, manifest);
  });
  await check("reused prompts retain separate attempts and telemetry survives missing logs", () => {
    const err = path.join(root, "retry.err");
    write(err, 'codex-companion: task model=retained-model\nSPEC_FLOW_TELEMETRY {"usage":{"input_tokens":42}}\n');
    const task = (attempt_id) => ({ attempt_id, prompt_file: path.join(root, "shared.md"), err_file: err, assigned_at: "2026-11-16T01:00:00Z" });
    const state = { experiment, run_id: "retry-fixture", base_dir: root, revision: 0, lanes: { codex: { role: "discover", results: [{ task: task("first"), returned_at: "2026-11-16T01:00:01Z" }] } } };
    captureExperiment(state);
    fs.rmSync(err);
    state.revision++;
    state.lanes.codex.results.push({ task: task("second"), returned_at: "2026-11-16T01:00:02Z" });
    captureExperiment(state);
    const calls = exportExperiment(experiment.root).calls.filter((c) => c.run_id === state.run_id);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].model, "retained-model");
    assert.equal(calls[0].usage.input_tokens, 42);
    // Keep this isolated archive fixture out of the lifecycle assertions below.
    fs.rmSync(path.join(experiment.root, "runs", state.run_id), { recursive: true });
  });
  await check("interrupted executor assignments export without a result", () => {
    const state = { experiment, run_id: "interrupted-fixture", kind: "implement", base_dir: root, revision: 0, status: "open", lanes: [{ id: "L-1", attempt_id: "executor-attempt", assigned_at: "2026-11-16T01:00:00Z", status: "interrupted", prompt_file: path.join(root, "absent-prompt.md"), out_dir: path.join(root, "absent-output") }] };
    captureExperiment(state);
    const calls = exportExperiment(experiment.root).calls.filter((c) => c.run_id === state.run_id);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].attempt_id, "executor-attempt");
    assert.equal(calls[0].returned_at, null);
    fs.rmSync(path.join(experiment.root, "runs", state.run_id), { recursive: true });
  });
  const reviewBase = path.join(root, "review");
  const review = tools.create_run.run({ name: "experiment-plan", lanes: ["codex"], base_dir: reviewBase, confirmation_scope: "full", experiment_manifest: manifestPath });
  await check("review creation captures the initial configuration", () => {
    const data = exportExperiment(experiment.root);
    assert.equal(data.runs[0].experiment.arm, "standard");
    assert.equal(data.histories[0][0].runtime.node, process.version);
  });
  const prompt = path.join(root, "prompt.md"); write(prompt, "Review this fixture");
  const assignment = tools.assign_task.run({ run_id: review.run_id, lane: "codex", prompt_file: prompt });
  write(assignment.output_file, "No findings\nVERDICT: SHIP\n");
  write(assignment.err_file, "codex-companion: task model=fixture-model effort=high\n");
  tools.record_result.run({ run_id: review.run_id, lane: "codex", exit_code: 0 });
  tools.close_run.run({ run_id: review.run_id, reason: "fixture finished" });
  await check("review timestamps and resolved model survive recording", () => {
    const c = exportExperiment(experiment.root).calls.find((c) => c.run_id === review.run_id);
    assert.ok(c.assigned_at); assert.ok(c.returned_at); assert.ok(c.elapsed_sec >= 0);
    assert.equal(c.model, "fixture-model"); assert.equal(c.usage, null);
  });
  await check("closed runs accept independent evaluation evidence", () => {
    const e = tools.record_experiment_observation.run({ run_id: review.run_id, kind: "evaluation", source: "external", data: { protocol: "external-v1", passed: 8, total: 10, evaluator: "held-out scorer" }, evidence_files: [assignment.output_file] });
    assert.equal(e.run_id, review.run_id); assert.equal(e.artifacts[0].status, "captured");
    assert.throws(() => recordObservation(experiment, { kind: "evaluation", source: "external", data: {} }), /non-empty/);
  });
  await check("archived evidence survives source deletion and path reuse", () => {
    fs.rmSync(reviewBase, { recursive: true }); fs.rmSync(prompt);
    const data = exportExperiment(experiment.root);
    assert.equal(data.runs[0].status, "closed");
    assert.equal(data.calls[0].model, "fixture-model");
    const blob = data.histories.flat().flatMap((s) => s.artifacts).find((a) => a.path === assignment.output_file && a.status === "captured");
    assert.match(fs.readFileSync(path.join(experiment.root, blob.blob), "utf8"), /VERDICT: SHIP/);
  });
  const repo = path.join(root, "repo"); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "Fixture");
  write(path.join(repo, "readme"), "base"); git(repo, "add", "."); git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const plan = path.join(root, "task.plan.md");
  write(plan, "# fixture\n> Status: APPROVED by user\n\n## Steps\n1. Write result.txt.\n   Files: result.txt\n\n## AC trace table\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | `test -f result.txt` |\n");
  const create = { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], experiment_manifest: manifestPath };
  const build = await tools.create_impl_run.run(create);
  await check("build links to the review episode and preserves opt-in on resume", async () => {
    assert.equal(build.experiment.episode_id, manifest.episode_id);
    const resumed = await tools.create_impl_run.run({ ...create, experiment_manifest: undefined });
    assert.equal(resumed.resumed, true); assert.equal(resumed.experiment.episode_id, manifest.episode_id);
    const other = path.join(root, "other.json"); write(other, { ...manifest, episode_id: "episode-2" });
    await assert.rejects(() => tools.create_impl_run.run({ ...create, experiment_manifest: other }), /cannot change on resume/);
  });
  const wave = await tools.route_wave.run({ run_id: build.run_id, candidates: [{ task_id: "T-1" }] });
  const iteration = await tools.assign_lane_iteration.run({ run_id: build.run_id, task_id: "T-1" });
  const head = git(repo, "rev-parse", "HEAD");
  write(path.join(iteration.out_dir, "executor.err"), 'claude-companion: task model=executor-fixture\nSPEC_FLOW_TELEMETRY {"provider":"claude","usage":{"input_tokens":123,"output_tokens":5},"reported_cost_usd":0.01}\n');
  write(path.join(iteration.out_dir, "executor.out"), "finished");
  write(path.join(iteration.out_dir, "result.json"), { iter: 1, executor_exit: 0, executor_started_at: "2026-11-16T01:00:00Z", executor_finished_at: "2026-11-16T01:00:03Z", base_sha: head, head_sha: head, committed: true, checks: [], all_passed: true, changed_files: [{ status: "A", path: "result.txt" }] });
  await tools.record_lane_iteration.run({ run_id: build.run_id, lane_id: iteration.lane_id });
  await check("executor results, logs and measured process timing are archived", () => {
    const c = exportExperiment(experiment.root).calls.find((c) => c.role === "executor");
    assert.equal(c.elapsed_sec, 3); assert.equal(c.model, "executor-fixture");
    assert.equal(c.result.all_passed, true);
    assert.equal(c.usage.input_tokens, 123); assert.equal(c.reported_cost_usd, 0.01);
  });
  await check("finished executor receipts survive later captures after output deletion", () => {
    const state = JSON.parse(fs.readFileSync(build.state_file));
    fs.rmSync(iteration.out_dir, { recursive: true });
    state.revision++; captureExperiment(state);
    const c = exportExperiment(experiment.root).calls.find((c) => c.role === "executor");
    assert.equal(c.elapsed_sec, 3); assert.equal(c.model, "executor-fixture");
    assert.equal(c.result.all_passed, true); assert.equal(c.exit_code, 0);
  });
  // Give the gate a recorded merged wave. Tool-driven runner behavior is tested by the existing suites.
  write(path.join(repo, "result.txt"), "implemented"); git(repo, "add", "result.txt"); git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "implemented");
  const mergedHead = git(repo, "rev-parse", "HEAD");
  git(repo, "update-ref", `refs/heads/${build.integration_branch}`, mergedHead);
  const tracker = JSON.parse(fs.readFileSync(build.state_file));
  tracker.waves[0].merge = { head_sha: mergedHead, merged: [iteration.lane_id], conflicts: [], all_checks_passed: true, recorded_at: new Date().toISOString() };
  tracker.waves[0].gate_scope = { scope: "full", why: "fixture" };
  tracker.lanes[0].status = "done"; tracker.lanes[0].merged = true; tracker.tasks[0].status = "done";
  write(build.state_file, tracker);
  const gate = await tools.open_wave_gate.run({ run_id: build.run_id });
  await check("automatically created gate reviews inherit enrollment", () => {
    const data = exportExperiment(experiment.root);
    const g = data.runs.find((s) => s.gate_for === build.run_id);
    assert.ok(g); assert.equal(g.experiment.manifest_sha256, build.experiment.manifest_sha256);
  });
  await tools.close_impl_run.run({ run_id: build.run_id, outcome: "aborted", reason: "fixture end" });
  await check("closed build archives its final code diff", () => {
    const history = exportExperiment(experiment.root).histories.find((h) => h[0].state.run_id === build.run_id);
    const code = history.at(-1).code[0];
    assert.equal(code.status, "captured"); assert.equal(code.base_sha, head);
    assert.match(fs.readFileSync(path.join(experiment.root, code.blob), "utf8"), /result.txt/);
  });
  await check("CLI exports from the archive after the source manifest is removed", () => {
    const bin = fileURLToPath(new URL("../bin/experiment.mjs", import.meta.url));
    fs.rmSync(manifestPath);
    try {
      const data = JSON.parse(execFileSync(process.execPath, [bin, "export", experiment.root], { encoding: "utf8" }));
      assert.equal(data.manifest.episode_id, manifest.episode_id);
    } finally { write(manifestPath, manifest); }
  });
  await check("CLI exports independently of the live run index", () => {
    fs.rmSync(path.join(process.env.REVIEW_TRACKER_STATE_DIR, "runs-index.json"));
    const bin = fileURLToPath(new URL("../bin/experiment.mjs", import.meta.url));
    const data = JSON.parse(execFileSync(process.execPath, [bin, "export", manifestPath], { encoding: "utf8" }));
    assert.equal(data.manifest.task_id, "task-1"); assert.ok(data.runs.length >= 3);
  });
  await check("ordinary runs create no experiment data", () => {
    const ordinary = tools.create_run.run({ name: "ordinary", lanes: ["codex"], base_dir: path.join(root, "ordinary"), confirmation_scope: "full" });
    assert.equal(ordinary.experiment, undefined);
    assert.ok(!exportExperiment(experiment.root).runs.some((s) => s.run_id === ordinary.run_id));
  });
  await check("unavailable evidence stays missing, never a successful zero", () => {
    const e = recordObservation(experiment, { kind: "evaluation", source: "external", data: { measured_usage: null }, evidence_files: [path.join(root, "missing.json")] });
    assert.equal(e.artifacts[0].status, "unavailable"); assert.equal(e.data.measured_usage, null);
  });
  await check("real companion wrappers preserve provider usage without paid calls", () => {
    const fake = path.join(root, "fake-cli");
    write(fake, '#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on("end", () => { const events = process.env.FIXTURE_VENDOR === "claude" ? [{result:"done",usage:{input_tokens:12,output_tokens:3},total_cost_usd:0.02}] : [{type:"item.completed",item:{type:"agent_message",text:"done"}},{type:"turn.completed",usage:{input_tokens:12,output_tokens:3}}]; process.stdout.write(events.map(e=>JSON.stringify(e)).join("\\n")); });\n');
    fs.chmodSync(fake, 0o755);
    for (const vendor of ["claude", "codex"]) {
      const companion = fileURLToPath(new URL(`../companions/${vendor}/2.1.0/scripts/${vendor}-companion.mjs`, import.meta.url));
      const result = spawnSync(process.execPath, [companion, "task", "--read-only", "fixture"], { cwd: repo, encoding: "utf8", timeout: 15000,
        env: { ...process.env, FIXTURE_VENDOR: vendor, CLAUDE_BIN: fake, CODEX_BIN: fake, CLAUDE_PLUGIN_STATE_DIR: path.join(root, "claude"), CODEX_PLUGIN_STATE_DIR: path.join(root, "codex") } });
      assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), "done");
      const t = JSON.parse(result.stderr.split("\n").find((s) => s.startsWith("SPEC_FLOW_TELEMETRY ")).slice("SPEC_FLOW_TELEMETRY ".length));
      assert.equal(t.provider, vendor); assert.equal((Array.isArray(t.usage) ? t.usage[0] : t.usage).input_tokens, 12);
    }
  });
  await check("CLI initializes fresh episodes and records pre-run checkpoints", () => {
    const bin = fileURLToPath(new URL("../bin/experiment.mjs", import.meta.url));
    const protocol = path.join(root, "protocol.json"); const { episode_id, ...fields } = manifest;
    write(protocol, fields);
    const initialized = execFileSync(process.execPath, [bin, "init", protocol], { encoding: "utf8" }).trim();
    assert.ok(JSON.parse(fs.readFileSync(initialized)).episode_id);
    const observation = path.join(root, "checkpoint.json"); write(observation, { kind: "checkpoint", source: "operator", data: { stage: "interview", phase: "start" } });
    const event = JSON.parse(execFileSync(process.execPath, [bin, "observe", initialized, observation], { encoding: "utf8" }));
    assert.equal(event.data.stage, "interview"); assert.equal(event.run_id, null);
  });
  console.log(`${checks} passed, 0 failed`);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
