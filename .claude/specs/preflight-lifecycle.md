# Lifecycle-aware verification semantics
> Status: APPROVED by user on 2026-12-04 (amended 2026-12-04 by operator rulings during plan review: D12/AC-6 environment excludes dependency files the run changes; D21; KI-2)

## Goal

Make a plan's `## Verification` commands mean the same thing at preflight, at wave integration, in container evidence and at completion, and give a command that cannot run yet a tracked lifecycle state. A command that already fails on the base, or a script a plan step creates, must no longer force the operator to turn off `preflight_verification`. Preflight stays on, becomes the default for rules-2 builds, and any bypass is recorded and never waives a final obligation.

Incident: `osa-hash-mvp` in `/Users/siddicky/Projects/stack_united` (no known-issue id). Unnumbered corrective spec, cross-referenced from S05 (`s05-evidence-runner`) and S10 (verification profiles, no spec yet).

## Project state

- Work: existing. This changes how `review-tracker` judges Verification commands in a shipping plugin.
- What exists that the change must fit (paths under `plugins/spec-workflow/review-tracker/`):
  - Preflight probe `probe` (`server/orbstack.mjs:446-467`), called from `runEnvironmentPreflight` (`server/env-preflight.mjs:189-205`), switched on by `cfg.preflightVerification` (`server/impl.mjs:3480`). Its pass record and `verificationDigest` are at `impl.mjs:2930-2933`, `:2759-2762` and `server/environment.mjs:739-798`.
  - Shared failure matcher `bin/check-delta.mjs`: `failureSignatures` (`:42-44`, capped at 200), `applyDelta` (`:89-100`), `signatureDelta` as a multiset difference (`:192-196`), `failureEvidence`, `infrastructureFailure`, `nonRunReason`, `reportedTestFailure` and `environmentReceipt`.
  - Host merge baseline: `bin/wave-merge.mjs:273-282` captures it. `impl.mjs:2147-2178` judges it (`baselineSigs`, `verificationDelta`, `withBaseline`), and `:5934` stores it as `s.verification_baseline`.
  - Container claims: `runtimeClaims` / `commandClaim` (`orbstack.mjs:183-189`, `:220`), `store.check` and its receipt (`orbstack.mjs:468-527`), `runtimeReceiptSet` (`impl.mjs:1641-1661`), `needsReceipt` / `proof_reasons` (`:1664`, `:2878`).
  - Plan parsing: `parsePlan` Verification bullets (`impl.mjs:1061-1075`), `pickCheck` (`:528`), `skippedVerification` (`:1072-1074`, used only at `:2621`, `:3021`, `:3152`), `declaredPaths` (`:197`) and `parseStepRefs` (`:467-477`).
  - Dependency and gate machinery: `splitMergeChecks` with `waiting_on` (`impl.mjs:88-101`), `unlanded()` (`:141-167`), `completeBlockers` (`:3796-3833`), `record_wave_merge` (`:5847-6105`).
  - Deployment snapshot excludes `.git` (`orbstack.mjs:30-33`). The `changedFiles` helper is at `bin/lane-iter.mjs:568-575`.
  - Test conventions: `test/helpers/realign.mjs` (`createNewRulesBuild`, `installFakeDocker`, `passingPreflight`); properties only through `runProperty` (`test/helpers/pbt.mjs`); sequences through `test/impl-seq.mjs`; mutants in `test/mutants/<id>.json`; live tiers kept out of `run-all` (like `tlc-live.sh`).
- Limits:
  - A plan whose Verification commands all pass on the base must create, build and close exactly as today.
  - Runs created by an older tracker must still load and report.
  - No `.git` is copied into containers.
  - Red-first stays removed (`plugins/spec-workflow/README.md:137`).
  - Verification maps (S03) are not touched.
  - No new review lanes.
  - Oracle semantic adequacy stays in S05.

## Fact base

- Codebase: one repo (spec-workflow), plugin `review-tracker` plus the `spec-ralph`, `spec-flow` and `spec-ralplan` skills and `docs/plan-format.md`.
- Research (verified):
  - Preflight accepts a failure only on exit 1 plus a test-runner summary (verified: `server/orbstack.mjs:446-467`).
  - TypeScript diagnostics are fingerprinted as `compiler:<file>:TSnnnn:<msg>` (verified: `bin/check-delta.mjs:58-63`).
  - Delta is applied only on the host merge path (verified: `impl.mjs:2147-2178`, `:5934`).
  - Every Verification command is a container claim, which counts only when `verified` on exit 0 plus the exact expected line (verified: `orbstack.mjs:183-189`, `:493-511`; `impl.mjs:1641-1661`, `:3817-3821`, `:6028-6034`).
  - A bullet that fails to resolve drops out of the obligation set (verified: `impl.mjs:1072-1074`, `:3021`).
  - The flag is opt-in, unbound when create omits it, and never recorded (verified: `impl.mjs:3480`, `:2759-2762`).
  - The baseline is re-read with no digest (verified: `impl.mjs:2147-2154`).
  - `failureSignatures` keeps duplicates; the "deduplicated" comment at `check-delta.mjs:11` is stale (verified: `:42-44`, `:76-82`).
  - Executors run with `--full-access` (verified: `bin/lane-iter.mjs:976-980`).
  - `preflight_verification` is passed only by `skills/spec-ralph/SKILL.md:28`, always `true`; no test passes it (verified: grep, 2026-12-04).
- Research (unverified):
  - No test has executed the trace's claim that a red-on-base Verification command is refused at the first wave merge. It is read along the code path only, and AC-2 pins it.
- User:
  - The `osa-hash-mvp` incident: TS2590 on the base, and `scripts/osa_hash/check.sh` created by step 1, which runs `git diff --name-only <base>...HEAD` (`/Users/siddicky/Projects/stack_united/.claude/specs/osa-hash-mvp.plan.md` lines 70, 79, 334-337).
  - The operator's design review of 2026-12-04.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Scope is the verification contract across preflight, integration, container evidence and completion, not the preflight probe alone | review; Simplifier | A preflight-only fix moves the refusal to the first wave merge (trace item 3) |
| D2 | Runners collect normalized evidence; one deterministic comparator in `bin/check-delta.mjs` decides on host and container. Container receipts gain failure signatures, baseline digest and comparator version, not only a verdict. The existing receipt is extended, with no new evidence type. | review decision 1 | Decisions stay recomputable; host and container cannot drift |
| D3 | Observation, strategy, stage and gate decision are separate. Observations: passed, recognized-failure, execution-error, not-executed. Strategies: absolute, baseline-delta. Stages: preflight, integration, completion. Classification is shared; each stage has its own acceptance policy. | review §3.1 | One `passed` boolean recreates the defect |
| D4 | Preflight dispositions per Verification command: `ready`, `baseline-captured`, `deferred`, `blocked`. A recognized test or compiler failure on the base (the old "assertion failed on the base") is `baseline-captured`. No plan-level expected-red declaration is added. | review §3.1; README.md:137 | Expected-red stays a predicate on the base probe; red-first stays removed |
| D5 | An execution error at preflight is always `blocked`: exit 126/127, `nonRunReason`, `infrastructureFailure`, a timeout, or a missing program with no declared producer. It never gets readiness or baseline credit. | review regression list | An infrastructure failure must not pose as a baseline |
| D6 | Checks that need git history read a tracker-supplied file instead of running git. The tracker computes the changed-file list for the run's base and the checked head and mounts it read-only into the deployment. `.git` is never copied into a container. | round 1 | Keeps execution in the container with no host routing |
| D7 | A failed container execution never causes a host execution. No host-scoped Verification checks are added in this spec. | round 1; review decision 2 | Silent host fallback is never acceptable (Stakes) |
| D8 | The producer is inferred from `Files:`: a missing path declared by exactly one step defers on that step; by two or more steps it is refused at creation, naming them; by none it is `blocked`. File existence alone never makes a check ready. | review decision 3 | Uses what plans already declare |
| D9 | An optional bullet suffix `after step N[, step M]` (parsed by `parseStepRefs`) adds explicit prerequisites, merged with any inferred producer. A reference to a step that does not exist is refused at creation. | round 2 | Covers the multi-prerequisite case at minimal syntax cost |
| D10 | A deferred command whose program and named files already exist is still probed at preflight for executability; only its pass or fail outcome is deferred. An execution error there is `blocked`. | review decision 3 | Deferral cannot postpone an actionable failure |
| D11 | A deferred check is judged absolutely (exit 0, or `verified` in the container). It has no baseline. | round 1 | No baseline, nothing to contaminate |
| D12 | A baseline comes only from the run's original base commit, bound to the command, environment and comparator version. It is never re-captured at a later revision. | review §3.3 | Prevents baseline contamination |
| D21 | The environment fingerprint that delta compares covers toolchain versions, `PATH`, setup commands and the approved recipe (image). Tracked dependency files (lockfiles, manifests) that the checked revision changed relative to the base are source, like code: they do not refuse delta, and each receipt lists them as `dependency_changes`. Environment errors inside test-runner output are recognized only by the existing infrastructure and non-run checks; anything they miss ships as known issue KI-2. | plan review cycle 2 (F-051) and cycle 1 (F-019), operator rulings 2026-12-04 | The incident's plan changes `package-lock.json` in the repo of its red-on-base command; refusing delta there would leave it stuck |
| D13 | A signature list that hit the 200 cap, on either side, gets no delta credit. It is judged absolutely, and the refusal names the cap. | round 2 | Lost occurrences would hide regressions |
| D14 | Conservation of obligations: every declared Verification bullet, including one that fails to resolve, has exactly one disposition at all times. The dispositions are `verified`, `pending`, `deferred`, `blocked` and `waived`. Resolution failure, deferral, restart and skipped execution never remove one. Activation is idempotent and keeps the claim id (`commandClaim(cmd)`). `waived` (an `unprovable` reason) is reported apart from `verified`. | review §3.4 | Fixes the silent drop at `impl.mjs:1072-1074` |
| D15 | Activation: a deferred claim becomes `pending` once every prerequisite step has landed (`unlanded()` is null) and runs at the next merge. If its producer has landed but the path is missing at the integration head, the claim is `blocked` and the blocker names the step and path. | review decision 3 | Reuses the existing landed-ness rule |
| D16 | Deferred and activated claims use the existing stale-receipt rules (source fingerprint in `runtimeReceiptSet`). There is no second state machine. | review §3.5 | One revision-binding mechanism |
| D17 | Verification probing is the default for rules-2 builds. Bypass is `preflight_verification: false` plus `preflight_bypass_reason` in the operator's words, refused without one. Run state and the report record the disposition, `qualified` or `bypassed: <reason>`. `create_impl_run` refuses a verification policy that differs from the pass record, in either direction. A bypass waives only the preflight run, never a completion obligation. | review decision 4; Lane 3 grep | Closes the time-of-check/time-of-use gap; only one live caller, which already passes `true` |
| D18 | Baseline signatures and a SHA-256 digest live in the tracker state dir, bound to the run. Each use checks the digest; a mismatch gets no delta credit and the refusal names "baseline changed". This is conditional tamper-evidence only; the threat model is documented. | review §3.2 | Executors share host privileges, so nothing stronger is honest |
| D19 | Skills and docs tell the supervisor what each disposition means and that it must never suggest turning off preflight without the operator's words. Plan-format documents deferral, the suffix and the supplied changed-file list. | review | The bypass recommendation was improvised for lack of guidance |
| D20 | Slug `preflight-lifecycle`, unnumbered, cross-referenced from S05 and S10 | plan-mode question | S05's approved spec is about reproductions; S10 has no spec |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Fix only the preflight probe (Simplifier) | Smallest change, but a red-on-base command is still refused at the first wave merge by the container claim (trace item 3) | Rejected | Simplifier |
| Store only a verdict in container receipts | Smaller receipts, but cannot be recomputed after a comparator fix, and host/container disagreement cannot be diagnosed | Rejected | review decision 1 |
| Copy `.git` into containers | Git checks just work, but widens what a check can read and breaks snapshot portability | Rejected | review decision 2 |
| Host-scoped checks | Runs history checks natively, but moves verification outside the container boundary and adds routing | Rejected for this spec | round 1 |
| Run a newly landed oracle against the original base | Gives deferred checks delta semantics, but costs an extra run and the script may not apply to old code | Rejected | round 1 |
| Inference only, no suffix | No parser change, but cannot express a check that waits on a service or file from another step | Rejected | round 2 |
| Raise the signature cap | Fewer refusals, but the same loss at a higher limit | Rejected | round 2 |
| Keep the flag opt-in and add audit only | No default change, but leaves a silent no-probe path for any caller that forgets the flag | Rejected | review decision 4 |

## Unconfirmed assumptions

- The red-on-base refusal at the first wave merge (trace item 3) is read in code but not executed. AC-2 is written to fail on it.
- The file name and environment variable for the supplied changed-file list are left to the plan.
- No plan-level `fails_with` line for Verification bullets (D4). If a later profile (S10) needs one, it extends D4.

## Acceptance criteria

Each criterion names its fixture where it matters. "Fails today" cites the line that refuses it now.

AC-1 **Incident shape at preflight.** Fixture plan: a Verification command whose base output has a TypeScript diagnostic (exit 2, no test summary), plus `bash scripts/x/check.sh` where step 1's `Files:` declares `scripts/x/check.sh`. `preflight_impl_run` returns `ready: true`. The first command is `baseline-captured` with its signatures stored. The second is `deferred` on `T-1`. Fails today: "command failed without a recognized baseline assertion" and exit 127 "tool or script cannot run" (`orbstack.mjs:463-464`).

AC-2 **Container delta at integration.** With AC-1's build running, the first wave merge counts the red-on-base command's container claim when the candidate adds no signature beyond the baseline. Its receipt carries the failure signatures, the baseline digest and the comparator version. Fails today: `store.check` needs exit 0 plus the expected line (`orbstack.mjs:493-511`), so `requireRuntimeClaims` refuses (`impl.mjs:6034`).

AC-3 **Host/container equivalence.** For any pair of baseline and candidate logs, the host merge path and the container receipt path give the same verdict and the same new signatures. They call one comparator function. Property test through `runProperty`. Fails today: the container path has no comparator.

AC-4 **Delta table.** Against a baseline with one TS2590:
- (a) the same TS2590 → pass;
- (b) no diagnostics → pass;
- (c) TS2590 plus a TS2322 → fail, naming TS2322;
- (d) a TS2590 with a different file or message → fail;
- (e) two identical TS2590 → fail, since multiplicity is kept;
- (f) compiler exit 127 or an infrastructure failure → blocked, not pass.

Fails today: the container path refuses (a) and (b).

AC-5 **Cap.** A baseline or candidate with 200 or more signatures gets no delta credit. The check is judged absolutely, and the reason names the cap. Fails today: `failureSignatures` truncates silently (`check-delta.mjs:43`).

AC-6 **Mismatch refuses delta.** If the comparator version or the environment fingerprint (as D21 defines it) differs from the baseline's, the command gets no delta credit on host and container alike, and the reason names which one differs. Fails today: the container path has no such rule.

AC-7 **Producer inference.** For a missing path in a Verification bullet:
- declared by one step's `Files:` → `deferred` on that step;
- declared by two steps → `create_impl_run` and preflight refuse, naming both steps;
- declared by none → `blocked`, with "no declared producer".

Fails today: the bullet is dropped to `skipped_verification` (`impl.mjs:1072-1074`) or exits 127.

AC-8 **Explicit prerequisites.**
- `after step 1, step 3` on an existing script → `deferred` on T-1 and T-3.
- `after step 9` in a plan with 4 steps → refused at creation.
- A suffixed bullet whose program exists but exits 127 or shows an infrastructure failure at preflight → `blocked` (D10).

Fails today: the suffix is not parsed.

AC-9 **Activation.**
- When the last prerequisite lands, the claim moves `deferred` → `pending` and runs at the next merge. Its claim id is unchanged.
- Activating twice, or reloading the tracker between landing and merge, produces one claim and one disposition.
- When the producer has landed but the path is missing at the integration head, the claim is `blocked` and the completion blocker names the step and path.

Fails today: no deferred state exists.

AC-10 **Deferred is absolute.** An activated deferred check that fails with signatures also present on the base is still a failure: it has no baseline. Fails today: no deferred state exists.

AC-11 **Conservation (property).** Across `impl-seq` sequences (create, route, merge, gate, restart, close), every declared Verification bullet, including one that fails to resolve, appears in `impl_status` with exactly one disposition from {verified, pending, deferred, blocked, waived}. `close_impl_run` refuses `complete` while any bullet is neither `verified` nor `waived`. The report lists `waived` separately from `verified`. Fails today: an unresolved bullet disappears without `require_runtime_coverage` (`impl.mjs:3021`) and never blocks completion.

AC-12 **Revision invalidation.** A deferred claim verified at integration head H1 stops counting once a later wave moves the head to H2 and changes the checked source. It must re-verify. Fails today: no deferred claim exists.

AC-13 **Supplied git evidence.**
- At each container check, the deployment contains a read-only file listing the paths changed between the run's base and the checked head. Fixture: a check reading it passes, with no `.git` in the snapshot.
- A container check whose output shows git or repository absence (`not a git repository`, `git: not found`) is `blocked`, with the detail "needs repository history: read the tracker-supplied changed-file list", and nothing runs on the host.

Fails today: there is no such file, and the generic "check failed (exit N)" is reported.

AC-14 **Preflight policy.**
- On a rules-2 build, `preflight_impl_run` and `create_impl_run` with `preflight_verification` omitted run the verification probes.
- `false` without `preflight_bypass_reason` is refused.
- With a reason, run state and the report show `bypassed: <reason>`; a qualified build shows `qualified`.
- Preflight with probes followed by create with bypass, and the reverse, are refused, naming the policy mismatch.
- A bypassed build still needs every completion obligation of AC-11.

Fails today: `impl.mjs:3480`, `:2759-2762`, and nothing is recorded.

AC-15 **Baseline integrity.** Editing the stored baseline log or the signatures after capture makes the next delta judgement refuse credit with "baseline changed". Fails today: `baselineSigs` re-reads the log with no digest (`impl.mjs:2147-2154`).

AC-16 **No contaminated baseline.** A command's baseline is from the run's base commit in every path. A command first runnable at a later revision gets no baseline: it is deferred and absolute (D11). This is a property over `impl-seq` sequences. Fails today: no binding is checked.

AC-17 **Ordinary plans unchanged.** A plan whose Verification commands all exit 0 on the base preflights `ready`, creates without any new parameter beyond the default, builds and closes `complete` exactly as today, and its report gains only the `qualified` line. Must remain possible; passes today except for the new line.

AC-18 **Guidance.**
- `skills/spec-ralph/SKILL.md` names each preflight disposition and what to do with it.
- It states that the supervisor never proposes a bypass, and passes `preflight_bypass_reason` only in the operator's words, never on an unattended run.
- `docs/plan-format.md` documents producer inference, the `after step` suffix and the supplied changed-file list.

Static-assertion tests in the style of `test/build-skill-unprovable.test.mjs`. Fails today: none of this text exists.

AC-19 **Real-container smoke (live tier, out of run-all).** With real Docker:
- a compiler that prints a TS diagnostic and exits non-zero yields `baseline-captured` with signatures;
- a check running `git diff` yields the AC-13 blocked detail;
- a check reading the supplied file passes.

Prints `LIVE <id> ok` per scenario. Fails today: no such scenarios exist.

## Stakes

- Never acceptable:
  - A check runs on the host (or with host-supplied evidence) without the plan declaring it, including any fallback after a container failure.
  - A preflight bypass is indistinguishable from a qualified preflight, or waives a completion obligation.
- Routine scale and workflow:
  - One operator.
  - Plans with 1-6 Verification commands across 1-4 repos.
  - Builds of a few waves.
  - Preflight runs once or twice per build.
  - Common cases: a pre-existing compiler or lint error on the base, and a verification script the first step creates.
- Acceptable to ship and fix later:
  - A legitimate plan still refused in a rare shape (an ambiguous producer, a capped signature list, an unusual git use), as long as the refusal names the reason and never suggests turning off preflight.
  - Per round 2, false completion credit and baseline contamination are required behaviour (AC-11, AC-16) but are not rated release-blocking at any likelihood.

## Non-goals

- A general capability-negotiation framework, or host-scoped checks.
- Executor privilege isolation, or baseline protection stronger than tamper-evidence.
- Independent oracle generation, witness authorship, mutation of task-produced scripts (S05).
- Verification profiles (S10).
- A red-first phase or a plan-level expected-red declaration.
- Verification-map (S03) integration.
- New review lanes.
- Delta judgement for deferred checks.

## Trace findings

- Explanation:
  - The tracker judges one Verification command by three rules: the preflight probe (exit 1 plus a test summary), the host merge (delta), and the container claim (exit 0 plus the expected line).
  - It has no lifecycle state for a command that cannot run yet. A bullet that fails to resolve drops out of the obligation set.
  - The flag that turns verification probing on is opt-in, unbound and unrecorded.
  - Source: `.claude/specs/preflight-lifecycle.trace.md`.
- Realism: EXPECTED.
- Unknowns settled:
  - Git-dependent checks use supplied evidence (round 1).
  - Explicit prerequisites use the `after step` suffix (round 2).
  - Flipping the default affects no live caller (Lane 3 grep: only `spec-ralph` passes the flag, always `true`).
  - Deferred checks are absolute (round 1).
  - Capped lists get no delta credit (round 2).
- Still unexecuted: the first-merge refusal, pinned by AC-2.

## Open items

None.

## Ambiguity

Score 2.6% (1/38), threshold 10% (source: default). Weight changes: none. The remaining Assumed entity, Acceptance (weight 2), locks with this spec's approval.

## Challenge mode

Simplifier (the trace default). The smallest version, preflight-only, was rejected because the refusal moves to the first wave merge.
