#!/usr/bin/env node
// spec-settings — the operator's saved settings (TypeSafe API key, routing mode, menu, ceiling) that the skills pass to every new run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jevAvailability } from "../server/jev.mjs";
import { effortError } from "../server/prompts.mjs";
import { show } from "../server/router-schema.mjs";
import { MODES, TIERS, defaultMenu, effectiveMode, resolveMode, validateMenu } from "../server/router.mjs";

// command name -> key of the settings file (the argument name the tracker's tools take)
const SETTINGS = { routing: "routing", "routing-menu": "routing_menu", "routing-ceiling": "routing_ceiling" };
const KEYS = ["routing", "routing_menu", "routing_ceiling"];
const EXECUTOR_VENDORS = ["claude", "codex", "agy", "run"];
const USAGE = `usage: node spec-settings.mjs <command>
  args                                      the saved routing arguments as one JSON object ({} when none)
  show [--json]                             the saved settings and what a new run will use
  set routing <off|shadow|live>             the routing mode
  set routing-ceiling <quick|standard|high>  the highest tier routing may choose on its own
  set routing-menu <file.json|->            a whole menu: the claude, codex (and optional agy) tier lists and executor_vendor
  set executor-vendor <tier=vendor,...>     which vendor runs the executor at each tier: claude, codex, agy or run
  unset <routing|routing-ceiling|routing-menu>  remove one saved setting
  key set <file|->                          save the TypeSafe API key from a file or from stdin (it is never printed)
  key clear                                 remove the saved TypeSafe API key
  key status                                whether a TypeSafe API key is present, and from where

Settings file: SPEC_WORKFLOW_SETTINGS, else $XDG_CONFIG_HOME/spec-workflow/settings.json, else ~/.config/spec-workflow/settings.json.
TypeSafe API key: ~/.config/typesafe/api_key, the file server/jev.mjs reads.
Exit: 0 done, 1 refused (nothing was written), 2 usage.`;

const SHIPPED_MENU = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "routing-menu.json");
// jev.mjs fixes this path when it loads and exports nothing for it: the same expression keeps the two equal.
const KEY_FILE = path.join(os.homedir(), ".config", "typesafe", "api_key");

function settingsFile() {
  const override = process.env.SPEC_WORKFLOW_SETTINGS?.trim();
  if (override) return path.resolve(override);
  const base = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
  return path.join(base, "spec-workflow", "settings.json");
}

const jsonProblem = (e) => {
  const at = /\(line \d+ column \d+\)/.exec(String(e?.message ?? e))?.[0];
  return at ? ` ${at}` : "";
};

// A failure names the file and never quotes its text.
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

function readMenu(from) {
  if (from === "-") return parseJson(stdin(), "the menu from stdin");
  const { value, missing } = readJson(path.resolve(from), "menu file");
  if (missing) throw new Error(`menu file ${from} does not exist`);
  return value;
}

const present = (s) => Object.fromEntries(KEYS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));

// The server stays the one validator of a run's routing, so a setting is checked with its validators before it is saved.
function checkSettings(raw) {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("a settings file must hold a JSON object");
  const s = {};
  for (const k of Object.keys(raw)) {
    if (!KEYS.includes(k)) throw new Error(`unknown setting ${show(k)}: a settings file holds ${KEYS.join(", ")} only`);
    s[k] = raw[k];
  }
  if (s.routing !== undefined && !MODES.includes(s.routing)) throw new Error(`routing ${show(s.routing)} must be one of ${MODES.join("|")}`);
  if (s.routing_ceiling !== undefined && !TIERS.includes(s.routing_ceiling)) throw new Error(`routing_ceiling: ${show(s.routing_ceiling)} must be one of ${TIERS.join("|")}`);
  if (s.routing_menu !== undefined) {
    const r = validateMenu(s.routing_menu, { effortError, ceiling: s.routing_ceiling });
    if (!r.ok) throw new Error(r.error);
    if (!r.menu.claude || !r.menu.codex) throw new Error("routing_menu: a saved menu needs both tier lists, claude and codex");
    s.routing_menu = r.menu;
  }
  return present(s);
}

function readSettings() {
  const file = settingsFile();
  const { value, missing } = readJson(file, "settings file");
  if (missing) return { file, modified: null, settings: {} };
  let settings;
  try {
    settings = checkSettings(value);
  } catch (e) {
    throw new Error(`settings file ${file}: ${e?.message ?? e}`);
  }
  return { file, modified: fs.statSync(file).mtime, settings };
}

// chmod after the write: the umask cuts the mode a new file is created with.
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

// `update` receives the saved settings and returns what to save instead; a refused result throws before anything is written.
function save(update) {
  const { file, settings } = readSettings();
  const next = checkSettings(update(settings));
  if (Object.keys(next).length) writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  else fs.rmSync(file, { force: true });
  return { file, gone: !Object.keys(next).length, before: settings, after: next };
}

const savedIn = (r) => `${r.file}${r.gone ? " (removed: no setting is left)" : ""}`;

function vendorMenu(spec, saved) {
  const current = saved ?? defaultMenu();
  const map = { ...current.executor_vendor };
  for (const part of spec.split(",")) {
    const [tier, vendor, extra] = part.trim().split("=");
    if (extra !== undefined || !TIERS.includes(tier) || !EXECUTOR_VENDORS.includes(vendor)) {
      throw new Error(`executor-vendor: expected <tier>=<vendor> with a tier of ${TIERS.join("|")} and a vendor of ${EXECUTOR_VENDORS.join("|")}, got ${show(part.trim())}`);
    }
    map[tier] = vendor;
  }
  return { claude: current.claude, codex: current.codex, executor_vendor: map };
}

// jevAvailability names no source when the SDK is missing, so the key's place is read here too, in the order it reads it.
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
      // The argument is left out on purpose: a key typed where its file belongs must not come back.
      throw new Error(`the key file cannot be read (${e?.code ?? e?.message}): name a file that holds the key, or pass - to read it from stdin`);
    }
  }
  if (!text.trim()) throw new Error(from === "-" ? "stdin holds no key" : "the file holds no key");
  writeFileAtomic(KEY_FILE, text.trim());
  const k = keyState();
  if (k.source === null) throw new Error(`the key was saved to ${KEY_FILE}, which the server does not read`);
}

function view() {
  const { file, modified, settings } = readSettings();
  const dflt = effectiveMode(resolveMode({}));
  const savedMode = settings.routing;
  const eff = savedMode === undefined ? dflt : effectiveMode(savedMode);
  return {
    settings_file: { path: file, exists: modified !== null, modified },
    typesafe: keyState(),
    kill_switch: dflt.mode_reason === "kill switch",
    routing: { mode: eff.mode, mode_reason: eff.mode_reason, saved: savedMode ?? null, source: savedMode === undefined ? "default" : "saved" },
    routing_ceiling: { value: settings.routing_ceiling ?? null, source: settings.routing_ceiling === undefined ? "none" : "saved" },
    routing_menu: { menu: settings.routing_menu ?? defaultMenu(), source: settings.routing_menu === undefined ? "shipped default" : "saved" },
    args: present(settings),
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
  const { settings_file: f, routing: r, routing_ceiling: c, routing_menu: m } = s;
  const lines = [
    row("Settings file", f.exists ? `${f.path} (saved ${f.modified.toISOString()})` : `none yet (a new setting goes to ${f.path})`),
    row("TypeSafe API key", keyText(s.typesafe)),
    row("TypeSafe SDK", s.typesafe.sdk_installed ? "installed" : "missing"),
    row("Kill switch", s.kill_switch ? "ON (SPEC_ROUTING=off is set in this shell: every run here routes off)" : "not set"),
    row("Routing mode", `${r.mode} (${r.saved !== null ? `saved "${r.saved}"` : `not saved: a new run takes ${r.mode}${r.mode_reason ? `: ${r.mode_reason}` : ""}`})`),
    row("Routing ceiling", c.value === null ? "none" : `${c.value} (saved)`),
    row("Routing menu", m.source === "saved" ? "saved" : `shipped default (${SHIPPED_MENU})`),
  ];
  for (const cli of ["claude", "codex", "agy"]) for (const e of m.menu[cli] ?? []) lines.push(`  ${cli.padEnd(8)} ${e.tier.padEnd(10)} ${e.model}  ${e.effort}`);
  lines.push(`  executor vendor ${Object.entries(m.menu.executor_vendor).map(([tier, vendor]) => `${tier}=${vendor}`).join(" ")}`);
  lines.push(row("Run arguments", JSON.stringify(s.args)));
  return lines.join("\n");
}

const vendorText = (menu) => Object.entries(menu.executor_vendor).map(([tier, vendor]) => `${tier}=${vendor}`).join(" ");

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
    case "args":
      if (sub !== undefined) return usageError("args takes no argument");
      out(`${JSON.stringify(present(readSettings().settings))}\n`);
      return 0;
    case "show": {
      if (sub !== undefined && sub !== "--json") return usageError(`unknown option ${show(sub)}`);
      const s = view();
      out(sub === "--json" ? `${JSON.stringify(s, null, 2)}\n` : `${render(s)}\n`);
      return 0;
    }
    case "set": {
      if (sub === undefined) return usageError("set needs a setting");
      if (arg === undefined) return usageError(`set ${sub} needs a value`);
      const key = SETTINGS[sub];
      if (key === undefined && sub !== "executor-vendor") return usageError(`unknown setting ${show(sub)}`);
      const value = sub === "routing-menu" ? readMenu(arg) : arg;
      const r = save((s) => (sub === "executor-vendor" ? { ...s, routing_menu: vendorMenu(arg, s.routing_menu) } : { ...s, [key]: value }));
      const savedKey = sub === "executor-vendor" ? "routing_menu" : key;
      const what = typeof r.after[savedKey] === "string" ? `"${r.after[savedKey]}"` : vendorText(r.after.routing_menu);
      out(`${sub}: saved ${what}; settings file ${savedIn(r)}\n`);
      return 0;
    }
    case "unset": {
      const key = SETTINGS[sub];
      if (key === undefined) return usageError(sub === undefined ? "unset needs a setting" : `unknown setting ${show(sub)}`);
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
