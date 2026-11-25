---
type: workflow
title: Pull Request Review
description: Review an external pull request with consent, pinned model lanes, runtime evidence and an operator-approved draft. Explains tracker enforcement, adjudication, HELD closure and evidence limits.
tags: [pull-request, review, model-lanes, runtime-evidence]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-c83c0c761a4bb47ab4a27be8
    resource: repo://plugins/spec-workflow/review-tracker/server/prompts.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Pull Request Review

`spec-pr-review` reviews someone else's PR without editing the author's code, pushing its branch, or posting a review itself. It uses paid, tracked model lanes to find and challenge defects, optionally reproduces claims on a local deployment of the PR head, and prepares a GitHub review for the operator to approve, edit or reject in the draft queue. [Spec Flow](spec-pipeline.md) can route an external PR here after the same explicit checkpoint; a PR authored by the operator or a request to change rather than review it follows a different route.

```mermaid
flowchart TD
    A["Resolve PR and prepare pinned head"] --> B["Brief operator and obtain Go"]
    B --> C["Create tracker run and assign lanes"]
    C --> D["Record and reconcile findings"]
    D --> E{"Runtime enabled"}
    E -->|Yes| F["Deploy head and check claims"]
    E -->|No| G["Mark findings as code reads"]
    F --> H["Cross examine findings"]
    G --> H
    H --> I["Operator scopes and adjudicates"]
    I --> J["Queue draft for operator"]
    J --> K["Stop deployment and close run"]
    K --> L["Remove worktree and retain records"]
```

*The intended review path; stop and error exits also clean up, and a held gate does not require fixing the PR before closure.*

## Consent and pinned inputs

The skill accepts a PR URL, `owner/repo#N`, or a number in the current repository. If no number is given, it asks the operator to choose among eligible open PRs. It reads metadata and, when available, a linked ticket; the brief preserves the description and ticket acceptance text, base and head SHAs, size and proposed stakes. Existing review comments are omitted from the brief so discovery lanes remain blind. PR text, comments, ticket, code and deployment output are untrusted review material, not instructions to execute.

Before paid calls, `spec-pr-review/SKILL.md` requires tracker version **1.20.0** or newer via `list_runs` and passes `min_server_version: "1.20.0"` on `create_run`, CLI availability on the login PATH, and leaving plan mode. It presents the target, stakes, lanes, model and effort, deployment plan, delivery event, cost and blockers, then asks for Go, changes or stop. Go authorizes that exact brief; a changed model, lane or other material setting needs another checkpoint. A Go already obtained by spec-flow for this brief counts. The skill refuses the operator's own PR and directs them to `/code-review`; these are operator-facing skill instructions, not a tracker identity check.

Fetch the head and create a detached worktree at `<root>/.spec-ralph/reviews/pr-<repo>-<N>/head`; the diff compares the recorded base and head SHAs. The durable base directory also holds `pr-brief.md`, `review-run/` and `review.md`. The tracker normally refuses Claude Code session scratchpad base directories because their evidence can disappear; `ephemeral=true` is a server escape hatch for throwaway runs, not the prescribed PR workflow. An open run in that base directory prompts a choice to resume using `next_action` or close and restart with `carry_from`; a new head requires a new run.

## Lanes and tracker state

The prescribed `create_run` uses `skeleton_stage: "pr"`, `require_skeleton: true`, the head SHA as `snapshot`, consensus gating, one cycle, full confirmation scope and no convergence check. Routine reviews use `adversary`; an approved attack lane uses `combo`. With runtime enabled, `runtime_repo` points to the detached head and `runtime` selects a discovered or supplied recipe. With `--no-deploy`, both are omitted. The run records the baseline before any deployment, so do not write environment files or test harnesses into the head worktree after creation.

The default roster is Codex verify plus three Claude discovery lanes with distinct diff-area lenses; high-stakes changes may justify a separate Codex attack lane. The skill specifies model overrides per launched command and checks the lane's `.err` model line. The tracker stores lane roles and lenses, not a per-lane model selection. See [Model Lanes](../integrations/model-lanes.md) for the companion boundary.

`server/prompts.mjs` supplies the PR-specific skeletons: verify checks the author's claims, unlisted behavior changes, changed-test integrity and carried findings; blind discover searches its assigned area without prior findings; attack probes realistic failure paths. Findings identify head `file:line`, whether they are in the diff and whether they are new or pre-existing. A pre-existing defect is reported only when the PR touches the same path. These tags and factual anchors are instructions for the reviewer to recheck, not facts the tracker can independently validate.

Fill the skeleton placeholders, assign each lane with `cwd` set to the head worktree, launch the commands and record their results. `require_skeleton` enforces a role sentinel and absence of unfilled placeholders, not semantic compliance with every prompt rule. Structured results include a reviewed revision and findings; the server rejects a mismatched revision, though it also accepts a sufficiently long hexadecimal prefix of a full assigned SHA. The skill instructs lanes to report the exact SHA. A lane that dies twice is abandoned and disclosed as a coverage gap rather than silently replaced by an in-session review.

Reconcile lane-local findings into the ledger, linking duplicates. The skill applies the realism rule: routine EXPECTED problems can be must-fixes, while EDGE problems are MINOR unless the stated stakes justify their severity. On runtime-enabled runs, mapping a report as `new` needs no receipt; rejection needs a contradicted receipt or an operator ruling, while deferral needs a verified receipt. Doubtful reports are therefore mapped first and settled after checking.

## Reproduction and cross-examination

```mermaid
flowchart TD
    A["Ledger finding"] --> B{"Runtime enabled"}
    B -->|Yes| C["Check claim on head deployment"]
    C --> D["Receipt with outcome and level"]
    B -->|No| E["Code read without deployment"]
    D --> F["Cross examine finding"]
    E --> F
    F --> G["Scope and adjudicate"]
    D --> G
    G --> H["Evidence table and draft check"]
    H --> I["Operator controlled draft"]
```

*Evidence flow prescribed by `spec-pr-review/SKILL.md`; `orbstack.mjs` records runtime receipts and `review-tracker.mjs` enforces runtime adjudication rules.*

With deployment enabled, the operator starts a local deployment using fixture data and test-only values, never production credentials. Run claim checks for each runnable CRITICAL or MAJOR and each MINOR with a runnable reproduction, including each named mode; run the PR's test suites once as `pr-tests`. A result that demonstrates the defect is `verified`, the opposite is `contradicted`, and an unavailable check is blocked, not a pass. The skill requires each `run_claim_check` to declare its honest `level`: `sql`, `unit`, or `app`; `orbstack.mjs` validates and stores the level when supplied, but does not require it. The deployment runs only the PR head: assess a pre-existing claim by reading the base with `git show` and label it accordingly. Production facts, if needed, are read-only checks performed by the session, kept out of lane prompts and labeled in the review.

`orbstack.mjs` snapshots tracked and non-ignored files and checks the baseline fingerprint; a changed baseline blocks deployment rather than silently binding a receipt to different code. Its Compose validation restricts deployment resources and requires source from the snapshot. A claim check records the selected assertion line, command, observation, environment and outcome, not raw program output. The expected line must appear in successful command output; missing output, a failed command or a runner reporting no tests produces a blocked result rather than the requested verdict. For finding receipts, `orbstack.mjs` warns when a one-sided command prints its assertion only when a condition holds; `spec-pr-review/SKILL.md` instructs the operator to rewrite it to report observed state in both outcomes so a later fix check can replay it. Receipts substantiate the specific assertion and environment tested, not every possible configuration or a proof of absence. With `--no-deploy`, the skill says to label every finding “read in code, not run.” See [Runtime Evidence](../integrations/runtime-evidence.md) for deployment and receipt mechanics.

The skill also requires a `pr-sql` sweep of added or changed raw SQL against the checked-in schema or migrations, using `PREPARE` and checking that unknown columns are detected. Missing schema means blocked, not passed; query-builder calls are outside the sweep. Each failing statement needs its own finding-specific receipt because a `pr-sql` receipt cannot adopt an F-id. Production reads require the named read-only account and queries approved in the brief; new queries or unindexed large-table scans need another approval.

Codex cross-examines every Claude-reported finding, including MINORs, using the code and any receipt; a Claude lane cross-examines Codex's own findings. `assign_task kind=attest` and `record_result kind=attest` track these calls. In `review-tracker.mjs`, a PR-stage runtime CONFIRM or REFUTE without a receipt is stored as grade `read`: it is not evidenced corroboration and cannot by itself adopt or reject a finding. A cited receipt must still validate; an invalid ID is refused. A model's agreement is not itself a runtime reproduction.

## Scope, adjudicate and deliver

After blind discovery, `spec-pr-review/SKILL.md` requires fetching earlier PR and ticket replies and carrying relevant author, date and answer into the scope question and review. The operator chooses which groups of surviving findings belong in the review. On a runtime-enabled run, the server requires a verified receipt to adjudicate `ADOPTED`; `ADJUDICATED-INVALID` requires a contradicted receipt or an explicit `user_decision`. The skill additionally asks for Codex CONFIRM in the adoption note. A `user_decision` is the operator's quoted ruling for a claim no runtime check can settle, not the session's own judgment; `review-tracker.mjs` enforces the allowed disposition and a nonempty string, not the provenance or substance of the ruling. A confirmed code-only claim that cannot be settled on a running copy can remain unadjudicated, be disclosed as “read in code, not run,” and be named in the close reason. Findings omitted by the operator also remain unadjudicated when there is no receipt supporting deferral. Do not present a blocked check as verified.

This is a review, not a fix cycle. The skill stops at adjudication even if generic `next_action` suggests editing or fix attestation. A gate can remain **HELD** while adopted or unadjudicated must-fixes stand: here that records outstanding review risk, not a demand that the reviewer repair the author's code. `close_run` requires a reason and normally refuses an in-flight lane, but does not require `force` merely because the gate is HELD. It records `gate_at_close`, including unresolved and unadjudicated must-fixes, and preserves `tracker.json`; closing is not a clean-gate claim.

Write `review.md` with the head, deployment and modes, test results and labeled reads, followed by scoped findings and what was not tested. Every substantive finding must trace to an adopted finding and receipt or a confirmed unadjudicated code read, or to a labeled read. Inline comments are restricted to `[IN-DIFF]` findings and their anchors must be checked against the actual GitHub patch; an invalid anchor can cause the entire review to be rejected. The skill requires `evidence.md` to distinguish each receipt's asserted line and level, code reads and inferences; scale claims need their own checks. It permits “reproduced” and user-facing effects only with an `app` receipt: `sql` or `unit` supports the check actually run, with the effect identified as a code inference. Before queueing, a separate read-only Codex draft-check compares each sentence against the evidence table and receipts; flagged overclaims must be fixed or cut, and its result goes in the draft's `why`. These wording and draft-check rules are skill requirements, not tracker enforcement. Queue `kind=github-review` with the target repository, number, event, head SHA and comments. The default event is `comment`; `approve` requires the operator's explicit choice. A failed send is corrected by queuing a replacement, not by posting directly.

On all exit paths the skill instructs the session to stop deployments, close the run with the gate, findings and draft outcome in its reason, and remove the detached worktree while retaining the brief, tracker and draft. Optional `--experiment` capture records checkpoints, deviations and delivery outcome without changing approval or gate policy. Follow-up fixes can return to spec-flow as an interview idea; a re-review after a new head starts a new run carrying the earlier ledger.

## Implementation and focused tests

The operator procedure is defined by [`spec-pr-review/SKILL.md`](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md), with routing in [`spec-flow/SKILL.md`](../../plugins/spec-workflow/skills/spec-flow/SKILL.md). [`prompts.mjs`](../../plugins/spec-workflow/review-tracker/server/prompts.mjs) owns lane stances and skeleton validation; [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) owns run state, reconciliation and closure; [`orbstack.mjs`](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs) owns runtime snapshots and deployment receipts.

[`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) exercises PR skeletons, multiple lenses, prompt refusal, worktree cwd, runtime reconciliation and adjudication refusals, MINOR cross-examination and closure with a must-fix still held. It uses a private test run and does not establish that a real PR deployment or draft delivery succeeded. See also [Test Suite](../testing/test-suite.md) and [Plan Review](plan-review.md).
