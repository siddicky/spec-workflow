# Trace: Verification semantics differ across preflight, merge, container evidence and completion
> Status: TRACED on 2026-12-04 | no known issue | operator-stated, unverified: the osa-hash-mvp preflight output itself (not found on disk)

Paths are under `plugins/spec-workflow/review-tracker/` unless they start with another root. Every line citation was read at `dd8697e`. Three read-only lanes traced it: preflight path, build-time verification, plan schema and test conventions.

## Observed result

On `osa-hash-mvp` (workspace `/Users/siddicky/Projects/stack_united`), `preflight_impl_run` with `preflight_verification: true` refused a valid plan, and the supervisor recommended turning the flag off. Two bullets of the plan's `## Verification` (`/Users/siddicky/Projects/stack_united/.claude/specs/osa-hash-mvp.plan.md`) were refused:

- `npx tsc --noEmit -p .` (the plan says "judged by delta"): fails on the base with an existing TS2590 diagnostic.
- `bash scripts/osa_hash/check.sh`: the script does not exist on the base. Step 1's `Files:` line (plan line 70) declares it. Once it exists it runs `git diff --name-only <base>...HEAD` (plan line 79).

No build was created, so no run state exists for this incident.

## Ranked hypotheses

| Rank | Hypothesis | Confidence | Evidence strength | Why it leads |
|---|---|---|---|---|
| 1 | The tracker judges one Verification command by three different rules (preflight probe, host merge, container claim) and has no lifecycle state for a check that cannot run yet | High | Read in code, every link | Explains both refusals and predicts a third failure at the first wave merge |
| 2 | Preflight alone is too strict; the build already handles both cases | Low | Contradicted in code | The container claim path has no delta and Verification bullets have no task link |
| 3 | The plan is wrong (it should not declare a red-on-base command or a task-produced script) | Low | Contradicted by the plan format | `docs/plan-format.md:181` documents that Verification commands are baselined and judged by delta |

## Evidence by hypothesis

### Hypothesis 1 (verified unless marked)

1. **Preflight has its own pass rule.** `probe` (`server/orbstack.mjs:446-467`) accepts a failing command only on exit 1 plus a test-runner summary (`reportedTestFailure`, `bin/check-delta.mjs:497`). Otherwise: "command failed without a recognized baseline assertion", or "tool or script cannot run" on exit 126/127 (`orbstack.mjs:463-464`). It captures and stores nothing from the run.
2. **Delta exists but only on the host merge path.** `failureSignatures`, `applyDelta`, `signatureDelta`, `failureEvidence`, `environmentReceipt` (`bin/check-delta.mjs:42-251`). TypeScript diagnostics become `compiler:<file>:TSnnnn:<msg>` with line and column dropped (`check-delta.mjs:62-63`). The baseline is captured at the first wave merge on the host in the `_merge` worktree (`bin/wave-merge.mjs:273-282`; `impl.mjs:5779-5780`) and judged by `verificationDelta` / `withBaseline` (`impl.mjs:2150-2178`), with refusal rules for timeout, no signatures, incomplete evidence, infrastructure failure, failed baseline setup, incomplete traversal and changed environment (`impl.mjs:2162`; `check-delta.mjs:97`).
3. **Every Verification command is also a container claim, with no delta.** `runtimeClaims` adds `commandClaim(cmd)` for each row without an AC (`orbstack.mjs:183-189`, `:220`). `record_wave_merge` requires those claims (`impl.mjs:6028-6034`) and so does `completeBlockers` (`impl.mjs:3817-3821`). A claim counts only with outcome `verified` (`runtimeReceiptSet`, `impl.mjs:1641-1661`), which `store.check` grants only on exit 0 plus the exact `expected` line (`orbstack.mjs:493-511`). So a command red on the base is refused at the first wave merge even when the host shows `pass*`. **Not executed yet**: read along the code path only.
4. **A Verification bullet has no task link.** `parsePlan` reads `## Verification` through `homeOf("Verification", b, [])` with no step reference (`impl.mjs:1061-1075`). AC-table checks do have one and already defer until their delivering steps land (`splitMergeChecks` with `waiting_on`, `impl.mjs:88-101`; `unlanded()`, `:141-167`; the "merge checks were deferred" blocker in `completeBlockers`, `:3796-3833`). Step outputs are parsed by `declaredPaths` (`impl.mjs:197`).
5. **A bullet that fails to resolve disappears.** `pickCheck` drops a bullet whose program does not resolve into `skippedVerification` (`impl.mjs:1072-1074`). Its only consumers: the status view (`:2621`) and a creation-time problem that fires only with `require_runtime_coverage` (`:3021`, `:3152`). It is stored (`:3287`, `:3628`) but never activated, run or required at completion. `parsePlan` runs only at creation and preflight (`:3217`, `:3533`).
6. **The container has no repository.** `snapshot()` skips any path part `.git`, `.spec-ralph` or `review-run` (`orbstack.mjs:30-33`). No capability concept exists anywhere in the tracker.
7. **The flag is opt-in, unaudited and not bound.** `cfg.preflightVerification = params.preflight_verification === true` (`impl.mjs:3480`). The pass-record match checks the verification digest only when create also sets the flag (`impl.mjs:2759-2762`), so preflight-on then create-off is accepted. No field in the run state (`impl.mjs:3571-3642`), the report or `close_impl_run` records it.
8. **"Unprovable" is an operator input, not a verdict.** `unprovable: {claim: reason}` on `create_impl_run` (`impl.mjs:3313`, validated `:2841-2851`, stored as `proof_reasons` `:2878`, skips receipts `:1664`). The skill requires the operator's own words (`skills/spec-ralph/SKILL.md:26`). The supervisor reaches for it because it is the only escape hatch.
9. **No skill text tells the supervisor what to do when a probe is red on the base.** `skills/spec-ralph/SKILL.md:28` says "fix every failed item". `skills/spec-flow/SKILL.md:181` describes merge-time delta, not the probe. No text anywhere recommends disabling the flag; that recommendation was improvised.
10. **The baseline has no integrity check.** Stored as `s.verification_baseline` (`impl.mjs:5934`) and logs under `<repo>/.spec-ralph/<run8>/waves/w1/`, re-read on every use with no digest (`impl.mjs:2147-2154`). `.spec-ralph/` is git-excluded (`impl.mjs:2028-2031`), so `tamperFailures` (`impl.mjs:1106-1123`), which looks at the lane's git diff, never sees an edit there. Executors run with `--full-access` (`bin/lane-iter.mjs:976-980`).
11. **Multiplicity survives.** `signatureDelta` is a multiset difference (`check-delta.mjs:192-196`) and `failureSignatures` does not deduplicate (the header comment at `:11` saying "deduplicated" is stale). The list is capped at 200 (`check-delta.mjs:43`); past the cap, extra occurrences are lost.

Against: none found.

### Hypothesis 2

Against: items 3, 4 and 5 above. The build does not handle a red-on-base Verification command on the container path, and nothing links a Verification bullet to the step that creates its script.

### Hypothesis 3

Against: `docs/plan-format.md:181` ("baselined before wave 1 and judged by delta"); `skills/spec-flow/SKILL.md:181` ("not a blocker by itself"). Declaring the script in step 1's `Files:` is the documented way to say a step creates it.

## Rebuttal round

- *"Expected-red is red-first again."* Red-first was removed in 1.15.0 for cost (`plugins/spec-workflow/README.md:137`: no measurable gain at 1.4 to 2.3 times the tokens). Expected-red here is a predicate on the base probe, like `review_rule.fails_with` / `agreedBaselineFailed` (`bin/lane-iter.mjs:1032-1036`, `:1102-1113`), not a phase. Holds.
- *"Verification maps (S03) already give lifecycle."* They are standalone with no tracker integration (`docs/verification-maps.md:350`) and have no base/red/green phases. Holds.
- *"S05 already covers this."* `.claude/specs/s05-evidence-runner.md` is about reproductions against the stored oracle and never mentions preflight or baselines. Holds; this is a separate, unnumbered spec cross-referenced from S05 and S10.
- *"Moving the baseline out of the repo protects it."* Executors share host privileges, so a digest gives conditional tamper-evidence only (S05 D3 precedent). Holds as a stated limit.

## Most likely explanation

Hypothesis 1. Realism: EXPECTED. Any plan with a pre-existing compiler error, or a verification script a step creates, hits it. The fix is a verification-contract change, not a preflight-only change: one shared observation and comparison layer (reusing `bin/check-delta.mjs`) on host and container, stage-specific acceptance policies, a deferred lifecycle state derived from existing step declarations, obligation conservation, and an audited, bound preflight policy.

Approved design direction from the operator's review (2026-12-04), to enter the spec as decisions, not questions:

1. Runners collect normalized evidence; one deterministic comparator decides. Receipts carry signatures, baseline digest and comparator version, not only a verdict. Extend the existing receipt.
2. Git-dependent checks: explicit, minimal execution scope with deterministic routing. No `.git` copied into containers. A failed container run never authorizes a host run. Prefer tracker-computed revision evidence.
3. Deferral: infer the producer from `Files:` when exactly one step declares the path; ambiguous needs disambiguation; none is blocked. Reuse AC-table step references before adding syntax. File existence is not readiness. Deferral is refused for an already actionable failure.
4. Verification probing on by default for rules-2 builds. Dispositions: qualified, operator bypass (worded reason, no preflight credit), blocked. Persisted in run state and report. Create refuses a policy that differs from the pass record. Bypass never waives final obligations.
5. Oracle semantic adequacy stays in S05. This spec enforces producer validity, activation, actual execution, revision-bound evidence and no deferral at completion.
6. Observation, strategy, stage and gate decision are separate; classification is shared, acceptance policy is per stage. No single `passed` boolean.
7. Conservation: every declared Verification command has exactly one disposition (verified, pending, blocked, waived) at all times; activation is idempotent and keeps the claim id; a waiver never counts as verified.
8. A deferred delta check's baseline comes from the original base, never from the first revision where it can run.
9. Deferred claims use the existing stale-receipt rules; no second state machine.
10. The threat model is documented: state-dir storage plus digest is conditional tamper-evidence only.

## Critical unknowns

- Lane 1: Decision 2 shape: tracker-computed revision evidence, a host-scoped check, or both, and how a plan declares it. (probe: whether the osa `check.sh` git step can be replaced by a tracker-supplied file list)
- Lane 2: Whether explicit dependency syntax is needed at all once AC-table step references are reused. (probe: the three-producer case `check.sh` needing T-1, T-2 and a T-3 service)
- Lane 3: What happens to existing rules-2 callers that omit `preflight_verification` when the default flips. (probe: callers in skills and tests)
- Baseline timing: whether running a task-produced oracle against the original base is in scope, or such checks are absolute-only. (operator decision)
- How a signature list at the 200 cap is judged. (operator decision)
- Item 3 above has not been executed; the spec's first AC pins it with a failing test.

## Fix surface

One repo (spec-workflow), plugin `review-tracker`, roughly 10 to 15 files:
- `bin/check-delta.mjs`, `server/orbstack.mjs` (`probe`, `check`, receipt), `server/env-preflight.mjs`, `server/impl.mjs` (`parsePlan`, `environmentChecks`, `passProblems`, `create_impl_run`, `record_wave_merge`, `completeBlockers`, `runtimeReceiptSet`, run-state fields, report), `server/environment.mjs` (pass record), `bin/wave-merge.mjs`.
- Skills: `skills/spec-ralph/SKILL.md`, `skills/spec-flow/SKILL.md`, `skills/spec-ralplan/SKILL.md`. Docs: `docs/plan-format.md`.
- Tests under `test/`, using `test/helpers/realign.mjs`, `test/helpers/pbt.mjs`, `test/impl-seq.mjs`, `test/mutants/`, plus one live real-container smoke test kept out of `run-all`.

Not a light-path fix: it touches the Stakes (gate semantics, evidence integrity).

## Known-issue link

None.
