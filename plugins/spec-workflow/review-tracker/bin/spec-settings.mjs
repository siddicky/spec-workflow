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
  checkExecutorHigh,
  healthModelFor,
  loadModelsCatalog,
  modelFamilyEffortError,
  resolveStageRoleDefaults,
  settingsPath,
  validateStageModels,
} from "../server/model-config.mjs";
import { effortError } from "../server/prompts.mjs";
import { LEGACY_VENDORS, MODEL_ID_RE, REVIEW_VENDORS, VENDORS, VISUAL_VENDORS, show } from "../server/router-schema.mjs";
import { HOLD_POLICIES, HOLD_TIMEOUT_DEFAULT_SEC, holdPolicyError, holdPolicyLabel } from "../server/hold-policy.mjs";
import { MODES, TIERS, defaultMenu, effectiveMode, migrateLegacyMenu, resolveMode, validateMenu } from "../server/router.mjs";

const SETTINGS = {
  auto: "auto",
  routing: "routing",
  "routing-menu": "routing_menu",
  "routing-ceiling": "routing_ceiling",
  "stage-models": "stage_models",
  "hold-policy": "hold_policy",
};
const KEYS = ["auto", "routing", "routing_menu", "routing_ceiling", "stage_models", "hold_policy", "hold_timeout_sec"];
const HOLD_POLICY_TEXT = {
  ask: () => "the operator answers each plan hold",
  ask_timeout: (sec) => `the operator has ${sec} s to answer a plan hold, then it goes back to the plan`,
  auto_policy: () => "a new build answers a plan hold by rule, never stops for it",
  always_back: () => "a new build never asks: rule 5 accepts a deviation when the task would close without the deviation, the reviewer's DEFECT-FILES line is a usable file list, every file on it is test or helper code, and nothing the tracker measured speaks against the close; any other goes back to the plan, and on the last iteration returns the task",
};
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
  set ralph-executor-high <model>[@<effort>]|off  the executor's model for work routing puts in the high tier (same provider; effort default high; needs routing live)
  set ralph-attester <provider>[:<model>]      set RALPH attester provider and model
  set ralph-visual <provider>[:<model>]        set RALPH browser/visual verification provider and model
  set ralph-health <provider>[:<model>][@<effort>]  set the lane of the RALPH cycle health audit (effort default high)
  set ralph-gate <lane>:<role>=<model>[,...]   set RALPH wave-gate lanes (at least two)
  set stage-models <file.json|->               replace stage_models JSON object whole
  set hold-policy <ask|ask_timeout[:<seconds>]|auto_policy|always_back>  who answers a spec-ralph plan hold on a new build (ask: the operator; ask_timeout: back to the plan after 15 s, or <seconds>, with no answer; auto_policy: by rule; always_back: never asks, back to the plan unless rule 5 accepts: the task would close without the deviation, the reviewer's DEFECT-FILES line is a usable file list, every file on it is test or helper code, and nothing the tracker measured speaks against the close)
  unset <auto|routing|routing-ceiling|routing-menu|stage-models|hold-policy>  remove one saved setting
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
  return validateStageModels(raw, loadModelsCatalog());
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
  next.routing_menu = migrateLegacyMenu(rm);
  if (hasLegacyModel) notes.push("stripped per-tier model fields from routing_menu");

  if (hasLegacyVendor) {
    notes.push("removed executor_vendor from routing_menu");
    const ev = rm.executor_vendor;
    if (isObj(ev)) {
      const vals = TIERS.map((t) => ev[t]).filter(Boolean);
      const unique = [...new Set(vals)];
      if (unique.length === 1 && LEGACY_VENDORS.includes(unique[0]) && !next.stage_models?.ralph?.executor) {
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
  if (s.hold_policy !== undefined && !HOLD_POLICIES.includes(s.hold_policy)) throw new Error(`hold_policy: ${show(s.hold_policy)} must be one of ${HOLD_POLICIES.join("|")}`);
  const holdError = holdPolicyError(s);
  if (holdError) throw new Error(holdError);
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
  const allowed = label === "ralph-visual" ? VISUAL_VENDORS : VENDORS;
  if (extra !== undefined || !allowed.includes(provider)) {
    throw new Error(`${label}: expected <provider>[:<model>] with provider in ${allowed.join("|")}, got ${show(spec)}`);
  }
  const fallback = label === "ralph-visual"
    ? (cat.stages?.visual?.providers?.[provider] ?? cat.stages?.build?.providers?.[provider] ?? cat.providers[provider]?.default_model)
    : (cat.stages?.build?.providers?.[provider] ?? cat.providers[provider]?.default_model);
  const model = modelPart !== undefined && modelPart !== "" ? validModelId(modelPart, label) : fallback;
  return { provider, model };
}

function parseRalphHealth(spec) {
  const cat = loadModelsCatalog();
  const [left, effort, extraAt] = spec.split("@");
  const [provider, model, extraColon] = left.split(":");
  if (extraAt !== undefined || extraColon !== undefined || effort === "" || model === "" || !REVIEW_VENDORS.includes(provider)) {
    throw new Error(`ralph-health: expected <provider>[:<model>][@<effort>] with provider in ${REVIEW_VENDORS.join("|")}, got ${show(spec)}`);
  }
  return {
    provider,
    model: model !== undefined ? validModelId(model, "ralph-health") : healthModelFor(provider, cat),
    effort: effort ?? "high",
  };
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
  const defaultGate = Array.isArray(cat.stages?.build?.gate_lanes) ? cat.stages.build.gate_lanes : [];
  const lanes = [];
  for (const part of spec.split(",").map((p) => p.trim()).filter(Boolean)) {
    const [left, right, extraEq] = part.split("=");
    if (extraEq !== undefined || !left) {
      throw new Error(`ralph-gate: expected <lane>:<role>[=<model>[@<effort>]][,...], got ${show(part)}`);
    }
    const [lane, role, extraColon] = left.split(":");
    if (extraColon !== undefined || !lane || !known.includes(laneBase(lane)) || !GATE_ROLES.includes(role)) {
      throw new Error(`ralph-gate: expected <lane>:<role>[=<model>[@<effort>]] with role in ${GATE_ROLES.join("|")}, got ${show(part)}`);
    }
    const baseMatch = defaultGate.find((d) => d.lane === lane && d.role === role) ?? defaultGate.find((d) => d.role === role);
    const entry = { lane, role };
    if (role === "verify" && baseMatch?.lens) entry.lens = baseMatch.lens;
    if (right !== undefined && right !== "") {
      const [model, effort, extraAt] = right.split("@");
      if (extraAt !== undefined || !model) {
        throw new Error(`ralph-gate: expected <model>[@<effort>] for ${lane}, got ${show(right)}`);
      }
      entry.model = validModelId(model, `ralph-gate.${lane}`);
      const resolvedEffort = effort || cat.providers[laneBase(lane)]?.default_build_effort;
      if (resolvedEffort) entry.effort = resolvedEffort;
      if (role === "verify" && !effort && baseMatch?.light_effort && cat.providers[laneBase(lane)]?.efforts?.includes(baseMatch.light_effort)) {
        entry.light_effort = baseMatch.light_effort;
      }
    } else if (role === "verify" && baseMatch?.light_effort && cat.providers[laneBase(lane)]?.efforts?.includes(baseMatch.light_effort)) {
      entry.light_effort = baseMatch.light_effort;
    }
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
    if (settings.hold_policy !== undefined) base.hold_policy = settings.hold_policy;
    if (settings.hold_timeout_sec !== undefined) base.hold_timeout_sec = settings.hold_timeout_sec;
    const r = settings.stage_models?.ralph;
    if (r?.executor) {
      base.executor = r.executor.provider;
      if (r.executor.model) base.executor_model = r.executor.model;
      if (r.executor.high) Object.assign(base, { executor_high_model: r.executor.high.model, executor_high_effort: r.executor.high.effort });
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
      base.gate_lanes = structuredClone(r.gate_lanes).map((g) => {
        if (g.model && !g.effort) {
          const eff = cat.providers[laneBase(g.lane)]?.default_build_effort;
          if (eff) g.effort = eff;
        }
        return g;
      });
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
    hold_policy: { value: settings.hold_policy ?? "ask", source: settings.hold_policy === undefined ? "default" : "saved", ...(settings.hold_policy === "ask_timeout" ? { timeout_sec: settings.hold_timeout_sec ?? HOLD_TIMEOUT_DEFAULT_SEC } : {}) },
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

const highText = (high, mode) => (high ? ` (high tier: ${high.model}@${high.effort}${mode === "live" ? "" : `; not used while routing is ${mode}`})` : "");

function render(s) {
  const { settings_file: f, auto: a, routing: r, routing_ceiling: c, routing_menu: m, stage_models: sm } = s;
  const lines = [
    row("Settings file", f.exists ? `${f.path} (saved ${f.modified.toISOString()}${f.legacy_migrated_in_memory ? "; legacy format — run `migrate` to rewrite" : ""})` : `none yet (a new setting goes to ${f.path})`),
    row("Model catalog", s.models_catalog),
    row("TypeSafe API key", keyText(s.typesafe)),
    row("TypeSafe SDK", s.typesafe.sdk_installed ? "installed" : "missing"),
    row("Kill switch", s.kill_switch ? "ON (SPEC_ROUTING=off is set in this shell: every run here routes off)" : "not set"),
    row("Auto mode", `${a.value ? "on" : "off"} (${a.source === "saved" ? "saved" : "default"})`),
    row("Plan holds", `${s.hold_policy.value} (${s.hold_policy.source}; ${HOLD_POLICY_TEXT[s.hold_policy.value](s.hold_policy.timeout_sec)})`),
    row("Routing mode", `${r.mode} (${r.saved !== null ? `saved "${r.saved}"` : `not saved: a new run takes ${r.mode}${r.mode_reason ? `: ${r.mode_reason}` : ""}`})`),
    row("Routing ceiling", c.value === null ? "none" : `${c.value} (saved)`),
    row("RALPLAN models", Object.entries(sm.effective.ralplan).map(([p, mod]) => `${p}=${mod}`).join("  ")),
    row("RALPH roles", `executor=${sm.effective.ralph.executor.provider}:${sm.effective.ralph.executor.model}${highText(sm.effective.ralph.executor.high, r.mode)}  attester=${sm.effective.ralph.attester.provider}:${sm.effective.ralph.attester.model}  visual=${sm.effective.ralph.visual.provider}:${sm.effective.ralph.visual.model}`),
    row("RALPH gate", sm.effective.ralph.gate_lanes.map((g) => `${g.lane}(${g.role})=${g.model ?? sm.effective.ralph.providers[laneBase(g.lane)]}`).join("  ")),
    row("RALPH health", `${sm.effective.health.provider}:${sm.effective.health.model}@${sm.effective.health.effort} (cycle health audit)`),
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
        let droppedHigh = null;
        const r = save((s) => {
          const sm = structuredClone(s.stage_models ?? {});
          // the high-tier model belongs to its provider: another one drops it
          const high = role === "executor" && sm.ralph?.executor?.provider === parsed.provider ? sm.ralph.executor.high : undefined;
          droppedHigh = role === "executor" && sm.ralph?.executor?.high && !high ? sm.ralph.executor.high : null;
          sm.ralph = { ...(sm.ralph ?? {}), [role]: { ...parsed, ...(high ? { high } : {}) } };
          return { ...s, stage_models: sm };
        });
        out(`${sub}: saved ${parsed.provider}:${parsed.model}${droppedHigh ? ` (dropped the high-tier model ${droppedHigh.model})` : ""}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "ralph-executor-high") {
        let high = null;
        if (arg !== "off") {
          const [model, effort, extra] = arg.split("@");
          if (extra !== undefined || !model || effort === "") throw new Error(`${sub}: expected <model>[@<effort>] or off, got ${show(arg)}`);
          high = { model: validModelId(model, sub), effort: effort ?? "high" };
        }
        const r = save((s) => {
          const sm = structuredClone(s.stage_models ?? {});
          const eff = resolveStageRoleDefaults(process.env).ralph.executor;
          const { high: _dropped, ...own } = sm.ralph?.executor ?? { provider: eff.provider, model: eff.model };
          if (high) high = checkExecutorHigh(high, own.provider, sub);
          else if (!sm.ralph?.executor) return s;
          sm.ralph = { ...(sm.ralph ?? {}), executor: { ...own, ...(high ? { high } : {}) } };
          return { ...s, stage_models: sm };
        });
        out(`${sub}: ${high ? `saved ${high.model}@${high.effort} for high-tier work` : "off"}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "ralph-health") {
        const health = parseRalphHealth(arg);
        const r = save((s) => ({ ...s, stage_models: { ...(s.stage_models ?? {}), health } }));
        out(`ralph-health: saved ${health.provider}:${health.model}@${health.effort}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "ralph-gate") {
        const r = save((s) => ({ ...s, stage_models: parseRalphGate(arg, s.stage_models) }));
        out(`ralph-gate: saved ${r.after.stage_models.ralph.gate_lanes.map((g) => `${g.lane}:${g.role}=${g.model ?? "default"}`).join(" ")}; settings file ${savedIn(r)}\n`);
        return 0;
      }
      if (sub === "hold-policy") {
        const [policy, seconds, ...more] = arg.split(":");
        if (more.length || (seconds !== undefined && !/^[1-9]\d*$/.test(seconds))) throw new Error(`hold-policy: ${show(arg)} must be ${HOLD_POLICIES.join("|")}, with whole seconds after a colon for ask_timeout only`);
        const r = save(({ hold_timeout_sec: _dropped, ...s }) => ({ ...s, hold_policy: policy, ...(seconds !== undefined ? { hold_timeout_sec: Number(seconds) } : {}) }));
        out(`hold-policy: saved "${holdPolicyLabel(r.after.hold_policy, r.after.hold_timeout_sec)}"; settings file ${savedIn(r)}\n`);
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
        if (key === "hold_policy") delete next.hold_timeout_sec;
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
