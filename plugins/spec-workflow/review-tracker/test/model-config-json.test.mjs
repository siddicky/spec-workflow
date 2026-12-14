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
  assert.deepEqual(cat.stages.build.executor, { provider: "claude", model: "claude-sonnet-5-5" });
  assert.deepEqual(cat.stages.build.attester, { provider: "codex", model: "gpt-6.2-sol" });
  assert.deepEqual(cat.stages.build.visual, { provider: "codex", model: "gpt-6.1-terra" });
  assert.equal(cat.stages.light.model, "gpt-6-luna");
  assert.equal(advisorModelFor("claude", {}), "claude-opus-5-5");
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
