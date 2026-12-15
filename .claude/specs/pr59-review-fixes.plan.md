# Plan: PR #59 review fixes
> Status: DRAFT — unapproved

Spec: `/Users/siddicky/Projects/spec-workflow/.claude/specs/pr59-review-fixes.md` (APPROVED by user on 2026-12-08).

## Context
PR #59 adds tracker-run reproductions (S05), a guided/seeded held-out comparison (S08) and shared model settings (S09-S11). Its review (run r-994b21e4) found seven code defects: credit without evidence in reproduction classification (F-001), the reproduction clean check (F-002), merge reproduction coverage (F-003), comparison source binding (F-004) and row scoring (F-005); a skipped adaptive-v1 escalation (F-006); and an empty `*_COMPANION_MODEL` that no longer means "CLI default" (F-007). Each step below fixes one finding with its own test. All paths are under `plugins/spec-workflow/review-tracker/` unless they start with `.claude/`.

Spec amendment (operator, during planning, 2026-12-08): Locked decision 4 / AC-6 changes from "HEAD equals base_sha and server/bin clean" to "assign records a content digest of `server/` and `bin/`; execute refuses when it differs". Reason: assign writes `base_sha = "unknown-not-a-git-checkout"` outside git (`test/guided-compare.mjs:53-54`) and the existing comparison tests run assign and execute in a live tree, where a git-clean rule would refuse during normal development.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | origin/reliability-adoption | 98512ac482a3f2e57caf1332b5891a1af7a23796 |

## Stakes
- Never acceptable: a reproduction, merge check or comparison row credited without the evidence it claims (the defect class these fixes close).
- Routine scale and workflow: single operator; spec-ralph builds with a handful of lanes per wave; reproductions are a few per task; the held-out comparison is a manual, occasional study.
- Acceptable to ship and fix later: an extra blocked reproduction, an extra full gate on an empty wave, a refused `execute` that needs a clean checkout.

## Steps

### Step 1: a Node file-level failure is not an executed test (F-001)
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`, `plugins/spec-workflow/review-tracker/test/repro-evidence-file-failure.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs` (lines 11-25, classifyRun), `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (checkResult, reportedTestFailure), `plugins/spec-workflow/review-tracker/test/repro-evidence.test.mjs` (P-5.1..P-5.5 style)

In `classifyRun`, for the node-tap adapter, do not count a failed top-level TAP entry that is the file wrapper as an executed test. Node reports a file that fails to load as one `not ok` entry named after the file, whose YAML block carries `exitCode:` and `error: 'test failed'` / `code: 'ERR_TEST_FAILURE'` (observed with Node 26.13.0 on `const = 2;`). When every failed entry is such a wrapper and no other test ran, return `{ class: "unresolved", reason: "no executed tests reported", executed: 0 }`. A file whose real test body ran and failed keeps today's result. The test file captures real TAP by running `node --test --test-reporter=tap` on fixture files written to a temp dir (no hand-written TAP for the wrapper case).

Acceptance condition: a parse-error oracle is unresolved in every phase; a real failing test is still confirmed in validate.
Falsifying example: today, `classifyRun({phase:"validate", exit:1, text:<TAP of const = 2;>})` returns `confirmed` with `executed: 1`.

### Step 2: untracked files make the reproduction tree dirty (F-002)
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/repro-container.mjs`, `plugins/spec-workflow/review-tracker/test/repro-container-untracked.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/repro-container.mjs` (lines 42-61, runSet), `plugins/spec-workflow/review-tracker/test/helpers/repro-build.mjs` (reproBuild, block), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (lines 38-43, snapshot, unchanged)

Change the `runSet` clean check so untracked, non-ignored files count as dirty (drop `--untracked-files=no`; ignored files stay invisible to `git status --porcelain`). A dirty tree already yields a blocked receipt with reason "worktree not clean at the requested head" and starts no deployment. Do not change `snapshot()`.

Acceptance condition: an untracked, non-ignored file in the lane worktree blocks validation; ignored files do not.
Falsifying example: today, with `oracle-input.json` untracked in the worktree, the clean check passes and the deployment snapshot contains the file.

### Step 3: merge requires every assigned reproduction (F-003)
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/repro-merge-manifest.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (lines 5256-5283 reproMergeRows, 5284-5310 namedRepros/reproMergeResults, 6565 assigned checks.merge, 6669-6682 merge-phase reproduction ids, 6800-6841 failing/allPassed), `plugins/spec-workflow/review-tracker/test/helpers/repro-build.mjs`

In `record_wave_merge`, take the required merge-phase reproduction ids from the assigned manifest's merge rows (`namedRepros` of each row whose lane landed in this merge), not from `r.merge_checks`. For each required id with no result row in `r.merge_checks`, or with no merge-phase receipt after the container runs, add a failing check naming the reproduction (`acceptance_reason` "assigned reproduction <task>/<id> has no merge result"), so `all_checks_passed` is false.

Acceptance condition: a worker result that omits an assigned reproduction row fails the merge and names it.
Falsifying example: today, removing the only row for an assigned, landed reproduction from the worker result leaves `all_checks_passed: true`.

### Step 4: adaptive-v1 reasons are checked before the empty-wave shortcut (F-006)
Depends on: step 3
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/adaptive-empty-wave.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (lines 6990-7008 gateScope, 7197-7206 empty-wave branch of open_wave_gate), `plugins/spec-workflow/review-tracker/server/verification-tier.mjs` (adaptiveReviewReason), `plugins/spec-workflow/review-tracker/test/repro-container-e2e.test.mjs` (adaptive-v1 build setup)

For `review_policy: "adaptive-v1"`, before recording scope `none` for a wave that landed nothing, evaluate the same adaptive reasons `gateScope` uses (conflicts, unresolved reproduction on an affected task, replan, protected change). When one applies, do not take the shortcut: the wave goes on to a gate whose scope is `full` with why `adaptive-v1: <reason>`. Other policies are unchanged. (Depends on step 3 only because both edit `impl.mjs`.)

Acceptance condition: an empty nonfinal adaptive-v1 wave with an unresolved reproduction gets a full gate; the same wave with no reason still gets `none`.
Falsifying example: today `open_wave_gate` returns `no_review: true`, scope `none`, for that wave.

### Step 5: comparison rows are scored only on the driver's evidence (F-005)
Depends on: none
Files: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs`, `plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs`, `plugins/spec-workflow/review-tracker/test/guided-compare-scoring.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs` (lines 194-213, row execution and validResult/outcome), `plugins/spec-workflow/review-tracker/test/guided-seq.mjs` (lines 45, 90, 131, 146: detection, budget loop, exit code)

Export a pure `rowOutcome({ timedOut, code, data, budget })` from `guided-compare.mjs` and use it for each row: `killed` needs `code === 1` and a non-null `data.detection`; `survived` needs `code === 0`, `data.detection` null or absent, and `Number.isSafeInteger(data.spent_calls) && data.spent_calls >= budget`; everything else, and any timeout, is `infra_error`. The module must still run as a CLI when executed directly (guard the `main` call). Update the fixture drivers in `guided-compare.test.mjs` (P-10.1, P-2.3, P-10.2) so they write what a real driver writes: `detection` set on exit 1, `spent_calls` at or above the row budget on exit 0. No assertion in that file is weakened or removed.

Acceptance condition: zero-call and detection-less rows are `infra_error`; well-formed kills and survivors are scored as before.
Falsifying example: today `{spent_calls: 0}` with exit 0 scores `survived` and with exit 1 scores `killed`.

### Step 6: execute refuses a changed tracker source (F-004)
Depends on: step 5
Files: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs`, `plugins/spec-workflow/review-tracker/test/guided-compare-source.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs` (lines 22-25 digestDir, 41-66 assign roster, 145-160 copyTracker/execute digest checks)

At `assign`, record in `roster.json` a `source_digest`: sha256 over every file under the tracker's `server/` and `bin/` (recursive, `node_modules` excluded, paths sorted, path and content hash per line). At `execute`, recompute it before any row starts and throw "tracker source changed since assignment" when it differs, leaving no row event and no `result.json`. A roster without `source_digest` (written before this change) is refused with "roster has no source digest: re-run assign". `base_sha` stays as a label. (Depends on step 5 only because both edit `guided-compare.mjs`.)

Acceptance condition: editing any file under `server/` or `bin/` between assign and execute makes execute refuse before any row; an unchanged tree runs.
Falsifying example: today execute copies the edited tracker and runs rows still labelled with the old `base_sha`.

### Step 7: an empty companion model variable means the CLI default (F-007)
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/model-config.mjs`, `plugins/spec-workflow/review-tracker/test/model-config-empty.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/model-config.mjs` (lines 16-30), `plugins/spec-workflow/review-tracker/bin/model-config.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs` (lines 5507-5512 executorFixedSettings, 6217 attester model, 6254 --model only when a model is set), `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs` (lines 16-17, byte-pinned, read only)

In `modelDefaults` and `resolveModelConfig`, an env value that is defined but empty after trim resolves to `null` (no model: the CLI's own default); an unset variable still uses the fallback; an explicit `overrides.model` still wins. `resolveModelConfig` accepts `model: null` and validates only non-null ids. `impl.mjs` needs no change: it already omits `--model` when the model is null (line 6254).

Acceptance condition: empty env gives `model: null`, unset env gives the fallback.
Falsifying example: today `CODEX_COMPANION_MODEL= node bin/model-config.mjs build codex` prints `"model":"gpt-6.2-sol"`.

## Critical files
- `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`
- `plugins/spec-workflow/review-tracker/server/repro-container.mjs`
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/review-tracker/server/model-config.mjs`
- `plugins/spec-workflow/review-tracker/test/guided-compare.mjs`

## Reused utilities
- `test/helpers/repro-build.mjs` (`reproBuild`, `block`, fake docker control) for steps 2 and 3.
- `test/helpers/realign.mjs` (`receiptsOf`, `read`) for receipt assertions.
- The adaptive-v1 build setup in `test/repro-container-e2e.test.mjs` (`createNewRulesBuild` with `review_policy: "adaptive-v1"`) for step 4.
- `digestDir` and `hash` in `test/guided-compare.mjs` for step 6.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/repro-evidence-file-failure.test.mjs` |
| AC-2 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/repro-evidence-file-failure.test.mjs` |
| AC-3 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/repro-container-untracked.test.mjs` |
| AC-4 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/repro-container-untracked.test.mjs` |
| AC-5 | 3 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/repro-merge-manifest.test.mjs` |
| AC-6 | 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guided-compare-source.test.mjs` |
| AC-7 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guided-compare-scoring.test.mjs` |
| AC-8 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/adaptive-empty-wave.test.mjs` |
| AC-9 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/adaptive-empty-wave.test.mjs` |
| AC-10 | 7 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/model-config-empty.test.mjs` |
| AC-11 | 1, 2, 3, 4, 5, 6, 7 | [regression_check] [existing] `node --test plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs` |

## Pins
- P-1.1 `classifyRun({phase:"validate", cmd:"node --test --test-reporter=tap broken.test.mjs", exit:1, text})` on the real TAP of a file containing only `const = 2;` returns `class: "unresolved"`, `reason: "no executed tests reported"`, `executed: 0`.
- P-1.2 The same parse-error TAP in phase `"fix"` and `"merge"` also returns `class: "unresolved"`, `executed: 0`.
- P-1.3 The real TAP of a file that registers one test and then throws at module level (`test("ok", () => {}); throw new Error("boom");`; Node reports only the file entry, `exitCode: 7`) returns `class: "unresolved"`, `executed: 0`.
- P-2.1 `classifyRun` in validate on the real TAP of a file with one test `assert.equal(1, 2)` (exit 1) returns `class: "confirmed"`, `executed: 1`.
- P-2.2 The real TAP of a file with one passing test (exit 0) returns `class: "refuted"` in validate and `class: "passed"` in fix.
- P-3.1 With an untracked, non-ignored `oracle-input.json` in the lane worktree at the requested head, attesting one reproduction leaves one receipt with outcome blocked and reason "worktree not clean at the requested head", and the fake docker records no deployment start.
- P-3.2 The reproduction's status after P-3.1 is not `verified`.
- P-4.1 With the same file listed in the worktree's `.gitignore` instead, the reproduction is validated as usual (class `confirmed` for a failing oracle) and one deployment is started.
- P-5.1 A routed merge whose assigned manifest has a passing reproduction row for a landed lane, recorded with a worker result whose `merge_checks` omit that row, returns `all_checks_passed: false`.
- P-5.2 The failing check from P-5.1 names the reproduction id `<task>/<id>` in its `acceptance_reason`.
- P-5.3 The same merge recorded with the row present and passing returns `all_checks_passed: true`.
- P-6.1 After `assign`, a one-byte edit to a file under the tracker's `server/` makes `execute` exit non-zero with "tracker source changed since assignment", with no `start` event and no `result.json` in the out dir.
- P-6.2 The same with the edit under `bin/` instead.
- P-6.3 With no edit, `execute` runs every row (exit 0).
- P-6.4 A roster without `source_digest` makes `execute` exit non-zero with "roster has no source digest: re-run assign".
- P-7.1 `rowOutcome({timedOut:false, code:0, data:{spent_calls:0}, budget:100})` is `"infra_error"`.
- P-7.2 `rowOutcome({timedOut:false, code:1, data:{spent_calls:0}, budget:100})` is `"infra_error"` (no detection).
- P-7.3 `rowOutcome({timedOut:false, code:1, data:{spent_calls:0, detection:{index:0}}, budget:100})` is `"killed"`.
- P-7.4 `rowOutcome({timedOut:false, code:0, data:{spent_calls:100, detection:null}, budget:100})` is `"survived"`; with `spent_calls: 99` it is `"infra_error"`.
- P-7.5 `rowOutcome({timedOut:true, code:1, data:{spent_calls:100, detection:{index:0}}, budget:100})` is `"infra_error"`; a missing `data` is `"infra_error"`.
- P-8.1 In an adaptive-v1 build, a nonfinal wave that landed nothing, with an unresolved reproduction on a task of that wave, gets `open_wave_gate` gate scope `full` with why starting `adaptive-v1: ` and no `no_review: true`.
- P-9.1 The same nonfinal empty wave with no conflict, no unresolved reproduction, no replan and no protected edit returns `no_review: true` and scope `none`.
- P-10.1 `modelDefaults({CODEX_COMPANION_MODEL: ""}).codex` is `null`; `modelDefaults({CODEX_COMPANION_MODEL: "  "}).codex` is `null`.
- P-10.2 `modelDefaults({}).codex` is `"gpt-6.2-sol"` and `modelDefaults({}).claude` is `"claude-sonnet-5-5"`.
- P-10.3 `resolveModelConfig("build", "codex", {}, {CODEX_COMPANION_MODEL: ""}).model` is `null`; with `{model: "gpt-6-luna"}` as overrides it is `"gpt-6-luna"`.
- P-10.4 Running `bin/model-config.mjs build codex` with `CODEX_COMPANION_MODEL` set to the empty string prints JSON whose `model` is `null` and exits 0.
- AC-11: no test: absence — byte-pinned files must not change; checked by the existing S08 pin test.

## Verification
- `node --test plugins/spec-workflow/review-tracker/test/repro-evidence.test.mjs plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs plugins/spec-workflow/review-tracker/test/repro-store.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/verification-tier.test.mjs plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs`

## Protected paths
- `plugins/spec-workflow/review-tracker/companions/**`
- `plugins/spec-workflow/review-tracker/test/s08-oracles.json`
- `plugins/spec-workflow/review-tracker/test/corpus/**`
- `plugins/spec-workflow/review-tracker/test/mutants/**`
- `plugins/spec-workflow/review-tracker/test/mutants-heldout/**`
- `plugins/spec-workflow/review-tracker/server/orbstack.mjs`
