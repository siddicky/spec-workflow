---
type: workflow
title: Post-Build Property Guards
description: How spec-guard checks operator-selected known issues with bounded TLA+ models, binds evidence to revisions, and withdraws credit when checks cannot be maintained.
tags: [spec workflow, model checking, known issues, evidence]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-12T01:17:18.676Z
sources:
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-2a3a9e0f82f733924344cab7
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-record-concurrent-publication.test.mjs
  - id: openwiki-source-387f92d90d9e7d7da7d9808c
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-record-drifted-pass.test.mjs
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-9bc8c103944d13881aa6bbaf
    resource: repo://plugins/spec-workflow/skills/spec-guard/property-checks.md
  - id: openwiki-source-0770e1552f035165ea2bff4d
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs
  - id: openwiki-source-26c0a8a17e67aec4c8b9a443
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs
  - id: openwiki-source-73115b274a7b714e0da1da9f
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh
  - id: openwiki-source-24921fbc2a6510b48eebaafd
    resource: repo://plugins/spec-workflow/skills/spec-guard/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-12-12T01:17:18.676Z" }
---

`/spec-guard <slug>` is an optional stage after a build closes `complete`. The operator chooses known issues from `.claude/specs/<slug>.known-issues.md` using their IDs, triggers, and signals. Start only on direct request or on the operator’s Go through `spec-flow`. This is not a [build gate](build-waves.md): a pass neither closes the issue nor authorizes shipping, and a failure offers a fix spec rather than editing code. See the [spec lifecycle](spec-lifecycle.md) for how the stages fit together.

New [build plans](plan-review.md) cannot use property pins: the tracker refuses a `[property: ...]` pin, a `## Property files` section, or a build check command that names `tlc-check.sh`. The tracker checks the commands it would run, not plan prose or the bodies of project scripts. Use the post-build guard stage for model-checking evidence instead.

## Model the consequence, not the response

Agree on the rule, bounds, and assumptions in product language before drafting files under `.claude/specs/<slug>.guards/<KI id>/`. For example, with two attempts and possibly late or lost responses, check that the **provider records at most one charge**, not that the client sees only one success. The body models the relevant actions; `Rules.tla` extends it with safety invariants and a `Witness` predicate. `Property.md` records the agreed sentence, `Bounds:`, `Assumptions:`, and `Rules:` matching the invariants in `Normal.cfg`.

A credited pass needs three things from TLC:

1. **Normal run:** all declared invariants hold under `Normal.cfg`.
2. **Reachability witness:** the scenario actually occurs within those bounds. The runner substitutes `NotWitness == ~Witness` as the invariant and expects TLC to violate it. Otherwise a model that never retries could pass vacuously.
3. **Negative control per rule:** `Broken.cfg` (and `Broken.<rule>.cfg` for further rules) changes exactly one guard constant and nothing else. TLC must violate the intended invariant; a deadlock, parse error, or different violation does not count.

The runner uses pinned TLC through local Java or a pinned container for credited results. A pass is evidence about safety **in the model and within the stated bounds**, not liveness or proof that the implementation satisfies the rule. See the [modeling guide](../../plugins/spec-workflow/skills/spec-guard/property-checks.md) for the complete retry example.

## Bind and maintain the evidence

Record once per entry with `guard-record.mjs <specs dir> <slug> <KI id> <model dir> <tracker file> [<fix slug>]`. The tracker must identify a closed `complete` build of the slug; workspace builds use their run-specific tracker. The recorder records the build revision and checkout HEAD and checks ancestry and worktree cleanliness outside `.claude/specs/`. For explicit binding, replace the tracker argument with `--commit <40-hex>`; the recorder resolves the commit and requires an approved spec. In a workspace supply `--commit <alias>=<sha>` for each repo.

The recorder runs the skill’s checker on a private model snapshot. Each attempt under `<slug>.guards.evidence/<KI id>/<attempt>/` preserves `result.json` with revision, model and config digests, property and checker identity, and available runner output and raw TLC output and exit codes. A new attempt does not replace earlier attempts; the issue’s section in `<slug>.guards.md` shows its result and history.

**Model-only versus code-linked.** A model-only pass reports `model checked (coverage: none declared; drift not detected)`. A code-linked guard uses `Coverage.json` to name synced commits, definition anchors and hashed code ranges, and optionally patterns for writes to the state the rule observes. The model body cites the bound commit and mirrored source lines. A clean registry tells the recorder that the declared coverage still matches; it is not an implementation verifier. Once an attempt records coverage, removing the registry blocks later attempts rather than silently falling back to model-only evidence.

- **Recheck (`--check`):** rerun covered models without redrafting. `guard-maintain.mjs entries <specs dir> <slug>` discovers entries with a registry or recorded coverage. Valid drift findings skip TLC. A recheck also compares covered hashes with the last credited pass to detect a rollback that makes the registry look clean, unless the registry was resynced to a strict descendant of the pass’s HEAD.
- **Maintain (`--maintain`):** use `guard-maintain.mjs report <model dir>` to distinguish changed, moved, renamed, unlocated, and pending ranges from uncovered writer hits. An unchanged range shifting within the same file is not drift. `report` prints the finding count and exits `0` for no findings, `1` for findings, or `2` for an input or command error. With the operator, restate changed ranges in `head_lines`, re-add an unlocated item at its new location as `pending`, and cover real writers. Exclude only false positives, using exact line text and a reason. `guard-maintain.mjs resync <model dir>` refuses unresolved unlocated items, new writer hits, or changed ranges without `head_lines`. On success it rewrites the registry to HEAD, adopting the resolved paths and ranges and clearing `pending` and `head_lines`. Neither maintenance command restores `guarded` Status: update the model’s source citations and record again to earn a new pass.
- **Property changes:** a covered guard can block when its property or rule definitions change without approval. Use `--approve-property <token>` only after operator approval; a mismatched token for a covered guard with a valid current property is refused before publication.

**Counterexamples.** The guards section keeps the normal-run violation trace. Use `Review.md` to map the trace actions, in order, to bound source lines and distinguish real bugs, model artifacts, and unverified steps. After the operator’s Go, `--run-replay` runs a declared replay only on `VIOLATED`, without a shell in a temporary checkout at the replay repo’s bound commit. The replay test must already be present there. The runner requires both the expected exit code and output marker to credit reproduction or non-reproduction; otherwise replay is inconclusive. Review and replay are separate from the model outcome and do not change it. The implementation-verifier evidence class remains `unavailable`.

## Outcomes and publication

```mermaid
flowchart TD
    Req["Recorder request"] --> Admit{"Request accepted?"}
    Admit -->|No| Refused["Refused — exit 3"]
    Admit -->|Yes| Lock{"Lock and write-ahead succeed?"}
    Lock -->|No| NotSaved["Not recorded — exit 2"]
    Lock -->|Yes| Validate{"Initial inputs, model and coverage valid?"}
    Validate -->|No| Blocked["Blocked — exit 2"]
    Validate -->|Yes| Drift{"Coverage drift found?"}
    Drift -->|Yes| Stale["Stale — exit 4, no TLC run"]
    Drift -->|No| Result{"Remaining checks allow credit?"}
    Result -->|No| Blocked
    Result -->|Holds| Pass["Pass — exit 0"]
    Result -->|Violated| Fail["Failed — exit 1"]
```
*The recorder distinguishes requests that never create an attempt from recorded outcomes; invalid evidence cannot earn a pass.*

| Attempt result | Effect on the known-issue Status and next step |
| --- | --- |
| `pass` | `guarded <date>`; the issue is still open. |
| `failed` | `guard failed <date>: <fix slug>`; explain the trace and offer `<slug>-ki-<n>` by default through `spec-flow`. Start the fix only on Go. |
| `blocked` | Report the reason (for example invalid coverage, inconsistent evidence, or TLC `NOT CHECKED`). Demote `guarded` to `guard blocked <date> (last pass <date>)`; otherwise leave Status alone. Fix the input and record again. |
| `stale` | Verification drift, not a broken model input or product counterexample. Replace `guarded`, `guard blocked`, or `guard stale` with `guard stale <date> (last pass <date>)`; otherwise leave Status alone. Run maintenance next. |

The publication lock serializes updates to the shared guards summary and known-issues file. Before creating an attempt, the write-ahead step demotes any previous `guarded` Status and publishes an in-progress blocked section. A refusal writes nothing; a lock or write-ahead failure creates no attempt, but a partial write-ahead may already have removed old credit. Final publication derives the selected issue’s section and Status from history without changing other entries. Non-pass Status changes go first; `guarded` is written **last**, after the result record and pass section, so an interruption before publication finishes does not advertise a current pass.

Two focused regressions exercise those boundaries: [overlapping blocked publications](../../plugins/spec-workflow/review-tracker/test/guard-record-concurrent-publication.test.mjs) must retain both issues’ demotions and sections; [a pass record with drifted coverage](../../plugins/spec-workflow/review-tracker/test/guard-record-drifted-pass.test.mjs) must not render `model checked`. See also [Recovery](../operations/recovery.md) and the [Test Suite](../testing/test-suite.md).
