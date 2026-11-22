# Files

- [Experiment capture and local deployment evidence](experiments-and-deployment-evidence.md) - Explains opt-in, immutable review and implementation experiment archives, their recovery and export semantics, and how local OrbStack deployment receipts support review gates.
- [Model companions and deterministic runners](lane-companions-and-runners.md) - Explains how tracker-issued lane commands invoke model CLIs, preserve worktree and execution receipts, and apply evidence-based checks through lane and wave runners. Covers non-vacuous test acceptance, environment and failure baselines, merge gates, and push prevention.
- [Orca pipeline panel integration](orca-panel.md) - Explains how the separate Orca plugin discovers spec-workflow state, derives stage summaries, and exposes read-only pipeline details with a guarded Go action. Clarifies its boundary with the Claude Code plugin and review-tracker MCP server.
