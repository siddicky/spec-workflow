#!/usr/bin/env node
// spec-settings — the operator's saved settings (TypeSafe API key, auto mode, routing mode, effort-only menu, ceiling,
// and stage/role model presets) that the skills pass to every new run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jevAvailability } from "../server/jev.mjs";
import {
  MODELS_JSON_PATH,
  loadModelsCatalog,
  modelFamilyEffortError,
  providerEffortError,
  resolveStageRoleDefaults,
  settingsPath,
} from "../server/model-config.mjs";
import { effortError } from "../server/prompts.mjs";
import { MODEL_ID_RE, REVIEW_VENDORS, VENDORS, show } from "../server/router-schema.mjs";
import { MODES, TIERS, defaultMenu, effectiveMode, resolveMode, validateMenu } from "../server/router.mjs";

const SETTINGS = {
  auto: "auto",
  routing: "routing",
  "routing-menu": "routing_menu",
  "routing-ceiling": "routing_ceiling",
  "stage-models": "stage_models",
};
const KEYS = ["auto", "routing", "routing_menu", "routing_ceiling", "stage_models"];
const RUN_ARG_KEYS = ["auto", "routing", "routing_menu", "routing_ceiling"];
const STAGES = ["flow", "environment", "plan", "build"];
const GATE_ROLES = ["verify", "discover", "attack"];
const laneBase = (name) => String(name).split("-")[0];

const USAGE = `usage: node spec-settings.mjs <command>
  args [--stage flow|environment|plan|build]   saved run arguments as one JSON object ({} when none)
  show [--json]                                saved settings, JSON model defaults, and what a new run will use
  set auto <on|off|true|false>                 enable/disable --auto recommended-option selection after spec-interview
  set routing <off|shadow|live>                the effort-only routing mode
  set routing-ceiling <quick|standard|high>    the highest tier routing may choose on its own
  set routing-menu <file.json|->               effort-only menu: provider tier lists + optional models effort overrides
  set effort-tier <cli-or-model>:<tier>=<effort>[,...]  edit effort tiers for a provider or normalized model family
  set ralplan-model <provider>=<model>[,...]   set RALPLAN stage model per provider
  set ralph-executor <provider>[:<model>]      set RALPH executor provider and model
  set ralph-attester <provider>[:<model>]      set RALPH attester provider and model
  set ralph-visual <provider>[:<model>]        set RALPH browser/visual verification provider and model
  set ralph-gate <lane>:<role>=<model>[,...]   set RALPH wave-gate lanes (at least two)
  set stage-models <file.json|->               replace stage_models JSON object whole
  unset <auto|routing|routing-ceiling|routing-menu|stage-models>  remove one saved setting
  migrate                                      migrate legacy routing_menu / executor_vendor in settings.json to effort-only
  key set <file|->                             save the TypeSafe API key from a file or from stdin (never printed)
  key clear                                    remove the saved TypeSafe API key
  key status                                   whether a TypeSafe API key is present, and from where

Settings file: SPEC_WORKFLOW_SETTINGS, else $XDG_CONFIG_HOME/spec-workflow/settings.json, else ~/.config/spec-workflow/settings.json.
Model catalog: ${MODELS_JSON_PATH}.
TypeSafe API key: ~/.config/typesafe/api_key, the file server/jev.mjs reads.
Exit: 0 done, 1 refused (nothing was written), 2 usage.`;

const SHIPPED_MENU = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "routing-menu.json");
const KEY_FILE = path.join(os.homedir(), ".config", "typesafe", "api_key");

function settingsFile() {
  return settingsPath(process.env);
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const jsonProblem = (e) => {
  const at = /\(line \d+ column \d+\)/.exec(String(e?.message ?? e))?.[0];
  return at ? ` ${at}` : "";
};

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${what} is not valid JSON${jsonProblem(e)}`);
  }
}

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { missing: true };
    throw new Error(`${what} ${file} cannot be read (${e?.code ?? e?.message})`);
  }
  return { value: parseJson(text, `${what} ${file}`) };
}

function stdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch (e) {
    throw new Error(`stdin cannot be read (${e?.code ?? e?.message})`);
  }
}

function readJsonArg(from, what) {
  if (from === "-") return parseJson(stdin(), `${what} from stdin`);
  const { value, missing } = readJson(path.resolve(from), what);
  if (missing) throw new Error(`${what} ${from} does not exist`);
  return value;
}

const present = (s) => Object.fromEntries(KEYS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));

function validModelId(v, where) {
  if (typeof v !== "string" || !MODEL_ID_RE.test(v) || v === "default") {
    throw new Error(`${where}: ${show(v)} must be a valid model id (not "default")`);
  }
  return v;
}

function checkStageModels(raw) {
  if (!isObj(raw)) throw new Error("stage_models must be a JSON object");
  const cat = loadModelsCatalog();
  const knownProviders = Object.keys(cat.providers);
  const allowedTop = ["ralplan", "ralph", "decider", "light"];
  for (const k of Object.keys(raw)) {
    if (!allowedTop.includes(k)) throw new Error(`stage_models.${k}: is not allowed (expected ${allowedTop.join("|")})`);
  }
  const out = {};
  if (raw.ralplan !== undefined) {
    if (!isObj(raw.ralplan)) throw new Error("stage_models.ralplan must be a JSON object");
    out.ralplan = {};
    for (const [prov, model] of Object.entries(raw.ralplan)) {
      if (!knownProviders.includes(prov)) throw new Error(`stage_models.ralplan.${prov}: unknown provider (expected ${knownProviders.join("|")})`);
      out.ralplan[prov] = validModelId(model, `stage_models.ralplan.${prov}`);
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
        r.providers[prov] = validModelId(model, `stage_models.ralph.providers.${prov}`);
      }
    }
    for (const role of ["executor", "attester", "visual"]) {
      if (raw.ralph[role] === undefined) continue;
      const spec = raw.ralph[role];
      if (!isObj(spec)) throw new Error(`stage_models.ralph.${role} must be { provider, model }`);
      for (const k of Object.keys(spec)) {
        if (k !== "provider" && k !== "model") throw new Error(`stage_models.ralph.${role}.${k}: is not allowed`);
      }
      if (!VENDORS.includes(spec.provider)) {
        throw new Error(`stage_models.ralph.${role}.provider: ${show(spec.provider)} must be one of ${VENDORS.join("|")}`);
      }
      const fallbackModel = cat.stages?.build?.providers?.[spec.provider] ?? cat.providers[spec.provider]?.default_model;
      const model = spec.model !== undefined ? validModelId(spec.model, `stage_models.ralph.${role}.model`) : fallbackModel;
      r[role] = { provider: spec.provider, model };
    }
    if (raw.ralph.gate_lanes !== undefined) {
      if (!Array.isArray(raw.ralph.gate_lanes) || raw.ralph.gate_lanes.length < 2) {
        throw new Error("stage_models.ralph.gate_lanes must be an array of at least two lanes");
      }
      r.gate_lanes = raw.ralph.gate_lanes.map((g, i) => {
        if (!isObj(g)) throw new Error(`stage_models.ralph.gate_lanes[${i}] must be an object`);
        if (typeof g.lane !== "string" || !g.lane || !knownProviders.includes(laneBase(g.lane))) {
          throw new Error(`stage_models.ralph.gate_lanes[${i}].lane: unknown provider in ${show(g.lane)}`);
        }
        if (!GATE_ROLES.includes(g.role)) {
          throw new Error(`stage_models.ralph.gate_lanes[${i}].role: ${show(g.role)} must be one of ${GATE_ROLES.join("|")}`);
        }
        const entry = { lane: g.lane, role: g.role };
        if (g.lens !== undefined) {
          if (typeof g.lens !== "string" || !g.lens.trim()) throw new Error(`stage_models.ralph.gate_lanes[${i}].lens must be a non-empty string`);
          entry.lens = g.lens;
        }
        if (g.model !== undefined) entry.model = validModelId(g.model, `stage_models.ralph.gate_lanes[${i}].model`);
        if (g.light_effort !== undefined) {
          const err = providerEffortError(g.lane, g.light_effort);
          if (err) throw new Error(`stage_models.ralph.gate_lanes[${i}].light_effort: ${err}`);
          entry.light_effort = g.light_effort;
        }
        if (g.effort !== undefined) {
          const err = providerEffortError(g.lane, g.effort);
          if (err) throw new Error(`stage_models.ralph.gate_lanes[${i}].effort: ${err}`);
          entry.effort = g.effort;
        }
        return entry;
      });
    }
    out.ralph = r;
  }
  for (const key of ["decider", "light"]) {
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
      if (!knownProviders.includes(spec.provider)) throw new Error(`stage_models.${key}.provider: unknown provider ${show(spec.provider)}`);
      entry.provider = spec.provider;
    }
    if (spec.model !== undefined) entry.model = validModelId(spec.model, `stage_models.${key}.model`);
    if (spec.effort !== undefined) {
      const err = providerEffortError(prov, spec.effort);
      if (err) throw new Error(`stage_models.${key}.effort: ${err}`);
      entry.effort = spec.effort;
    }
    if (spec.subagent_model !== undefined) entry.subagent_model = validModelId(spec.subagent_model, `stage_models.${key}.subagent_model`);
    out[key] = entry;
  }
  return out;
}

// Auto-migrate legacy saved settings containing executor_vendor or per-tier model entries in routing_menu.
function migrateLegacySettings(raw) {
  if (!isObj(raw)) return { value: raw, migrated: false, notes: [] };
  const rm = raw.routing_menu;
  if (!isObj(rm)) return { value: raw, migrated: false, notes: [] };
  const hasLegacyVendor = Object.hasOwn(rm, "executor_vendor");
  const hasLegacyModel = REVIEW_VENDORS.some((v) => Array.isArray(rm[v]) && rm[v].some((e) => isObj(e) && Object.hasOwn(e, "model")));
  if (!hasLegacyVendor && !hasLegacyModel) return { value: raw, migrated: false, notes: [] };

  const notes = [];
  const next = structuredClone(raw);
  const nextMenu = {};
  for (const v of REVIEW_VENDORS) {
    if (!Array.isArray(rm[v])) continue;
    nextMenu[v] = rm[v].map((e) => (isObj(e) ? { tier: e.tier, effort: e.effort } : e));
  }
  const shipped = defaultMenu();
  if (isObj(rm.models)) nextMenu.models = structuredClone(rm.models);
  else if (shipped.models) nextMenu.models = structuredClone(shipped.models);
  next.routing_menu = nextMenu;
  if (hasLegacyModel) notes.push("stripped per-tier model fields from routing_menu");

  if (hasLegacyVendor) {
    notes.push("removed executor_vendor from routing_menu");
    const ev = rm.executor_vendor;
    if (isObj(ev)) {
      const vals = TIERS.map((t) => ev[t]).filter(Boolean);
      const unique = [...new Set(vals)];
      if (unique.length === 1 && VENDORS.includes(unique[0]) && !next.stage_models?.ralph?.executor) {
        const prov = unique[0];
        const cat = loadModelsCatalog();
        const model = cat.stages?.build?.providers?.[prov] ?? cat.providers[prov]?.default_model;
        next.stage_models = next.stage_models ?? {};
        next.stage_models.ralph = next.stage_models.ralph ?? {};
        next.stage_models.ralph.executor = { provider: prov, model };
        notes.push(`preserved uniform executor_vendor "${prov}" as stage_models.ralph.executor (${prov}:${model})`);
      }
    }
  }
  return { value: next, migrated: true, notes };
}

function checkSettings(raw, { allowMigrate = false } = {}) {
  if (raw === undefined) return { settings: {}, migrated: false, notes: [] };
  if (!isObj(raw)) throw new Error("a settings file must hold a JSON object");
  const { value, migrated, notes } = allowMigrate ? migrateLegacySettings(raw) : { value: raw, migrated: false, notes: [] };
  const s = {};
  for (const k of Object.keys(value)) {
    if (!KEYS.includes(k)) throw new Error(`unknown setting ${show(k)}: a settings file holds ${KEYS.join(", ")} only`);
    s[k] = value[k];
  }
  if (s.auto !== undefined && typeof s.auto !== "boolean") throw new Error(`auto: ${show(s.auto)} must be a boolean`);
  if (s.routing !== undefined && !MODES.includes(s.routing)) throw new Error(`routing ${show(s.routing)} must be one of ${MODES.join("|")}`);
  if (s.routing_ceiling !== undefined && !TIERS.includes(s.routing_ceiling)) throw new Error(`routing_ceiling: ${show(s.routing_ceiling)} must be one of ${TIERS.join("|")}`);
  if (s.routing_menu !== undefined) {
    const r = validateMenu(s.routing_menu, { effortError, ceiling: s.routing_ceiling });
    if (!r.ok) throw new Error(r.error);
    if (!r.menu.claude || !r.menu.codex) throw new Error("routing_menu: a saved menu needs both tier lists, claude and codex");
    s.routing_menu = r.menu;
  }
  if (s.stage_models !== undefined) {
    s.stage_models = checkStageModels(s.stage_models);
    if (!Object.keys(s.stage_models).length) delete s.stage_models;
  }
  return { settings: present(s), migrated, notes };
}

function readSettings() {
  const file = settingsFile();
  const { value, missing } = readJson(file, "settings file");
  if (missing) return { file, modified: null, settings: {}, migrated: false, notes: [] };
  let checked;
  try {
    checked = checkSettings(value, { allowMigrate: true });
  } catch (e) {
    throw new Error(`settings file ${file}: ${e?.message ?? e}`);
  }
  return { file, modified: fs.statSync(file).mtime, ...checked };
}

function writeFileAtomic(file, content) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`${file} cannot be written (${e?.code ?? e?.message})`);
  }
}

function save(update) {
  const { file, settings } = readSettings();
  const { settings: next } = checkSettings(update(settings), { allowMigrate: false });
  if (Object.keys(next).length) writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  else fs.rmSync(file, { force: true });
  return { file, gone: !Object.keys(next).length, before: settings, after: next };
}

const savedIn = (r) => `${r.file}${r.gone ? " (removed: no setting is left)" : ""}`;

function parseBoolArg(v) {
  const norm = String(v).trim().toLowerCase();
  if (norm === "on" || norm === "true") return true;
  if (norm === "off" || norm === "false") return false;
  throw new Error(`auto: ${show(v)} must be one of on|off|true|false`);
}

function updateEffortTier(spec, savedMenu) {
  const idx = spec.indexOf(":");
  if (idx <= 0 || idx === spec.length - 1) {
    throw new Error(`effort-tier: expected <cli-or-model>:<tier>=<effort>[,...], got ${show(spec)}`);
  }
  const target = spec.slice(0, idx).trim();
  const pairs = spec.slice(idx + 1).split(",").map((p) => p.trim()).filter(Boolean);
  if (!pairs.length) throw new Error(`effort-tier: expected at least one <tier>=<effort> pair in ${show(spec)}`);
  const base = structuredClone(savedMenu ?? defaultMenu());
  const isProvider = REVIEW_VENDORS.includes(target);
  let list;
  if (isProvider) {
    list = structuredClone(base[target] ?? defaultMenu()[target] ?? TIERS.map((tier) => ({ tier, effort: "medium" })));
  } else {
    validModelId(target, "effort-tier target");
    base.models = base.models ?? {};
    list = structuredClone(base.models[target] ?? defaultMenu().models?.[target] ?? [
      { tier: "quick", effort: "low" },
      { tier: "standard", effort: "medium" },
      { tier: "high", effort: "high" },
    ]);
  }
  const byTier = Object.fromEntries(list.map((e) => [e.tier, e.effort]));
  for (const part of pairs) {
    const [tier, effort, extra] = part.split("=");
    if (extra !== undefined || !TIERS.includes(tier) || !effort) {
      throw new Error(`effort-tier: expected <tier>=<effort> with tier in ${TIERS.join("|")}, got ${show(part)}`);
    }
    const err = isProvider ? effortError(target, effort) : modelFamilyEffortError(target, effort);
    if (err) throw new Error(`effort-tier: ${target}.${tier}=${show(effort)}: ${err}`);
    byTier[tier] = effort;
  }
  const updated = TIERS.map((tier) => ({ tier, effort: byTier[tier] }));
  if (isProvider) base[target] = updated;
  else base.models[target] = updated;
  return base;
}

function parseProviderModelPair(spec, label) {
  const cat = loadModelsCatalog();
  const [provider, modelPart, extra] = spec.split(":");
  if (extra !== undefined || !VENDORS.includes(provider)) {
    throw new Error(`${label}: expected <provider>[:<model>] with provider in ${VENDORS.join("|")}, got ${show(spec)}`);
  }
  const fallback = label === "ralph-visual"
    ? (cat.stages?.visual?.providers?.[provider] ?? cat.stages?.build?.providers?.[provider] ?? cat.providers[provider]?.default_model)
    : (cat.stages?.build?.providers?.[provider] ?? cat.providers[provider]?.default_model);
  const model = modelPart !== undefined && modelPart !== "" ? validModelId(modelPart, label) : fallback;
  return { provider, model };
}

function parseRalplanModels(spec, currentStageModels) {
  const cat = loadModelsCatalog();
  const known = Object.keys(cat.providers);
  const next = structuredClone(currentStageModels ?? {});
  next.ralplan = { ...(next.ralplan ?? {}) };
  for (const part of spec.split(",").map((p) => p.trim()).filter(Boolean)) {
    const [prov, model, extra] = part.split("=");
    if (extra !== undefined || !known.includes(prov) || !model) {
      throw new Error(`ralplan-model: expected <provider>=<model> with provider in ${known.join("|")}, got ${show(part)}`);
    }
    next.ralplan[prov] = validModelId(model, `ralplan-model.${prov}`);
  }
  return next;
}

function parseRalphGate(spec, currentStageModels) {
  const cat = loadModelsCatalog();
  const known = Object.keys(cat.providers);
  const lanes = [];
  for (const part of spec.split(",").map((p) => p.trim()).filter(Boolean)) {
    const [left, model, extraEq] = part.split("=");
    if (extraEq !== undefined || !left) {
      throw new Error(`ralph-gate: expected <lane>:<role>=<model>[,...], got ${show(part)}`);
    }
    const [lane, role, extraColon] = left.split(":");
    if (extraColon !== undefined || !lane || !known.includes(laneBase(lane)) || !GATE_ROLES.includes(role)) {
      throw new Error(`ralph-gate: expected <lane>:<role>[=<model>] with role in ${GATE_ROLES.join("|")}, got ${show(part)}`);
    }
    const entry = { lane, role };
    if (model !== undefined && model !== "") entry.model = validModelId(model, `ralph-gate.${lane}`);
    lanes.push(entry);
  }
  if (lanes.length < 2) throw new Error("ralph-gate: at least two gate lanes are required");
  const next = structuredClone(currentStageModels ?? {});
  next.ralph = { ...(next.ralph ?? {}), gate_lanes: lanes };
  return next;
}

function stageArgs(settings, stage) {
  const cat = loadModelsCatalog();
  if (stage === "flow" || stage === "environment") {
    return { auto: settings.auto ?? Boolean(cat.defaults?.auto) };
  }
  const base = Object.fromEntries(RUN_ARG_KEYS.filter((k) => settings[k] !== undefined).map((k) => [k, settings[k]]));
  if (stage === "build") {
    const r = settings.stage_models?.ralph;
    if (r?.executor) {
      base.executor = r.executor.provider;
      if (r.executor.model) base.executor_model = r.executor.model;
    }
    if (r?.attester) {
      base.attester = r.attester.provider;
      if (r.attester.model) base.attester_model = r.attester.model;
    }
    if (r?.visual) {
      base.visual_provider = r.visual.provider;
      if (r.visual.model) base.visual_model = r.visual.model;
    }
    if (Array.isArray(r?.gate_lanes) && r.gate_lanes.length >= 2) {
      base.gate_lanes = structuredClone(r.gate_lanes);
    }
  }
  return base;
}

function keyState() {
  const av = jevAvailability();
  let source = null;
  if (process.env.REVIEW_TRACKER_JEV_FAKE === "1") source = "fake";
  else if (process.env.TYPESAFE_API_KEY?.trim()) source = "env";
  else {
    try {
      if (fs.readFileSync(KEY_FILE, "utf8").trim()) source = "file";
    } catch {}
  }
  return { ...av, source, key_file: KEY_FILE, sdk_installed: av.available || !/TypeSafe SDK/.test(av.reason ?? "") };
}

function keySet(from) {
  let text;
  if (from === "-") text = stdin();
  else {
    try {
      text = fs.readFileSync(path.resolve(from), "utf8");
    } catch (e) {
      throw new Error(`the key file cannot be read (${e?.code ?? e?.message}): name a file that holds the key, or pass - to read it from stdin`);
    }
  }
  if (!text.trim()) throw new Error(from === "-" ? "stdin holds no key" : "the file holds no key");
  writeFileAtomic(KEY_FILE, text.trim());
  const k = keyState();
  if (k.source === null) throw new Error(`the key was saved to ${KEY_FILE}, which the server does not read`);
}

function view() {
  const { file, modified, settings, migrated, notes } = readSettings();
  const cat = loadModelsCatalog();
  const roles = resolveStageRoleDefaults(process.env);
  const dflt = effectiveMode(resolveMode({}));
  const savedMode = settings.routing;
  const eff = savedMode === undefined ? dflt : effectiveMode(savedMode);
  const autoEffective = settings.auto ?? Boolean(cat.defaults?.auto);
  return {
    settings_file: { path: file, exists: modified !== null, modified, ...(migrated ? { legacy_migrated_in_memory: true, migration_notes: notes } : {}) },
    models_catalog: MODELS_JSON_PATH,
    typesafe: keyState(),
    kill_switch: dflt.mode_reason === "kill switch",
    auto: { value: autoEffective, saved: settings.auto ?? null, source: settings.auto === undefined ? "default" : "saved" },
    routing: { mode: eff.mode, mode_reason: eff.mode_reason, saved: savedMode ?? null, source: savedMode === undefined ? "default" : "saved" },
    routing_ceiling: { value: settings.routing_ceiling ?? null, source: settings.routing_ceiling === undefined ? "none" : "saved" },
    routing_menu: { menu: settings.routing_menu ?? defaultMenu(), source: settings.routing_menu === undefined ? "shipped default" : "saved" },
    stage_models: { effective: roles, saved: settings.stage_models ?? null, source: settings.stage_models === undefined ? "shipped default" : "saved" },
    args: stageArgs(settings),
  };
}

const row = (label, text) => `${label}:`.padEnd(18) + ` ${text}`;

function keyText(k) {
  const where = { file: `the key file ${k.key_file}`, env: "TYPESAFE_API_KEY", fake: "a fake (REVIEW_TRACKER_JEV_FAKE=1)" }[k.source];
  if (where && k.available) return `present, from ${where}`;
  if (where) return `present, from ${where}; not usable: ${k.reason}`;
  return `absent: ${k.reason}${k.configure ? `; fix: ${k.configure}` : ""}`;
}

function render(s) {
  const { settings_file: f, auto: a, routing: r, routing_ceiling: c, routing_menu: m, stage_models: sm } = s;
  const lines = [
    row("Settings file", f.exists ? `${f.path} (saved ${f.modified.toISOString()}${f.legacy_migrated_in_memory ? "; legacy format — run `migrate` to rewrite" : ""})` : `none yet (a new setting goes to ${f.path})`),
    row("Model catalog", s.models_catalog),
    row("TypeSafe API key", keyText(s.typesafe)),
    row("TypeSafe SDK", s.typesafe.sdk_installed ? "installed" : "missing"),
    row("Kill switch", s.kill_switch ? "ON (SPEC_ROUTING=off is set in this shell: every run here routes off)" : "not set"),
    row("Auto mode", `${a.value ? "on" : "off"} (${a.source === "saved" ? "saved" : "default"})`),
    row("Routing mode", `${r.mode} (${r.saved !== null ? `saved "${r.saved}"` : `not saved: a new run takes ${r.mode}${r.mode_reason ? `: ${r.mode_reason}` : ""}`})`),
    row("Routing ceiling", c.value === null ? "none" : `${c.value} (saved)`),
    row("RALPLAN models", Object.entries(sm.effective.ralplan).map(([p, mod]) => `${p}=${mod}`).join("  ")),
    row("RALPH roles", `executor=${sm.effective.ralph.executor.provider}:${sm.effective.ralph.executor.model}  attester=${sm.effective.ralph.attester.provider}:${sm.effective.ralph.attester.model}  visual=${sm.effective.ralph.visual.provider}:${sm.effective.ralph.visual.model}`),
    row("RALPH gate", sm.effective.ralph.gate_lanes.map((g) => `${g.lane}(${g.role})=${g.model ?? sm.effective.ralph.providers[laneBase(g.lane)]}`).join("  ")),
    row("Routing menu", m.source === "saved" ? "saved (effort-only)" : `shipped default (${SHIPPED_MENU})`),
  ];
  for (const cli of REVIEW_VENDORS) {
    const entries = m.menu[cli];
    if (!Array.isArray(entries)) continue;
    lines.push(`  ${cli.padEnd(10)} ${entries.map((e) => `${e.tier}=${e.effort}`).join("  ")}`);
  }
  if (isObj(m.menu.models) && Object.keys(m.menu.models).length) {
    lines.push("  model effort overrides:");
    for (const [model, entries] of Object.entries(m.menu.models)) {
      lines.push(`    ${model.padEnd(22)} ${entries.map((e) => `${e.tier}=${e.effort}`).join("  ")}`);
    }
  }
  lines.push(row("Run arguments", JSON.stringify(s.args)));
  return lines.join("\n");
}

function menuSummary(menu) {
  const provs = REVIEW_VENDORS.filter((v) => Array.isArray(menu[v])).map((v) => `${v}(${menu[v].map((e) => e.effort).join("/")})`);
  const modCount = isObj(menu.models) ? Object.keys(menu.models).length : 0;
  return `${provs.join(" ")}${modCount ? ` + ${modCount} model ladders` : ""}`;
}

function main(argv) {
  const out = (text) => process.stdout.write(text);
  const usageError = (why) => {
    process.stderr.write(`spec-settings: ${why}\n\n${USAGE}\n`);
    return 2;
  };
  if (argv[0] === "--help" || argv[0] === "-h") {
    if (argv.length > 1) return usageError("--help takes no other argument");
    out(`${USAGE}\n`);
    return 0;
  }
  if (argv.length === 0) return usageError("a command is needed");
  const [cmd, sub, arg, ...rest] = argv;
  if (rest.length) return usageError(`unexpected argument ${show(rest[0])}`);
  switch (cmd) {
    case "args": {
      let stage;
      if (sub !== undefined) {
        if (sub !== "--stage" || !STAGES.includes(arg)) {
          return usageError(`args takes optional --stage <${STAGES.join("|")}>`);
        }
        stage = arg;
      }
      out(`${JSON.stringify(stageArgs(readSettings().settings, stage))}\n`);
      return 0;
    }
    case "show": {
      if (sub !== undefined && sub !== "--json") return usageError(`unknown option ${show(sub)}`);
      if (arg !== undefined) return usageError(`unexpected argument ${show(arg)}`);
      const s = view();
      out(sub === "--json" ? `${JSON.stringify(s, null, 2)}\n` : `${render(s)}\n`);
      return 0;
    }
    case "migrate": {
      if (sub !== undefined) return usageError("migrate takes no argument");
      const cur = readSettings();
      if (!cur.modified) {
        out(`migrate: no settings file at ${cur.file}\n`);
        return 0;
      }
      if (!cur.migrated) {
        out(`migrate: ${cur.file} is already up to date\n`);
        return 0;
      }
      writeFileAtomic(cur.file, `${JSON.stringify(cur.settings, null, 2)}\n`);
      out(`migrate: updated ${cur.file} (${cur.notes.join("; ")})\n`);
      return 0;
    }
    case "set": {
      if (sub === undefined) return usageError("set needs a setting");
      if (arg === undefined) return usageError(`set ${sub} needs a value`);
      if (sub === "auto") {
        const val = parseBoolArg(arg);
        const r = save((s) => ({ ...s, auto: val }));
        out(`auto: saved ${r.after.auto ? "on" : "off"}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "effort-tier") {
        const r = save((s) => ({ ...s, routing_menu: updateEffortTier(arg, s.routing_menu) }));
        out(`effort-tier: saved ${menuSummary(r.after.routing_menu)}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "ralplan-model") {
        const r = save((s) => ({ ...s, stage_models: parseRalplanModels(arg, s.stage_models) }));
        out(`ralplan-model: saved ${Object.entries(r.after.stage_models.ralplan).map(([p, m]) => `${p}=${m}`).join(" ")}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "ralph-executor" || sub === "ralph-attester" || sub === "ralph-visual") {
        const role = sub.replace("ralph-", "");
        const parsed = parseProviderModelPair(arg, sub);
        const r = save((s) => {
          const sm = structuredClone(s.stage_models ?? {});
          sm.ralph = { ...(sm.ralph ?? {}), [role]: parsed };
          return { ...s, stage_models: sm };
        });
        out(`${sub}: saved ${parsed.provider}:${parsed.model}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "ralph-gate") {
        const r = save((s) => ({ ...s, stage_models: parseRalphGate(arg, s.stage_models) }));
        out(`ralph-gate: saved ${r.after.stage_models.ralph.gate_lanes.map((g) => `${g.lane}:${g.role}=${g.model ?? "default"}`).join(" ")}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      const key = SETTINGS[sub];
      if (key === undefined) return usageError(`unknown setting ${show(sub)}`);
      const value = sub === "routing-menu"
        ? readJsonArg(arg, "menu file")
        : sub === "stage-models"
          ? readJsonArg(arg, "stage-models file")
          : arg;
      const r = save((s) => ({ ...s, [key]: value }));
      const what = sub === "routing-menu"
        ? menuSummary(r.after.routing_menu)
        : sub === "stage-models"
          ? Object.keys(r.after.stage_models ?? {}).join(", ") || "empty"
          : `"${r.after[key]}"`;
      out(`${sub}: saved ${what}; settings file ${savedIn(r)}\n`);
      return 0;
    }
    case "unset": {
      const key = SETTINGS[sub];
      if (key === undefined) return usageError(sub === undefined ? "unset needs a setting" : `unknown setting ${show(sub)}`);
      if (arg !== undefined) return usageError(`unexpected argument ${show(arg)}`);
      const r = save((s) => {
        const next = { ...s };
        delete next[key];
        return next;
      });
      out(`unset ${sub}: ${r.before[key] === undefined ? "nothing was saved for it" : "removed"}; settings file ${savedIn(r)}\n`);
      return 0;
    }
    case "key": {
      if ((sub === "clear" || sub === "status") && arg !== undefined) return usageError(`key ${sub} takes no argument`);
      if (sub === "clear") {
        const had = fs.existsSync(KEY_FILE);
        fs.rmSync(KEY_FILE, { force: true });
        out(`TypeSafe API key: ${had ? "removed" : "no key file to remove"} (${KEY_FILE})\n`);
      } else if (sub === "set") {
        if (arg === undefined) return usageError("key set needs a file, or - for stdin");
        keySet(arg);
        out(`TypeSafe API key: saved (${KEY_FILE}, mode 600)\n`);
      } else if (sub !== "status") {
        return usageError(sub === undefined ? "key needs set, clear or status" : `unknown key command ${show(sub)}`);
      }
      const k = keyState();
      out(`${row("TypeSafe API key", keyText(k))}\n${row("TypeSafe SDK", k.sdk_installed ? "installed" : "missing")}\n`);
      return 0;
    }
    default:
      return usageError(`unknown command ${show(cmd)}`);
  }
}

let code = 2;
try {
  code = main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`spec-settings: ${e?.message ?? e}\n`);
  code = 1;
}
process.exitCode = code;
