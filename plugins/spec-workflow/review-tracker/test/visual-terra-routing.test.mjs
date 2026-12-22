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
async function loadServer(env, t) {
  const prevSpecRouting = process.env.SPEC_ROUTING;
  delete process.env.SPEC_ROUTING;
  if (t) {
    t.after(() => {
      if (prevSpecRouting === undefined) delete process.env.SPEC_ROUTING;
      else process.env.SPEC_ROUTING = prevSpecRouting;
    });
  }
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
  const { tools } = await loadServer(env, t);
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
  assert.match(att.command, /--model '?claude-sonnet-5-6'?/);

  // Dynamically paired alternate attester preserves empty-string opt-out (CLAUDE_COMPANION_MODEL="" -> no --model flag)
  const prevClaudeModel = process.env.CLAUDE_COMPANION_MODEL;
  process.env.CLAUDE_COMPANION_MODEL = "";
  try {
    const tPath = path.join(repo, ".spec-ralph", "tracker.json");
    const tr = JSON.parse(fs.readFileSync(tPath, "utf8"));
    tr.model_defaults = { claude: null, codex: "gpt-6.2-sol" };
    fs.writeFileSync(tPath, JSON.stringify(tr, null, 2));
    const attOptOut = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
    assert.equal(attOptOut.attester, "claude");
    assert.doesNotMatch(attOptOut.command, /--model\b/, "saved null model_defaults preserves empty-string opt-out for alternate attester");
  } finally {
    if (prevClaudeModel === undefined) delete process.env.CLAUDE_COMPANION_MODEL;
    else process.env.CLAUDE_COMPANION_MODEL = prevClaudeModel;
  }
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
  const { tools } = await loadServer(env, t);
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
    changed_paths: ["src/Button.tsx"],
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

test("all-visual light wave with alternate visual_provider (agy) always includes an active visual gate lane and excludes sat-out lanes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-alt-provider-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "alt-visual.plan.md");
  writePlan(planPath, `# Plan: Alt Visual
> Status: APPROVED by user on 2026-12-14

## Steps
1. Verify visual layout parity
   Depends on: none
   Files: \`e2e/home.visual.spec.ts\`
   Builds on: \`app.mjs\`
   Verification profile: visual-parity
   - frozen-reference: AC-1
   - independent-comparison: AC-1
   Acceptance condition: layout matches reference.
   Falsifying example: mismatch.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 visual parity passes

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  });
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    visual_provider: "agy",
    visual_model: "gemini-4-neon",
    light_gate_max_lines: 100000,
  });

  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  assert.equal(assigned.execution.vendor, "agy");
  assert.equal(assigned.execution.model, "gemini-4-neon-high");

  git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha]);
  fs.mkdirSync(path.join(assigned.worktree, "e2e"), { recursive: true });
  fs.writeFileSync(path.join(assigned.worktree, "e2e", "home.visual.spec.ts"), "export const ok = true;\n");
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", "add visual spec"]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: head, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["e2e/home.visual.spec.ts"],
    test_files_changed: { added: ["e2e/home.visual.spec.ts"], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const att = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  fs.writeFileSync(att.output_file, "ATTEST T-1: FIXED — verified.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });

  const merge = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, head]);
  fs.writeFileSync(merge.result_path, JSON.stringify({
    wave: 1, head_sha: head, merged: [{ lane: assigned.lane_id, branch: assigned.branch, sha: head }], changed_paths: ["e2e/home.visual.spec.ts"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const gate = await tools.open_wave_gate.run({ run_id: created.run_id });
  assert.equal(gate.gate_scope.scope, "light");
  const laneNames = gate.gate_lanes.map((l) => l.lane);
  assert.ok(laneNames.includes("agy-visual"), `expected active agy-visual lane on light visual wave, got ${JSON.stringify(laneNames)}`);
  assert.equal(gate.gate_lanes.find((l) => l.lane === "agy-visual").model, "gemini-4-neon-high");
  assert.ok(!laneNames.includes("claude-blind"), `sat-out lane claude-blind must not appear in gate_lanes: ${JSON.stringify(laneNames)}`);
});

test("multi-wave visual -> non-visual transition sits out codex-visual and filters it from gate_lanes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-multiwave-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "multi-wave.plan.md");
  writePlan(planPath, `# Plan: Multi Wave Visual Transition
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update UI card
   Depends on: none
   Files: \`src/Card.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: card renders.
   Falsifying example: card missing.

2. Update backend helper
   Depends on: step 1
   Files: \`app.mjs\`
   Builds on: \`app.mjs\`
   Acceptance condition: helper exports ok.
   Falsifying example: export missing.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |
| AC-2 | 2 | \`sh check.sh\` |

## Pins
- P-1.1 card renders
- P-2.1 helper exports ok

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  });
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    light_gate_max_lines: 0,
  });

  // Wave 1: UI step with screenshot receipt -> adds codex-visual
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const w1 = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  fs.mkdirSync(w1.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(w1.qa_dir, "card.png"), "PNG_BYTES");
  git(repo, ["worktree", "add", "-b", w1.branch, w1.worktree, created.base_sha]);
  fs.mkdirSync(path.join(w1.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(w1.worktree, "src", "Card.tsx"), "export const Card = () => 1;\n");
  git(w1.worktree, ["add", "."]);
  git(w1.worktree, ["commit", "-q", "-m", "add card"]);
  const h1 = git(w1.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(w1.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: h1, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Card.tsx"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: w1.lane_id });
  const a1 = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: w1.lane_id });
  fs.writeFileSync(a1.output_file, "ATTEST T-1: FIXED — screenshot checked.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: w1.lane_id });
  const m1 = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, h1]);
  fs.writeFileSync(m1.result_path, JSON.stringify({
    wave: 1, head_sha: h1, merged: [{ lane: w1.lane_id, branch: w1.branch, sha: h1 }], changed_paths: ["src/Card.tsx"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const g1 = await tools.open_wave_gate.run({ run_id: created.run_id });
  assert.ok(g1.gate_lanes.some((l) => l.lane === "codex-visual"), "wave 1 has codex-visual");

  // Complete wave 1 gate OPEN
  for (const gl of g1.gate_lanes) {
    const pFile = path.join(root, `g1-${gl.lane}.md`);
    const promptBody = gl.prompt_skeleton
      .replaceAll("{{SNAPSHOT}}", g1.snapshot)
      .replaceAll("{{PLAN_PATH}}", planPath)
      .replaceAll("{{DIFF_CMD}}", g1.diff_cmd)
      .replaceAll("{{AC_LIST}}", "AC-1: card renders")
      .replaceAll("{{LEDGER}}", "empty");
    fs.writeFileSync(pFile, promptBody);
    const tAssign = tools.assign_task.run({ run_id: g1.gate_run_id, lane: gl.lane, prompt_file: pFile });
    const revJson = { schema_version: 1, reviewed_revision: g1.snapshot, findings: [] };
    fs.writeFileSync(tAssign.output_file, `Zero findings.\nSPEC_FLOW_REVIEW: ${JSON.stringify(revJson)}\nVERDICT: SHIP\n`);
    tools.record_result.run({ run_id: g1.gate_run_id, lane: gl.lane, review_result: revJson });
  }
  await tools.record_wave_gate.run({ run_id: created.run_id });

  // Wave 2: pure backend step (non-visual) -> codex-visual must sit out and not appear in gate_lanes
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-2" }] });
  const w2 = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-2" });
  git(repo, ["worktree", "add", "-b", w2.branch, w2.worktree, h1]);
  fs.writeFileSync(path.join(w2.worktree, "app.mjs"), "export const ok = 2;\n");
  git(w2.worktree, ["add", "."]);
  git(w2.worktree, ["commit", "-q", "-m", "update app"]);
  const h2 = git(w2.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(w2.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: h1, head_sha: h2, diff_base: h1,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-2", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["app.mjs"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: w2.lane_id });
  const a2 = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: w2.lane_id });
  fs.writeFileSync(a2.output_file, "ATTEST T-2: FIXED — backend verified.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: w2.lane_id });
  const m2 = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, h2]);
  fs.writeFileSync(m2.result_path, JSON.stringify({
    wave: 2, head_sha: h2, merged: [{ lane: w2.lane_id, branch: w2.branch, sha: h2 }], changed_paths: ["app.mjs"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const g2 = await tools.open_wave_gate.run({ run_id: created.run_id });
  const g2Lanes = g2.gate_lanes.map((l) => l.lane);
  assert.ok(!g2Lanes.includes("codex-visual"), `wave 2 (non-visual) must sit out codex-visual and filter it from gate_lanes, got ${JSON.stringify(g2Lanes)}`);
  assert.ok(g2Lanes.includes("codex") && g2Lanes.includes("claude-blind"), `wave 2 keeps normal roster, got ${JSON.stringify(g2Lanes)}`);
  assert.notEqual(g2.gate_lanes.find((l) => l.lane === "codex").model, "gpt-6.1-terra", "codex gate lane model restored from visual override");
});

test("custom gate roster using codex-visual as sole verify lane stays active on a small nonvisual light gate", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-roster-collision-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "nonvisual-custom.plan.md");
  writePlan(planPath, `# Plan: Nonvisual Custom Roster
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update backend helper
   Depends on: none
   Files: \`app.mjs\`
   Builds on: \`app.mjs\`
   Acceptance condition: check passes.
   Falsifying example: check fails.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 check exits 0

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  });
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    light_gate_max_lines: 100000,
    gate_lanes: [
      { lane: "codex-visual", role: "verify", effort: "medium" },
      { lane: "claude-blind", role: "discover", effort: "high" },
    ],
  });

  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha]);
  fs.writeFileSync(path.join(assigned.worktree, "app.mjs"), "export const ok = 2;\n");
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", "edit"]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: head, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["app.mjs"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const att = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  fs.writeFileSync(att.output_file, "ATTEST T-1: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const merge = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, head]);
  fs.writeFileSync(merge.result_path, JSON.stringify({
    wave: 1, head_sha: head, merged: [{ lane: assigned.lane_id, branch: assigned.branch, sha: head }], changed_paths: ["app.mjs"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const gate = await tools.open_wave_gate.run({ run_id: created.run_id });
  assert.equal(gate.gate_scope.scope, "light");
  const laneNames = gate.gate_lanes.map((l) => l.lane);
  assert.deepEqual(laneNames, ["codex-visual"], `operator-configured codex-visual verify lane must remain active on light nonvisual gate, got ${JSON.stringify(laneNames)}`);
});

test("mixed visual wave with operator-configured codex-visual roster allocates valid single-hyphen codex-visual2 and includes it in gate_lanes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-mixed-collision-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "mixed-collision.plan.md");
  writePlan(planPath, `# Plan: Mixed Visual Collision
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update UI card
   Depends on: none
   Files: \`src/Card.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: card renders.
   Falsifying example: card missing.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 card renders

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  });
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    light_gate_max_lines: 0,
    gate_lanes: [
      { lane: "codex-visual", role: "verify", effort: "medium" },
      { lane: "claude-blind", role: "discover", effort: "high" },
    ],
  });

  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  fs.mkdirSync(assigned.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(assigned.qa_dir, "card.png"), "PNG_BYTES");
  git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha]);
  fs.mkdirSync(path.join(assigned.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(assigned.worktree, "src", "Card.tsx"), "export const Card = () => 1;\n");
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", "add card"]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: head, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Card.tsx"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const att = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  fs.writeFileSync(att.output_file, "ATTEST T-1: FIXED — screenshot checked.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const merge = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, head]);
  fs.writeFileSync(merge.result_path, JSON.stringify({
    wave: 1, head_sha: head, merged: [{ lane: assigned.lane_id, branch: assigned.branch, sha: head }], changed_paths: ["src/Card.tsx"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const gate = await tools.open_wave_gate.run({ run_id: created.run_id });
  const vis2 = gate.gate_lanes.find((l) => l.lane === "codex-visual2");
  assert.ok(vis2, `expected valid single-hyphen codex-visual2 in gate_lanes, got ${JSON.stringify(gate.gate_lanes.map((l) => l.lane))}`);
  assert.equal(vis2.model, "gpt-6.1-terra");
  assert.ok(gate.gate_lanes.some((l) => l.lane === "codex-visual"), "original operator codex-visual lane also retained");
});

test("reused agy visual gate lane keeps effort-suffixed model across consecutive visual waves", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-agy-reuse-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "agy-reuse.plan.md");
  writePlan(planPath, `# Plan: AGY Reuse Visual Gate
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update header component
   Depends on: none
   Files: \`src/Header.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: header renders.
   Falsifying example: header missing.

2. Update footer component
   Depends on: step 1
   Files: \`src/Footer.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: footer renders.
   Falsifying example: footer missing.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |
| AC-2 | 2 | \`sh check.sh\` |

## Pins
- P-1.1 header renders
- P-2.1 footer renders

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  }, t);
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    visual_provider: "agy",
    visual_model: "gemini-4-neon",
    light_gate_max_lines: 0,
  });

  // Wave 1: visual screenshot -> creates agy-visual with gemini-4-neon-high
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const w1 = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  fs.mkdirSync(w1.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(w1.qa_dir, "header.png"), "PNG");
  git(repo, ["worktree", "add", "-b", w1.branch, w1.worktree, created.base_sha]);
  fs.mkdirSync(path.join(w1.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(w1.worktree, "src", "Header.tsx"), "export const Header = () => 1;\n");
  git(w1.worktree, ["add", "."]);
  git(w1.worktree, ["commit", "-q", "-m", "header"]);
  const h1 = git(w1.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(w1.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: h1, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Header.tsx"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: w1.lane_id });
  const a1 = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: w1.lane_id });
  fs.writeFileSync(a1.output_file, "ATTEST T-1: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: w1.lane_id });
  const m1 = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, h1]);
  fs.writeFileSync(m1.result_path, JSON.stringify({
    wave: 1, head_sha: h1, merged: [{ lane: w1.lane_id, branch: w1.branch, sha: h1 }], changed_paths: ["src/Header.tsx"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const g1 = await tools.open_wave_gate.run({ run_id: created.run_id });
  assert.equal(g1.gate_lanes.find((l) => l.lane === "agy-visual")?.model, "gemini-4-neon-high");

  for (const gl of g1.gate_lanes) {
    const pFile = path.join(root, `g1-agy-${gl.lane}.md`);
    fs.writeFileSync(pFile, gl.prompt_skeleton
      .replaceAll("{{SNAPSHOT}}", g1.snapshot)
      .replaceAll("{{PLAN_PATH}}", planPath)
      .replaceAll("{{DIFF_CMD}}", g1.diff_cmd)
      .replaceAll("{{AC_LIST}}", "AC-1: header renders")
      .replaceAll("{{LEDGER}}", "empty"));
    const tAssign = tools.assign_task.run({ run_id: g1.gate_run_id, lane: gl.lane, prompt_file: pFile });
    const revJson = { schema_version: 1, reviewed_revision: g1.snapshot, findings: [] };
    fs.writeFileSync(tAssign.output_file, `Zero findings.\nSPEC_FLOW_REVIEW: ${JSON.stringify(revJson)}\nVERDICT: SHIP\n`);
    tools.record_result.run({ run_id: g1.gate_run_id, lane: gl.lane, review_result: revJson });
  }
  await tools.record_wave_gate.run({ run_id: created.run_id });

  // Wave 2: second visual screenshot -> reuses existing agy-visual lane and MUST keep suffixed gemini-4-neon-high
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-2" }] });
  const w2 = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-2" });
  fs.mkdirSync(w2.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(w2.qa_dir, "footer.png"), "PNG");
  git(repo, ["worktree", "add", "-b", w2.branch, w2.worktree, h1]);
  fs.mkdirSync(path.join(w2.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(w2.worktree, "src", "Footer.tsx"), "export const Footer = () => 2;\n");
  git(w2.worktree, ["add", "."]);
  git(w2.worktree, ["commit", "-q", "-m", "footer"]);
  const h2 = git(w2.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(w2.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: h1, head_sha: h2, diff_base: h1,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-2", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Footer.tsx"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: w2.lane_id });
  const a2 = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: w2.lane_id });
  fs.writeFileSync(a2.output_file, "ATTEST T-2: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: w2.lane_id });
  const m2 = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, h2]);
  fs.writeFileSync(m2.result_path, JSON.stringify({
    wave: 2, head_sha: h2, merged: [{ lane: w2.lane_id, branch: w2.branch, sha: h2 }], changed_paths: ["src/Footer.tsx"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const g2 = await tools.open_wave_gate.run({ run_id: created.run_id });
  assert.equal(g2.gate_lanes.find((l) => l.lane === "agy-visual")?.model, "gemini-4-neon-high", "reused agy-visual lane keeps effort suffix");
});

test("visual-to-nonvisual transition restores verifier effort (neon-xhigh -> carbon-high -> neon-xhigh) and interrupted gate open adopts existing visual lane", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-effort-restore-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "effort-restore.plan.md");
  writePlan(planPath, `# Plan: Effort Restore
> Status: APPROVED by user on 2026-12-14

## Steps
1. Verify visual layout parity
   Depends on: none
   Files: \`e2e/layout.visual.spec.ts\`
   Builds on: \`app.mjs\`
   Verification profile: visual-parity
   - frozen-reference: AC-1
   - independent-comparison: AC-1
   Acceptance condition: layout parity passes.
   Falsifying example: mismatch.

2. Update backend logic
   Depends on: step 1
   Files: \`app.mjs\`
   Builds on: \`app.mjs\`
   Acceptance condition: backend passes.
   Falsifying example: backend fails.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |
| AC-2 | 2 | \`sh check.sh\` |

## Pins
- P-1.1 layout matches
- P-2.1 backend passes

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  }, t);

  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    visual_provider: "agy",
    visual_model: "gemini-4-carbon",
    light_gate_max_lines: 0,
    gate_lanes: [
      { lane: "agy", role: "verify", model: "gemini-4-neon", effort: "xhigh" },
      { lane: "claude-blind", role: "discover", effort: "high" },
    ],
  });

  // Wave 1 (all-visual): AGY verifier uses visual_model gemini-4-carbon (clamped to high)
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const w1 = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  git(repo, ["worktree", "add", "-b", w1.branch, w1.worktree, created.base_sha]);
  fs.mkdirSync(path.join(w1.worktree, "e2e"), { recursive: true });
  fs.writeFileSync(path.join(w1.worktree, "e2e", "layout.visual.spec.ts"), "export const ok = 1;\n");
  git(w1.worktree, ["add", "."]);
  git(w1.worktree, ["commit", "-q", "-m", "visual spec"]);
  const h1 = git(w1.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(w1.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: h1, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["e2e/layout.visual.spec.ts"], test_files_changed: { added: ["e2e/layout.visual.spec.ts"], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: w1.lane_id });
  const a1 = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: w1.lane_id });
  fs.writeFileSync(a1.output_file, "ATTEST T-1: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: w1.lane_id });
  const m1 = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, h1]);
  fs.writeFileSync(m1.result_path, JSON.stringify({
    wave: 1, head_sha: h1, merged: [{ lane: w1.lane_id, branch: w1.branch, sha: h1 }], changed_paths: ["e2e/layout.visual.spec.ts"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const g1 = await tools.open_wave_gate.run({ run_id: created.run_id });
  const g1Agy = g1.gate_lanes.find((l) => l.lane === "agy");
  assert.equal(g1Agy.model, "gemini-4-carbon-high");
  assert.equal(g1Agy.effort, "high");

  for (const gl of g1.gate_lanes) {
    const pFile = path.join(root, `er-g1-${gl.lane}.md`);
    fs.writeFileSync(pFile, gl.prompt_skeleton
      .replaceAll("{{SNAPSHOT}}", g1.snapshot)
      .replaceAll("{{PLAN_PATH}}", planPath)
      .replaceAll("{{DIFF_CMD}}", g1.diff_cmd)
      .replaceAll("{{AC_LIST}}", "AC-1: layout")
      .replaceAll("{{LEDGER}}", "empty"));
    const tAssign = tools.assign_task.run({ run_id: g1.gate_run_id, lane: gl.lane, prompt_file: pFile });
    const revJson = { schema_version: 1, reviewed_revision: g1.snapshot, findings: [] };
    fs.writeFileSync(tAssign.output_file, `Zero findings.\nSPEC_FLOW_REVIEW: ${JSON.stringify(revJson)}\nVERDICT: SHIP\n`);
    tools.record_result.run({ run_id: g1.gate_run_id, lane: gl.lane, review_result: revJson });
  }
  await tools.record_wave_gate.run({ run_id: created.run_id });

  // Wave 2 (nonvisual): AGY verifier MUST restore configured gemini-4-neon at xhigh (NOT stay clamped at high!)
  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-2" }] });
  const w2 = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-2" });
  git(repo, ["worktree", "add", "-b", w2.branch, w2.worktree, h1]);
  fs.writeFileSync(path.join(w2.worktree, "app.mjs"), "export const ok = 2;\n");
  git(w2.worktree, ["add", "."]);
  git(w2.worktree, ["commit", "-q", "-m", "backend"]);
  const h2 = git(w2.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(w2.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: h1, head_sha: h2, diff_base: h1,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-2", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["app.mjs"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: w2.lane_id });
  const a2 = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: w2.lane_id });
  fs.writeFileSync(a2.output_file, "ATTEST T-2: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: w2.lane_id });
  const m2 = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, h2]);
  fs.writeFileSync(m2.result_path, JSON.stringify({
    wave: 2, head_sha: h2, merged: [{ lane: w2.lane_id, branch: w2.branch, sha: h2 }], changed_paths: ["app.mjs"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const g2 = await tools.open_wave_gate.run({ run_id: created.run_id });
  const g2Agy = g2.gate_lanes.find((l) => l.lane === "agy");
  assert.equal(g2Agy.model, "gemini-4-neon-xhigh", "nonvisual wave restores gemini-4-neon-xhigh");
  assert.equal(g2Agy.effort, "xhigh", "nonvisual wave restores configured xhigh effort");

  // Simulate interrupted gate open where auto_visual lane was added to gate tracker before build tracker saved auto_visual_gate_lane
  const repo2 = path.join(root, "repo2");
  makeRepo(repo2);
  const plan2 = path.join(repo2, ".claude", "specs", "interrupted.plan.md");
  writePlan(plan2, `# Plan: Interrupted Open
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update UI card
   Depends on: none
   Files: \`src/Card.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: renders.
   Falsifying example: blank.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 renders

## Verification
- \`sh check.sh\`
`);
  const run2 = await tools.create_impl_run.run({
    plan_path: plan2,
    repo: repo2,
    path_env: PATH_ENV,
    routing: "off",
    light_gate_max_lines: 0,
    gate_lanes: [
      { lane: "codex-visual", role: "verify", effort: "medium" },
      { lane: "claude-blind", role: "discover", effort: "high" },
    ],
  });
  await tools.route_wave.run({ run_id: run2.run_id, candidates: [{ task_id: "T-1" }] });
  const l2 = tools.assign_lane_iteration.run({ run_id: run2.run_id, task_id: "T-1" });
  fs.mkdirSync(l2.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(l2.qa_dir, "card.png"), "PNG");
  git(repo2, ["worktree", "add", "-b", l2.branch, l2.worktree, run2.base_sha]);
  fs.mkdirSync(path.join(l2.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(l2.worktree, "src", "Card.tsx"), "export const C = 1;\n");
  git(l2.worktree, ["add", "."]);
  git(l2.worktree, ["commit", "-q", "-m", "card"]);
  const h2b = git(l2.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(l2.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: run2.base_sha, head_sha: h2b, diff_base: run2.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Card.tsx"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: run2.run_id, lane_id: l2.lane_id });
  const at2 = tools.assign_lane_attest.run({ run_id: run2.run_id, lane_id: l2.lane_id });
  fs.writeFileSync(at2.output_file, "ATTEST T-1: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: run2.run_id, lane_id: l2.lane_id });
  const mg2 = tools.assign_wave_merge.run({ run_id: run2.run_id });
  git(repo2, ["branch", "-f", run2.integration_branch, h2b]);
  fs.writeFileSync(mg2.result_path, JSON.stringify({
    wave: 1, head_sha: h2b, merged: [{ lane: l2.lane_id, branch: l2.branch, sha: h2b }], changed_paths: ["src/Card.tsx"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: run2.run_id });

  const firstOpen = await tools.open_wave_gate.run({ run_id: run2.run_id });
  assert.ok(firstOpen.gate_lanes.some((l) => l.lane === "codex-visual2"));
  // Simulate crash before build tracker saved auto_visual_gate_lane by deleting it from tracker.json, then retry open_wave_gate
  const buildTrackerPath = path.join(repo2, ".spec-ralph", "tracker.json");
  const buildTracker = JSON.parse(fs.readFileSync(buildTrackerPath, "utf8"));
  delete buildTracker.auto_visual_gate_lane;
  fs.writeFileSync(buildTrackerPath, JSON.stringify(buildTracker, null, 2));

  const retryOpen = await tools.open_wave_gate.run({ run_id: run2.run_id });
  const retryLaneNames = retryOpen.gate_lanes.map((l) => l.lane);
  assert.ok(retryLaneNames.includes("codex-visual2"), `retry must adopt existing codex-visual2: ${JSON.stringify(retryLaneNames)}`);
  assert.ok(!retryLaneNames.includes("codex-visual3"), `retry must not allocate duplicate codex-visual3: ${JSON.stringify(retryLaneNames)}`);

  // Simulate crash IMMEDIATELY AFTER reserving auto_visual_gate_lane and BEFORE add_lane & light-gate sit-outs ran
  const repo3 = path.join(root, "repo3");
  makeRepo(repo3);
  const plan3 = path.join(repo3, ".claude", "specs", "interrupted-before-add.plan.md");
  writePlan(plan3, `# Plan: Interrupted Before Add
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update UI badge
   Depends on: none
   Files: \`src/Badge.tsx\`
   Builds on: \`app.mjs\`
   Acceptance condition: renders.
   Falsifying example: blank.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 renders

## Verification
- \`sh check.sh\`
`);
  const run3 = await tools.create_impl_run.run({
    plan_path: plan3,
    repo: repo3,
    path_env: PATH_ENV,
    routing: "off",
    light_gate_max_lines: 100000,
    gate_lanes: [
      { lane: "codex-visual", role: "verify", effort: "medium" },
      { lane: "claude-blind", role: "discover", effort: "high" },
    ],
  });
  await tools.route_wave.run({ run_id: run3.run_id, candidates: [{ task_id: "T-1" }] });
  const l3 = tools.assign_lane_iteration.run({ run_id: run3.run_id, task_id: "T-1" });
  fs.mkdirSync(l3.qa_dir, { recursive: true });
  fs.writeFileSync(path.join(l3.qa_dir, "badge.png"), "PNG");
  git(repo3, ["worktree", "add", "-b", l3.branch, l3.worktree, run3.base_sha]);
  fs.mkdirSync(path.join(l3.worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(l3.worktree, "src", "Badge.tsx"), "export const B = 1;\n");
  git(l3.worktree, ["add", "."]);
  git(l3.worktree, ["commit", "-q", "-m", "badge"]);
  const h3 = git(l3.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(l3.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: run3.base_sha, head_sha: h3, diff_base: run3.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["src/Badge.tsx"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: run3.run_id, lane_id: l3.lane_id });
  const at3 = tools.assign_lane_attest.run({ run_id: run3.run_id, lane_id: l3.lane_id });
  fs.writeFileSync(at3.output_file, "ATTEST T-1: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: run3.run_id, lane_id: l3.lane_id });
  const mg3 = tools.assign_wave_merge.run({ run_id: run3.run_id });
  git(repo3, ["branch", "-f", run3.integration_branch, h3]);
  fs.writeFileSync(mg3.result_path, JSON.stringify({
    wave: 1, head_sha: h3, merged: [{ lane: l3.lane_id, branch: l3.branch, sha: h3 }], changed_paths: ["src/Badge.tsx"],
    conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: run3.run_id });

  // Inject a real failure directly inside add_lane, verify gate_cycle was NOT persisted early, then retry from the exact failed disk state
  const realAddLane = tools.add_lane.run;
  let injected = false;
  tools.add_lane.run = (...args) => {
    if (!injected) {
      injected = true;
      throw new Error("simulated crash before add_lane");
    }
    return realAddLane(...args);
  };
  try {
    await assert.rejects(tools.open_wave_gate.run({ run_id: run3.run_id }), /simulated crash before add_lane/);
  } finally {
    tools.add_lane.run = realAddLane;
  }
  const t3Path = path.join(repo3, ".spec-ralph", "tracker.json");
  const t3AfterFail = JSON.parse(fs.readFileSync(t3Path, "utf8"));
  assert.equal(t3AfterFail.auto_visual_gate_lane, "codex-visual2", "auto_visual_gate_lane reserved before add_lane");
  assert.equal(t3AfterFail.waves[0].gate_cycle, undefined, "gate_cycle must NOT be persisted before add_lane and sit-outs succeed");

  const resumed3 = await tools.open_wave_gate.run({ run_id: run3.run_id });
  assert.equal(resumed3.gate_scope.scope, "light", "retry finishes light-gate scope initialization");
  const r3Names = resumed3.gate_lanes.map((l) => l.lane);
  assert.ok(r3Names.includes("codex-visual2"), `retry adds reserved codex-visual2 lane: ${JSON.stringify(r3Names)}`);
  assert.ok(!r3Names.includes("claude-blind"), `retry applies light-gate sit-out on claude-blind: ${JSON.stringify(r3Names)}`);
  assert.equal(resumed3.gate_run_id, t3AfterFail.gate_run_id);
});
