---
type: workflow
title: Post-Build Property Guards
description: Check operator-selected known issues after a completed build, compare bounded models with real code, and publish revision-bound guard evidence.
tags: [spec workflow, model checking, known issues, evidence, conformance]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-01T08:12:21.803Z
sources:
  - id: openwiki-source-db63898651d727db0709a1ad
    resource: repo://.claude/specs/build-close-fixes.guards.md
  - id: openwiki-source-7c92d78519aa9888a71b8c90
    resource: repo://.claude/specs/build-close-fixes.known-issues.md
  - id: openwiki-source-c808786681ec0f18462c3d1c
    resource: repo://.claude/specs/guard-integrity.conformance/KI-69/Conformance.md
  - id: openwiki-source-9c50fac38f8f3854f5e82803
    resource: repo://.claude/specs/monotonic-gate-convergence-ki-20.trace.md
  - id: openwiki-source-d7fa8984a1cc9c18301783ef
    resource: repo://.claude/specs/monotonic-gate-convergence.conformance/KI-20/results/20270101T024257Z-001.json
  - id: openwiki-source-3bf013ab9ad4a242cffbd9d5
    resource: repo://.claude/specs/monotonic-gate-convergence.guards.evidence/KI-20/20270101T024838Z-001/result.json
  - id: openwiki-source-5818bbe9da388943ed629ca4
    resource: repo://.claude/specs/monotonic-gate-convergence.guards.md
  - id: openwiki-source-e8835867a151e1989a64bdb6
    resource: repo://.claude/specs/monotonic-gate-convergence.guards/KI-20/Property.md
  - id: openwiki-source-2d5f4769ab5c172620702964
    resource: repo://.claude/specs/monotonic-gate-convergence.known-issues.md
  - id: openwiki-source-f308b33e1c9c462e52984792
    resource: repo://.claude/specs/monotonic-gate-convergence.mutation/KI-20/20270101T024647Z-001.json
  - id: openwiki-source-eb9640afef6c6f7b340210e5
    resource: repo://plugins/spec-workflow/review-tracker/server/evidence-report.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-43aabb4c5574f383c7be69bb
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-9bc8c103944d13881aa6bbaf
    resource: repo://plugins/spec-workflow/skills/spec-guard/property-checks.md
  - id: openwiki-source-6c34fc092bbebc367e3e2d1b
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/abstraction.mjs
  - id: openwiki-source-6e81c743dc8b12ff6a2f9487
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/replay.mjs
  - id: openwiki-source-e30954dd884a79f6d54439f1
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs
  - id: openwiki-source-1093af7adddfef27cc47d330
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs
  - id: openwiki-source-0770e1552f035165ea2bff4d
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs
  - id: openwiki-source-829e0f734ffe23abe7c64d01
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-mutate.mjs
  - id: openwiki-source-26c0a8a17e67aec4c8b9a443
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs
  - id: openwiki-source-c446ec28467c0438c5d2997f
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-replay.mjs
  - id: openwiki-source-6d689d0d727aaf0397237328
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs
  - id: openwiki-source-73115b274a7b714e0da1da9f
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh
  - id: openwiki-source-24921fbc2a6510b48eebaafd
    resource: repo://plugins/spec-workflow/skills/spec-guard/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-01T08:12:21.803Z" }
---

After a build closes `complete`, [`spec-flow`](../../plugins/spec-workflow/skills/spec-flow/SKILL.md#L288) lists open known issues as **deferred edge cases** with their ID, trigger, and signal. Listing an issue does not schedule a check. [`/spec-guard <slug>`](../../plugins/spec-workflow/skills/spec-guard/SKILL.md#L9-L23) starts only on direct operator request or Go through `spec-flow`. In record mode, the operator picks the known-issue IDs to check; the recorder updates each selected issue’s section in `<slug>.guards.md` and its Status cell, leaving other entries alone. It is not a [build gate](build-waves.md): a pass does not close an issue or authorize shipping. A failure offers a fix spec, not a code edit. See the [spec lifecycle](spec-lifecycle.md).

New [build plans](plan-review.md) cannot use `[property: ...]` pins, a `## Property files` section, or selected build check commands naming `tlc-check.sh`. The tracker checks the commands it would run, not plan prose or the bodies of project scripts. Build evidence labeled `property tested` is [tracker-run reference-oracle evidence](build-evidence.md#freeze-the-reference-before-verifying-production), not TLC; it reports the case count, seed, and reference digest prefix.

## Model the consequence, not the response

Agree on the rule, bounds, and assumptions in product language. With two attempts and possibly late or lost responses, check that **the provider records at most one charge**, not that the client sees only one success. Under `.claude/specs/<slug>.guards/<KI id>/`, the body models the actions; `Rules.tla` extends it with safety invariants and a `Witness` predicate. `Property.md` records the agreed sentence, `Bounds:`, `Assumptions:`, and `Rules:` matching `Normal.cfg`.

A credited pass needs three checks:

1. **Normal run:** all declared invariants hold under `Normal.cfg`. A clean run needs exit `0`, at least one distinct state, and an explicit zero states left on the queue. An invariant violation needs exit `12`; a normal violation ends the check as `VIOLATED` even with states still queued.
2. **Reachable witness:** the runner checks `NotWitness == ~Witness` under the normal bounds and expects TLC to violate it. A clean witness run means `NOT CHECKED`: the scenario was not reached.
3. **Negative control per rule:** `Broken.cfg` must violate a rule named in `Normal.cfg`; each remaining rule must be violated by its `Broken.<rule>.cfg`. Each changes exactly one constant and leaves all other directives intact. A deadlock, parse error, clean pass, or violation of the wrong rule does not count.

Preflight requires `Property.md`, `Rules.tla`, `Normal.cfg`, and `Broken.cfg`. For multiple invariants, supply a valid `Broken.<rule>.cfg` for **every** rule up front, even the one later credited by `Broken.cfg`. Use plain `Name = value` bindings, one per line. Missing files or invalid control configurations yield `NOT CHECKED` before TLC; the [guard suite](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs#L29-L51) checks this for missing `Property.md`. Do not make a check pass by checking less: preflight rejects search-narrowing constructs such as config constraints, `CHECK_DEADLOCK FALSE`, and `ASSUME` in model code. A pass is bounded safety evidence, not liveness or implementation correctness. See the [modeling guide](../../plugins/spec-workflow/skills/spec-guard/property-checks.md).

## Record, recheck, and maintain

Record once per entry with `guard-record.mjs <specs dir> <slug> <KI id> <model dir> <tracker file> [<fix slug>]`. The tracker identifies a closed `complete` build (use the run-specific tracker for workspace builds). For explicit binding, replace the tracker argument with `--commit <40-hex>`; the recorder resolves the commit and requires an approved spec. In a workspace supply `--commit <alias>=<sha>` for each repo. The recorder captures the bound revision and checkout HEAD and checks ancestry and cleanliness outside `.claude/specs/`.

The checker runs on a private snapshot. Attempts under `<slug>.guards.evidence/<KI id>/<attempt>/` retain `result.json` with revision, model and config digests, property and checker identity, and available runner and raw TLC evidence. The outcome line must agree with the runner exit status. A pass needs raw `.out` and `.rc` files for normal, witness, and each distinct credited control; a failure needs both for normal. A standalone runner can classify a run without writable evidence, but the recorder blocks if required files are missing. Only the pinned TLC JAR through local Java or the container earns credit, never `TLC_CMD`. The selected issue’s section in `<slug>.guards.md` shows the latest result and history.

**Approve changes before recording.** For every guard, compare with the latest attempt decided by pinned TLC (`pass` or `failed`): changed `Normal.cfg` constant values, `Property.md` description, invariant names, or any edit to `Rules.tla` need operator approval. Constant order or layout alone does not count. Unreadable constants block without a token. Explain the change and use `--approve-property <token>` only after approval; a combined rule and bounds change uses one token. Approval must be repeated if the checker did not decide. For approvable inputs a wrong token refuses a covered guard before publication and blocks an uncovered one. `guard-changes.mjs <specs dir>` audits recorded rule and description changes without editing history.

**Model-only versus code-linked.** Model-only passes say `model checked (coverage: none declared; drift not detected)`. Code-linked guards cite mirrored source and use `Coverage.json` for synced commits, definition anchors and hashed ranges, and optional writer patterns. A clean registry means declared coverage still matches, not that the implementation was verified. Once coverage is recorded, removing the registry blocks later attempts.

- **Recheck (`--check`):** `guard-maintain.mjs entries <specs dir> <slug>` discovers models with a registry or recorded coverage. Recheck runs without redrafting and compares covered hashes with the last credited pass to detect rollback even with a clean registry, unless the registry was resynced to a strict descendant of that pass’s HEAD.
- **Maintain (`--maintain`):** `guard-maintain.mjs report <model dir>` distinguishes changed, moved, renamed, unlocated, and pending ranges from uncovered writer hits. Unchanged shifts within the same file are not drift. Report exits `0` for no findings, `1` for findings, and `2` for errors. With the operator, restate changed ranges in `head_lines`, re-add unlocated items as `pending`, and cover real writers. Exclude only false positives with exact line text and a reason. `guard-maintain.mjs resync <model dir>` refuses unresolved unlocated items, new writer hits, or changed ranges without `head_lines`. On success it adopts resolved paths and ranges at HEAD and clears `pending` and `head_lines`. Refresh model citations and record again; resync alone does not restore `guarded`.

## Outcomes and publication

```mermaid
flowchart TD
    Req["Recorder request"] --> Admit{"Request accepted?"}
    Admit -->|No| Refused["Refused — exit 3"]
    Admit -->|Yes| Lock{"Lock and write-ahead succeed?"}
    Lock -->|No| NotSaved["Not recorded — exit 2"]
    Lock -->|Yes| Early{"Input, model, coverage, constants, replay or approval blocks?"}
    Early -->|Yes| Blocked["Blocked — exit 2"]
    Early -->|No| Drift{"Coverage drift found?"}
    Drift -->|Yes| Stale["Stale — exit 4, no TLC run"]
    Drift -->|No| Credit{"Revision, consistency and checker allow credit?"}
    Credit -->|No or NOT CHECKED| Blocked
    Credit -->|Holds| Pass["Pass — exit 0"]
    Credit -->|Violated| Fail["Failed — exit 1"]
```
*The first applicable outcome wins: early blocks precede drift, and drift precedes revision and checker checks.*

| Attempt result | Known-issue Status and next step |
| --- | --- |
| `pass` | `guarded <date>`; the issue remains open. |
| `failed` | `guard failed <date>: <fix slug>`; explain the trace and offer `<slug>-ki-<n>` by default through `spec-flow`. Start the fix only on Go. |
| `blocked` | Demote `guarded` to `guard blocked <date> (last pass <date>)`; otherwise leave Status alone. Use the reason to decide what to repair. Invalid coverage is blocked, not stale. |
| `stale` | Verification drift, not a product counterexample. Replace `guarded`, `guard blocked`, or `guard stale` with `guard stale <date> (last pass <date>)`; otherwise leave Status alone. Run maintenance next. |

The publication lock serializes updates to the guards summary and known-issues file. Before creating an attempt, write-ahead demotes any previous `guarded` Status and publishes an in-progress blocked section. A refusal writes nothing; a lock or write-ahead failure creates no attempt, though partial write-ahead may already have removed old credit. Final publication uses history for the selected issue only. Non-pass Status changes go first; `guarded` is written **last**, after the result and pass section. Save or publication errors block the attempt.

### Refresh the build report separately

Build completion starts **Checked within bounded models** at `none recorded`. After every retained attempt, run `guard-report.mjs <specs dir> <slug> <tracker file>` (use the build tracker even if recording used `--commit`). It replaces only that section in the corresponding closed build’s report. It refuses without overwriting if the report no longer belongs to that run, for example after a later build replaced it. The guard result still stands in the guards file.

`checked` requires a latest eligible pinned pass on the build’s final commit in each repo, or a descendant whose diff from it is only under `.claude/specs/`. Legacy passes recorded before 0.45.0 need re-recording. A replay disagreement overrides a pass; an unfinished or unsaved replay also prevents checked credit. Replay agreement in the report requires a pass for the current model and matching model, driver, view, edit, and covered code, with replay at the final commit or a specs-only descendant. Even an earlier replay with unchanged covered code does not count. Mutation is reported separately and can count from another commit if the judged inputs and covered files still match the build. See [build evidence](build-evidence.md).

## Three kinds of replay

**Counterexample replay** asks whether a particular model violation can be reproduced. Use `Review.md` to map the trace’s actions in order to bound source lines and distinguish real bugs, model artifacts, and unverified steps. With operator Go, `--run-replay` runs the declared test only on `VIOLATED`, without a shell in a temporary checkout at the bound commit, where the test must already exist. The exit and output marker must both match to credit reproduction or non-reproduction. The replay never changes the model outcome.

**Model/code replay** asks whether a model permits sampled behavior of the real code. With operator Go, run `guard-replay.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>]` using pinned TLC and local Java 11+, not the container. In `<slug>.conformance/<KI>/`, the driver runs code in a throwaway checkout and logs JSON lines with actual inputs, observed state and refused steps. `replay.json` defines the view, including all variables the rules read; `edit.json` removes the guard in a throwaway copy. Agreement needs at least 100 distinct runs, all nontrivial actions shown as taken, and two controls: each intentionally wrong view value must be rejected, and at least one comparable run with the guard removed must be rejected. A mismatch is `disagrees`; insufficient evidence is `not established`, never agreement. Refusal starts no driver and writes nothing.

Replay results normally accumulate in `results/<id>.json`. A disagreement immediately takes back a displayed pass in the guards section and Status, not in the build report. An unreadable result or conformance folder, an unfinished or unsaved replay, or an unresolved disagreement can block a recording before drift. For a disagreement or unfinished claim, a subsequent agreeing replay must be on the same commit or one that is not its ancestor; changing inputs or getting `not established` does not clear it. After **every** replay, record again and refresh the report, even after refusal or interruption. If either publication fails, identify which text is still old. If a rejected run breaks the rule, offer a fix rather than weakening the model. If the rule holds, model legitimate missing behavior or correct the driver if it logged the wrong thing.

**Recorder conformance (KI-69)** replays bounded publication-model steps against the recorder itself. Pinned TLC generates normal and broken fixtures on the host; the Node harness replays them without Java. This is neither of the product replays above.

```mermaid
flowchart TD
    Model["KI-69 publication model"] --> TLC["Generate traces with pinned TLC"]
    TLC --> Fixtures["Normal and broken trace fixtures"]
    Fixtures --> Replay["Replay against recorder with Node"]
    Replay --> Compare["Compare projected files to model states"]
    Compare --> Report["Report base verdict and control results"]
```
*The harness compares recorder publication behavior with bounded model traces, separately from the guard’s TLC result.*

The [checked-in report](../../.claude/specs/guard-integrity.conformance/KI-69/Conformance.md) records 322 normal traces, 1332/1332 non-stutter transitions, and zero discrepancies for recorder digest prefix `fc7f86c2a2d2`. All 322 were admitted divergences, not exact matches. Five of six synthetic recorder mutants were detected, and the M1 broken-configuration control reproduced the modeled masquerade. These are results for the bound recorder, model, and fixtures only. After re-recording, they can appear on the `model and code` line only while both recorder and model match. The implementation-verifier evidence class remains `unavailable`.

The [comparison](../../plugins/spec-workflow/skills/spec-guard/scripts/conformance/abstraction.mjs#L95-L173) projects attempts, published section, Status, and lock. It admits delayed non-pass publication while Status is not guarded, a demotion with no file operation when Status is already not guarded, and a crashed holder’s lock remaining on disk. It does not admit a displayed pass without a latest persisted pass. Complete transition coverage with no discrepancies, truncation, or inconclusive traces is required. From the root, `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part base` checks deterministic fields without rewriting the report. Select `M1`–`M6` or `control` to verify that part, or use `--expected` for another JSON report. Timing is excluded; separate unpaused measurements count only when exits and final projections match stepped replay.

## Mutation: test whether the evidence notices a wrong model

With a current agreeing model/code replay and operator Go, run `guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>] [--jobs <1 to 8>]`. It runs real code once for logs and makes one mechanical model change at a time in a copy. A change is **caught** if a rule, replay, witness, or broken configuration detects it. **Equivalent** requires exact comparison of visible steps under every configuration and excludes changes read by a rule or witness. Errors and timeouts are not catches. Results accumulate as `<id>.json` and `<id>.runs.jsonl` in `<slug>.mutation/<KI>/`.

`complete` requires at least one caught change and none open or timed out; changes the checker cannot judge are counted separately and do not prevent completion. An open result calls for better scenarios or explicit operator review, not weaker rules. The optional paid, read-only Codex review requires operator Go and can settle an open or timed-out change only with an evidenced `HARMLESS` verdict; the tool checks the copied evidence, not the reasoning. Results are version-bound and stale inputs require a new run. Mutation neither changes Status nor blocks recording. After mutation or review, record again and refresh the build report.

## Worked examples: what `guarded` means

**Monotonic gate convergence, KI-20.** The original bounded check found that without an agreed review rule, a task could close `done` when a `FIXED` re-attestation left the same integrity flag unanswered a second time. The [property](../../.claude/specs/monotonic-gate-convergence.guards/KI-20/Property.md) covers one task, one lane, and up to two iterations, not the superseded-reproduction or long-command cases. A [separate investigation](../../.claude/specs/monotonic-gate-convergence-ki-20.trace.md) documents a local reproduction. The [guard index](../../.claude/specs/monotonic-gate-convergence.guards.md#ki-20) retains the original failure and lists [attempt `20270101T024838Z-001`](../../.claude/specs/monotonic-gate-convergence.guards.evidence/KI-20/20270101T024838Z-001/result.json#L1-L16) as the current bounded pass at `c5babc2c3240`. The index shows the declared source ranges as current at the pass revision; that is a drift check, not a replay. The recorder did not run a counterexample replay. The [model/code replay](../../.claude/specs/monotonic-gate-convergence.conformance/KI-20/results/20270101T024257Z-001.json#L1-L10) agreed at `2a406013be11` across 133 runs, 130 of them distinct. The [mutation run](../../.claude/specs/monotonic-gate-convergence.mutation/KI-20/20270101T024647Z-001.json#L1-L12) used the replay revision `2a406013be11`; the guard index reports it as complete (58 caught, 6 equivalent, 2 judged harmless, and 98 unreadable by the checker). The [issue row](../../.claude/specs/monotonic-gate-convergence.known-issues.md#L28) says `guarded`, not closed. The historical reproduction and sampled agreement are evidence about the revisions they exercised, not proof of implementation behavior at the bounded-pass revision.

**Build close fixes, KI-2.** The [issue row](../../.claude/specs/build-close-fixes.known-issues.md#L8) describes a quoted `EARLIER …: OK` inside a Markdown image description being mistaken for the reviewer’s own answer and clearing an earlier flag. The [guard index](../../.claude/specs/build-close-fixes.guards.md#ki-2) records a bounded pass for the rule that an earlier flag cannot clear unless a later review itself answered OK. The declared source coverage is current, but the model was not compared with code, and neither counterexample replay nor mutation was run. The issue is marked `guarded`; the pass does not establish that the parser defect is fixed.

See also [Recovery](../operations/recovery.md) and the [Test Suite](../testing/test-suite.md).
