---
trigger: always_on
description: Antigravity CLI host runtime conventions for spec-workflow skills and bundled MCP servers
---

# Spec Workflow on Antigravity CLI (`agy`)

The `spec-workflow` skills are authored to work across both Claude Code and Antigravity CLI (`agy`). When running any `/spec-*` skill inside Antigravity:

- **Skill script paths (`${CLAUDE_SKILL_DIR}`)**: Treat `${CLAUDE_SKILL_DIR}` as the directory containing the active skill's `SKILL.md` (use the absolute path shown in your `<skills>` list). For example, if `spec-flow` is at `<plugin>/skills/spec-flow/SKILL.md`, then `${CLAUDE_SKILL_DIR}/scripts/workspace_info.mjs` resolves to `<plugin>/skills/spec-flow/scripts/workspace_info.mjs` and `${CLAUDE_SKILL_DIR}/../../review-tracker/bin/...` resolves to `<plugin>/review-tracker/bin/...`.
- **Interactive checkpoints (`AskUserQuestion`)**: Use the `ask_question` tool whenever a skill instructs you to ask with `AskUserQuestion`.
- **Invoking stage skills**: When a skill instructs you to invoke another stage skill (e.g. "through the Skill tool" or `/spec-interview`, `/spec-ralplan`, `/spec-ralph`, `/spec-deep-dive`, `/spec-guard`, `/spec-environment`, `/spec-pr-review`), read that skill's `SKILL.md` and execute its procedure directly.
- **Bundled MCP servers**: `review-tracker` and `orbstack` are bundled by this plugin (`mcp_config.json`) under server keys `tracker` (`mcp_spec-workflow_tracker_*`) and `orbstack` (`mcp_spec-workflow_orbstack_*`).
- **Large skill files**: `spec-flow`, `spec-ralplan`, and `spec-ralph` exceed Antigravity's 24 KB initial skill load cap. When running one of them, read the rest of its `SKILL.md` with `read_file` (starting around line 200) so no stage rules are missed.
- **`agy` companion lanes**: `agy` is a first-class provider in `review-tracker` (`agy` / `agy-<tag>` review lanes, `executor: "agy"`, `attester: "agy"`, `AGY_COMPANION_MODEL`, and `agy` tiers in `routing-menu.json`).
