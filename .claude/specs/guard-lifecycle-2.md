# Persistent Spec Guard lifecycle, part 2: dispositions, evidence classes, replay and review, skill text, first target
> Status: APPROVED by user on 2026-12-03

## Goal

Finish program S06 (follow-up to `guard-lifecycle`, whose build i-5aa63450 closed `wave_cap` after building plan steps 1-5). Build the approved but unbuilt plan steps 6-9 of `guard-lifecycle.plan.md` (dispositions and evidence classes in the guards section, counterexample replay and review, the skill/method/Status text, and the first-target guard KI-69 of the recorder's own publication lifecycle), and fix the wave-8 gate findings F-009, F-010 and F-011 (T-16: property approval follow-up to step 5). The designs are the ones approved in `guard-lifecycle.md` (D5, D9, D10, D11, D14; AC-7, AC-8, AC-9, AC-12) and `guard-lifecycle.plan.md` steps 6-9; this spec does not reopen them.

## Project state

- Work: existing. Steps 1-5 of guard-lifecycle are on `program/s06-guard-lifecycle` @ 0f0da28 (wave-8 integration 7b23c3a plus the operator's post-close merge of L-17/T-14).
- What exists that the change must fit:
  - `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (1739 lines at 0f0da28): `--run-replay` is parsed and does nothing (verified: guard-record.mjs:19, :1007-1011, :1129); `renderSection` :373 and `nextStatus` :444 (already emits `guard stale <date> (last pass <date>)`, :455); `main` :1122; `checkModel` :786 computes the model digest inside `checkModelContent` (:796-798) and `modelBefore = digestDir(modelDir)` is taken again later (:1157-1159); the `--approve-property` refusal runs only when `changedBefore()` is true (verified: :1169-1180); `propertyBaseline` takes the earliest credited pass (`passes.find(hasFullHashes)`, else `passes[0]`, verified: :1515-1526); `writeAhead` :1606, `publishAttempts` :1672.
  - `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (steps 1-2: `readCoverage`, drift report, resync, `entries`).
  - Tests at 0f0da28 for steps 1-5 (`guard-coverage*.test.mjs`, `guard-maintain-*.test.mjs`, `guard-record-commit-bound.test.mjs`, `guard-record-coverage.test.mjs`, `guard-record-revision-vectors.test.mjs`, `guard-record-stale-sequences.test.mjs`, `guard-record-property-approval.test.mjs` and the reproduction tests the build added).
  - Not present at 0f0da28 (verified by search): any `Disposition:` or evidence-class line in the section; `guard-record-dispositions.test.mjs`, `guard-record-evidence-classes.test.mjs`, `guard-record-replay.test.mjs`, `guard-first-target.test.mjs`, `spec-guard-lifecycle-docs.test.mjs`; `guard stale` in `skills/spec-guard/SKILL.md`, `skills/spec-flow/SKILL.md`, `docs/how-it-works.md`; row KI-69 in `.claude/specs/guard-integrity.known-issues.md`; `.claude/specs/guard-integrity.guards/`.
- Limits: as in `guard-lifecycle.md` "Limits" (Spec Guard optional; build-bound path, exit codes and Status rules unchanged; orchestrator-serialized shared files untouched except `docs/how-it-works.md` (one Status-list line, step 8); TLC the only backend; no new dependency or state store; never push, PR or merge). In addition: the behaviour steps 1-5 shipped and their tests stay as they are, except where an AC here changes it (AC-1, AC-2).

## Fact base

- Codebase: single repo `spec-workflow` at `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s06/spec-workflow`, base 0f0da28, branch `program/s06-guard-lifecycle`.
- Research (verified): the code facts under Project state (verified: guard-record.mjs lines cited there, read at 0f0da28).
- Research (verified): the approved step 6-9 designs (verified: guard-lifecycle.plan.md:140-217) and the original AC-7/8/9/12 (verified: guard-lifecycle.md AC-7..AC-12).
- Research (verified): T-16's findings and the gate's checks for F-009 and F-011 (verified: `.spec-ralph/tracker.json` task T-16 `names_text`, `local_checks`).
- User: the 26 known issues of `guard-lifecycle.known-issues.md` stay known issues; this spec fixes none of them.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Reuse the approved designs of guard-lifecycle plan steps 6-9 and spec AC-7, AC-8, AC-9, AC-12 unchanged; only line references are refreshed against 0f0da28. | 1 | Approved in guard-lifecycle; the build stopped at the wave cap, not on a design problem. |
| D2 | One spec for steps 6-9 and T-16; the wave cap is a build-checkpoint choice. | 1 | Operator choice. |
| D3 | Stakes carried unchanged from `guard-lifecycle.md`. | 1 | Operator choice. |
| D4 | T-16 fixes as the gate suggested: F-009 validate a supplied token on every covered guard; F-010 token and digest from the same bytes; F-011 pin the earliest-pass baseline with two uncovered passes under different properties. | 2 | Operator choice. |
| D5 | Base 0f0da28 (includes the post-close T-14 merge); KI-23..KI-25 stay known issues. | 2 | Operator choice. |
| D6 | The first-target guard (KI-69) is bound to the integration commit holding everything else in this spec (guard-lifecycle D11), so step 9 depends on every other step. | carried (guard-lifecycle D11) | Its coverage is code this build changes. |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Reuse the approved step 6-9 designs | No new design risk; inherits the original plan's known-issue rulings | Chosen | 1 |
| Simplify: dispositions, classes and text only; replay/review and first target later | Smallest; leaves guard-lifecycle AC-9 and AC-12 (the stated first target) undone | Rejected | 1 |
| Redesign steps 6-9 | Reopens approved decisions with no new evidence against them; costs another review cycle | Rejected | 1 |
| Split off step 9 into guard-lifecycle-3 | Smaller build; the first target, the point of S06, waits another cycle | Rejected | 1 |
| T-16 alone on the light path first | Fast, cheap; steps 6-9 still need a full spec, so two flows instead of one | Rejected | 1 |
| Ship F-010 as a known issue | Saves one fix; Stakes forbid crediting a pass under evidence from another binding | Rejected | 2 |

## Unconfirmed assumptions

- KI-69 is still the next free number in `guard-integrity.known-issues.md` at plan time (KI-68 was last at 670914b); the plan takes the next free number if that changed.

## Acceptance criteria

AC-1 Wrong approval token refused on every covered guard (F-009). For a guard with `Coverage.json` or coverage in its history, `--approve-property <x>` with `x` not equal to the current property token is refused (exit 3, nothing written, checker not run) whether or not the property changed against the baseline, including the first covered recording with no baseline. A guard with no coverage anywhere behaves as at 0f0da28. Fails today: with the property unchanged, a wrong token records an attempt (guard-record.mjs:1178 refuses only when `changedBefore()`); the gate's F-009 check expects `rc=3 attempts=1 checker_calls=0`.

AC-2 Token and digest from the same bytes (F-010). The approval token checked against the baseline and the model digest the end-of-run consistency check compares against come from one read of the model files. An edit to `Property.md` (or a rule definition) between the recorder's model reads and the checker run never yields a credited pass under a token for other bytes: the attempt is not credited (blocked with a "model changed" reason, as the consistency check does today). Fails today: the token comes from `checkModel` (:1157) and `modelBefore` from a later `digestDir` (:1159); an edit between them gives a token for the old bytes and a digest of the new ones.

AC-3 Earliest-pass baseline pinned (F-011). A test plants two eligible credited passes of a previously uncovered guard with different property hashes; the first covered run under the later pass's property is blocked `property changed; not approved` with no checker call. Fails today as a pin: replacing `passes[0]` with `passes.at(-1)` in `propertyBaseline` (:1522) is not caught by `guard-record-property-approval.test.mjs` (the gate's F-011 mutant check).

AC-4 Drift and defects get different dispositions (guard-lifecycle AC-7, plan step 6). The section shows `- Disposition: verification drift; next: /spec-guard <slug> --maintain` for `stale`, `- Disposition: product defect; next: fix spec <fix slug> through /spec-flow` for `failed`, `- Disposition: none` otherwise. A drift-only change never writes `guard failed`; a violation never writes `guard stale`. Fails today: no disposition line.

AC-5 Evidence classes (guard-lifecycle AC-8, plan step 6). The section carries `- Evidence classes:` with `checker`, `replay` and `implementation verifier: unavailable (no implementation verifier configured)` lines as plan step 6 defines; `implementation verified` never appears as a class; a TLC pass under drifted coverage is never `model checked`. Fails today: no evidence-class lines.

AC-6 Counterexample replay and review (guard-lifecycle AC-9, plan step 7). With `--run-replay` on a `VIOLATED` run, the registered replay runs (no shell) in a temporary `git worktree` at the bound commit, never in the operator's tree, and `result.json.replay` records argv, repo, commit, exit, signal, verdict (`reproduced` / `not reproduced` / `inconclusive`), why and output tails; any replay error is `inconclusive` and never changes the outcome; without `--run-replay` nothing is spawned. `Review.md` is validated against the trace in the attempt's raw `Normal.cfg` TLC output and rendered as plan step 7 states; a `failed` result without a valid review shows `Review: missing`; basis is `observed` only for a `reproduced` replay, else `judgment`. Fails today: `--run-replay` changes nothing (:1129) and `Review.md` is ignored.

AC-7 Skill, method and Status text (plan step 8). `skills/spec-guard/SKILL.md` describes the three modes, the `stale` result row and commit-bound usage, `--approve-property` only after the operator approves the new sentence and rules, `--run-replay` only on the operator's Go, dispositions and evidence classes (and that `implementation verified` is not available), and that Spec Guard stays optional; `property-checks.md` documents `Coverage.json`, `Review.md` and the `\* mirrors:` / `\* bound:` citation rule; `skills/spec-flow/SKILL.md`, `skills/spec-deep-dive/SKILL.md` and `docs/how-it-works.md` list `guard stale <date> (last pass <date>)` beside `guard blocked`. Pinned by a new `spec-guard-lifecycle-docs.test.mjs`. Fails today: none of that text exists.

AC-8 First target built (guard-lifecycle AC-12, plan step 9). Row KI-69 in `guard-integrity.known-issues.md`; `.claude/specs/guard-integrity.guards/KI-69/` holds `Publication.tla`, `Rules.tla` (`NoMasquerade`), `Normal.cfg`, `Broken.cfg`, `Property.md`, `Coverage.json` and `Review.md` as plan step 9 states, bound (`\* bound: <B>`) to the integration commit `B` holding every other change of this spec; every modeled action cites a `guard-record.mjs` line at `B` whose text contains its anchor; `Coverage.json` covers the listed functions with full ranges and the two writer patterns, and `guard-maintain.mjs report` on it prints `drift: 0 finding(s)` at the lane's commit. `guard-first-target.test.mjs` checks this structure at `B`. No step runs the recorder on it (stage 4 records it). Fails today: no KI-69, no model dir.

AC-9 Optional, and the old path holds. Spec Guard stays optional: no build, gate or plan stage runs or requires it. The S02 guard tests and every guard test at 0f0da28 pass, except assertions AC-1 deliberately changes (a wrong token on an unchanged covered property is now refused). The guard-lifecycle AC-10 promise keeps holding: `guard-record-stale-sequences.test.mjs` passes. Regression check: passes today by design.

## Stakes

- Never acceptable (carried from `guard-lifecycle.md`):
  - A guard reads `guarded` / `model checked` when its covered code drifted, its latest check failed or was blocked, or its evidence came from another binding.
  - Maintain changes the approved property without an explicit operator approval recorded in the attempt.
  - Spec Guard becomes a build gate or runs from a build.
  - Plus the defaults: no data loss (attempt records stay append-only), no security exposure.
- Routine scale and workflow: a few guards per slug, run by hand by the operator after a build or before a release; one repo, sometimes a two- or three-repo workspace.
- Acceptable to ship and fix later: over-reporting drift (a false `stale`); pattern-based writer detection missing indirect or dynamic writes; a replay unavailable for some traces; visualization absent; the 26 known issues of `guard-lifecycle.known-issues.md`.

## Non-goals

- Everything in `guard-lifecycle.md` Non-goals (visualization, mutation negative controls, other backends, ralph/ralplan awareness, AST drift, fixing what the first-target guard finds).
- Fixing any of guard-lifecycle's known issues KI-1..KI-26 (KI-26 is fixed in PR #41).
- Recording the KI-69 guard (running the recorder on it): stage 4's job.
- Rebuilding or changing guard-lifecycle steps 1-5 beyond AC-1 to AC-3.

## Open items

- The first-target model's bounds and interruption points follow plan step 9 (two recorders, one recording each, four outcomes, one crash); the plan restates them.
- Line references in the reused step texts are refreshed against 0f0da28 by the plan.

## Ambiguity

Score 4% (threshold 10%, source: default). Weight changes: none. Rounds: 2. Remaining Assumed: acceptance wording (weight 2, confirmed at the gate).

## Challenge mode

Simplifier, round 1: the smallest version (dispositions, classes and text only) was weighed and rejected because it leaves guard-lifecycle AC-9 and AC-12 undone.
