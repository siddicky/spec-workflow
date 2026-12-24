---
type: workflow
title: Post-Build Property Guards and Model Conformance
description: How spec-guard records bounded TLA+ checks for operator-selected known issues, and what KI-69 trace replay establishes about the recorder.
tags: [spec workflow, model checking, known issues, evidence, conformance]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-24T22:24:01.872Z
sources:
  - id: openwiki-source-c808786681ec0f18462c3d1c
    resource: repo://.claude/specs/guard-integrity.conformance/KI-69/Conformance.md
  - id: openwiki-source-9c50fac38f8f3854f5e82803
    resource: repo://.claude/specs/monotonic-gate-convergence-ki-20.trace.md
  - id: openwiki-source-5818bbe9da388943ed629ca4
    resource: repo://.claude/specs/monotonic-gate-convergence.guards.md
  - id: openwiki-source-e8835867a151e1989a64bdb6
    resource: repo://.claude/specs/monotonic-gate-convergence.guards/KI-20/Property.md
  - id: openwiki-source-2d5f4769ab5c172620702964
    resource: repo://.claude/specs/monotonic-gate-convergence.known-issues.md
  - id: openwiki-source-eb9640afef6c6f7b340210e5
    resource: repo://plugins/spec-workflow/review-tracker/server/evidence-report.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-27c5227e791aea95da0dc9d4
    resource: repo://plugins/spec-workflow/review-tracker/test/conformance-report.test.mjs
  - id: openwiki-source-2a3a9e0f82f733924344cab7
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-record-concurrent-publication.test.mjs
  - id: openwiki-source-387f92d90d9e7d7da7d9808c
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-record-drifted-pass.test.mjs
  - id: openwiki-source-456b18831a25ae38ec5538c7
    resource: repo://plugins/spec-workflow/review-tracker/test/ki20-ac2.test.mjs
  - id: openwiki-source-e95169b911869ffb0c220252
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-full-capture-preflight.test.mjs
  - id: openwiki-source-6aafb7cebf90d270804fce6b
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-named-controls-preflight.test.mjs
  - id: openwiki-source-3549b28bc5f53ad701339dd8
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-property-preflight.test.mjs
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-9bc8c103944d13881aa6bbaf
    resource: repo://plugins/spec-workflow/skills/spec-guard/property-checks.md
  - id: openwiki-source-6c34fc092bbebc367e3e2d1b
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/abstraction.mjs
  - id: openwiki-source-e30954dd884a79f6d54439f1
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs
  - id: openwiki-source-1093af7adddfef27cc47d330
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs
  - id: openwiki-source-0770e1552f035165ea2bff4d
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs
  - id: openwiki-source-26c0a8a17e67aec4c8b9a443
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs
  - id: openwiki-source-73115b274a7b714e0da1da9f
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh
  - id: openwiki-source-24921fbc2a6510b48eebaafd
    resource: repo://plugins/spec-workflow/skills/spec-guard/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2026-12-24T22:24:01.872Z" }
---

`/spec-guard <slug>` is an optional stage after the slug’s build closes `complete`. At that handoff, `spec-flow` lists open rows from `.claude/specs/<slug>.known-issues.md` as **deferred edge cases** (ID, trigger, and signal) and offers the guard stage. Being listed does not schedule a check: the stage starts only on direct request or on the operator’s Go through `spec-flow`, and the operator picks which known issues to check. Results go in `.claude/specs/<slug>.guards.md` and the selected rows’ Status cells.

This is not a [build gate](build-waves.md): a pass neither closes the issue nor authorizes shipping, and a failure offers a fix spec rather than editing code. See the [spec lifecycle](spec-lifecycle.md) for how the stages fit together.

A guard result belongs in the guards record, not in the [build completion evidence](build-evidence.md). The build report always prints `none (spec-guard evidence is not part of the build report)` under **Checked within bounded models**. That line does not tell you whether a guard was run; check `<slug>.guards.md` for the result. Build evidence labeled `property tested` comes from [tracker-run reference-oracle checks](build-evidence.md#freeze-the-reference-before-verifying-production), not TLC. The report lists the case count, seed, and reference digest prefix for that evidence.

New [build plans](plan-review.md) cannot use property pins: the tracker refuses a `[property: ...]` pin, a `## Property files` section, or a build check command that names `tlc-check.sh`. The tracker checks the commands it would run, not plan prose or the bodies of project scripts. Use the post-build guard stage for model-checking evidence instead.

## Model the consequence, not the response

Agree on the rule, bounds, and assumptions in product language before drafting files under `.claude/specs/<slug>.guards/<KI id>/`. For example, with two attempts and possibly late or lost responses, check that the **provider records at most one charge**, not that the client sees only one success. The body models the relevant actions; `Rules.tla` extends it with safety invariants and a `Witness` predicate. `Property.md` records the agreed sentence, `Bounds:`, `Assumptions:`, and `Rules:` matching the invariants in `Normal.cfg`.

A credited pass needs three things from TLC:

1. **Normal run:** all declared invariants hold under `Normal.cfg`.
2. **Reachability witness:** the scenario actually occurs within those bounds. The runner substitutes `NotWitness == ~Witness` as the invariant and expects TLC to violate it. Otherwise a model that never retries could pass vacuously.
3. **Negative control per rule:** `Broken.cfg` must violate a rule named in `Normal.cfg`. For each remaining rule, TLC runs `Broken.<rule>.cfg` and must violate that specific rule. Each control changes exactly one guard constant and leaves the other directives intact. A deadlock, parse error, or violation of the wrong rule does not count.

**Preflight comes before TLC.** The runner requires `Property.md`, `Rules.tla`, `Normal.cfg`, and `Broken.cfg`. If `Normal.cfg` names more than one rule, provide `Broken.<rule>.cfg` for **every** rule, including the one you expect `Broken.cfg` to violate. The runner validates the available named controls up front, even though it won't run the named control for the rule already credited by `Broken.cfg`. Use plain `Name = value` constant bindings (one per line), not `<-` substitutions or `[Module]` overrides. Missing required files or invalid control configurations produce `NOT CHECKED` without starting TLC for that check.

A normal-run violation ends the check with `VIOLATED`; an unreachable witness after a clean normal run ends it with `NOT CHECKED`, not a pass or a counterexample. The runner checks TLC's completion output against its exit code: a clean result needs exit `0` and at least one distinct state; an invariant violation needs exit `12`. The recorder credits results only with the pinned TLC JAR, run through local Java or the container runner, and never through the `TLC_CMD` test hook. A pass is evidence about safety **in the model and within the stated bounds**, not liveness or proof that the implementation satisfies the rule. See the [modeling guide](../../plugins/spec-workflow/skills/spec-guard/property-checks.md) for the complete retry example.

## Bind and maintain the evidence

Record once per entry with `guard-record.mjs <specs dir> <slug> <KI id> <model dir> <tracker file> [<fix slug>]`. The tracker must identify a closed `complete` build of the slug; workspace builds use their run-specific tracker. The recorder records the build revision and checkout HEAD and checks ancestry and worktree cleanliness outside `.claude/specs/`. For explicit binding, replace the tracker argument with `--commit <40-hex>`; the recorder resolves the commit and requires an approved spec. In a workspace supply `--commit <alias>=<sha>` for each repo.

The recorder runs the skill’s checker on a private model snapshot. Each attempt under `<slug>.guards.evidence/<KI id>/<attempt>/` preserves `result.json` with revision, model and config digests, property and checker identity, and available runner output and raw TLC output and exit codes. The recorder checks that the runner’s outcome line agrees with its exit status. A pass needs raw `.out` and `.rc` files for the normal run, witness, and each credited negative control; a failure needs both files for the normal run. A standalone runner result can still be decided if evidence could not be written, but the recorder will block rather than credit a result with required files missing. A new attempt does not replace earlier attempts; the issue’s section in `<slug>.guards.md` shows its result and history.

The [property preflight regression](../../plugins/spec-workflow/review-tracker/test/tlc-property-preflight.test.mjs) checks that a missing `Property.md` produces `NOT CHECKED` without invoking TLC. The [full capture regression](../../plugins/spec-workflow/review-tracker/test/tlc-full-capture-preflight.test.mjs) uses stubbed Java to check that the capture workflow recreates the normal-violation and unreachable-witness output files with raw exit codes `12` and `0`, respectively. Those are TLC exit codes, not recorder statuses.

**Model-only versus code-linked.** A model-only pass reports `model checked (coverage: none declared; drift not detected)`. A code-linked guard uses `Coverage.json` to name synced commits, definition anchors and hashed code ranges, and optionally patterns for writes to the state the rule observes. The model body cites the bound commit and mirrored source lines. A clean registry tells the recorder that the declared coverage still matches; it is not an implementation verifier. Once an attempt records coverage, removing the registry blocks later attempts rather than silently falling back to model-only evidence.

- **Recheck (`--check`):** rerun covered models without redrafting. `guard-maintain.mjs entries <specs dir> <slug>` discovers entries with a registry or recorded coverage. Valid drift findings skip TLC. A recheck also compares covered hashes with the last credited pass to detect a rollback that makes the registry look clean, unless the registry was resynced to a strict descendant of the pass’s HEAD.
- **Maintain (`--maintain`):** use `guard-maintain.mjs report <model dir>` to distinguish changed, moved, renamed, unlocated, and pending ranges from uncovered writer hits. An unchanged range shifting within the same file is not drift. `report` prints the finding count and exits `0` for no findings, `1` for findings, or `2` for an input or command error. With the operator, restate changed ranges in `head_lines`, re-add an unlocated item at its new location as `pending`, and cover real writers. Exclude only false positives, using exact line text and a reason. `guard-maintain.mjs resync <model dir>` refuses unresolved unlocated items, new writer hits, or changed ranges without `head_lines`. On success it rewrites the registry to HEAD, adopting the resolved paths and ranges and clearing `pending` and `head_lines`. Neither maintenance command restores `guarded` Status: update the model’s source citations and record again to earn a new pass.
- **Property changes:** a covered guard can block when its property or rule definitions change without approval. Use `--approve-property <token>` only after operator approval; a mismatched token for a covered guard with a valid current property is refused before publication.

**Counterexamples.** The guards section keeps the normal-run violation trace. Use `Review.md` to map the trace actions, in order, to bound source lines and distinguish real bugs, model artifacts, and unverified steps. After the operator’s Go, `--run-replay` runs a declared replay only on `VIOLATED`, without a shell in a temporary checkout at the replay repo’s bound commit. The replay test must already be present there. The runner requires both the expected exit code and output marker to credit reproduction or non-reproduction; otherwise replay is inconclusive. Review and replay are separate from the model outcome and do not change it. The implementation-verifier evidence class remains `unavailable`.

## Worked example: KI-20

The [monotonic-gate-convergence guard index](../../.claude/specs/monotonic-gate-convergence.guards.md#ki-20) records a failure at the original bound revision. The [property](../../.claude/specs/monotonic-gate-convergence.guards/KI-20/Property.md) models one task, one lane, up to two iterations, and one test-integrity flag per head. TLC found that a task without an agreed review rule could close `done` when a `FIXED` re-attestation left the flag unanswered a second time. The model covered KI-20’s unanswered-flag case, not its superseded-reproduction or long-command cases.

The guard record says replay `not run`; the [separate investigation](../../.claude/specs/monotonic-gate-convergence-ki-20.trace.md) documents a local reproduction. The [known-issues row](../../.claude/specs/monotonic-gate-convergence.known-issues.md) now marks KI-20 fixed by the follow-up spec, while the guard index still shows the failure at the original binding. The [implementation regression tests](../../plugins/spec-workflow/review-tracker/test/ki20-ac2.test.mjs) check the tracker directly: a repeated unanswered flag demotes `FIXED` to `PARTIAL`, leaving the task open below the iteration cap or returning it at the cap; answering the flag `OK` on re-attestation allows `FIXED` to close the task. These tests are separate from the recorded model outcome and do not turn it into a pass.

## KI-69: Does the recorder follow the publication model?

KI-69 checks the guard recorder itself, not the implementation behind every property guard. The [guard skill](../../plugins/spec-workflow/skills/spec-guard/SKILL.md#L91-L102) separates trace generation (pinned TLC on the host) from fixture replay (Node, no Java). The harness runs the real recorder and compares its files with the model at each step. This is separate from replaying a product counterexample with `--run-replay`.

```mermaid
flowchart TD
    Model["KI-69 publication model"] --> TLC["Generate traces with pinned TLC"]
    TLC --> Fixtures["Normal and broken trace fixtures"]
    Fixtures --> Replay["Replay against recorder with Node"]
    Replay --> Compare["Compare projected files to model states"]
    Compare --> Report["Report base verdict and control results"]
```
*The harness checks recorder behavior against bounded model traces, separately from the guard's TLC result.*

The [checked-in report](../../.claude/specs/guard-integrity.conformance/KI-69/Conformance.md) records 322 normal traces, 1332/1332 non-stutter transitions and zero discrepancies at recorder SHA-256 prefix `c851a3b62f91`. It records all 322 traces as admitted divergences, not exact matches. The synthetic controls detected five of six recorder mutants; the separate broken-configuration control reproduced the modeled masquerade. These are results for the report's bound recorder, model and fixtures, not an implementation-verifier verdict.

The [comparison](../../plugins/spec-workflow/skills/spec-guard/scripts/conformance/abstraction.mjs#L95-L173) projects disk and model state onto attempts, the published section, issue Status, and the lock. It admits three narrowly defined cases: delayed non-pass section publication while Status is not guarded (AD-1), a demotion that needs no file operation because Status is already not guarded (AD-2), and a crashed holder's lock remaining on disk when the model shows no lock (AD-3). A divergence that would advertise a pass without a latest persisted pass is not admitted. The base verdict requires complete transition coverage with no discrepancies, truncation, or inconclusive traces; an admitted step is not an exact match.

Run `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part base` from the repository root to reproduce the deterministic base report fields without rewriting the report. Verify a single mutant (`M1`–`M6`) or `control` the same way. The harness checks shared fields and reports the first mismatch; `--expected` can point to another JSON report. Timing is excluded from verification: the separate unpaused replay supplies measurements only when exits and final projected states match the stepped replay. The [report regressions](../../plugins/spec-workflow/review-tracker/test/conformance-report.test.mjs#L215-L280) check both distinctions.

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
