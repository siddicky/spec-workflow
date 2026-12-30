---
name: spec-settings
description: "Shows and changes the operator's settings for the spec-workflow plugin: the TypeSafe API key, --auto mode, JSON stage/role model presets (RALPLAN, RALPH executor/attester/visual/health/gate), and effort-only routing defaults (mode, effort ladders, ceiling) that spec-flow, spec-environment, spec-ralplan and spec-ralph pass to every new run. Use when the operator asks to set, replace or check the TypeSafe or Jev API key, toggle auto mode, turn effort-only routing on/off/shadow, adjust model presets or effort tiers, or says 'settings', 'configure routing' or 'plugin settings'. It writes two files under ~/.config, makes no paid call and changes no run."
argument-hint: "[show]"
---

# Spec Settings

**On Codex**, read [Codex runtime conventions](../../references/codex-runtime.md) before following this procedure.

One menu for what every new run inherits. Default provider capabilities, stage/role model presets (including `stages.build.visual` = `codex:gpt-6.1-terra`), and model-aware effort ladders live in `review-tracker/server/models.json` and `review-tracker/server/routing-menu.json`; `~/.config/spec-workflow/settings.json` holds your overrides. Every change runs through `review-tracker/bin/spec-settings.mjs`, which validates against the tracker's own schemas before writing.

The script is `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/spec-settings.mjs` (below: `spec-settings`). It makes no tracker call and no model call.

1. Run `spec-settings show` and print the table as it is. With `show` as the skill's argument, stop there.
2. Ask with `AskUserQuestion` which setting to change. After each change run `show` again, print it, and ask again until the operator picks **Done**.

| Choice | Ask for | Run |
|---|---|---|
| **TypeSafe API key** | see "The key" below | `key set -`, then `key status` (or `key clear` to remove) |
| **Auto mode (`--auto`)** | `on` or `off` (auto-selects `(Recommended)` options between stages and inside `spec-ralplan`, `spec-environment`, and `spec-ralph` after `spec-interview` approves the spec) | `set auto <on\|off\|true\|false>` |
| **Plan holds (`hold_policy`)** | `ask` (the operator answers each spec-ralph plan hold), `ask_timeout` (the operator has 15 s, or the seconds given, to answer, then it goes back to the plan), `auto_policy` (the tracker answers it by rule and the build never stops for it) or `always_back` (never asked; a deviation goes back to the plan, and the task is returned on its last iteration). Under the last two, rule 5 comes first and accepts a deviation on any iteration when the task would close without the deviation, the reviewer's `DEFECT-FILES:` line is a usable file list, every file on it is test or helper code, and nothing the tracker measured speaks against the close. New builds only: a running build changes with `set_hold_policy` | `set hold-policy <ask\|ask_timeout[:<seconds>]\|auto_policy\|always_back>` |
| **Routing mode** | `off`, `shadow` (decide and record each effort tier, run fixed settings) or `live` (dynamically adjust effort per turn while keeping configured providers and model families fixed) | `set routing <off\|shadow\|live>` |
| **Effort ladders & menu** | per provider or normalized model family and tier (`quick`, `standard`, `high`): the effort level | `set effort-tier <cli-or-model>:<tier>=<effort>[,...]`, or `set routing-menu <file.json\|->` for a whole effort-only menu |
| **Routing ceiling** | the highest tier effort routing may choose on its own: `quick`, `standard` or `high` | `set routing-ceiling <quick\|standard\|high>` |
| **Stage & role models** | RALPLAN per-provider models, RALPH executor / attester / visual (`gpt-6.1-terra`) / cycle health audit (`gpt-6-luna` at `high`) / wave-gate lanes, or a full `stage_models` JSON file | `set ralplan-model <provider>=<model>[,...]`, `set ralph-executor <provider>[:<model>]`, `set ralph-executor-high <model>[@<effort>]\|off` (the executor's model for work live routing puts in the high tier; same provider), `set ralph-attester <provider>[:<model>]`, `set ralph-visual <provider>[:<model>]`, `set ralph-health <provider>[:<model>][@<effort>]` (the lane that audits each wave; effort `high` when left out), `set ralph-gate <lane>:<role>=<model>[,...]`, or `set stage-models <file.json\|->` |
| **Migrate legacy settings** | rewrite an older `settings.json` that still holds `executor_vendor` or per-tier `model` entries | `migrate` |
| **Reset to defaults** | confirm first: removes saved settings and leaves the TypeSafe key intact | `unset <auto\|routing\|routing-ceiling\|routing-menu\|stage-models\|hold-policy>`, once for each |
| **Done** | | |

3. When the script exits non-zero, show its stderr verbatim, change nothing else, and ask again.

**The key.** Recommend that the operator write it from their own terminal, so that it never enters this session: `printf '%s' '<key>' | node <script> key set -`. When they paste it in chat instead, write it with `key set -` fed by a quoted heredoc. Never echo the key, repeat it in a reply, pass it as an argument, or put it in a file name. `TYPESAFE_API_KEY` in the tracker's environment still comes first, and `key clear` removes the saved key.

**What the settings do.** `spec-flow`, `spec-environment`, `spec-ralplan` and `spec-ralph` pass the saved arguments (`spec-settings args`, with optional `--stage flow|environment|plan|build`) to every new run unless the operator overrides them with flags for that run, and `spec-flow` shows them in its brief. A run already created keeps the settings it was created with. `SPEC_ROUTING=off` in the tracker's environment overrides every routing mode. `live` makes one TypeSafe request per turn to choose the effort tier; without a key, every routed call falls back to the run's fixed effort while keeping configured providers and models intact.
