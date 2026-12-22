// Verifies 100% JSON-driven model configuration:
// 1. Zero concrete hardcoded model IDs in server/*.mjs, bin/*.mjs, and companions/**/*.mjs.
// 2. All stages, providers, companions, decider, advisor, and guidance profiles hot-swap cleanly from SPEC_WORKFLOW_MODELS & SPEC_WORKFLOW_SETTINGS.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MODELS_JSON_PATH,
  advisorModelFor,
  buildEffortMap,
  companionProviderConfig,
  deciderConfig,
  guidanceProfileFor,
  lightConfig,
  loadModelsCatalog,
  modelDefaults,
  modelFamilyEffortError,
  normalizeModelFamily,
  resolveModelConfig,
  resolveModelForEffort,
  resolveStageRoleDefaults,
  vendorEfforts,
} from "../server/model-config.mjs";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL_ID_LITERAL_RE = /\b(?:claude-(?:fable|opus|sonnet|haiku)|gpt-[0-9]|gemini-[0-9]|muse-wonder|grok-[0-9])[a-z0-9._-]*/gi;

function walkMjs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "node_modules" || ent.name === "calibration") continue;
      walkMjs(full, out);
    } else if (ent.isFile() && ent.name.endsWith(".mjs")) {
      out.push(full);
    }
  }
  return out;
}

test("zero concrete hardcoded model IDs remain in server/*.mjs, bin/*.mjs, or companions/**/*.mjs", () => {
  const files = [
    ...walkMjs(path.join(RT, "server")),
    ...walkMjs(path.join(RT, "bin")),
    ...walkMjs(path.join(RT, "companions")),
  ];
  assert.ok(files.length >= 20, `scanned ${files.length} source files`);
  const violations = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split("\n");
    lines.forEach((line, idx) => {
      const hits = line.match(MODEL_ID_LITERAL_RE);
      if (hits) violations.push(`${path.relative(RT, file)}:${idx + 1}: ${hits.join(", ")}`);
    });
  }
  assert.deepEqual(violations, [], `Hardcoded model IDs found in JS source:\n${violations.join("\n")}`);
});

test("shipped server/models.json defines RALPLAN top-tier, RALPH workhorses, Terra visual, and effort-suffixed Gemini families", () => {
  const cat = loadModelsCatalog({});
  assert.equal(cat.defaults.auto, false);
  assert.deepEqual(cat.stages.plan.providers, {
    claude: "claude-fable-5-2",
    codex: "gpt-6.3-astra",
    agy: "gemini-4-carbon",
    muse: "muse-wonder-1.0",
    grok: "grok-4.7-build-fast",
  });
  assert.deepEqual(cat.stages.build.executor, { provider: "claude", model: "claude-sonnet-5-6" });
  assert.deepEqual(cat.stages.build.attester, { provider: "codex", model: "gpt-6.2-sol" });
  assert.deepEqual(cat.stages.build.visual, { provider: "codex", model: "gpt-6.1-terra" });
  assert.equal(cat.stages.light.model, "gpt-6-luna");
  assert.equal(advisorModelFor("claude", {}), "claude-opus-5-6");
  assert.ok(vendorEfforts({}).codex.includes("max"));
  assert.equal(buildEffortMap({}).claude, "high");
  assert.equal(buildEffortMap({}).codex, "medium");

  // Intra-family effort suffix sync for agy Gemini models (never crosses families, clamps xhigh on carbon -> high)
  assert.equal(normalizeModelFamily("agy", "gemini-4-carbon-high", {}), "gemini-4-carbon");
  assert.deepEqual(resolveModelForEffort("agy", "gemini-4-carbon", "medium", {}), { model: "gemini-4-carbon-medium", effort: "medium" });
  assert.deepEqual(resolveModelForEffort("agy", "gemini-4-carbon-medium", "xhigh", {}), { model: "gemini-4-carbon-high", effort: "high" });
  assert.deepEqual(resolveModelForEffort("agy", "gemini-4-neon", "xhigh", {}), { model: "gemini-4-neon-xhigh", effort: "xhigh" });
  assert.ok(modelFamilyEffortError("gemini-4-carbon", "xhigh", {}), "carbon rejects xhigh");
  assert.equal(modelFamilyEffortError("gemini-4-neon", "xhigh", {}), null);
  // agy lists Helium as gemini-helium-<effort>, without the "4" of the other families.
  assert.equal(normalizeModelFamily("agy", "gemini-helium-high", {}), "gemini-helium");
  assert.deepEqual(resolveModelForEffort("agy", "gemini-helium", "xhigh", {}), { model: "gemini-helium-xhigh", effort: "xhigh" });
  assert.equal(modelFamilyEffortError("gpt-6.1-terra", "high", {}), null);
});

test("SPEC_WORKFLOW_MODELS and SPEC_WORKFLOW_SETTINGS hot-swap models across stages, decider, guidance, and companions without code edits", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "models-json-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const customCat = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  customCat.stages.plan.providers.claude = "claude-custom-plan-9";
  customCat.stages.build.visual = { provider: "codex", model: "gpt-custom-vision-9" };
  customCat.stages.visual.providers.codex = "gpt-custom-vision-9";
  customCat.stages.decider.model = "claude-custom-decider-9";
  customCat.stages.light.model = "gpt-custom-light-9";
  customCat.guidance_profiles["codex/gpt-custom-build-9"] = "Custom guidance from JSON";
  const catPath = path.join(dir, "models.json");
  fs.writeFileSync(catPath, JSON.stringify(customCat, null, 2));

  const settingsFile = path.join(dir, "settings.json");
  fs.writeFileSync(settingsFile, JSON.stringify({
    stage_models: {
      ralplan: { codex: "gpt-custom-astra-9" },
      ralph: {
        providers: { claude: "claude-custom-build-9" },
        executor: { provider: "claude", model: "claude-custom-build-9" },
      },
    },
  }, null, 2));

  const env = { SPEC_WORKFLOW_MODELS: catPath, SPEC_WORKFLOW_SETTINGS: settingsFile };
  assert.equal(resolveModelConfig("plan", "claude", {}, env).model, "claude-custom-plan-9");
  assert.equal(resolveModelConfig("plan", "codex", {}, env).model, "gpt-custom-astra-9");
  assert.equal(resolveModelConfig("visual", undefined, {}, env).model, "gpt-custom-vision-9");
  assert.equal(deciderConfig(env).model, "claude-custom-decider-9");
  assert.equal(lightConfig(env).model, "gpt-custom-light-9");
  assert.equal(guidanceProfileFor("codex", "gpt-custom-build-9", env), "Custom guidance from JSON");
  assert.equal(companionProviderConfig("claude", env).defaultModel, "claude-custom-build-9");
  assert.equal(modelDefaults(env).claude, "claude-custom-build-9");
  assert.equal(resolveStageRoleDefaults(env).ralph.visual.model, "gpt-custom-vision-9");

  // CLI bin/model-config.mjs supports 1-arg visual/light/decider and inherits SPEC_WORKFLOW_MODELS
  const cli = spawnSync(process.execPath, [path.join(RT, "bin", "model-config.mjs"), "visual"], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.provider, "codex");
  assert.equal(parsed.model, "gpt-custom-vision-9");
});

test("role-specific executor/attester models, visual CODEX_COMPANION_MODEL isolation, and lightConfig() stay aligned at runtime", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "models-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. CODEX_COMPANION_MODEL must NOT hijack visual target (gpt-6.1-terra)
  const isoEnv = {
    SPEC_WORKFLOW_SETTINGS: path.join(dir, "none.json"),
    CODEX_COMPANION_MODEL: "gpt-companion-override-9",
  };
  assert.equal(resolveModelConfig("visual", undefined, {}, isoEnv).model, "gpt-6.1-terra");
  assert.equal(resolveModelConfig("visual", "codex", {}, isoEnv).model, "gpt-6.1-terra");
  const cliVis = spawnSync(process.execPath, [path.join(RT, "bin", "model-config.mjs"), "visual"], {
    env: { ...process.env, ...isoEnv },
    encoding: "utf8",
  });
  assert.equal(cliVis.status, 0, cliVis.stderr);
  assert.equal(JSON.parse(cliVis.stdout).model, "gpt-6.1-terra");

  // 2. Role-specific executor/attester models in settings.json are both echoed and launched
  const settingsFile = path.join(dir, "settings.json");
  fs.writeFileSync(settingsFile, JSON.stringify({
    stage_models: {
      ralph: {
        providers: { claude: "claude-provider-default-9", codex: "gpt-provider-default-9" },
        executor: { provider: "claude", model: "claude-role-exec-9" },
        attester: { provider: "codex", model: "gpt-role-attest-9" },
      },
    },
  }, null, 2));

  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "app.mjs"), "export const v = 1;\n");
  fs.writeFileSync(path.join(repo, "check.sh"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(repo, "check.sh"), 0o755);
  spawnSync("git", ["add", "."], { cwd: repo });
  spawnSync("git", ["commit", "-q", "-m", "base"], { cwd: repo });

  const planPath = path.join(repo, ".claude", "specs", "role-models.plan.md");
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(planPath, `# Plan: Role Models
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update app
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
- P-1.1 app check exits 0

## Verification
- \`sh check.sh\`
`);

  const savedEnv = { ...process.env };
  t.after(() => {
    for (const k of ["SPEC_WORKFLOW_SETTINGS", "SPEC_WORKFLOW_MODELS", "REVIEW_TRACKER_STATE_DIR", "REVIEW_TRACKER_COMPANION_ROOT", "REVIEW_TRACKER_NO_STDIO", "REVIEW_TRACKER_REX", "REVIEW_TRACKER_NO_FSYNC", "REVIEW_TRACKER_JEV_FAKE"]) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  process.env.SPEC_WORKFLOW_SETTINGS = settingsFile;
  process.env.REVIEW_TRACKER_STATE_DIR = path.join(dir, "state");
  process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(RT, "companions");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_REX = "0";
  process.env.REVIEW_TRACKER_NO_FSYNC = "1";
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
  const mod = await import(`../server/review-tracker.mjs?rolemodels=${Date.now()}`);
  mod.setLegacyRules(true);

  const created = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
  });
  assert.equal(created.executor_model, "claude-role-exec-9");
  assert.equal(created.attester_model, "gpt-role-attest-9");

  await mod.tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = mod.tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  assert.equal(assigned.execution.model, "claude-role-exec-9");
  assert.match(assigned.command, /'?--executor-model'?\s+'?claude-role-exec-9'?/);

  // Simulate lane commit and check attester launches gpt-role-attest-9
  spawnSync("git", ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha], { cwd: repo });
  fs.writeFileSync(path.join(assigned.worktree, "app.mjs"), "export const v = 2;\n");
  spawnSync("git", ["add", "."], { cwd: assigned.worktree });
  spawnSync("git", ["commit", "-q", "-m", "edit"], { cwd: assigned.worktree });
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: assigned.worktree, encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: head, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["app.mjs"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await mod.tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const att = mod.tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  assert.match(att.command, /--model '?gpt-role-attest-9'?/);
  await mod.tools.close_impl_run.run({ run_id: created.run_id, outcome: "aborted", reason: "done" });
  spawnSync("git", ["worktree", "remove", "--force", assigned.worktree], { cwd: repo });

  // 3. light: true build resolves provider, model, effort, and light gate roster from stages.light in models.json
  const customCat = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  customCat.stages.light = { provider: "agy", model: "gemini-4-neon", effort: "xhigh" };
  const catPath = path.join(dir, "light-models.json");
  fs.writeFileSync(catPath, JSON.stringify(customCat, null, 2));
  process.env.SPEC_WORKFLOW_MODELS = catPath;
  process.env.SPEC_WORKFLOW_SETTINGS = path.join(dir, "no-settings.json");

  const lightRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
    light: true,
  });
  assert.equal(lightRun.attester, "agy");
  assert.equal(lightRun.attester_model, "gemini-4-neon");
  assert.equal(lightRun.attester_effort, "xhigh");
  const savedLight = JSON.parse(fs.readFileSync(path.join(repo, ".spec-ralph", "tracker.json"), "utf8"));
  const lightVerify = savedLight.gate_lanes.find((l) => l.role === "verify");
  assert.equal(lightVerify.lane, "agy");
  assert.equal(lightVerify.model, "gemini-4-neon");
  assert.equal(lightVerify.effort, "xhigh");
  await mod.tools.close_impl_run.run({ run_id: lightRun.run_id, outcome: "aborted", reason: "done" });

  // 4. Same-vendor claude light preset keeps cross-vendor build attester (codex) while light gate uses claude preset
  const claudeLightCat = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  claudeLightCat.stages.light = { provider: "claude", model: "claude-sonnet-5-6", effort: "high" };
  const claudeLightPath = path.join(dir, "claude-light-models.json");
  fs.writeFileSync(claudeLightPath, JSON.stringify(claudeLightCat, null, 2));
  process.env.SPEC_WORKFLOW_MODELS = claudeLightPath;
  const claudeLightRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
    light: true,
  });
  assert.equal(claudeLightRun.executor, "claude");
  assert.equal(claudeLightRun.attester, "codex", "cross-vendor attester preserved when light.provider matches executor");
  await mod.tools.close_impl_run.run({ run_id: claudeLightRun.run_id, outcome: "aborted", reason: "done" });

  // 5. Resuming a tracker with older string-form backup ("muse-verify") accepts unchanged gate_lanes
  delete process.env.SPEC_WORKFLOW_MODELS;
  const backupLanes = [
    { lane: "codex", role: "verify", effort: "medium", backup: "muse-verify" },
    { lane: "claude-blind", role: "discover", effort: "high" },
  ];
  const backupRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
    gate_lanes: backupLanes,
  });
  // Rewrite tracker on disk to simulate older string-form backup stored before normalization
  const trackerFile = path.join(repo, ".spec-ralph", "tracker.json");
  const savedTracker = JSON.parse(fs.readFileSync(trackerFile, "utf8"));
  savedTracker.gate_lanes[0].backup = "muse-verify";
  fs.writeFileSync(trackerFile, JSON.stringify(savedTracker, null, 2));
  const resumedBackup = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    gate_lanes: backupLanes,
  });
  assert.equal(resumedBackup.resumed, true);
  await mod.tools.close_impl_run.run({ run_id: backupRun.run_id, outcome: "aborted", reason: "done" });

  // 6. spec-settings set ralph-gate + args --stage build emits gate_lanes accepted directly by create_impl_run
  const gateSettings = path.join(dir, "gate-settings.json");
  const setRes = spawnSync(
    process.execPath,
    [path.join(RT, "bin", "spec-settings.mjs"), "set", "ralph-gate", "codex:verify=gpt-6.2-sol,claude-blind:discover=claude-sonnet-5-6"],
    { env: { ...process.env, SPEC_WORKFLOW_SETTINGS: gateSettings }, encoding: "utf8" },
  );
  assert.equal(setRes.status, 0, setRes.stderr);
  const argsRes = spawnSync(
    process.execPath,
    [path.join(RT, "bin", "spec-settings.mjs"), "args", "--stage", "build"],
    { env: { ...process.env, SPEC_WORKFLOW_SETTINGS: gateSettings }, encoding: "utf8" },
  );
  assert.equal(argsRes.status, 0, argsRes.stderr);
  const emitted = JSON.parse(argsRes.stdout);
  assert.equal(emitted.gate_lanes[0].effort, "medium");
  assert.equal(emitted.gate_lanes[0].lens, "plan ACs vs merged diff");
  assert.equal(emitted.gate_lanes[0].light_effort, "medium");
  assert.equal(emitted.gate_lanes[1].effort, "high");
  const settingsGateRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
    ...emitted,
  });
  assert.ok(settingsGateRun.run_id);
  await mod.tools.close_impl_run.run({ run_id: settingsGateRun.run_id, outcome: "aborted", reason: "done" });

  // 7. Setting ONLY stage_models.ralph.providers.claude (without stage_models.ralph.executor) flows to CLI, role defaults, and executor launch
  const provOnlySettings = path.join(dir, "prov-only-settings.json");
  fs.writeFileSync(provOnlySettings, JSON.stringify({
    stage_models: { ralph: { providers: { claude: "claude-provider-only-9" } } },
  }, null, 2));
  const provOnlyEnv = { SPEC_WORKFLOW_SETTINGS: provOnlySettings };
  assert.equal(resolveModelConfig("build", "claude", {}, provOnlyEnv).model, "claude-provider-only-9");
  assert.equal(modelDefaults(provOnlyEnv).claude, "claude-provider-only-9");
  assert.equal(resolveStageRoleDefaults(provOnlyEnv).ralph.executor.model, "claude-provider-only-9");
  assert.equal(resolveStageRoleDefaults(provOnlyEnv).ralph.executor.explicit_model, true);

  process.env.SPEC_WORKFLOW_SETTINGS = provOnlySettings;
  const provOnlyRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
  });
  await mod.tools.route_wave.run({ run_id: provOnlyRun.run_id, candidates: [{ task_id: "T-1" }] });
  const provOnlyAssign = mod.tools.assign_lane_iteration.run({ run_id: provOnlyRun.run_id, task_id: "T-1" });
  assert.equal(provOnlyAssign.execution.model, "claude-provider-only-9");
  assert.match(provOnlyAssign.command, /'?--executor-model'?\s+'?claude-provider-only-9'?/);
  await mod.tools.close_impl_run.run({ run_id: provOnlyRun.run_id, outcome: "aborted", reason: "done" });

  // 8. Saved stage_models.ralph.providers.claude with CLAUDE_COMPANION_MODEL override (non-empty and empty "") matches build CLI & launch
  const prevClaudeEnv = process.env.CLAUDE_COMPANION_MODEL;
  t.after(() => {
    if (prevClaudeEnv === undefined) delete process.env.CLAUDE_COMPANION_MODEL;
    else process.env.CLAUDE_COMPANION_MODEL = prevClaudeEnv;
  });

  // 8a. Non-empty env var overrides saved provider setting identically in CLI and build creation
  const nonEmptyEnv = { SPEC_WORKFLOW_SETTINGS: provOnlySettings, CLAUDE_COMPANION_MODEL: "claude-env-wins-9" };
  assert.equal(resolveModelConfig("build", "claude", {}, nonEmptyEnv).model, "claude-env-wins-9");
  assert.equal(resolveStageRoleDefaults(nonEmptyEnv).ralph.executor.model, "claude-env-wins-9");
  process.env.CLAUDE_COMPANION_MODEL = "claude-env-wins-9";
  const envWinsRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
  });
  await mod.tools.route_wave.run({ run_id: envWinsRun.run_id, candidates: [{ task_id: "T-1" }] });
  const envWinsAssign = mod.tools.assign_lane_iteration.run({ run_id: envWinsRun.run_id, task_id: "T-1" });
  assert.equal(envWinsAssign.execution.model, "claude-env-wins-9");
  assert.match(envWinsAssign.command, /'?--executor-model'?\s+'?claude-env-wins-9'?/);
  await mod.tools.close_impl_run.run({ run_id: envWinsRun.run_id, outcome: "aborted", reason: "done" });

  // 8b. Empty env var ("") yields null (CLI own default) identically in CLI and build creation
  const emptyEnv = { SPEC_WORKFLOW_SETTINGS: provOnlySettings, CLAUDE_COMPANION_MODEL: "" };
  assert.equal(resolveModelConfig("build", "claude", {}, emptyEnv).model, null);
  assert.equal(resolveStageRoleDefaults(emptyEnv).ralph.executor.model, null);
  assert.equal(resolveStageRoleDefaults(emptyEnv).ralph.executor.explicit_model, false);
  process.env.CLAUDE_COMPANION_MODEL = "";
  const emptyEnvRun = await mod.tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: process.env.PATH || "/usr/bin:/bin",
    routing: "off",
  });
  assert.equal(emptyEnvRun.executor_model ?? null, null);
  await mod.tools.route_wave.run({ run_id: emptyEnvRun.run_id, candidates: [{ task_id: "T-1" }] });
  const emptyEnvAssign = mod.tools.assign_lane_iteration.run({ run_id: emptyEnvRun.run_id, task_id: "T-1" });
  assert.equal(emptyEnvAssign.execution.model, null);
  assert.doesNotMatch(emptyEnvAssign.command, /--executor-model/);
  await mod.tools.close_impl_run.run({ run_id: emptyEnvRun.run_id, outcome: "aborted", reason: "done" });
});

test("malformed settings.json does not break companions or decider while resolveModelConfig respects provider matching", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "models-tolerant-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. Broken JSON settings file: codex-companion --help and bin/decider.mjs still load using catalog defaults
  const brokenJson = path.join(dir, "broken.json");
  fs.writeFileSync(brokenJson, '{"auto": true');
  const compHelp = spawnSync(
    process.execPath,
    [path.join(RT, "companions", "codex", "2.1.0", "scripts", "codex-companion.mjs"), "--help"],
    { env: { ...process.env, SPEC_WORKFLOW_SETTINGS: brokenJson }, encoding: "utf8" },
  );
  assert.equal(compHelp.status, 0, compHelp.stderr);
  assert.match(compHelp.stdout, /Effort levels:.*max/);

  // 2. Unrelated invalid stage_models.ralph.executor.provider ("muse") must not break bin/decider.mjs import
  const badExecSettings = path.join(dir, "bad-exec.json");
  fs.writeFileSync(badExecSettings, JSON.stringify({
    stage_models: { ralph: { executor: { provider: "muse", model: "muse-wonder-1.0" } } },
  }));
  const decLoad = spawnSync(
    process.execPath,
    ["-e", `import(${JSON.stringify(path.join(RT, "bin", "decider.mjs"))}).then((m) => process.stdout.write(m.DECIDER_MODEL))`],
    { env: { ...process.env, SPEC_WORKFLOW_SETTINGS: badExecSettings }, encoding: "utf8" },
  );
  assert.equal(decLoad.status, 0, decLoad.stderr);
  assert.ok(decLoad.stdout.trim().length > 0);
  // Strict settings validation still refuses the broken file
  assert.throws(() => resolveStageRoleDefaults({ SPEC_WORKFLOW_SETTINGS: badExecSettings }), /executor\.provider/);

  // 3. resolveModelConfig respects requested provider for light, decider, and visual
  const cleanEnv = { SPEC_WORKFLOW_SETTINGS: path.join(dir, "none.json"), SPEC_WORKFLOW_VISUAL_MODEL: "gpt-custom-terra-9" };
  assert.equal(resolveModelConfig("light", "codex", {}, cleanEnv).model, "gpt-6-luna");
  assert.equal(resolveModelConfig("light", "claude", {}, cleanEnv).model, "claude-sonnet-5-6");
  assert.equal(resolveModelConfig("visual", "codex", {}, cleanEnv).model, "gpt-custom-terra-9");
  assert.equal(resolveModelConfig("visual", "claude", {}, cleanEnv).model, "claude-sonnet-5-6");

  // 4. validateModelsCatalog requires stages.light, stages.decider, and decider.provider === "claude"
  const noLight = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  delete noLight.stages.light;
  const noLightPath = path.join(dir, "no-light.json");
  fs.writeFileSync(noLightPath, JSON.stringify(noLight, null, 2));
  assert.throws(() => loadModelsCatalog({ SPEC_WORKFLOW_MODELS: noLightPath }), /stages\.light/);

  const badDecProv = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  badDecProv.stages.decider.provider = "codex";
  const badDecPath = path.join(dir, "bad-dec-prov.json");
  fs.writeFileSync(badDecPath, JSON.stringify(badDecProv, null, 2));
  assert.throws(() => loadModelsCatalog({ SPEC_WORKFLOW_MODELS: badDecPath }), /stages\.decider\.provider must be "claude"/);
});

test("runtime catalog/settings validation rejects malformed models.json, invalid gate_lanes, and quotes decider shell args", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "models-validate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Malformed models.json
  const badCat = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  badCat.stages.decider.effort = "turbo-invalid";
  const badCatPath = path.join(dir, "bad-models.json");
  fs.writeFileSync(badCatPath, JSON.stringify(badCat, null, 2));
  assert.throws(() => loadModelsCatalog({ SPEC_WORKFLOW_MODELS: badCatPath }), /stages\.decider\.effort/);

  // Invalid gate_lanes in settings.json (duplicate lane)
  const dupGateSettings = path.join(dir, "dup-gate.json");
  fs.writeFileSync(dupGateSettings, JSON.stringify({
    stage_models: {
      ralph: {
        gate_lanes: [
          { lane: "codex", role: "verify" },
          { lane: "codex", role: "discover" },
        ],
      },
    },
  }));
  assert.throws(() => resolveStageRoleDefaults({ SPEC_WORKFLOW_SETTINGS: dupGateSettings }), /listed twice/);

  // Invalid gate_lanes in settings.json (all-attack roster)
  const attackOnlySettings = path.join(dir, "attack-only.json");
  fs.writeFileSync(attackOnlySettings, JSON.stringify({
    stage_models: {
      ralph: {
        gate_lanes: [
          { lane: "codex-attack", role: "attack" },
          { lane: "grok-attack", role: "attack" },
        ],
      },
    },
  }));
  assert.throws(() => resolveStageRoleDefaults({ SPEC_WORKFLOW_SETTINGS: attackOnlySettings }), /voting lane \(verify\/discover\)/);

  // Invalid gate_lanes backup configurations rejected at settings read time (before build creation)
  const badBackupCases = [
    ["unknown backup lane", [{ lane: "codex", role: "verify", backup: "bogus-lane" }, { lane: "claude-blind", role: "discover" }], /unknown or invalid/],
    ["self backup", [{ lane: "codex", role: "verify", backup: "codex" }, { lane: "claude-blind", role: "discover" }], /cannot be the lane itself/],
    ["colliding backup", [{ lane: "codex", role: "verify", backup: "claude-blind" }, { lane: "claude-blind", role: "discover" }], /already a lane in this roster/],
    ["primary model without backup model", [{ lane: "codex", role: "verify", model: "gpt-6.2-sol", effort: "medium", backup: { lane: "muse-verify", effort: "high" } }, { lane: "claude-blind", role: "discover" }], /requires an explicit model and effort/],
  ];
  for (const [label, gateLanes, pattern] of badBackupCases) {
    const sf = path.join(dir, `bad-backup-${label.replaceAll(" ", "-")}.json`);
    fs.writeFileSync(sf, JSON.stringify({ stage_models: { ralph: { gate_lanes: gateLanes } } }));
    assert.throws(() => resolveStageRoleDefaults({ SPEC_WORKFLOW_SETTINGS: sf }), pattern, label);
  }

  // Malformed decider.model with shell metacharacters is rejected at catalog validation
  const metaCat = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  metaCat.stages.decider.model = "claude-meta;touch /tmp/pwn";
  const metaCatPath = path.join(dir, "meta-models.json");
  fs.writeFileSync(metaCatPath, JSON.stringify(metaCat, null, 2));
  assert.throws(() => loadModelsCatalog({ SPEC_WORKFLOW_MODELS: metaCatPath }), /must be a valid model id/);

  // Defense-in-depth: decider.defaultTemplate shell-quotes dynamic args (such as budgetUsd) via shq
  const { defaultTemplate, shq } = await import(`../bin/decider.mjs?shellquote=${Date.now()}`);
  assert.equal(shq("claude-meta;touch /tmp/pwn"), "'claude-meta;touch /tmp/pwn'");
  const tmpl = defaultTemplate({ budgetUsd: "5;touch /tmp/pwn" });
  assert.match(tmpl, /--max-budget-usd '5;touch \/tmp\/pwn'/);
});
