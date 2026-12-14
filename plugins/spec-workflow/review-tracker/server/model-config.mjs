// JSON-driven model catalog loader (server/models.json + operator settings.json overrides).
// Zero model IDs or effort arrays are hardcoded in JS: every provider default, effort list,
// effort-suffixed family rule, stage/role preset, advisor, decider, and guidance profile lives in JSON.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MODELS_JSON_PATH = path.join(HERE, "models.json");
const MODEL_ID_RE = /^[a-z0-9_.:/-]{1,100}$/i;
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

let cachedCatalog = null;
let cachedCatalogPath = null;
let cachedCatalogMtime = null;

function catalogPath(env = process.env) {
  const override = env?.SPEC_WORKFLOW_MODELS?.trim();
  return override ? path.resolve(override) : MODELS_JSON_PATH;
}

export function loadModelsCatalog(env = process.env) {
  const file = catalogPath(env);
  const mtime = fs.statSync(file).mtimeMs;
  if (cachedCatalog && cachedCatalogPath === file && cachedCatalogMtime === mtime) return cachedCatalog;
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.providers || !parsed.stages) {
    throw new Error(`invalid models catalog at ${file}`);
  }
  cachedCatalog = parsed;
  cachedCatalogPath = file;
  cachedCatalogMtime = mtime;
  return parsed;
}

export function settingsPath(env = process.env) {
  const override = env?.SPEC_WORKFLOW_SETTINGS?.trim();
  if (override) return path.resolve(override);
  const base = env?.XDG_CONFIG_HOME?.trim() || path.join(env?.HOME || os.homedir(), ".config");
  return path.join(base, "spec-workflow", "settings.json");
}

function readOperatorSettings(env = process.env) {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(env), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function vendorEfforts(env = process.env) {
  const cat = loadModelsCatalog(env);
  return Object.fromEntries(
    Object.entries(cat.providers).map(([provider, cfg]) => [provider, [...(cfg.efforts ?? [])]]),
  );
}

export function providerEffortError(laneId, effort, env = process.env) {
  const cli = String(laneId).split("-")[0];
  const ok = loadModelsCatalog(env).providers?.[cli]?.efforts;
  if (!Array.isArray(ok)) return `unknown lane CLI "${cli}"`;
  if (typeof effort !== "string" || !ok.includes(effort)) return `effort for ${laneId} must be one of ${ok.join("|")}`;
  return null;
}

export function effortSuffixedFamilies(vendor, env = process.env) {
  const fams = loadModelsCatalog(env).providers?.[vendor]?.effort_suffixed_families;
  return fams && typeof fams === "object" && !Array.isArray(fams) ? fams : {};
}

// Match a configured model ID against any effort-suffixed family declared in models.json for `vendor`.
// Returns { family, allowed, suffixEffort } or null.
export function matchEffortSuffixedFamily(vendor, model, env = process.env) {
  if (typeof model !== "string" || !model) return null;
  const fams = effortSuffixedFamilies(vendor, env);
  for (const [family, allowed] of Object.entries(fams)) {
    if (!Array.isArray(allowed) || !allowed.length) continue;
    if (model === family) return { family, allowed, suffixEffort: null };
    if (model.startsWith(`${family}-`)) {
      const suffix = model.slice(family.length + 1);
      if (allowed.includes(suffix)) return { family, allowed, suffixEffort: suffix };
    }
  }
  return null;
}

export function normalizeModelFamily(vendor, model, env = process.env) {
  if (typeof model !== "string" || !model) return null;
  const hit = matchEffortSuffixedFamily(vendor, model, env);
  return hit ? hit.family : model;
}

function clampEffortToAllowed(requested, allowed) {
  if (allowed.includes(requested)) return requested;
  const reqIdx = EFFORT_ORDER.indexOf(requested);
  if (reqIdx < 0) return allowed[0];
  // Prefer the closest supported effort at or below requested; if requested is lower than all allowed, pick the lowest allowed.
  let bestBelow = null;
  let bestAbove = null;
  for (const a of allowed) {
    const idx = EFFORT_ORDER.indexOf(a);
    if (idx < 0) continue;
    if (idx <= reqIdx) bestBelow = a;
    else if (bestAbove === null) bestAbove = a;
  }
  return bestBelow ?? bestAbove ?? allowed[0];
}

// Resolve (vendor, configuredModel, effort) into the concrete CLI { model, effort } pair.
// Never changes vendor or model family. For providers with JSON-declared effort_suffixed_families
// (e.g. agy Gemini families), synchronizes the suffix within that exact family.
export function resolveModelForEffort(vendor, model, effort = null, env = process.env) {
  if (!model) return { model: model ?? null, effort: effort ?? null };
  const hit = matchEffortSuffixedFamily(vendor, model, env);
  if (!hit) return { model, effort: effort ?? null };
  const defaultEff = loadModelsCatalog(env).providers?.[vendor]?.default_build_effort ?? hit.allowed[0];
  const target = effort ?? hit.suffixEffort ?? defaultEff;
  const clamped = clampEffortToAllowed(target, hit.allowed);
  return {
    model: `${hit.family}-${clamped}`,
    effort: effort !== null && effort !== undefined ? clamped : null,
  };
}

export function modelFamilyEffortError(modelKey, effort, env = process.env) {
  const cat = loadModelsCatalog(env);
  for (const [provider, cfg] of Object.entries(cat.providers)) {
    const fams = cfg.effort_suffixed_families ?? {};
    if (Object.hasOwn(fams, modelKey)) {
      const allowed = fams[modelKey];
      if (typeof effort !== "string" || !allowed.includes(effort)) {
        return `effort for ${modelKey} (${provider}) must be one of ${allowed.join("|")}`;
      }
      return null;
    }
  }
  // Check whether any provider prefix in models.json matches; otherwise validate against all known efforts.
  const inferred = inferVendorForModel(modelKey, env);
  if (inferred) return providerEffortError(inferred, effort, env);
  const all = new Set(Object.values(cat.providers).flatMap((p) => p.efforts ?? []));
  if (typeof effort !== "string" || !all.has(effort)) {
    return `effort for ${modelKey} must be a valid effort level`;
  }
  return null;
}

export function inferVendorForModel(modelKey, env = process.env) {
  if (typeof modelKey !== "string" || !modelKey) return null;
  const cat = loadModelsCatalog(env);
  for (const [provider, cfg] of Object.entries(cat.providers)) {
    if (cfg.default_model === modelKey || cfg.advisor_model === modelKey) return provider;
    if (Object.hasOwn(cfg.effort_suffixed_families ?? {}, modelKey)) return provider;
    if (matchEffortSuffixedFamily(provider, modelKey, env)) return provider;
  }
  for (const stage of Object.values(cat.stages ?? {})) {
    for (const [provider, m] of Object.entries(stage.providers ?? {})) {
      if (m === modelKey || normalizeModelFamily(provider, m, env) === modelKey) return provider;
    }
    for (const role of ["executor", "attester", "visual"]) {
      if (stage[role]?.model === modelKey) return stage[role].provider;
    }
    if (stage.model === modelKey && stage.provider) return stage.provider;
    if (stage.subagent_model === modelKey && stage.provider) return stage.provider;
  }
  if (/^claude-/i.test(modelKey)) return "claude";
  if (/^gpt-/i.test(modelKey)) return "codex";
  if (/^gemini-/i.test(modelKey)) return "agy";
  if (/^muse-/i.test(modelKey)) return "muse";
  if (/^grok-/i.test(modelKey)) return "grok";
  return null;
}

export function buildEffortMap(env = process.env) {
  const cat = loadModelsCatalog(env);
  return Object.fromEntries(
    Object.entries(cat.providers).map(([provider, cfg]) => [provider, cfg.default_build_effort]),
  );
}

export function advisorModelFor(vendor, env = process.env) {
  return loadModelsCatalog(env).providers?.[vendor]?.advisor_model ?? null;
}

export function deciderConfig(env = process.env) {
  const cat = loadModelsCatalog(env);
  const op = readOperatorSettings(env)?.stage_models?.decider ?? {};
  const base = cat.stages.decider ?? {};
  return {
    provider: op.provider ?? base.provider,
    model: op.model ?? base.model,
    effort: op.effort ?? base.effort,
    subagent_model: op.subagent_model ?? base.subagent_model,
  };
}

export function lightConfig(env = process.env) {
  const cat = loadModelsCatalog(env);
  const op = readOperatorSettings(env)?.stage_models?.light ?? {};
  const base = cat.stages.light ?? {};
  return {
    provider: op.provider ?? base.provider,
    model: op.model ?? base.model,
    effort: op.effort ?? base.effort,
  };
}

export function guidanceProfileFor(vendor, model, env = process.env) {
  const profiles = loadModelsCatalog(env).guidance_profiles ?? {};
  if (!vendor || !model) return "";
  if (Object.hasOwn(profiles, `${vendor}/${model}`)) return profiles[`${vendor}/${model}`];
  const fam = normalizeModelFamily(vendor, model, env);
  if (fam && Object.hasOwn(profiles, `${vendor}/${fam}`)) return profiles[`${vendor}/${fam}`];
  return "";
}

export function companionProviderConfig(provider, env = process.env) {
  const cat = loadModelsCatalog(env);
  const cfg = cat.providers?.[provider];
  if (!cfg) throw new Error(`unknown provider ${provider}`);
  const op = readOperatorSettings(env)?.stage_models;
  const stageFallback = op?.ralph?.providers?.[provider] ?? cat.stages?.build?.providers?.[provider] ?? cfg.default_model;
  const envVal = env?.[cfg.env_var];
  const rawModel = envVal === "" ? "" : (envVal?.trim() || stageFallback);
  const resolved = rawModel ? resolveModelForEffort(provider, rawModel, null, env).model : "";
  return {
    envVar: cfg.env_var,
    defaultModel: resolved,
    efforts: [...(cfg.efforts ?? [])],
    aliases: new Map(Object.entries(cfg.aliases ?? {})),
  };
}

// A build's model for a provider: an env value that is exactly "" means the companion CLI's own default (null, so the
// executor launch carries no --model); unset or whitespace-only means the JSON fallback.
function buildModel(env, provider, fallback) {
  const key = loadModelsCatalog(env).providers?.[provider]?.env_var;
  if (key && env[key] === "") return null;
  const chosen = (key ? env[key]?.trim() : null) || fallback;
  return chosen ? resolveModelForEffort(provider, chosen, null, env).model : null;
}

export function resolveStageRoleDefaults(env = process.env) {
  const cat = loadModelsCatalog(env);
  const op = readOperatorSettings(env)?.stage_models ?? {};
  const planProviders = {
    ...(cat.stages?.plan?.providers ?? {}),
    ...(op.ralplan ?? {}),
  };
  const buildBase = cat.stages?.build ?? {};
  const buildOp = op.ralph ?? {};
  const buildProviders = {
    ...(buildBase.providers ?? {}),
    ...(buildOp.providers ?? {}),
  };
  const executor = {
    provider: buildOp.executor?.provider ?? buildBase.executor?.provider,
    model: buildOp.executor?.model ?? (buildOp.executor?.provider ? buildProviders[buildOp.executor.provider] : buildBase.executor?.model),
  };
  const attester = {
    provider: buildOp.attester?.provider ?? buildBase.attester?.provider,
    model: buildOp.attester?.model ?? (buildOp.attester?.provider ? buildProviders[buildOp.attester.provider] : buildBase.attester?.model),
  };
  const visual = {
    provider: buildOp.visual?.provider ?? buildBase.visual?.provider ?? cat.stages?.visual?.default_provider,
    model: buildOp.visual?.model ?? buildBase.visual?.model ?? cat.stages?.visual?.providers?.[buildOp.visual?.provider ?? buildBase.visual?.provider ?? cat.stages?.visual?.default_provider],
  };
  const gateLanes = Array.isArray(buildOp.gate_lanes) && buildOp.gate_lanes.length >= 2
    ? structuredClone(buildOp.gate_lanes)
    : structuredClone(buildBase.gate_lanes ?? []);
  const legacyGateLanes = structuredClone(buildBase.legacy_gate_lanes ?? []);
  const crossVendorOrder = [...(buildBase.cross_vendor_fallback_order ?? ["codex", "claude", "agy"])];
  return {
    ralplan: planProviders,
    ralph: {
      providers: buildProviders,
      executor,
      attester,
      visual,
      gate_lanes: gateLanes,
      legacy_gate_lanes: legacyGateLanes,
      cross_vendor_fallback_order: crossVendorOrder,
    },
  };
}

export function modelDefaults(env = process.env) {
  const cat = loadModelsCatalog(env);
  const roles = resolveStageRoleDefaults(env);
  return Object.fromEntries(
    Object.entries(cat.providers).map(([provider, cfg]) => [
      provider,
      buildModel(env, provider, roles.ralph.providers[provider] ?? cfg.default_model),
    ]),
  );
}

export function resolveModelConfig(stage, provider, overrides = {}, env = process.env) {
  const cat = loadModelsCatalog(env);
  if (!Object.hasOwn(cat.stages, stage)) throw new Error(`unknown model stage ${stage}`);
  const stageCfg = cat.stages[stage];
  const resolvedProvider = provider ?? stageCfg.default_provider ?? stageCfg.provider;
  if (!resolvedProvider || !Object.hasOwn(cat.providers, resolvedProvider)) {
    throw new Error(`unknown provider ${resolvedProvider}`);
  }
  const provCfg = cat.providers[resolvedProvider];
  const op = readOperatorSettings(env)?.stage_models ?? {};
  let stageModel = null;
  if (stage === "plan") stageModel = op.ralplan?.[resolvedProvider] ?? stageCfg.providers?.[resolvedProvider];
  else if (stage === "build") stageModel = op.ralph?.providers?.[resolvedProvider] ?? stageCfg.providers?.[resolvedProvider];
  else if (stage === "visual") {
    stageModel = (op.ralph?.visual?.provider === resolvedProvider ? op.ralph.visual.model : null) ?? stageCfg.providers?.[resolvedProvider];
  } else if (stage === "light") stageModel = stageCfg.model;
  else if (stage === "decider") stageModel = op.decider?.model ?? stageCfg.model;
  else stageModel = stageCfg.providers?.[resolvedProvider];

  const fallback = stageModel || provCfg.default_model;
  const effort = overrides.effort ?? (stage === "build" ? null : (stageCfg.default_effort ?? stageCfg.effort ?? "high"));
  if (effort !== null) {
    const err = providerEffortError(resolvedProvider, effort, env);
    if (err) throw new Error(err);
  }
  const key = provCfg.env_var;
  let rawModel;
  if (overrides.model !== undefined) {
    rawModel = overrides.model;
  } else if (stage === "build") {
    rawModel = env[key] === "" ? null : env[key]?.trim() || fallback;
  } else {
    rawModel = env[key]?.trim() || fallback;
  }
  if (!(stage === "build" && rawModel === null) && (typeof rawModel !== "string" || !MODEL_ID_RE.test(rawModel))) {
    throw new Error(`invalid ${resolvedProvider} model id`);
  }
  const synced = rawModel === null ? { model: null, effort } : resolveModelForEffort(resolvedProvider, rawModel, effort, env);
  return { policy: "model-config-v1", provider: resolvedProvider, model: synced.model, effort: synced.effort };
}
