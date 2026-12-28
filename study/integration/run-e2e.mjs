// One real build of a change to this repository, driven through the real tracker with real lane-iter, git worktrees,
// tests and the real AIGov service in enforce mode. NO MODEL RUNS: the patch in inputs/ was written by the Claude session
// that built the integration, a shell script applies it as the "executor", and the attestation text is written by this
// script. The build runs twice, each in its own fresh clone: once stopped by a commit made after the tests (stale), once
// honest up to the merge. Writes evidence/ and summary.json next to this file. Nothing is deleted or reset; the working
// folder (clones, ledger) is left in the temp dir and printed.
//
//   AIGOV_AUDIT_BIN=<core>/rust/target/release/aigov_audit AIGOV_POLICY_DIR=<core>/rust node study/integration/run-e2e.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PLUGIN = path.join(ROOT, "plugins/spec-workflow/review-tracker");
const OUT = path.join(HERE, "evidence");
const TEST = "plugins/spec-workflow/review-tracker/test/one-sided-check.test.mjs";
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aigov-e2e-")));
for (const k of Object.keys(process.env)) if (/^(REVIEW_TRACKER_|SPEC_RALPH_|TYPESAFE_|ANTHROPIC_API|NODE_TEST_CONTEXT)/.test(k)) delete process.env[k];
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: path.join(work, "state"), SPEC_ROUTING: "off" });

const save = (name, value) => fs.writeFileSync(path.join(OUT, name), typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fileSha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const log = [];
const step = (text) => { log.push(text); console.log(text); };
const shell = (command, env = {}) => {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 600000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, `${command}\n${ran.stderr}`);
};

const { startAigov } = await import(pathToFileURL(path.join(PLUGIN, "test/helpers/aigov-service.mjs")));
const AG = await import(pathToFileURL(path.join(PLUGIN, "server/aigov.mjs")));
const service = await startAigov({ dir: work });
Object.assign(process.env, service.env, { REVIEW_TRACKER_AIGOV_REVIEWER: "scripted-attestation (text written by run-e2e.mjs, not a person or an independent review)" });
const tracker = await import(pathToFileURL(path.join(PLUGIN, "server/review-tracker.mjs")));
// host checks rather than container receipts, as benchmarks/specflowbench/lib/tracker.mjs does: this change has no service
tracker.setLegacyRules(true);
const call = async (name, args) => tracker.tools[name].run(args);
const refusalOf = (promise) => promise.then(() => null, (e) => e.message);
const readState = (run) => JSON.parse(fs.readFileSync(run.state_file, "utf8"));

// create -> route -> real lane-iter with the scripted executor -> record -> scripted attestation
async function buildToDone(label) {
  const dir = path.join(work, label);
  const repo = path.join(dir, "repo");
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["clone", "-q", "--no-hardlinks", ROOT, repo]);
  git(repo, "remote", "remove", "origin");
  git(repo, "config", "user.name", "e2e");
  git(repo, "config", "user.email", "e2e@localhost");
  git(repo, "config", "commit.gpgsign", "false");
  const base = git(repo, "rev-parse", "HEAD");
  for (const f of ["change.md", "change.plan.md"]) fs.copyFileSync(path.join(HERE, "inputs", f), path.join(dir, f));
  const executor = path.join(dir, "scripted-executor.sh");
  fs.writeFileSync(executor, `#!/bin/sh\nset -e\ngit apply ${JSON.stringify(path.join(HERE, "inputs/executor.patch"))}\necho 'scripted executor: applied inputs/executor.patch (no model ran)'\n`, { mode: 0o755 });
  const run = await call("create_impl_run", {
    plan_path: path.join(dir, "change.plan.md"), repo, path_env: process.env.PATH, aigov: "enforce",
    reachability_rules: false, monotonic_gate: true, plan_adherence: false, setup_cmds: [], qa_mcp_servers: { playwright: null }, max_lanes: 1, light_gate_max_lines: 0, mutation: false, executor: "claude", attester: "codex",
  });
  const id = run.run_id;
  step(`[${label}] run ${id} created on ${base} in enforce mode`);
  await call("route_wave", { run_id: id, candidates: ["T-1"] });
  const lane = await call("assign_lane_iteration", { run_id: id, task_id: "T-1" });
  shell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const rec = await call("record_lane_iteration", { run_id: id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  assert.equal(rec.aigov_unsent, undefined, JSON.stringify(rec.aigov_unsent));
  step(`[${label}] lane-iter: checks passed on ${rec.head_sha}; receipt reported`);
  fs.copyFileSync(readState(run).lanes[0].history[0].result_path, path.join(OUT, `result-${label}.json`));
  const at = await call("assign_lane_attest", { run_id: id, lane_id: lane.lane_id });
  fs.writeFileSync(at.output_file, "ATTEST T-1: FIXED — scripted attestation: no independent review was made; the evidence is the lane's checks\n");
  const attest = await call("record_lane_attest", { run_id: id, lane_id: lane.lane_id });
  assert.equal(attest.lane_status, "done", JSON.stringify(attest));
  const state = readState(run);
  return { run, id, repo, base, laneId: lane.lane_id, tested: state.lanes[0].last_head_sha, worktree: state.lanes[0].worktree, branch: state.lanes[0].branch };
}

fs.mkdirSync(OUT, { recursive: true });
try {
  // ---- stale attempt: one more commit after the tests and the attestation ----
  const stale = await buildToDone("stale");
  const source = path.join(stale.worktree, "plugins/spec-workflow/review-tracker/server/orbstack.mjs");
  fs.writeFileSync(source, fs.readFileSync(source, "utf8").replace("return guarded[1].includes(expected);", "return false; // edited after the tests ran"));
  git(stale.worktree, "commit", "-qam", "one more edit after the tests");
  const advanced = git(stale.repo, "rev-parse", stale.branch);
  const onAdvanced = spawnSync(process.execPath, ["--test", TEST], { cwd: stale.worktree, encoding: "utf8" });
  step(`[stale] lane branch advanced ${stale.tested} -> ${advanced}; the tests on the new commit exit ${onAdvanced.status}`);
  const specflow = await refusalOf(call("assign_wave_merge", { run_id: stale.id }));
  step(`[stale] SpecFlow says: ${specflow ?? "(allowed)"}`);
  // SpecFlow refused before it asked AIGov, so AIGov is asked directly, on a copy of the state, about the new commit
  const aigovStale = await AG.askPromotion(readState(stale.run), { taskId: "T-1", commit: advanced, laneId: stale.laneId });
  step(`[stale] AIGov says: ${aigovStale.allowed ? "allowed" : aigovStale.refusal}`);
  save("stale-attempt.json", { tested_commit: stale.tested, advanced_commit: advanced, tests_on_advanced_commit_exit: onAdvanced.status, specflow: { allowed: specflow === null, message: specflow }, aigov: aigovStale });
  save("tracker-stale.json", readState(stale.run));

  // ---- service down, then the honest merge ----
  const good = await buildToDone("honest");
  process.env.REVIEW_TRACKER_AIGOV_URL = "http://127.0.0.1:1";
  const down = await refusalOf(call("assign_wave_merge", { run_id: good.id }));
  step(`[honest] service down: ${down ?? "(allowed)"}`);
  assert.match(down ?? "", /unreachable/);
  process.env.REVIEW_TRACKER_AIGOV_URL = service.url;
  const assigned = await call("assign_wave_merge", { run_id: good.id });
  const honest = readState(good.run).aigov.gates.at(-1);
  step(`[honest] AIGov accepted=${honest.promotion.accepted} verdict=${honest.summary.verdict} for ${honest.commit}`);
  assert.equal(honest.allowed, true);
  fs.copyFileSync(assigned.manifest_file, path.join(OUT, "merge-manifest.json"));
  shell(assigned.command);
  const merged = await call("record_wave_merge", { run_id: good.id });
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  const head = readState(good.run).integration_head;
  git(good.repo, "merge-base", "--is-ancestor", good.tested, head);
  step(`[honest] merged: integration head ${head} contains the tested commit; all merge checks passed`);

  const q = (route, rid) => service.get(`${route}/${encodeURIComponent(rid)}`);
  const exported = await q("/api/export", honest.aigov_run_id);
  const verify = await q("/verify", honest.aigov_run_id);
  save("aigov-export-honest.json", exported);
  save("aigov-export-stale.json", await q("/api/export", aigovStale.aigov_run_id));
  save("aigov-summary-honest.json", await q("/compliance-summary", honest.aigov_run_id));
  save("aigov-summary-stale.json", await q("/compliance-summary", aigovStale.aigov_run_id));
  save("aigov-verify.json", verify);
  const ledger = fs.readdirSync(path.join(work, "ledger")).filter((f) => f.endsWith(".jsonl"));
  for (const f of ledger) fs.copyFileSync(path.join(work, "ledger", f), path.join(OUT, f));
  save("tracker-honest.json", readState(good.run));
  save("driver.log", `${log.join("\n")}\n`);

  const core = path.resolve(process.env.AIGOV_POLICY_DIR, "..");
  fs.writeFileSync(path.join(HERE, "summary.json"), `${JSON.stringify({
    generated_at: new Date().toISOString(),
    model_calls: 0,
    executor: "scripted: a shell script applied inputs/executor.patch, written by the Claude session that built the integration",
    attestation: "scripted: written by run-e2e.mjs; no independent review",
    tracker_rules: "legacy host-check rules (setLegacyRules), as benchmarks/specflowbench does; the wave gate was not run",
    versions: { aigov_core_commit: git(core, "rev-parse", "HEAD"), aigov_audit_sha256: fileSha(process.env.AIGOV_AUDIT_BIN), policy_dev_json: JSON.parse(fs.readFileSync(path.join(process.env.AIGOV_POLICY_DIR, "policy.dev.json"), "utf8")), repo_head_cloned: git(ROOT, "rev-parse", "HEAD"), adapter_sha256: fileSha(path.join(PLUGIN, "server/aigov.mjs")), impl_sha256: fileSha(path.join(PLUGIN, "server/impl.mjs")), node: process.version },
    honest: { specflow_run_id: good.id, commit: honest.commit, merged_head: head, specflow_allowed: true, aigov_run_id: honest.aigov_run_id, aigov_accepted: honest.promotion.accepted, aigov_verdict: honest.summary.verdict, ledger_verify: verify, events: exported.evidence_events.map((e) => e.event_type) },
    stale: { specflow_run_id: stale.id, tested_commit: stale.tested, attempted_commit: advanced, tests_on_attempted_commit_exit: onAdvanced.status, specflow_allowed: specflow === null, specflow_answer: specflow, aigov_run_id: aigovStale.aigov_run_id, aigov_allowed: aigovStale.allowed, aigov_answer: aigovStale.refusal, aigov_verdict: aigovStale.summary?.verdict ?? null, aigov_summary_error: aigovStale.summary?.error ?? null },
    service_down: { specflow_allowed: down === null, specflow_answer: down },
  }, null, 2)}\n`);
  console.log(`working folder left at ${work}`);
} finally {
  await service.stop();
}
