// bin/spec-settings.mjs: the operator's saved settings (the routing arguments and the TypeSafe API key), each case under its own HOME.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { effortError } from "../server/prompts.mjs";
import { defaultMenu, resolveMode, validateMenu } from "../server/router.mjs";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(RT, "bin", "spec-settings.mjs");
const SKILLS = path.resolve(RT, "..", "skills");
const SCRIPT_IN_SKILLS = "${CLAUDE_SKILL_DIR}/../../review-tracker/bin/spec-settings.mjs";

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The child's environment: the temporary HOME and its settings file, and none of the variables that change an answer.
function childEnv(homeDir, extra = {}) {
  const env = { ...process.env, HOME: homeDir, SPEC_WORKFLOW_SETTINGS: path.join(homeDir, "settings.json") };
  for (const name of ["XDG_CONFIG_HOME", "TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "SPEC_ROUTING"]) delete env[name];
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

const run = (homeDir, args, { input, extra } = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { env: childEnv(homeDir, extra), encoding: "utf8", input, cwd: RT });
const lines = (r) => r.stdout.split("\n").filter(Boolean);
const savedArgs = (homeDir, extra) => JSON.parse(run(homeDir, ["args"], { extra }).stdout);
const settingsFile = (homeDir) => path.join(homeDir, "settings.json");
const keyFile = (homeDir) => path.join(homeDir, ".config", "typesafe", "api_key");
const view = (homeDir, extra) => JSON.parse(run(homeDir, ["show", "--json"], { extra }).stdout);

// what the server itself answers under this HOME
const serverAvailability = (homeDir, extra) =>
  JSON.parse(
    spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `import { jevAvailability } from ${JSON.stringify(pathToFileURL(path.join(RT, "server", "jev.mjs")).href)}; process.stdout.write(JSON.stringify(jevAvailability()));`],
      { env: childEnv(homeDir, extra), encoding: "utf8", cwd: RT },
    ).stdout,
  );

test("nothing saved: args prints {}, and show says none yet, names the file a new setting goes to and shows the shipped menu", (t) => {
  const h = home(t);
  const a = run(h, ["args"]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.stdout, "{}\n");
  const s = run(h, ["show"]);
  assert.equal(s.status, 0, s.stderr);
  const row = (label) => lines(s).find((l) => l.startsWith(`${label}:`));
  assert.equal(row("Settings file"), `${"Settings file:".padEnd(18)} none yet (a new setting goes to ${settingsFile(h)})`);
  assert.equal(row("Routing ceiling"), `${"Routing ceiling:".padEnd(18)} none`);
  assert.equal(row("Routing menu"), `${"Routing menu:".padEnd(18)} shipped default (${path.join(RT, "server", "routing-menu.json")})`);
  assert.equal(row("Run arguments"), `${"Run arguments:".padEnd(18)} {}`);
  for (const cli of ["claude", "codex"]) {
    const line = `  ${cli.padEnd(10)} ${defaultMenu()[cli].map((e) => `${e.tier}=${e.effort}`).join("  ")}`;
    assert.ok(lines(s).includes(line), `a row for ${cli}: ${line}`);
  }
  assert.ok(lines(s).some((l) => l.startsWith("Auto mode:") && l.includes("off (default)")));
  const j = view(h);
  assert.deepEqual(j.settings_file, { path: settingsFile(h), exists: false, modified: null });
  assert.deepEqual(
    [j.routing.source, j.routing_ceiling.source, j.routing_menu.source],
    ["default", "none", "shipped default"],
  );
  assert.deepEqual(j.routing_menu.menu, defaultMenu());
  assert.deepEqual(j.args, {});
});

test("each set round-trips through args and show, each unset removes it, and the file is written whole, mode 600, with no leftover", (t) => {
  const h = home(t);
  const menu = defaultMenu();
  menu.claude[0].effort = "medium";
  const menuFile = path.join(h, "menu.json");
  fs.writeFileSync(menuFile, JSON.stringify(menu));

  const r1 = run(h, ["set", "routing", "live"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, `routing: saved "live"; settings file ${settingsFile(h)}\n`);
  assert.deepEqual(savedArgs(h), { routing: "live" });

  const r2 = run(h, ["set", "routing-ceiling", "high"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, `routing-ceiling: saved "high"; settings file ${settingsFile(h)}\n`);
  assert.deepEqual(savedArgs(h), { routing: "live", routing_ceiling: "high" });

  const r3 = run(h, ["set", "routing-menu", menuFile]);
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(r3.stdout, /^routing-menu: saved /);
  const normalized = validateMenu(menu, { effortError, ceiling: "high" });
  assert.equal(normalized.ok, true, normalized.error);
  assert.deepEqual(savedArgs(h), { routing: "live", routing_menu: normalized.menu, routing_ceiling: "high" });

  const r4 = run(h, ["set", "effort-tier", "claude-sonnet-5-6:quick=low,high=high"]);
  assert.equal(r4.status, 0, r4.stderr);
  const afterTier = savedArgs(h);
  assert.deepEqual(afterTier.routing_menu.models["claude-sonnet-5-6"], [
    { tier: "quick", effort: "low" },
    { tier: "standard", effort: "high" },
    { tier: "high", effort: "high" },
  ]);

  const r5 = run(h, ["set", "routing-menu", "-"], { input: JSON.stringify(menu) });
  assert.equal(r5.status, 0, r5.stderr);
  assert.deepEqual(savedArgs(h).routing_menu, normalized.menu);

  assert.equal(fs.statSync(settingsFile(h)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(h).sort(), ["menu.json", "settings.json"], "no temporary file is left behind");
  const j = view(h);
  assert.deepEqual(
    [j.settings_file.exists, j.routing.source, j.routing_ceiling, j.routing_menu.source],
    [true, "saved", { value: "high", source: "saved" }, "saved"],
  );
  const table = run(h, ["show"]);
  assert.equal(lines(table).find((l) => l.startsWith("Routing mode:")), `${"Routing mode:".padEnd(18)} live (saved "live")`);

  const u1 = run(h, ["unset", "routing-ceiling"]);
  assert.equal(u1.status, 0, u1.stderr);
  assert.equal(u1.stdout, `unset routing-ceiling: removed; settings file ${settingsFile(h)}\n`);
  assert.deepEqual(Object.keys(savedArgs(h)), ["routing", "routing_menu"]);

  const u2 = run(h, ["unset", "routing"]);
  assert.equal(u2.status, 0, u2.stderr);
  assert.deepEqual(Object.keys(savedArgs(h)), ["routing_menu"]);

  const u3 = run(h, ["unset", "routing-menu"]);
  assert.equal(u3.status, 0, u3.stderr);
  assert.equal(u3.stdout, `unset routing-menu: removed; settings file ${settingsFile(h)} (removed: no setting is left)\n`);
  assert.equal(fs.existsSync(settingsFile(h)), false, "the file goes once it holds no setting");
  assert.equal(run(h, ["args"]).stdout, "{}\n");
  assert.equal(view(h).settings_file.exists, false);

  const u4 = run(h, ["unset", "routing"]);
  assert.equal(u4.status, 0, u4.stderr);
  assert.equal(u4.stdout, `unset routing: nothing was saved for it; settings file ${settingsFile(h)} (removed: no setting is left)\n`);
});

test("a refused set names the setting with the validator's own words and leaves the file as it was", (t) => {
  const h = home(t);
  assert.equal(run(h, ["set", "routing", "shadow"]).status, 0);
  const before = fs.readFileSync(settingsFile(h), "utf8");

  const modeError = (() => {
    try {
      resolveMode({ requested: "turbo" });
    } catch (e) {
      return e.message;
    }
  })();
  const badEffort = defaultMenu();
  badEffort.claude[0].effort = "ultra";
  const incomplete = defaultMenu();
  incomplete.codex = incomplete.codex.filter((e) => e.tier !== "high");
  const onlyClaude = { claude: defaultMenu().claude };
  const put = (name, value) => {
    const file = path.join(h, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const cases = [
    [["set", "routing", "turbo"], modeError],
    [["set", "routing-ceiling", "ultra"], validateMenu(defaultMenu(), { ceiling: "ultra" }).error],
    [["set", "routing-menu", put("bad-effort.json", badEffort)], validateMenu(badEffort, { effortError }).error],
    [["set", "routing-menu", put("incomplete.json", incomplete)], validateMenu(incomplete, { effortError }).error],
    [["set", "routing-menu", put("only-claude.json", onlyClaude)], "routing_menu: a saved menu needs both tier lists, claude and codex"],
    [["set", "routing-menu", put("unknown-key.json", { nope: true })], validateMenu({ nope: true }, { effortError }).error],
    [["set", "effort-tier", "claude:quick=ultra"], "effort-tier: claude.quick"],
    [["set", "effort-tier", "gemini-4-carbon:high=xhigh"], "effort-tier: gemini-4-carbon.high"],
    [["set", "routing-menu", path.join(h, "missing.json")], "does not exist"],
  ];
  assert.ok(modeError && cases[1][1] && cases[2][1] && cases[3][1] && cases[5][1], "each expected refusal is a real one");
  for (const [args, words] of cases) {
    const r = run(h, args);
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.stdout, "", `${args.join(" ")}: nothing is reported as saved`);
    assert.ok(r.stderr.startsWith("spec-settings: ") && r.stderr.includes(words), `${args.join(" ")}: the refusal should carry ${JSON.stringify(words)}: ${r.stderr}`);
    assert.equal(fs.readFileSync(settingsFile(h), "utf8"), before, `${args.join(" ")}: the file is unchanged`);
  }
  assert.deepEqual(savedArgs(h), { routing: "shadow" });
});

test("a settings file that is not valid, or holds what the tracker would refuse, stops args and show with the reason and empty stdout", (t) => {
  const h = home(t);
  const cases = [
    ["{routing: ", "is not valid JSON (line 1 column 2)"],
    ["[1, 2]", "a settings file must hold a JSON object"],
    ["null", "a settings file must hold a JSON object"],
    ['{"colour":"red"}', 'unknown setting "colour"'],
    ['{"routing":"turbo"}', 'routing "turbo" must be one of off|shadow|live'],
    ['{"routing":null}', "routing null must be one of off|shadow|live"],
    ['{"routing_ceiling":5}', "routing_ceiling: 5 must be one of quick|standard|high"],
    ['{"routing_menu":{"claude":[]}}', validateMenu({ claude: [] }, { effortError }).error],
  ];
  for (const [text, words] of cases) {
    fs.writeFileSync(settingsFile(h), text);
    for (const args of [["args"], ["show"], ["show", "--json"]]) {
      const r = run(h, args);
      assert.equal(r.status, 1, `${text} / ${args.join(" ")}: ${r.stderr}`);
      assert.equal(r.stdout, "", `${text} / ${args.join(" ")}: nothing on stdout`);
      assert.ok(r.stderr.includes(`spec-settings: settings file ${settingsFile(h)}`), r.stderr);
      assert.ok(r.stderr.includes(words), `${text}: the reason should carry ${JSON.stringify(words)}: ${r.stderr}`);
    }
    assert.ok(!run(h, ["args"]).stderr.includes("{routing"), "a file that is not JSON is not quoted back");
  }
  // a file the script cannot read is reported too, and nothing replaces it
  const locked = path.join(h, "locked.json");
  fs.writeFileSync(locked, "{}");
  fs.chmodSync(locked, 0o000);
  const r = run(h, ["set", "routing", "live"], { extra: { SPEC_WORKFLOW_SETTINGS: locked } });
  fs.chmodSync(locked, 0o600);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("cannot be read"));
});

test("set effort-tier and stage role presets keep untouched entries and migrate upgrades legacy executor_vendor menus", (t) => {
  const h = home(t);
  assert.equal(run(h, ["set", "effort-tier", "codex:quick=minimal"]).status, 0);
  const a = savedArgs(h);
  assert.deepEqual(Object.keys(a), ["routing_menu"]);
  assert.deepEqual(a.routing_menu.claude, defaultMenu().claude);
  assert.equal(a.routing_menu.codex[0].effort, "minimal");
  assert.equal(view(h).routing_menu.source, "saved");

  // Stage role setters + build stage args
  assert.equal(run(h, ["set", "ralplan-model", "claude=claude-fable-5-2,codex=gpt-6.3-astra"]).status, 0);
  assert.equal(run(h, ["set", "ralph-executor", "agy:gemini-4-neon"]).status, 0);
  assert.equal(run(h, ["set", "ralph-visual", "codex:gpt-6.1-terra"]).status, 0);
  const buildArgs = JSON.parse(run(h, ["args", "--stage", "build"]).stdout);
  assert.equal(buildArgs.executor, "agy");
  assert.equal(buildArgs.executor_model, "gemini-4-neon");
  assert.equal(buildArgs.visual_provider, "codex");
  assert.equal(buildArgs.visual_model, "gpt-6.1-terra");

  // Legacy migration strips model & executor_vendor and preserves uniform executor_vendor into stage_models.ralph.executor
  const legacyFile = path.join(h, "legacy.json");
  fs.writeFileSync(legacyFile, JSON.stringify({
    routing: "live",
    routing_menu: {
      claude: [
        { tier: "quick", model: "claude-sonnet-5-6", effort: "low" },
        { tier: "standard", model: "claude-sonnet-5-6", effort: "medium" },
        { tier: "high", model: "claude-sonnet-5-6", effort: "high" },
      ],
      codex: [
        { tier: "quick", model: "gpt-6.2-sol", effort: "low" },
        { tier: "standard", model: "gpt-6.2-sol", effort: "medium" },
        { tier: "high", model: "gpt-6.2-sol", effort: "high" },
      ],
      agy: [
        { tier: "quick", model: "gemini-4-neon-low", effort: "low" },
        { tier: "standard", model: "gemini-4-neon-medium", effort: "medium" },
        { tier: "high", model: "gemini-4-neon-high", effort: "high" },
      ],
      executor_vendor: { quick: "agy", standard: "agy", high: "agy" },
    },
  }));
  const mig = run(h, ["migrate"], { extra: { SPEC_WORKFLOW_SETTINGS: legacyFile } });
  assert.equal(mig.status, 0, mig.stderr);
  const afterMig = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
  assert.equal("executor_vendor" in afterMig.routing_menu, false);
  assert.equal("model" in afterMig.routing_menu.claude[0], false);
  assert.equal(afterMig.stage_models.ralph.executor.provider, "agy");
  assert.equal(afterMig.stage_models.ralph.executor.model, "gemini-4-neon");
});

test("the TypeSafe API key is written trimmed with mode 600, printed by no command, read by the server and removed by key clear", (t) => {
  const h = home(t);
  const key = "sk-test-0123456789-abcdef";
  const material = [key, key.slice(3)];
  const outputs = [];
  const record = (r) => outputs.push(r.stdout, r.stderr);

  const absent = run(h, ["key", "status"]);
  record(absent);
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(lines(absent)[0], `${"TypeSafe API key:".padEnd(18)} absent: ${serverAvailability(h).reason}; fix: ${serverAvailability(h).configure}`);

  const set = run(h, ["key", "set", "-"], { input: `  ${key}\n\n` });
  record(set);
  assert.equal(set.status, 0, set.stderr);
  assert.equal(lines(set)[0], `TypeSafe API key: saved (${keyFile(h)}, mode 600)`);
  assert.equal(fs.readFileSync(keyFile(h), "utf8"), key);
  assert.equal(fs.statSync(keyFile(h)).mode & 0o777, 0o600);

  // a key typed where its file belongs is not read back, and an empty input replaces nothing
  record(run(h, ["key", "set", key]));
  assert.equal(fs.readFileSync(keyFile(h), "utf8"), key);
  record(run(h, ["key", "set", "-"], { input: " \n" }));
  assert.equal(fs.readFileSync(keyFile(h), "utf8"), key);
  record(run(h, ["key", "set"]));
  record(run(h, ["key", "rotate"]));
  for (const args of [["key", "status"], ["show"], ["show", "--json"], ["args"], ["--help"], ["set", "routing", "live"], ["unset", "routing"]]) record(run(h, args));
  for (const text of outputs) {
    for (const part of material) assert.equal(text.includes(part), false, `an output carries key material: ${text}`);
  }

  const server = serverAvailability(h);
  assert.deepEqual([server.available, server.source], [true, "file"], "jev.mjs reads the file the script wrote");
  const j = view(h);
  assert.deepEqual([j.typesafe.available, j.typesafe.source, j.typesafe.sdk_installed], [true, "file", true]);
  assert.equal(j.typesafe.key_file, keyFile(h));
  assert.equal(run(h, ["key", "status"]).stdout.includes("present, from the key file"), true);

  // the environment variable still comes first, and is not printed either
  const fromEnv = { TYPESAFE_API_KEY: "sk-from-env-987654321" };
  assert.deepEqual([serverAvailability(h, fromEnv).source, view(h, fromEnv).typesafe.source], ["env", "env"]);
  assert.equal(run(h, ["show"], { extra: fromEnv }).stdout.includes("987654321"), false);

  const clear = run(h, ["key", "clear"]);
  assert.equal(clear.status, 0, clear.stderr);
  assert.equal(lines(clear)[0], `TypeSafe API key: removed (${keyFile(h)})`);
  assert.equal(fs.existsSync(keyFile(h)), false);
  assert.equal(serverAvailability(h).available, false);
  assert.equal(lines(run(h, ["key", "clear"]))[0], `TypeSafe API key: no key file to remove (${keyFile(h)})`);
});

test("what args prints is what the tracker accepts: the saved mode resolves and the saved menu and ceiling pass its validator", (t) => {
  const h = home(t);
  for (const args of [["set", "routing", "shadow"], ["set", "routing-ceiling", "standard"], ["set", "effort-tier", "codex:quick=low,high=high"]]) {
    assert.equal(run(h, args).status, 0);
  }
  const a = savedArgs(h);
  assert.deepEqual(resolveMode({ requested: a.routing }), { mode: "shadow", mode_reason: null });
  assert.equal(validateMenu(a.routing_menu, { effortError, ceiling: a.routing_ceiling }).ok, true);
  // a ceiling below a tier the map reaches is the tracker's call, not the script's: it is passed on as saved
  assert.equal(run(h, ["set", "routing-ceiling", "quick"]).status, 0);
  assert.deepEqual(savedArgs(h).routing_ceiling, "quick");
});

test("show reports the kill switch and the mode a new run takes when none is saved", (t) => {
  const h = home(t);
  let j = view(h);
  assert.equal(j.kill_switch, false);
  assert.deepEqual([j.routing.mode, j.routing.saved, j.routing.source], ["off", null, "default"]);
  assert.match(j.routing.mode_reason, /no TypeSafe API key/);

  assert.equal(run(h, ["key", "set", "-"], { input: "sk-for-shadow-1234567890" }).status, 0);
  j = view(h);
  assert.deepEqual([j.routing.mode, j.routing.saved, j.routing.mode_reason], ["shadow", null, null]);

  assert.equal(run(h, ["set", "routing", "live"]).status, 0);
  j = view(h);
  assert.deepEqual([j.routing.mode, j.routing.saved, j.routing.source, j.routing_ceiling.source], ["live", "live", "saved", "none"]);

  const off = { SPEC_ROUTING: "off" };
  const k = view(h, off);
  assert.deepEqual([k.kill_switch, k.routing.mode, k.routing.mode_reason, k.routing.saved], [true, "off", "kill switch", "live"]);
  assert.ok(lines(run(h, ["show"], { extra: off })).includes(`${"Kill switch:".padEnd(18)} ON (SPEC_ROUTING=off is set in this shell: every run here routes off)`));
  // the saved arguments are passed on as saved: the tracker applies the kill switch itself
  assert.deepEqual(savedArgs(h, off), { routing: "live" });
});

test("without SPEC_WORKFLOW_SETTINGS a setting goes to $XDG_CONFIG_HOME/spec-workflow/settings.json, else ~/.config/spec-workflow", (t) => {
  const h = home(t);
  const none = { SPEC_WORKFLOW_SETTINGS: undefined };
  assert.equal(run(h, ["set", "routing", "off"], { extra: none }).status, 0);
  assert.equal(fs.readFileSync(path.join(h, ".config", "spec-workflow", "settings.json"), "utf8"), '{\n  "routing": "off"\n}\n');
  assert.equal(savedArgs(h, none).routing, "off");

  const xdg = path.join(h, "xdg");
  const byXdg = { ...none, XDG_CONFIG_HOME: xdg };
  assert.equal(run(h, ["set", "routing", "shadow"], { extra: byXdg }).status, 0);
  assert.equal(fs.existsSync(path.join(xdg, "spec-workflow", "settings.json")), true);
  assert.equal(savedArgs(h, byXdg).routing, "shadow");

  const deep = path.join(h, "a", "b", "settings.json");
  assert.equal(run(h, ["set", "routing", "live"], { extra: { SPEC_WORKFLOW_SETTINGS: deep } }).status, 0);
  assert.equal(fs.statSync(deep).mode & 0o777, 0o600);
  assert.equal(savedArgs(h, { SPEC_WORKFLOW_SETTINGS: deep }).routing, "live");
});

// "set routing <off|shadow|live>" and "key set <file|->" are the commands "set routing" and "key set"; "args" and "unset <...>" are "args" and "unset".
function commandHead(text) {
  const words = [];
  for (const word of text.trim().split(/\s+/)) {
    if (/^[<\[]/.test(word)) break;
    if (words.length && !["set", "key"].includes(words[0])) break;
    words.push(word);
    if (words.length === 2) break;
  }
  return words.join(" ");
}

test("--help prints the usage, no command is a usage error, and the skill names every command and only commands the script has", (t) => {
  const h = home(t);
  const help = run(h, ["--help"]);
  assert.equal(help.status, 0, help.stderr);
  const usageHeads = lines(help).filter((l) => l.startsWith("  ")).map((l) => commandHead(l.trim().split(/\s{2,}/)[0]));
  assert.deepEqual(usageHeads, [
    "args",
    "show",
    "set auto",
    "set routing",
    "set routing-ceiling",
    "set routing-menu",
    "set effort-tier",
    "set ralplan-model",
    "set ralph-executor",
    "set ralph-executor-high",
    "set ralph-attester",
    "set ralph-visual",
    "set ralph-gate",
    "set stage-models",
    "set hold-policy",
    "unset",
    "migrate",
    "key set",
    "key clear",
    "key status",
  ]);
  assert.equal(run(h, ["--help", "show"]).status, 2);
  assert.equal(run(h, []).status, 2);
  assert.equal(run(h, ["save", "routing", "live"]).status, 2);
  assert.equal(run(h, ["set", "routing", "live", "extra"]).status, 2);
  assert.equal(run(h, ["set", "colour", "red"]).status, 2);
  assert.equal(fs.existsSync(settingsFile(h)), false, "a usage error writes nothing");

  const skill = fs.readFileSync(path.join(SKILLS, "spec-settings", "SKILL.md"), "utf8");
  const skillHeads = new Set();
  for (const [, span] of skill.matchAll(/`([^`\n]+)`/g)) {
    const text = span.replace(/^spec-settings(?:\.mjs)? /, "");
    if (/^(?:args|show|set |unset|key )/.test(text)) skillHeads.add(commandHead(text));
  }
  assert.ok(skillHeads.size >= 8, `the skill names the commands: ${[...skillHeads].join(", ")}`);
  for (const head of skillHeads) assert.ok(usageHeads.includes(head), `the skill names "${head}", which the script does not have`);
  for (const head of usageHeads.filter((x) => /^(?:set|unset|key)/.test(x))) {
    assert.ok(skillHeads.has(head), `the script's "${head}" is missing from the skill`);
  }
});

test("spec-ralph, spec-ralplan and spec-flow hand the operator's saved settings to a run through the script", () => {
  for (const [skill, command] of [["spec-ralph", "args"], ["spec-ralplan", "args"], ["spec-flow", "show"]]) {
    const text = fs.readFileSync(path.join(SKILLS, skill, "SKILL.md"), "utf8");
    assert.ok(text.includes(`node ${SCRIPT_IN_SKILLS} ${command}`), `${skill} runs spec-settings ${command}`);
    assert.ok(text.includes("/spec-settings"), `${skill} names /spec-settings`);
  }
  const own = fs.readFileSync(path.join(SKILLS, "spec-settings", "SKILL.md"), "utf8");
  assert.match(own, /^name: spec-settings$/m);
  assert.ok(own.includes(`node ${SCRIPT_IN_SKILLS}`));
  assert.equal(own.includes("min_server_version"), false, "the skill states no server floor");
});
