---
type: integration
title: Model Companions and Review Lanes
description: How review-tracker launches independent model lanes, separates review roles, validates their outputs, and optionally uses TypeSafe judgments. Covers model configuration and read-only isolation limits.
tags: [review, model-companions, prompts, isolation, typesafe]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T22:33:40.547Z
sources:
  - id: openwiki-source-7053856a9e72bdf5919b597d
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/idle-heartbeat.mjs
  - id: openwiki-source-6760366df3ded0843527fc52
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/read-only-sandbox.mjs
  - id: openwiki-source-36cf7440324caadefe07e0b1
    resource: repo://plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs
  - id: openwiki-source-67fb25748a60ada2b7b753a3
    resource: repo://plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs
  - id: openwiki-source-b740957296e5d5c9f5f033d9
    resource: repo://plugins/spec-workflow/review-tracker/companions/grok/0.2.0/scripts/grok-companion.mjs
  - id: openwiki-source-3bdfbfb976a8bea719781bae
    resource: repo://plugins/spec-workflow/review-tracker/companions/muse/0.2.0/scripts/muse-companion.mjs
  - id: openwiki-source-34ac943a7aba6fc3b02d4ed6
    resource: repo://plugins/spec-workflow/review-tracker/server/jev-integrity.mjs
  - id: openwiki-source-73f8e81bc7de1972da3566bd
    resource: repo://plugins/spec-workflow/review-tracker/server/jev.mjs
  - id: openwiki-source-c83c0c761a4bb47ab4a27be8
    resource: repo://plugins/spec-workflow/review-tracker/server/prompts.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-e9a9bf3144fd33a83e0b7707
    resource: repo://plugins/spec-workflow/review-tracker/test/companions.sh
  - id: openwiki-source-bc787d4fafc9fe8d7ab2ec3f
    resource: repo://plugins/spec-workflow/review-tracker/test/test-jev-integrity.sh
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T22:33:40.547Z" }
---

# Model Companions and Review Lanes

Review lanes are independent model calls coordinated by review-tracker, not agents that decide the gate on their own. The tracker assigns a role and a snapshot, produces a launch command and records the result; the operator or workflow launches the command and reconciles its findings. The same companion wrappers also run delegated implementation tasks, which have different write permissions. See [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Recovery and Dispatch](../operations/recovery-and-dispatch.md).

```mermaid
flowchart TD
    A["Tracker assigns role and snapshot"] --> B["Operator fills prompt skeleton"]
    B --> C["assign_task checks prompt and returns command"]
    C --> D["Companion runs vendor CLI"]
    D --> E["record_result parses lane artifact"]
    E --> F["Reconcile findings and evidence"]
    F --> G["Gate policy evaluates recorded state"]
```

The review path separates prompt construction, model execution, and gate decisions.

## Role and prompt separation

[`prompts.mjs`](../../plugins/spec-workflow/review-tracker/server/prompts.mjs) defines the `ralplan` and `gate` skeletons. **Verify** sees the fix ledger and checks delivery and test strength; **discover** is blind to earlier findings and the ledger; **attack** looks for ways the plan or merged result fails and does not issue a verdict. Gate prompts additionally focus on merged code, acceptance criteria and test integrity. Workspace gate prompts name each repository's diff and ask the reviewer to check cross-repository interfaces. In diff-scoped plan confirmation cycles, discover reviews changed hunks and affected dependencies rather than re-reviewing the entire plan.

Voting prompts request a `SPEC_FLOW_REVIEW` JSON object, grounded findings, and a final `VERDICT: SHIP` or `VERDICT: FIX-FIRST (N must-fix)` line. The skeleton distinguishes expected problems from edge cases and protects specified high-stakes damage from severity downgrades. Attack prompts request up to five supported attacks and experiments, without a verdict. These are instructions to the model, not proof that it complied.

The skill files, especially [`spec-ralplan/SKILL.md`](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) and [`spec-ralph/SKILL.md`](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), describe the operator contract: fill lane-specific placeholders, launch in the background, wait and record results. Server enforcement is narrower: when `require_skeleton` is enabled, [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) checks the role sentinel, unfilled uppercase placeholders, and, for a diff-scoped discover lane, the required diff command. It cannot establish from those checks alone that the prose preserved the full skeleton or that the lane actually read its inputs.

## Launch and configuration

`assign_task` requires a nonempty prompt file, reserves separate prompt, output and error paths, records the target and attempt, and returns a command. A custom command requires an explicit output file. A returned lane cannot be reassigned in the same cycle (the verdict-shopping guard); an in-flight reassignment requires `force`, and dead or violated lanes have a bounded retry budget. Attempt artifacts are not overwritten by the default paths. Attest and propose tasks have separate output contracts; a proposed fix requires a different lane to attest it.

The versioned companions under [`companions/`](../../plugins/spec-workflow/review-tracker/companions/) wrap headless Codex, Claude, Muse and Grok CLIs. Their `review` and `adversarial-review` commands select a Git review target; `task` forwards a delegated prompt. On successful runs stdout is the final answer, while diagnostics and the resolved model are written to stderr. `--wait` and `--background` are accepted no-ops: the caller controls background execution. `--fresh` and `--resume-last` control session use; Claude and Codex keep per-repository session fragments, whereas Muse and Grok use their state files.

The packaged defaults are Codex `gpt-6.2-sol`, Claude `claude-sonnet-5-5`, Muse `muse-wonder-1.0`, and Grok `grok-4.7-build-fast`. The corresponding `CODEX_COMPANION_MODEL`, `CLAUDE_COMPANION_MODEL`, `MUSE_COMPANION_MODEL`, and `GROK_COMPANION_MODEL` override the defaults; an empty value selects the CLI's own default. `--model` can select a model for a call. Effort values differ by vendor and are validated in both companions and `prompts.mjs`; do not assume a value accepted by one CLI works for another. The skills may prescribe different models for a particular workflow, so check the launched companion's `model=` line rather than assuming the packaged default. Claude disables inherited `advisorModel`; a write task can explicitly opt in with `--advisor-model`, but a read-only review cannot.

Companions have a wall-clock timeout and an optional `--idle-timeout-sec` heartbeat, with zero disabling the idle limit. A silent process can therefore be stopped without treating a long but active run as idle. Grok explicitly fails unfinished, missing-JSON or empty answers rather than reporting them as successful reviews; partial output and diagnostic errors can still be useful for recovery. See [`companions.sh`](../../plugins/spec-workflow/review-tracker/test/companions.sh) for fake-CLI checks of these failures, timeouts, model forwarding and Claude advisor isolation.

## Isolation is layered, not universal

Review skeletons instruct lanes not to edit, commit or push. The wrappers add vendor-specific controls: Codex uses its read-only sandbox; Claude uses plan mode and denies edit tools; Grok denies its write tools; Muse uses its read-only option. [`read-only-sandbox.mjs`](../../plugins/spec-workflow/review-tracker/companions/_shared/read-only-sandbox.mjs) adds an OS sandbox for Grok and Muse on macOS because CLI-level restrictions have been observed to leak shell or interpreter writes. It denies writes to the worktree and Git common directory even under temporary directories, while allowing temporary and CLI state writes. For a non-Git workspace it protects the working directory. On unsupported platforms it warns and runs without this OS layer; explicit sandbox-disabling environment variables also bypass it. Do not mistake a prompt instruction or a CLI switch for a portable security boundary.

File isolation also does not isolate external tools: `prompts.mjs` asks Grok not to call MCP tools because it has been observed starting global MCP servers. The build skill warns operators to treat unexpected tracker changes as suspect. Write-capable executor tasks should not be confused with read-only reviewers. [`test-runners.sh`](../../plugins/spec-workflow/review-tracker/test/test-runners.sh) exercises the separate implementation runners with fake executors and real Git repositories.

## Output validation and reconciliation

[`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) parses the final-line verdict and a structured review receipt. Its extractor tolerates common Markdown wrapping and multiline JSON, but rejects multiple different structured objects as ambiguous. The receipt checks schema version, reviewed revision against the assignment, unique local IDs, severity, description and evidence; major and critical findings also need scope, trigger and consequence. The structured must-fix count must agree with the verdict count, unless an operator supplies recorded reconciliation evidence. An invalid receipt can be repaired through `reconcile_review` with an explicit structured result.

The server checks artifact ownership and freshness; using another lane's output is refused even with `force`, while some overrides require a recorded force. A model allegation is not automatically adopted: `reconcile_review` accounts for each finding as new, duplicate, rejected or deferred, with evidence and appropriate downgrade or retained-risk rules. Stakes findings cannot be downgraded or deferred. Verdict parsing and receipt reconciliation are distinct from the subsequent gate decision.

## Optional TypeSafe judgments

[`jev.mjs`](../../plugins/spec-workflow/review-tracker/server/jev.mjs) supplies TypeSafe System One annotations for attestation evidence and cross-lane duplicate candidates. It stores probabilities and applies code-side thresholds, so policy changes need not rerun inference. Evidence verdicts are invalidated when the question-set version or evidence hash no longer matches. These judgments assist policy; they do not themselves adjudicate findings.

[`jev-integrity.mjs`](../../plugins/spec-workflow/review-tracker/server/jev-integrity.mjs) asks typed questions about changed test hunks, including weakened or removed checks and disabled tests, using the diff, step text and optional spec excerpt rather than the executor's self-report. Its current policy makes flags annotations for the attester, not failed iterations; API errors are not interpreted as a negative judgment. Question changes require a question-set version bump and recalibration. The focused [`test-jev-integrity.sh`](../../plugins/spec-workflow/review-tracker/test/test-jev-integrity.sh) covers this integration.

The SDK is loaded lazily, so non-Jev tools can run without it. Availability checks look for `TYPESAFE_API_KEY` first, then `~/.config/typesafe/api_key`, and check whether `@typesafe-ai/sdk` resolves; they do not validate the key against the network. Install the server dependencies with `npm ci` in `plugins/spec-workflow/review-tracker/server` when needed. `REVIEW_TRACKER_JEV_FAKE=1` selects the fake client for tests. SDK logging goes to stderr to avoid corrupting MCP stdio. The build skill reports whether test-edit review uses TypeSafe or the heuristic only; operators should inspect that resolved configuration rather than assume model-backed checks ran.
