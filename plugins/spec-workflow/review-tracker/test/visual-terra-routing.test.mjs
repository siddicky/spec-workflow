// Verifies that browser & visual verification tasks route to stages.build.visual (codex:gpt-6.1-terra):
// 1. Dedicated visual tasks (Verification profile: visual-parity or Playwright/browser steps) execute on codex:gpt-6.1-terra
//    with automatic cross-vendor attester selection (claude) and model-aware effort ladder (low/medium/high).
// 2. Non-Codex UI tasks that produce visual receipts in lane.qa_dir (.png) attest on codex:gpt-6.1-terra.
// 3. Wave gates landing visual tasks route pure-visual waves on codex:gpt-6.1-terra and mixed waves with codex-visual:gpt-6.1-terra.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PATH_ENV = process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

let serverCounter = 0;
async function loadServer(env) {
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_REX = "0";
  const mod = await import(`../server/review-tracker.mjs?visual=${++serverCounter}`);
  mod.setLegacyRules(true);
  return mod;
}

function git(dir, args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "app.mjs"), "export const ok = true;\n");
  fs.writeFileSync(path.join(dir, "check.sh"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(dir, "check.sh"), 0o755);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "base"]);
}

function writePlan(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

test("visual-parity task executes on codex:gpt-6.1-terra, uses Terra effort ladder, and auto-pairs cross-vendor claude attester", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-terra-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "ui-parity.plan.md");
  writePlan(planPath, `# Plan: UI Parity
> Status: APPROVED by user on 2026-12-14

## Steps
1. Verify login visual layout parity
   Depends on: none
   Files: \`e2e/login.visual.spec.ts\`
   Builds on: \`app.mjs\`
   Verification profile: visual-parity
   - frozen-reference: AC-1
   - independent-comparison: AC-1
   Acceptance condition: screenshot parity passes.
   Falsifying example: pixel diff fails.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 login layout matches frozen reference

## Verification
- \`sh check.sh\`
`);

  const env = {
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    REVIEW_TRACKER_ROUTING_FAKE: JSON.stringify({
      complexity: 0,
      capability: 0,
      deep: 0.05,
      stakes: 0.05,
      confidence: 0.9,
    }),
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  };
  const { tools } = await loadServer(env);
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "live",
  });
  assert.equal(created.visual_provider, "codex");
  assert.equal(created.visual_model, "gpt-6.1-terra");

  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  assert.equal(assigned.execution.vendor, "codex");
  assert.equal(assigned.execution.model, "gpt-6.1-terra");
  assert.equal(assigned.execution.effort, "low", "quick tier on gpt-6.1-terra ladder maps to low");
  assert.match(assigned.command, /'?--executor-lane'?\s+'?codex'?/);
  assert.match(assigned.command, /'?--executor-model'?\s+'?gpt-6\.1-terra'?/);

  // Simulate lane finishing with a commit and moving to attesting
  git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha]);
  fs.mkdirSync(path.join(assigned.worktree, "e2e"), { recursive: true });
  fs.writeFileSync(path.join(assigned.worktree, "e2e", "login.visual.spec.ts"), "export const ok = true;\n");
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", "add visual spec"]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1,
    base_sha: created.base_sha,
    head_sha: head,
    diff_base: created.base_sha,
    executor_exit: 0,
    all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["e2e/login.visual.spec.ts"],
    test_files_changed: { added: ["e2e/login.visual.spec.ts"], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });

  // Attester defaults to codex on the run, so visual lane (executor=codex) must auto-pair cross-vendor claude!
  const att = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  assert.equal(att.attester, "claude");
  assert.match(att.command, /claude-companion\.mjs/);
  assert.match(att.command, /--model '?claude-sonnet-5-5'?/);
});

test("non-Codex UI task with screenshot receipt in lane.qa_dir attests on codex:gpt-6.1-terra and opens visual wave gate", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-attest-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "ui-button.plan.md");
  writePlan(planPath, `# Plan: UI Button
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update dashboard button component
   Depends on: none
   Files: \`src/Button.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: button renders cleanly.
   Falsifying example: button missing.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 button renders label

## Verification
- \`sh check.sh\`
`);

  const env = {
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  };
  const { tools } = await loadServer(env);
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    light_gate_max_lines: 0,
  });
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  // Ordinary UI code step runs on default claude executor
  assert.equal(assigned.execution.vendor, "claude");

  // Lane saves a screenshot receipt in qa_dir
  fs.mkdirSync(assigned.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(assigned.qa_dir, "button-after.png"), "PNG_FAKE_BYTES");

  git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha]);
  fs.mkdirSync(path.join(assigned.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(assigned.worktree, "src", "Button.tsx"), "export const Button = () => 'Click';\n");
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", "add button"]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1,
    base_sha: created.base_sha,
    head_sha: head,
    diff_base: created.base_sha,
    executor_exit: 0,
    all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Button.tsx"],
    test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });

  // Attestation detects screenshot in qa_dir -> dispatches codex:gpt-6.1-terra!
  const att = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  assert.equal(att.attester, "codex");
  assert.match(att.command, /--model '?gpt-6\.1-terra'?/);

  // Complete attestation + merge + open_wave_gate -> attaches codex-visual on gpt-6.1-terra
  fs.writeFileSync(att.output_file, "ATTEST T-1: FIXED — screenshot button-after.png verified.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const merge = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, head]);
  fs.writeFileSync(merge.result_path, JSON.stringify({
    wave: 1,
    head_sha: head,
    merged: [{ lane: assigned.lane_id, branch: assigned.branch, sha: head }],
    conflicts: [],
    all_checks_passed: true,
    merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const gate = await tools.open_wave_gate.run({ run_id: created.run_id });
  const visLane = gate.gate_lanes.find((l) => l.lane === "codex-visual");
  assert.ok(visLane, `expected codex-visual lane in wave gate: ${JSON.stringify(gate.gate_lanes.map((l) => l.lane))}`);
  assert.equal(visLane.model, "gpt-6.1-terra");
});
