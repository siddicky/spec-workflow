// JSON-driven model catalog loader (server/models.json + operator settings.json overrides).
// Zero model IDs or effort arrays are hardcoded in JS: every provider default, effort list,
// effort-suffixed family rule, stage/role preset, advisor, decider, and guidance profile lives in JSON.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MODELS_JSON_PATH = path.join(HERE, "models.json");
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
export const EFFORT_ORDER = Object.freeze(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const GATE_ROLES = Object.freeze(["verify", "discover", "attack"]);
export const EXECUTOR_PROVIDERS = Object.freeze(["claude", "codex", "agy", "muse"]);
export const VISUAL_PROVIDERS = Object.freeze(["claude", "codex", "agy"]);
const ENV_VAR_RE = /^[A-Z][A-Z0-9_]{0,80}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const laneBase = (name) => String(name).split("-")[0];

export function effortRank(effort) {
  return EFFORT_ORDER.indexOf(effort);
}

let cachedCatalog = null;
let cachedCatalogPath = null;
let cachedCatalogMtime = null;

function catalogPath(env = process.env) {
  const override = env?.SPEC_WORKFLOW_MODELS?.trim();
  return override ? path.resolve(override) : MODELS_JSON_PATH;
}

function assertModelId(v, where) {
  if (typeof v !== "string" || !MODEL_ID_RE.test(v) || v === "default") {
    throw new Error(`${where}: ${JSON.stringify(v)} must be a valid model id (not "default")`);
  }
  return v;
}

function assertProviderEffort(cat, laneId, effort, where) {
  const cli = laneBase(laneId);
  const ok = cat.providers?.[cli]?.efforts;
  if (!Array.isArray(ok)) throw new Error(`${where}: unknown lane CLI "${cli}"`);
  if (typeof effort !== "string" || !ok.includes(effort)) {
    throw new Error(`${where}: effort for ${laneId} must be one of ${ok.join("|")}`);
  }
  return effort;
}

function validateGateBackup(raw, primary, primaryHasModel, cat, where) {
  const item = typeof raw === "string" ? { lane: raw } : raw;
  if (!isObj(item)) throw new Error(`${where}: backup for ${primary} must be a lane id or {lane, ...}`);
  const knownProviders = Object.keys(cat.providers);
  if (typeof item.lane !== "string" || !/^[a-z]+(-[a-z0-9]{1,24})?$/.test(item.lane) || !knownProviders.includes(laneBase(item.lane))) {
    throw new Error(`${where}: backup lane ${JSON.stringify(item.lane)} for ${primary} is unknown or invalid`);
  }
  if (item.lane === primary) throw new Error(`${where}: backup for ${primary} cannot be the lane itself`);
  const out = { lane: item.lane };
  if (item.model !== undefined) {
    out.model = assertModelId(item.model, `${where}.model`);
    if (item.effort === undefined) throw new Error(`${where}: backup model for ${item.lane} requires explicit effort`);
  }
  if (item.effort !== undefined) out.effort = assertProviderEffort(cat, item.lane, item.effort, `${where}.effort`);
  if (item.timeout_sec !== undefined) {
    if (!Number.isInteger(item.timeout_sec) || item.timeout_sec < 60) throw new Error(`${where}.timeout_sec must be an integer >= 60`);
    out.timeout_sec = item.timeout_sec;
  }
  if (item.idle_timeout_sec !== undefined) {
    if (!Number.isInteger(item.idle_timeout_sec) || item.idle_timeout_sec < 60) throw new Error(`${where}.idle_timeout_sec must be an integer >= 60`);
    out.idle_timeout_sec = item.idle_timeout_sec;
  }
  if (primaryHasModel && !out.model) {
    throw new Error(`${where}: backup for ${primary} requires an explicit model and effort`);
  }
  return out;
}

export function validateGateLanesList(raw, cat, where = "gate_lanes", { requireModelEffort = false } = {}) {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error(`${where} must be an array of at least two lanes`);
  }
  const knownProviders = Object.keys(cat.providers);
  const seen = new Set();
  const out = raw.map((g, i) => {
    const p = `${where}[${i}]`;
    if (!isObj(g)) throw new Error(`${p} must be an object`);
    if (typeof g.lane !== "string" || !/^[a-z]+(-[a-z0-9]{1,24})?$/.test(g.lane) || !knownProviders.includes(laneBase(g.lane))) {
      throw new Error(`${p}.lane: unknown or invalid lane id ${JSON.stringify(g.lane)}`);
    }
    if (seen.has(g.lane)) throw new Error(`${where}: lane "${g.lane}" listed twice`);
    seen.add(g.lane);
    if (!GATE_ROLES.includes(g.role)) {
      throw new Error(`${p}.role: ${JSON.stringify(g.role)} must be one of ${GATE_ROLES.join("|")}`);
    }
    const entry = { lane: g.lane, role: g.role };
    if (g.lens !== undefined) {
      if (typeof g.lens !== "string" || !g.lens.trim() || g.lens.length > 300) throw new Error(`${p}.lens must be a non-empty string (<= 300 chars)`);
      entry.lens = g.lens;
    }
    if (g.model !== undefined) {
      entry.model = assertModelId(g.model, `${p}.model (${g.lane})`);
      if (requireModelEffort && g.effort === undefined) {
        throw new Error(`${where}: model for ${g.lane} requires explicit effort`);
      }
    }
    if (g.effort !== undefined) entry.effort = assertProviderEffort(cat, g.lane, g.effort, `${p}.effort`);
    if (g.light_effort !== undefined) {
      if (g.role !== "verify") throw new Error(`${p}.light_effort applies only to verify lanes`);
      entry.light_effort = assertProviderEffort(cat, g.lane, g.light_effort, `${p}.light_effort`);
    }
    if (g.timeout_sec !== undefined) {
      if (!Number.isInteger(g.timeout_sec) || g.timeout_sec < 60) throw new Error(`${p}.timeout_sec must be an integer >= 60`);
      entry.timeout_sec = g.timeout_sec;
    }
    if (g.idle_timeout_sec !== undefined) {
      if (!Number.isInteger(g.idle_timeout_sec) || g.idle_timeout_sec < 60) throw new Error(`${p}.idle_timeout_sec must be an integer >= 60`);
      entry.idle_timeout_sec = g.idle_timeout_sec;
    }
    if (g.backup !== undefined) {
      entry.backup = validateGateBackup(g.backup, g.lane, entry.model !== undefined, cat, `${p}.backup`);
    }
    return entry;
  });
  for (const entry of out) {
    if (entry.backup && seen.has(entry.backup.lane)) {
      throw new Error(`${where}: backup ${entry.backup.lane} for ${entry.lane} is already a lane in this roster`);
    }
  }
  if (!out.some((g) => g.role !== "attack")) {
    throw new Error(`${where} needs at least one voting lane (verify/discover)`);
  }
  return out;
}

export function validateModelsCatalog(parsed, file) {
  if (!isObj(parsed) || !isObj(parsed.providers) || !isObj(parsed.stages)) {
    throw new Error(`invalid models catalog at ${file}: providers and stages objects are required`);
  }
  const providerNames = Object.keys(parsed.providers);
  if (!providerNames.length) throw new Error(`invalid models catalog at ${file}: providers must not be empty`);
  for (const [prov, cfg] of Object.entries(parsed.providers)) {
    const p = `models.json providers.${prov}`;
    if (!isObj(cfg)) throw new Error(`${p} must be an object`);
    if (typeof cfg.env_var !== "string" || !ENV_VAR_RE.test(cfg.env_var)) throw new Error(`${p}.env_var must be a valid env var name`);
    assertModelId(cfg.default_model, `${p}.default_model`);
    if (!Array.isArray(cfg.efforts) || !cfg.efforts.length || !cfg.efforts.every((e) => typeof e === "string" && EFFORT_ORDER.includes(e))) {
      throw new Error(`${p}.efforts must be a non-empty list of valid effort levels`);
    }
    if (typeof cfg.default_build_effort !== "string" || !cfg.efforts.includes(cfg.default_build_effort)) {
      throw new Error(`${p}.default_build_effort must be in ${p}.efforts`);
    }
    if (cfg.advisor_model !== undefined && cfg.advisor_model !== null) {
      assertModelId(cfg.advisor_model, `${p}.advisor_model`);
    }
    if (cfg.effort_suffixed_families !== undefined) {
      if (!isObj(cfg.effort_suffixed_families)) throw new Error(`${p}.effort_suffixed_families must be an object`);
      for (const [fam, allowed] of Object.entries(cfg.effort_suffixed_families)) {
        assertModelId(fam, `${p}.effort_suffixed_families key`);
        if (!Array.isArray(allowed) || !allowed.length || !allowed.every((e) => cfg.efforts.includes(e))) {
          throw new Error(`${p}.effort_suffixed_families.${fam} must list efforts supported by ${prov}`);
        }
      }
    }
  }
  if (parsed.stages.build?.gate_lanes !== undefined) {
    validateGateLanesList(parsed.stages.build.gate_lanes, parsed, "models.json stages.build.gate_lanes");
  }
  if (parsed.stages.build?.legacy_gate_lanes !== undefined) {
    validateGateLanesList(parsed.stages.build.legacy_gate_lanes, parsed, "models.json stages.build.legacy_gate_lanes");
  }
  for (const key of ["decider", "light", "health"]) {
    const st = parsed.stages[key];
    if (!isObj(st)) throw new Error(`models.json stages.${key} must be an object`);
    if (key === "decider" && st.provider !== "claude") {
      throw new Error(`models.json stages.decider.provider must be "claude" (got ${JSON.stringify(st.provider)})`);
    }
    if (!providerNames.includes(st.provider)) throw new Error(`models.json stages.${key}.provider unknown`);
    assertModelId(st.model, `models.json stages.${key}.model`);
    assertProviderEffort(parsed, st.provider, st.effort, `models.json stages.${key}.effort`);
    if (key === "decider") assertModelId(st.subagent_model, "models.json stages.decider.subagent_model");
  }
  return parsed;
}

// The model a high-tier executor assignment runs (executor_high): {model, effort}, of the executor's own vendor, at an effort that
// model takes. Throws with the reason; `where` names the setting.
export function checkExecutorHigh(raw, provider, where, env = process.env) {
  if (!isObj(raw)) throw new Error(`${where} must be { model, effort }`);
  for (const k of Object.keys(raw)) if (k !== "model" && k !== "effort") throw new Error(`${where}.${k}: is not allowed`);
  const model = assertModelId(raw.model, `${where}.model`);
  const effort = raw.effort ?? "high";
  const vendor = inferVendorForModel(model, env);
  if (vendor && vendor !== provider) throw new Error(`${where}.model: ${model} is a ${vendor} model; it must be of the executor's vendor (${provider})`);
  const err = modelFamilyEffortError(normalizeModelFamily(provider, model, env) ?? model, effort, env, provider);
  if (err) throw new Error(`${where}.effort: ${JSON.stringify(effort)} ${err}`);
  return { model, effort };
}

// The health audit's model when only a provider is named: the preset's own, else that provider's build model.
export function healthModelFor(provider, cat) {
  const base = cat.stages?.health;
  return provider === base?.provider ? base.model : (cat.stages?.build?.providers?.[provider] ?? cat.providers[provider]?.default_model);
}

export function validateStageModels(raw, cat) {
  if (!isObj(raw)) throw new Error("stage_models must be a JSON object");
  const knownProviders = Object.keys(cat.providers);
  const allowedTop = ["ralplan", "ralph", "decider", "light", "health"];
  for (const k of Object.keys(raw)) {
    if (!allowedTop.includes(k)) throw new Error(`stage_models.${k}: is not allowed (expected ${allowedTop.join("|")})`);
  }
  const out = {};
  if (raw.ralplan !== undefined) {
    if (!isObj(raw.ralplan)) throw new Error("stage_models.ralplan must be a JSON object");
    out.ralplan = {};
    for (const [prov, model] of Object.entries(raw.ralplan)) {
      if (!knownProviders.includes(prov)) throw new Error(`stage_models.ralplan.${prov}: unknown provider (expected ${knownProviders.join("|")})`);
      out.ralplan[prov] = assertModelId(model, `stage_models.ralplan.${prov}`);
    }
  }
  if (raw.ralph !== undefined) {
    if (!isObj(raw.ralph)) throw new Error("stage_models.ralph must be a JSON object");
    const allowedRalph = ["providers", "executor", "attester", "visual", "gate_lanes"];
    for (const k of Object.keys(raw.ralph)) {
      if (!allowedRalph.includes(k)) throw new Error(`stage_models.ralph.${k}: is not allowed (expected ${allowedRalph.join("|")})`);
    }
    const r = {};
    if (raw.ralph.providers !== undefined) {
      if (!isObj(raw.ralph.providers)) throw new Error("stage_models.ralph.providers must be a JSON object");
      r.providers = {};
      for (const [prov, model] of Object.entries(raw.ralph.providers)) {
        if (!knownProviders.includes(prov)) throw new Error(`stage_models.ralph.providers.${prov}: unknown provider`);
        r.providers[prov] = assertModelId(model, `stage_models.ralph.providers.${prov}`);
      }
    }
    for (const role of ["executor", "attester", "visual"]) {
      if (raw.ralph[role] === undefined) continue;
      const spec = raw.ralph[role];
      if (!isObj(spec)) throw new Error(`stage_models.ralph.${role} must be { provider, model }`);
      for (const k of Object.keys(spec)) {
        if (k !== "provider" && k !== "model" && !(role === "executor" && k === "high")) throw new Error(`stage_models.ralph.${role}.${k}: is not allowed`);
      }
      const allowedProviders = role === "visual" ? VISUAL_PROVIDERS : EXECUTOR_PROVIDERS;
      if (!allowedProviders.includes(spec.provider)) {
        throw new Error(`stage_models.ralph.${role}.provider: ${JSON.stringify(spec.provider)} must be one of ${allowedProviders.join("|")}`);
      }
      const fallbackModel = role === "visual"
        ? (cat.stages?.visual?.providers?.[spec.provider] ?? cat.stages?.build?.providers?.[spec.provider] ?? cat.providers[spec.provider]?.default_model)
        : (cat.stages?.build?.providers?.[spec.provider] ?? cat.providers[spec.provider]?.default_model);
      const model = spec.model !== undefined ? assertModelId(spec.model, `stage_models.ralph.${role}.model`) : fallbackModel;
      r[role] = { provider: spec.provider, model };
      if (role === "executor" && spec.high !== undefined) r[role].high = checkExecutorHigh(spec.high, spec.provider, "stage_models.ralph.executor.high");
    }
    if (raw.ralph.gate_lanes !== undefined) {
      r.gate_lanes = validateGateLanesList(raw.ralph.gate_lanes, cat, "stage_models.ralph.gate_lanes");
    }
    out.ralph = r;
  }
  for (const key of ["decider", "light", "health"]) {
    if (raw[key] === undefined) continue;
    const spec = raw[key];
    if (!isObj(spec)) throw new Error(`stage_models.${key} must be an object`);
    const allowed = key === "decider" ? ["provider", "model", "effort", "subagent_model"] : ["provider", "model", "effort"];
    for (const k of Object.keys(spec)) {
      if (!allowed.includes(k)) throw new Error(`stage_models.${key}.${k}: is not allowed`);
    }
    const entry = {};
    const prov = spec.provider ?? cat.stages?.[key]?.provider;
    if (spec.provider !== undefined) {
      if (key === "decider" && spec.provider !== "claude") {
        throw new Error(`stage_models.decider.provider must be "claude" (got ${JSON.stringify(spec.provider)})`);
      }
      if (!knownProviders.includes(spec.provider)) throw new Error(`stage_models.${key}.provider: unknown provider ${JSON.stringify(spec.provider)}`);
      entry.provider = spec.provider;
    }
    if (spec.model !== undefined) entry.model = assertModelId(spec.model, `stage_models.${key}.model`);
    else if (key === "health" && spec.provider !== undefined) entry.model = healthModelFor(spec.provider, cat);
    if (spec.effort !== undefined) entry.effort = assertProviderEffort(cat, prov, spec.effort, `stage_models.${key}.effort`);
    if (spec.subagent_model !== undefined) entry.subagent_model = assertModelId(spec.subagent_model, `stage_models.${key}.subagent_model`);
    out[key] = entry;
  }
  return out;
}

export function loadModelsCatalog(env = process.env) {
  const file = catalogPath(env);
  const mtime = fs.statSync(file).mtimeMs;
  if (cachedCatalog && cachedCatalogPath === file && cachedCatalogMtime === mtime) return cachedCatalog;
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  validateModelsCatalog(parsed, file);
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

function readOperatorSettings(env = process.env, cat = null, { tolerant = false } = {}) {
  const file = settingsPath(env);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return {};
    if (tolerant) {
      process.stderr.write(`model-config: ignoring unreadable settings file ${file} (${e?.code ?? e?.message})\n`);
      return {};
    }
    throw new Error(`settings file ${file} cannot be read (${e?.code ?? e?.message})`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    if (tolerant) {
      process.stderr.write(`model-config: ignoring invalid JSON in settings file ${file} (${e?.message ?? e})\n`);
      return {};
    }
    throw new Error(`settings file ${file} is not valid JSON (${e?.message ?? e})`);
  }
  if (!isObj(raw)) {
    if (tolerant) {
      process.stderr.write(`model-config: ignoring non-object settings file ${file}\n`);
      return {};
    }
    throw new Error(`settings file ${file} must hold a JSON object`);
  }
  if (raw.stage_models !== undefined) {
    const resolvedCat = cat ?? loadModelsCatalog(env);
    try {
      return { ...raw, stage_models: validateStageModels(raw.stage_models, resolvedCat) };
    } catch (e) {
      if (tolerant) {
        process.stderr.write(`model-config: ignoring invalid stage_models in ${file} (${e?.message ?? e})\n`);
        return {};
      }
      throw e;
    }
  }
  return raw;
}

// Targeted tolerant reader for a single stage_models key (e.g. decider, provider fallback) so unrelated broken keys never crash companions or decider.
function readStageModelKeyTolerant(env, cat, pickFn) {
  const file = settingsPath(env);
  try {
    const text = fs.readFileSync(file, "utf8");
    const raw = JSON.parse(text);
    if (!isObj(raw) || !isObj(raw.stage_models)) return null;
    return pickFn(raw.stage_models, cat);
  } catch (e) {
    if (e?.code !== "ENOENT") {
      process.stderr.write(`model-config: ignoring invalid settings in ${file} (${e?.message ?? e})\n`);
    }
    return null;
  }
}

export function vendorEfforts(env = process.env) {
  const cat = loadModelsCatalog(env);
  return Object.fromEntries(
    Object.entries(cat.providers).map(([provider, cfg]) => [provider, [...(cfg.efforts ?? [])]]),
  );
}

export function providerEffortError(laneId, effort, env = process.env) {
  const cli = laneBase(laneId);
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
  let bestBelow = null;
  let bestBelowIdx = -1;
  let bestAbove = null;
  let bestAboveIdx = Infinity;
  for (const a of allowed) {
    const idx = EFFORT_ORDER.indexOf(a);
    if (idx < 0) continue;
    if (idx <= reqIdx && idx > bestBelowIdx) {
      bestBelow = a;
      bestBelowIdx = idx;
    } else if (idx > reqIdx && idx < bestAboveIdx) {
      bestAbove = a;
      bestAboveIdx = idx;
    }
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

export function modelFamilyEffortError(modelKey, effort, env = process.env, explicitVendor = null) {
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
  const vendor = explicitVendor || inferVendorForModel(modelKey, env);
  if (vendor) return providerEffortError(vendor, effort, env);
  // Unrecognized model ID without a bound provider: allow only efforts supported across all providers.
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

export function deciderConfig(env = process.env, { tolerant = true } = {}) {
  const cat = loadModelsCatalog(env);
  const op = tolerant
    ? (readStageModelKeyTolerant(env, cat, (sm, c) => (sm.decider !== undefined ? validateStageModels({ decider: sm.decider }, c).decider : {})) ?? {})
    : (readOperatorSettings(env, cat)?.stage_models?.decider ?? {});
  const base = cat.stages.decider ?? {};
  const provider = op.provider ?? base.provider;
  const model = assertModelId(op.model ?? base.model, "decider.model");
  const effort = assertProviderEffort(cat, provider, op.effort ?? base.effort, "decider.effort");
  const subagent_model = assertModelId(op.subagent_model ?? base.subagent_model, "decider.subagent_model");
  return { provider, model, effort, subagent_model };
}

export function lightConfig(env = process.env, { tolerant = false } = {}) {
  const cat = loadModelsCatalog(env);
  const op = tolerant
    ? (readStageModelKeyTolerant(env, cat, (sm, c) => (sm.light !== undefined ? validateStageModels({ light: sm.light }, c).light : {})) ?? {})
    : (readOperatorSettings(env, cat)?.stage_models?.light ?? {});
  const base = cat.stages.light ?? {};
  const provider = op.provider ?? base.provider;
  const model = assertModelId(op.model ?? base.model, "light.model");
  const effort = assertProviderEffort(cat, provider, op.effort ?? base.effort, "light.effort");
  return { provider, model, effort };
}

// The lane of the cycle health audit (spec-ralph): stages.health, or the operator's stage_models.health.
export function healthConfig(env = process.env) {
  const cat = loadModelsCatalog(env);
  const op = readOperatorSettings(env, cat)?.stage_models?.health ?? {};
  const base = cat.stages.health ?? {};
  const provider = op.provider ?? base.provider;
  const model = assertModelId(op.model ?? base.model, "health.model");
  const effort = assertProviderEffort(cat, provider, op.effort ?? base.effort, "health.effort");
  return { provider, model, effort };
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
  const opModel = readStageModelKeyTolerant(env, cat, (sm) => {
    const raw = sm?.ralph?.providers?.[provider];
    return raw !== undefined ? assertModelId(raw, `stage_models.ralph.providers.${provider}`) : null;
  });
  const stageFallback = opModel ?? cat.stages?.build?.providers?.[provider] ?? cfg.default_model;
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

function buildModel(env, provider, fallback) {
  const key = loadModelsCatalog(env).providers?.[provider]?.env_var;
  if (key && env[key] === "") return null;
  const chosen = (key ? env[key]?.trim() : null) || fallback;
  return chosen ? resolveModelForEffort(provider, chosen, null, env).model : null;
}

export function resolveStageRoleDefaults(env = process.env) {
  const cat = loadModelsCatalog(env);
  const op = readOperatorSettings(env, cat)?.stage_models ?? {};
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
  const envModelFor = (prov) => {
    const key = cat.providers?.[prov]?.env_var;
    if (!key || !env || !Object.hasOwn(env, key) || env[key] === undefined) return { set: false, value: null };
    if (env[key] === "") return { set: true, value: null };
    const trimmed = String(env[key]).trim();
    if (!trimmed) return { set: false, value: null };
    return { set: true, value: trimmed };
  };
  const exeProvider = buildOp.executor?.provider ?? buildBase.executor?.provider;
  const exeEnv = envModelFor(exeProvider);
  const baseExeDiffersFromBaseProv = Boolean(buildBase.executor?.model) && buildBase.executor.model !== buildBase.providers?.[exeProvider];
  const exeModel = buildOp.executor?.model !== undefined
    ? buildOp.executor.model
    : exeEnv.set
      ? exeEnv.value
      : (buildOp.providers?.[exeProvider]
        ?? (buildOp.executor?.provider ? buildProviders[buildOp.executor.provider] : buildBase.executor?.model)
        ?? buildProviders[exeProvider]);
  const executor = {
    provider: exeProvider,
    model: exeModel,
    explicit_model: Boolean(buildOp.executor?.model)
      || (exeEnv.set ? exeEnv.value !== null : Boolean(buildOp.providers?.[exeProvider]))
      || (!exeEnv.set && !buildOp.executor?.provider && baseExeDiffersFromBaseProv),
    ...(buildOp.executor?.high ? { high: buildOp.executor.high } : {}),
  };
  const attProvider = buildOp.attester?.provider ?? buildBase.attester?.provider;
  const attEnv = envModelFor(attProvider);
  const baseAttDiffersFromBaseProv = Boolean(buildBase.attester?.model) && buildBase.attester.model !== buildBase.providers?.[attProvider];
  const attModel = buildOp.attester?.model !== undefined
    ? buildOp.attester.model
    : attEnv.set
      ? attEnv.value
      : (buildOp.providers?.[attProvider]
        ?? (buildOp.attester?.provider ? buildProviders[buildOp.attester.provider] : buildBase.attester?.model)
        ?? buildProviders[attProvider]);
  const attester = {
    provider: attProvider,
    model: attModel,
    explicit_model: Boolean(buildOp.attester?.model)
      || (attEnv.set ? attEnv.value !== null : Boolean(buildOp.providers?.[attProvider]))
      || (!attEnv.set && !buildOp.attester?.provider && baseAttDiffersFromBaseProv),
  };
  const visProvider = buildOp.visual?.provider ?? buildBase.visual?.provider ?? cat.stages?.visual?.default_provider;
  const visEnv = env?.SPEC_WORKFLOW_VISUAL_MODEL?.trim() || null;
  if (visEnv) assertModelId(visEnv, "SPEC_WORKFLOW_VISUAL_MODEL");
  const visModel = visEnv
    ?? buildOp.visual?.model
    ?? (buildOp.visual?.provider ? (cat.stages?.visual?.providers?.[buildOp.visual.provider] ?? buildProviders[buildOp.visual.provider]) : null)
    ?? buildBase.visual?.model
    ?? cat.stages?.visual?.providers?.[visProvider]
    ?? buildProviders[visProvider];
  const visual = {
    provider: visProvider,
    model: visModel,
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
    light: lightConfig(env),
    health: healthConfig(env),
    decider: deciderConfig(env),
  };
}

export function modelDefaults(env = process.env) {
  const cat = loadModelsCatalog(env);
  const opProviders = readOperatorSettings(env, cat, { tolerant: true })?.stage_models?.ralph?.providers ?? {};
  const baseProviders = cat.stages?.build?.providers ?? {};
  return Object.fromEntries(
    Object.entries(cat.providers).map(([provider, cfg]) => [
      provider,
      buildModel(env, provider, opProviders[provider] ?? baseProviders[provider] ?? cfg.default_model),
    ]),
  );
}

export function resolveModelConfig(stage, provider, overrides = {}, env = process.env) {
  const cat = loadModelsCatalog(env);
  if (!Object.hasOwn(cat.stages, stage)) throw new Error(`unknown model stage ${stage}`);
  const stageCfg = cat.stages[stage];
  const roles = resolveStageRoleDefaults(env);
  const resolvedProvider = provider
    ?? (stage === "visual" ? roles.ralph.visual.provider : null)
    ?? (stage === "light" || stage === "health" ? roles[stage].provider : null)
    ?? (stage === "decider" ? roles.decider.provider : null)
    ?? stageCfg.default_provider
    ?? stageCfg.provider;
  if (!resolvedProvider || !Object.hasOwn(cat.providers, resolvedProvider)) {
    throw new Error(`unknown provider ${resolvedProvider}`);
  }
  const provCfg = cat.providers[resolvedProvider];
  let stageModel = null;
  if (stage === "plan") stageModel = roles.ralplan[resolvedProvider] ?? stageCfg.providers?.[resolvedProvider];
  else if (stage === "build") stageModel = roles.ralph.providers[resolvedProvider] ?? stageCfg.providers?.[resolvedProvider];
  else if (stage === "visual") {
    stageModel = (resolvedProvider === roles.ralph.visual.provider ? roles.ralph.visual.model : null)
      ?? stageCfg.providers?.[resolvedProvider]
      ?? roles.ralph.providers[resolvedProvider];
  } else if (stage === "light" || stage === "health") {
    stageModel = resolvedProvider === roles[stage].provider
      ? roles[stage].model
      : (roles.ralph.providers[resolvedProvider] ?? provCfg.default_model);
  } else if (stage === "decider") {
    stageModel = resolvedProvider === roles.decider.provider
      ? roles.decider.model
      : provCfg.default_model;
  } else stageModel = stageCfg.providers?.[resolvedProvider];

  const fallback = stageModel || provCfg.default_model;
  const effort = overrides.effort ?? (
    stage === "build"
      ? null
      : stage === "light" || stage === "health"
        ? (resolvedProvider === roles[stage].provider ? roles[stage].effort : provCfg.default_build_effort)
        : stage === "decider"
          ? (resolvedProvider === roles.decider.provider ? roles.decider.effort : provCfg.default_build_effort)
          : (stageCfg.default_effort ?? stageCfg.effort ?? "high")
  );
  if (effort !== null) {
    const err = providerEffortError(resolvedProvider, effort, env);
    if (err) throw new Error(err);
  }
  const key = provCfg.env_var;
  let rawModel;
  if (overrides.model !== undefined) {
    rawModel = overrides.model;
  } else if (stage === "visual") {
    // Visual verification uses SPEC_WORKFLOW_VISUAL_MODEL / stage_models.ralph.visual / models.json visual target
    // when resolving the configured visual provider (never the general companion env var CODEX_COMPANION_MODEL).
    const visEnv = resolvedProvider === roles.ralph.visual.provider ? env?.SPEC_WORKFLOW_VISUAL_MODEL?.trim() : null;
    rawModel = visEnv || fallback;
  } else if (stage === "light" || stage === "health" || stage === "decider") {
    rawModel = fallback;
  } else if (stage === "build") {
    rawModel = env[key] === "" ? null : env[key]?.trim() || fallback;
  } else {
    rawModel = env[key]?.trim() || fallback;
  }
  if (!(stage === "build" && rawModel === null) && (typeof rawModel !== "string" || !MODEL_ID_RE.test(rawModel) || rawModel === "default")) {
    throw new Error(`invalid ${resolvedProvider} model id`);
  }
  const synced = rawModel === null ? { model: null, effort } : resolveModelForEffort(resolvedProvider, rawModel, effort, env);
  return { policy: "model-config-v1", provider: resolvedProvider, model: synced.model, effort: synced.effort };
}
