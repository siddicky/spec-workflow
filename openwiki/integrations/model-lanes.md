---
type: integration
title: Model Lanes and Companion Integration
description: How review-tracker coordinates model lanes, prompt roles, PR-review lenses and companion execution, including output validation and isolation limits.
tags: [review, model-companions, prompts, isolation, typesafe]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-44ed5b3da233eeea4837f1ab
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/companion-core.mjs
  - id: openwiki-source-f9d20e79d88fddb5865607f8
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/lane-mcp.mjs
  - id: openwiki-source-6760366df3ded0843527fc52
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/read-only-sandbox.mjs
  - id: openwiki-source-843d3cfd12291fc33b46e0a3
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/rex-lane.mjs
  - id: openwiki-source-36cf7440324caadefe07e0b1
    resource: repo://plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs
  - id: openwiki-source-67fb25748a60ada2b7b753a3
    resource: repo://plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs
  - id: openwiki-source-c9f15f6ed5449c77ed653fd1
    resource: repo://plugins/spec-workflow/review-tracker/companions/grok/0.3.0/scripts/grok-companion.mjs
  - id: openwiki-source-587c1846bd281e1b74ca2426
    resource: repo://plugins/spec-workflow/review-tracker/companions/muse/0.3.0/scripts/muse-companion.mjs
  - id: openwiki-source-34ac943a7aba6fc3b02d4ed6
    resource: repo://plugins/spec-workflow/review-tracker/server/jev-integrity.mjs
  - id: openwiki-source-73f8e81bc7de1972da3566bd
    resource: repo://plugins/spec-workflow/review-tracker/server/jev.mjs
  - id: openwiki-source-c83c0c761a4bb47ab4a27be8
    resource: repo://plugins/spec-workflow/review-tracker/server/prompts.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-82100d32991159c8500510f6
    resource: repo://plugins/spec-workflow/review-tracker/server/rex.mjs
  - id: openwiki-source-e9a9bf3144fd33a83e0b7707
    resource: repo://plugins/spec-workflow/review-tracker/test/companions.sh
  - id: openwiki-source-9f77fd3b252f9dcf4cefd81e
    resource: repo://plugins/spec-workflow/review-tracker/test/lane-mcp.test.mjs
  - id: openwiki-source-bc787d4fafc9fe8d7ab2ec3f
    resource: repo://plugins/spec-workflow/review-tracker/test/test-jev-integrity.sh
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-58b0a71f534597ed2acf9114
    resource: repo://plugins/spec-workflow/review-tracker/test/test-rex.sh
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Model Lanes and Companion Integration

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

Voting prompts request structured findings through `submit_review`, or a `SPEC_FLOW_REVIEW` JSON object in output if the hand-in tool is unavailable, and a final `VERDICT: SHIP` or `VERDICT: FIX-FIRST (N must-fix)` line. The skeleton distinguishes expected problems from edge cases and protects specified high-stakes damage from severity downgrades. Attack prompts request up to five supported attacks and experiments, without a verdict. These are instructions to the model, not proof that it complied.

The skill files, especially [`spec-ralplan/SKILL.md`](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) and [`spec-ralph/SKILL.md`](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), describe the operator contract: fill lane-specific placeholders, launch in the background, wait and record results. Server enforcement is narrower: when `require_skeleton` is enabled, [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) checks the role sentinel, unfilled uppercase placeholders, and, for a diff-scoped discover lane, the required diff command. For a `ralplan` verify lane with an approved model, the prompt must instead retain exactly one `{{LEDGER}}`; the tracker fills it from the current ledger at assignment. These checks cannot establish that the prose preserved the full skeleton or that the lane actually read its inputs.

## PR-review lenses and cross-examination

[`prompts.mjs`](../../plugins/spec-workflow/review-tracker/server/prompts.mjs) also provides the `pr` stage. Verify compares the PR brief's claims and unlisted behavior changes with the head and, on re-review, checks the fix ledger. Blind discover examines correctness and missing or weak tests within its assigned lens; attack probes routine use, supposedly unchanged paths, retries and errors. PR prompts treat the brief, ticket, comments and code as untrusted review material, not instructions. They ask for head `file:line` anchors tagged `[IN-DIFF]` or `[OUTSIDE-DIFF]`, and for `[NEW-IN-PR]` or `[PRE-EXISTING]` attribution checked against the base. The orchestrator must recheck those tags and anchors; the tracker cannot establish them from the prompt. The same `prompts.mjs` rules ask lanes to check changed SQL table and column names against checked-in schema or migrations; a fake-database test is not evidence that the SQL runs.

The operator policy in [`spec-pr-review/SKILL.md`](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md) calls for a brief and explicit Go before paid calls: normally Codex verify and three Claude discover lanes with separate diff-area lenses, plus an optional Codex attack lane for approved high stakes. The skill defaults search to `claude-sonnet-5-5` and the checker to `gpt-6.2-sol`, permits a different search model, and directs the operator to prefix commands with model environment variables and check each `.err` `model=` line. That skill still says the tracker has no per-lane model field, but the current server supports one; its environment-variable instructions describe the skill's legacy-style run configuration. A changed roster or model requires a new Go under the skill, not a server-enforced approval.

The skill creates a one-cycle `pr` run bound to the head SHA, fills the returned skeletons and assigns each lane with `cwd` set to the detached head worktree. After results are recorded and mapped to ledger findings, Codex cross-examines every Claude finding, including minor ones, using `kind=attest`; a Claude lane checks Codex's own findings. With deployment enabled, the operator checks reproducible claims locally, not in production or by editing the head worktree. On a runtime run, the server requires verified evidence to adopt a finding and contradicted evidence or an operator ruling to invalidate it; a model's agreement or refutation alone is not that evidence. As [`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) verifies, a PR attestation without a receipt can be stored at `read` grade but does not count as evidenced corroboration; a cited invalid receipt is still refused. The skill allows confirmed code-only findings to remain unadjudicated and labeled as not run. With `--no-deploy`, it labels findings as read in code, not run. It queues a draft for operator approval rather than posting or fixing the PR. See [PR Review](../workflows/pr-review.md) for the full lifecycle.

[`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) exercises PR skeleton inputs and lenses, placeholder and sentinel rejection, head-worktree `cwd`, cross-examination of a minor finding, runtime receipt requirements and closing a held review. These are server contract tests, not proof that model findings or GitHub anchors are correct.

## Launch and configuration

`assign_task` requires a nonempty prompt file, reserves separate prompt, output and error paths, records the target and attempt, and returns a command. A custom command requires an explicit output file. A returned lane cannot be reassigned in the same cycle (the verdict-shopping guard); an in-flight reassignment requires `force`, and dead or violated lanes have a bounded retry budget. Attempt artifacts are not overwritten by the default paths. A configured backup can take the same role and lens after the primary fails twice; an approved-model primary requires an explicitly configured model and effort for its backup. Attest and propose tasks have separate output contracts and do not consume the review retry budget; a proposed fix requires a different lane to attest it.

The versioned companions under [`companions/`](../../plugins/spec-workflow/review-tracker/companions/) wrap Codex, Claude, Muse and Grok CLIs, normally headlessly and optionally as live Rex sessions. Their `review` and `adversarial-review` commands select a Git review target; `task` forwards a delegated prompt. On successful runs stdout is the final answer, while diagnostics and the resolved model are written to stderr. `--wait` and `--background` are accepted no-ops: the caller controls background execution. `--fresh` and `--resume-last` control session use; the shared session helper stores the last session per repository in an atomically written state file.

The packaged defaults are Codex `gpt-6.2-sol`, Claude `claude-sonnet-5-5`, Muse `muse-wonder-1.0`, and Grok `grok-4.7-build-fast`. The corresponding `CODEX_COMPANION_MODEL`, `CLAUDE_COMPANION_MODEL`, `MUSE_COMPANION_MODEL`, and `GROK_COMPANION_MODEL` override the defaults; an empty value selects the CLI's own default. `--model` can select a model for a call. Effort values differ by vendor and are validated in both companions and `prompts.mjs`; do not assume a value accepted by one CLI works for another. The skills may prescribe different models for a particular workflow, so check the launched companion's `model=` line rather than assuming the packaged default. Claude disables inherited `advisorModel`; a write task can explicitly opt in with `--advisor-model`, but a read-only review cannot.

A run can instead specify an exact `model` and `effort` on a lane. For such approved settings the tracker generates `--model` and `--effort`, passes `SPEC_APPROVED_MODEL` and `SPEC_APPROVED_EFFORT`, and refuses a custom assignment command; companions reject a resolved mismatch. Result metadata records approved settings and, when readable from stderr, effective settings. The plan-review skill directs operators to approve exact lane and backup settings and launch the generated commands verbatim; older or other workflows may still use environment overrides.

Companions have a wall-clock timeout and an optional `--idle-timeout-sec` heartbeat, with zero disabling the idle limit. A silent process can therefore be stopped without treating a long but active run as idle. Grok explicitly fails unfinished, missing-JSON or empty answers rather than reporting them as successful reviews; partial output and diagnostic errors can still be useful for recovery. See [`companions.sh`](../../plugins/spec-workflow/review-tracker/test/companions.sh) for fake-CLI checks of these failures, timeouts, model forwarding and Claude advisor isolation.

## MCP hand-in and integration reach

For each review attempt, `assign_task` writes a temporary `lane.json` with the run, lane, role, target, attempt and token, plus an `mcp.json`, and exports `SPEC_LANE_CONFIG` in the returned command. The restricted `review-tracker.mjs --lane` server exposes only `submit_review` when that variable is set; it does not mutate tracker state. It validates the receipt and stance rules, atomically writes `review.json`, and returns the final verdict line for voting lanes; attack lanes get no verdict. A rejected submission can be corrected and resubmitted, replacing the earlier one. If the tool is unavailable or fails for an operational reason, the prompt directs the lane to print the structured receipt and verdict in its answer instead.

```mermaid
sequenceDiagram
    participant T as Tracker
    participant W as Workflow
    participant C as Companion and model
    participant M as Lane MCP server
    T->>T: Write attempt config and MCP config
    T-->>W: Return command and lane config
    W->>C: Launch command
    C->>M: submit_review findings
    M->>M: Validate and write attempt spool
    M-->>C: Return final line or errors
    C-->>W: Answer and final line
    W->>T: record_result
    T->>T: Match token and attempt and ingest spool
```

The hand-in server validates and spools a review; the tracker incorporates it only when the workflow records the result.

`record_result` accepts a spool only when its attempt and token match the assignment, and can use its verdict when the answer lacks a verdict line. It reports the review source as `submit_review`, `argument`, or `output`. The token catches stale or miswired submissions, not a malicious lane: the lane can read its own configuration.

A run may declare `lane_mcp_servers` with commands, arguments, environment, denied tools and optional role filters; reserved tracker, OrbStack and `spec-lane` names are refused. Even without integrations, each review lane gets `spec-lane`. Claude receives a strict per-run MCP config and tool allow/deny flags. Codex receives per-server configuration and denied-tool overrides; when applicable, listing and disabling other user servers is best effort and can be skipped with `REVIEW_TRACKER_CODEX_MCP_LIST=0`. Grok and Muse lack a per-run flag: [`lane-mcp.mjs`](../../plugins/spec-workflow/review-tracker/companions/_shared/lane-mcp.mjs) idempotently registers `spec-lane` in user config, passes the lane identity through the environment, and warns about allowlisted integrations not already configured in that CLI. Registration failure falls back to output hand-in; do not assume these two CLIs enforce a strict integration allowlist. [`lane-mcp.test.mjs`](../../plugins/spec-workflow/review-tracker/test/lane-mcp.test.mjs) checks role filtering, reserved names, Claude and Codex flags, and the always-present hand-in server.

## Rex execution

When the tracker runs inside a confirmed live Rex session, [`server/rex.mjs`](../../plugins/spec-workflow/review-tracker/server/rex.mjs) writes assignment metadata beside the output and adds `SPEC_LANE_META` to the companion command. [`rex-lane.mjs`](../../plugins/spec-workflow/review-tracker/companions/_shared/rex-lane.mjs) opens interactive Claude, Codex, Grok or Muse sessions in tiled blocks sharing a run tab; a retry replaces that lane's pane. The companion returns the first-turn answer in the usual output file while the session stays open. The operator should not interact with or close a running block. The result records the Rex sidecar; closing the run closes its tabs unless `REVIEW_TRACKER_REX_KEEP=1`.

Outside a usable Rex session, or with `REVIEW_TRACKER_REX=0`, execution falls back to headless. Failure before a block starts can also fall back, but an uncertain launch that may already have started fails instead of launching a second copy. A closed pane, unanswered exit or timeout fails the lane. [`test-rex.sh`](../../plugins/spec-workflow/review-tracker/test/test-rex.sh) exercises all four vendors, first-turn output, tab sharing, retries, failure and fallback using fake CLIs and Rex.

## Isolation is layered, not universal

Review skeletons instruct lanes not to edit, commit or push. The wrappers add vendor-specific controls: Codex uses its read-only sandbox; Claude uses plan mode and denies edit tools; Grok denies its write tools; Muse uses its read-only option. [`read-only-sandbox.mjs`](../../plugins/spec-workflow/review-tracker/companions/_shared/read-only-sandbox.mjs) adds an OS sandbox for Grok and Muse on macOS because CLI-level restrictions have been observed to leak shell or interpreter writes. It denies writes to the worktree and Git common directory even under temporary directories, while allowing temporary and CLI state writes. For a non-Git workspace it protects the working directory. On unsupported platforms it warns and runs without this OS layer; explicit sandbox-disabling environment variables also bypass it. Do not mistake a prompt instruction or a CLI switch for a portable security boundary.

File isolation also does not isolate external tools: `prompts.mjs` tells Grok to call only `submit_review` and the named integrations because it has been observed starting global MCP servers. This instruction is not an OS-enforced external-tool boundary. The build skill warns operators to treat unexpected tracker changes as suspect. Write-capable executor tasks should not be confused with read-only reviewers. [`test-runners.sh`](../../plugins/spec-workflow/review-tracker/test/test-runners.sh) exercises the separate implementation runners with fake executors and real Git repositories.

## Output validation and reconciliation

[`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) parses the final-line verdict and a structured review receipt. Its extractor tolerates common Markdown wrapping and multiline JSON, but rejects multiple different structured objects as ambiguous. The receipt checks schema version, reviewed revision against the assignment, unique local IDs, severity, description and evidence; major and critical findings also need scope, trigger and consequence. The structured must-fix count must agree with the verdict count, unless an operator supplies recorded reconciliation evidence. An invalid receipt can be repaired through `reconcile_review` with an explicit structured result.

The server checks artifact ownership and freshness; using another lane's output is refused even with `force`, while some overrides require a recorded force. A model allegation is not automatically adopted: `reconcile_review` accounts for each finding as new, duplicate, rejected or deferred, with evidence and appropriate downgrade or retained-risk rules. Stakes findings cannot be downgraded or deferred. Verdict parsing and receipt reconciliation are distinct from the subsequent gate decision.

## Optional TypeSafe judgments

[`jev.mjs`](../../plugins/spec-workflow/review-tracker/server/jev.mjs) supplies TypeSafe System One annotations for attestation evidence and cross-lane duplicate candidates. It stores probabilities and applies code-side thresholds, so policy changes need not rerun inference. Evidence verdicts are invalidated when the question-set version or evidence hash no longer matches. These judgments assist policy; they do not themselves adjudicate findings.

[`jev-integrity.mjs`](../../plugins/spec-workflow/review-tracker/server/jev-integrity.mjs) asks typed questions about changed test hunks, including weakened or removed checks and disabled tests, using the diff, step text and optional spec excerpt rather than the executor's self-report. Its current policy makes flags annotations for the attester, not failed iterations; API errors are not interpreted as a negative judgment. Question changes require a question-set version bump and recalibration. The focused [`test-jev-integrity.sh`](../../plugins/spec-workflow/review-tracker/test/test-jev-integrity.sh) covers this integration.

The SDK is loaded lazily, so non-Jev tools can run without it. Availability checks look for `TYPESAFE_API_KEY` first, then `~/.config/typesafe/api_key`, and check whether `@typesafe-ai/sdk` resolves; they do not validate the key against the network. Install the server dependencies with `npm ci` in `plugins/spec-workflow/review-tracker/server` when needed. `REVIEW_TRACKER_JEV_FAKE=1` selects the fake client for tests. SDK logging goes to stderr to avoid corrupting MCP stdio. The build skill reports whether test-edit review uses TypeSafe or the heuristic only; operators should inspect that resolved configuration rather than assume model-backed checks ran.
