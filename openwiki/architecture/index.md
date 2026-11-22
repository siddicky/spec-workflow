# Files

- [Plugin workflow architecture](plugin-workflow.md) - Explains how the spec-workflow Claude Code plugin composes five stage skills with bundled MCP services, which artifacts cross stage boundaries, and how model judgment is separated from deterministic tracker enforcement.
- [Review-tracker architecture and state](review-tracker.md) - Explains how the review-tracker MCP server registers review and implementation tools, persists their distinct run state, derives review gates, and hands execution to external runners. Covers workspace layouts, concurrency safeguards, and the division between tracker, orchestrator, and worker responsibilities.
