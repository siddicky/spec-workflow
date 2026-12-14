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
