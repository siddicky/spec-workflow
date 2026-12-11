---
name: spec-settings
description: "Show and change the operator's settings for the spec-workflow plugin: the TypeSafe API key, and the routing defaults (mode, menu, vendor map, ceiling) that spec-flow, spec-ralplan and spec-ralph pass to every new run. Use when the operator asks to set, replace or check the TypeSafe or Jev API key, to turn model routing on, off or to shadow, to change the model and effort of a routing tier or the vendor that runs a tier, or says 'settings', 'configure routing' or 'plugin settings'. It writes two files under ~/.config, makes no paid call and changes no run."
argument-hint: "[show]"
---

# Spec Settings

One menu for what every new run inherits. Every change is one command of `review-tracker/bin/spec-settings.mjs`: it checks the value with the tracker's own validators before it writes, so nothing can be saved that a run would later be refused for.

The script is `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/spec-settings.mjs` (below: `spec-settings`). It makes no tracker call and no model call.

1. Run `spec-settings show` and print the table as it is. With `show` as the skill's argument, stop there.
2. Ask with `AskUserQuestion` which setting to change. After each change run `show` again, print it, and ask again until the operator picks **Done**.

| Choice | Ask for | Run |
|---|---|---|
| **TypeSafe API key** | see "The key" below | `key set -`, then `key status` |
| **Routing mode** | `off`, `shadow` (decide and record each choice, run the fixed settings) or `live` (run the routed model and effort) | `set routing <off|shadow|live>` |
| **Menu tiers and vendor map** | per CLI and tier (`quick`, `standard`, `high`): the model and the effort; per tier: `claude`, `codex`, `agy` or `run` (the run's own executor) | `set routing-menu <file.json|->` for a whole menu, `set executor-vendor <tier=vendor,...>` for the map alone |
| **Routing ceiling** | the highest tier routing may choose on its own: `quick`, `standard` or `high` | `set routing-ceiling <quick|standard|high>` |
| **Reset to defaults** | confirm first: it removes every saved routing setting and leaves the key | `unset <routing|routing-ceiling|routing-menu>`, once for each |
| **Done** | | |

3. When the script exits non-zero, show its stderr verbatim, change nothing else, and ask again.

**The key.** Recommend that the operator write it from their own terminal, so that it never enters this session: `printf '%s' '<key>' | node <script> key set -`. When they paste it in chat instead, write it with `key set -` fed by a quoted heredoc. Never echo the key, repeat it in a reply, pass it as an argument, or put it in a file name. `TYPESAFE_API_KEY` in the tracker's environment still comes first, and `key clear` removes the saved key.

**What the settings do.** `spec-flow`, `spec-ralplan` and `spec-ralph` pass the saved arguments (`spec-settings args`) to every new run unless the operator sets routing differently for that run, and spec-flow shows them in its brief. A run already created keeps the settings it was created with. `SPEC_ROUTING=off` in the tracker's environment overrides every mode. `live` makes one TypeSafe request per executor iteration, attestation and routed review lane, so without a key every routed call falls back to the run's fixed settings.
