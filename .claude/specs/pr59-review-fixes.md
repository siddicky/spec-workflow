# PR #59 review fixes: reproduction credit, comparison scoring, model defaults
> Status: APPROVED by user on 2026-12-08

## Goal
Fix the seven code findings from the review of PR #59 (siddicky/spec-workflow, branch `reliability-adoption`, reviewed head 98512ac482a3f2e57caf1332b5891a1af7a23796) so that the tracker never credits a reproduction, merge check or comparison row without the evidence it claims, and so that an empty `*_COMPANION_MODEL` keeps meaning "the CLI's own default". The fixes land on the PR branch `reliability-adoption`.

Source: review run r-994b21e4-193e-447d-a56e-210a5144d753 (closed, gate HELD), `.spec-ralph/reviews/pr-spec-workflow-59/review.md` and `evidence.md`.

## Project state
- Work: existing. A change to code that PR #59 adds on `reliability-adoption`; none of it is on `main` yet.
- What exists that the change must fit (all paths under `plugins/spec-workflow/review-tracker/`, read at 98512ac4):
  - `server/repro-evidence.mjs:11-25` `classifyRun`: counts executed tests via `checkResult` and, for node-tap, the `# pass`/`# fail` totals; `exit !== 0 && failed` in validate returns `confirmed`.
  - `server/repro-container.mjs:42-61` `runSet`: `clean` requires HEAD to equal the requested head and `git status --porcelain --untracked-files=no` to be empty; a dirty tree gives a blocked receipt "worktree not clean at the requested head".
  - `server/orbstack.mjs:38-43` `snapshot()`: copies `git ls-files --cached --others --exclude-standard`; shared by every deployment (`:381`, `:804`). Not to be changed by this spec.
  - `server/impl.mjs:6565` the assigned merge manifest (`checks.merge` = plan merge rows plus `reproMergeRows`); `:6669-6682` `record_wave_merge` builds the reproduction ids to run from the worker result's `r.merge_checks`; `:6841` aggregates `all_checks_passed`.
  - `server/impl.mjs:6990-7008` `gateScope` adaptive-v1 reasons (`adaptiveReviewReason`: conflicts, unresolved reproduction, replan, protected change); `:7197-7206` `open_wave_gate` records scope `none` for a wave that landed nothing, with no carried finding or pending discovery, unless the policy is reduced/adaptive-v1 and no task is open; `gateScope` runs only later (`:7270`).
  - `test/guided-compare.mjs:52-67` `assign` records `base_sha` from `git rev-parse HEAD`; `:150-192` `execute` checks the held-out and tuning digests, then `copyTracker` copies the live `server/` and `bin/`; `:208-209` `validResult` accepts any `spent_calls >= 0` and `outcome` is `killed` on exit 1, `survived` on exit 0.
  - `test/guided-seq.mjs:45`, `:90`, `:131`, `:146`: the driver result has `detection` (null unless a failing sequence was found), loops while `spent_calls < budget`, and exits 1 only when `detection` is set.
  - `server/model-config.mjs:16-30` `modelDefaults` / `resolveModelConfig`: `env[key]?.trim() || fallback`; model must match `/^[a-z0-9_.:/-]{1,100}$/i`. `server/impl.mjs:5507-5512` `executorFixedSettings` and `:6217` attester path use `s.model_defaults[vendor]`.
- Limits:
  - Do not edit byte-pinned files listed in `test/s08-oracles.json` `files` (including `companions/*/scripts/*-companion.mjs`, `test/impl-seq.mjs`, `test/mutants-run.mjs`, the corpus and mutant definitions).
  - Do not change `orbstack.mjs` `snapshot()`.
  - Keep existing receipt formats; legitimate reproductions that pass today (a Node file with a real failing test) stay confirmed.

## Fact base
- Codebase: single repo, siddicky/spec-workflow, branch `reliability-adoption`.
- Research (verified):
  - F-001: a Node oracle `const = 2;` run with `node --test --test-reporter=tap` and passed to `classifyRun` (validate) gives `class=confirmed executed=1 exit=1` (receipt E-11edf6fb05c58e009987093906f6a74a; verified: server/repro-evidence.mjs:11-25).
  - F-002: in a repo with one commit and an untracked non-ignored file, the `runSet` clean command prints nothing and `snapshot()` copies the file (receipt E-c52980dcb3120a79e5702e3834e9cd7e; verified: server/repro-container.mjs:46-47, server/orbstack.mjs:43).
  - F-005: the head `validResult`/`outcome` expressions score `{spent_calls:0}` as `survived` (exit 0) and `killed` (exit 1); a missing result is `infra_error` (receipt E-3030b96be36d30b3f8eba482cf2717f3; verified: test/guided-compare.mjs:208-209).
  - F-007: `CODEX_COMPANION_MODEL= node bin/model-config.mjs build codex` resolves `gpt-6.2-sol` (receipt E-d40003ca5f8a3582db47f4545c967347). The codex companion reads `process.env.CODEX_COMPANION_MODEL ?? "gpt-6.2-sol"` with the comment 'set it to "" for the CLI's own default' (verified: companions/codex/2.1.0/scripts/codex-companion.mjs:16-17).
  - F-003: reproduction ids for merge-phase runs come only from `r.merge_checks` (verified: server/impl.mjs:6669-6682).
  - F-004: `execute` never compares the tracker source with `base_sha` (verified: test/guided-compare.mjs:52-67, :150-192).
  - F-006: the empty-wave branch returns before `gateScope` (verified: server/impl.mjs:7197-7206, :6990-7008).
  - guided-seq can report `detection` with zero counted search calls when the first failing child counted none (verified: test/guided-seq.mjs:100).
- Research (unverified): F-003/F-004/F-006 effects were read in code and confirmed by a second reviewer lane; none was run end to end.
- User: chose all seven code findings, the rules below, and ship-and-fix stakes (rounds 1-3).

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | Scope: F-001, F-002, F-003, F-004, F-005, F-006, F-007. F-008..F-012 (PR-body gaps) and F-013..F-024 are out | 1, 2 | Each of the seven is a small local change |
| 2 | F-002: `runSet` treats untracked, non-ignored files as dirty; `snapshot()` is unchanged | 1 | One-line fix that does not touch the shared deployment snapshot |
| 3 | F-007: an empty `*_COMPANION_MODEL` resolves to no model (CLI default) and the build passes no `--model`, matching the companions | 1 | Keeps the documented meaning; companions are byte-pinned |
| 4 | F-004 (amended during planning on 2026-12-08, operator): `assign` records a content digest of the tracker's `server/` and `bin/`, writes it into the archived study, and `execute` refuses when the source it would run differs from that digest | 2, planning | A git-clean rule refuses outside git and during normal development; a digest binds rows to the code that ran |
| 5 | F-005: `killed` needs exit 1 and a non-null `detection`; `survived` needs exit 0, no `detection` and `spent_calls >= roster.budget`; anything else is `infra_error` | 3 | Matches the driver's own result contract (guided-seq.mjs:131, :146) |
| 6 | F-001: a failure reported for the file itself (no test body ran) is `unresolved` ("no executed tests reported"); a file with at least one test that ran and failed stays `confirmed` | 3 | Credit only reproductions that ran a test |
| 7 | F-003: required merge-phase reproductions come from the assigned manifest; an assigned reproduction with no merge result row or no receipt fails the merge check | 1 (scope) | Finding's fix |
| 8 | F-006: for adaptive-v1, an empty nonfinal wave evaluates the adaptive reasons before the no-review shortcut; a reason gives a full gate | 1 (scope) | Finding's fix |
| 9 | PR description edits for F-008..F-012 are done by hand, not in this spec | 2 | Docs-only |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Fix only F-001/F-002 (smallest version) | Leaves verified F-005 and F-007 defects shipping | Rejected | 1 |
| F-002 tracked-only snapshot option | Closer to "credit the commit" but changes code every deployment shares | Rejected | 1 |
| F-007 keep fallback and document | Leaves companions and builds disagreeing on `""` | Rejected | 1 |
| F-004 freeze server/bin bytes at assign | Exact, but a large copy per study | Rejected | 2 |
| F-005 only require spent_calls > 0 | Still scores a kill with no detection record | Rejected | 3 |
| F-001 only treat SyntaxError as infra | A throw at import would still be credited | Rejected | 3 |

## Unconfirmed assumptions
- A repo with untracked, non-ignored files during a reproduction run is not routine (lane worktrees are clean); blocking it causes no regular false refusals.
- Passing no `--model` when the resolved model is null is supported by every companion's command line (verified for codex: `?? "gpt-6.2-sol"` default applies only when the env var is unset; the build command must omit `--model`).

## Acceptance criteria
AC-1 (F-001): `classifyRun` in the validate phase on the real Node TAP output of a file that fails to parse (`const = 2;`, no test) returns `class: "unresolved"` with reason "no executed tests reported" and `executed: 0`. Fails today (returns confirmed, executed 1).
AC-2 (F-001, still possible): `classifyRun` on a Node file with one test that runs and fails an assertion returns `class: "confirmed"` with `executed >= 1`.
AC-3 (F-002): `runSet` on a repo at the requested head with one untracked, non-ignored file produces a blocked receipt with reason "worktree not clean at the requested head" and starts no deployment. Fails today (clean check passes).
AC-4 (F-002, still possible): with only ignored files present, `runSet` still treats the tree as clean.
AC-5 (F-003): `record_wave_merge` with a repro-container build whose assigned manifest has a passing reproduction row, and a worker result that omits that row, reports `all_checks_passed: false` and names the missing reproduction. Fails today.
AC-6 (F-004, amended during planning on 2026-12-08): `guided-compare.mjs execute` refuses (non-zero exit, no row started) when the tracker's `server/` or `bin/` content differs from the digest `assign` recorded, every row runs from that same verified source, and the archived study names the digest. It runs when the content matches. Fails today.
AC-7 (F-005): row scoring gives `infra_error` for `{spent_calls: 0}` with exit 0 and for exit 1 without `detection`; gives `killed` for exit 1 with `detection`; gives `survived` for exit 0, no `detection` and `spent_calls >= budget`. Fails today (zero-call rows are scored).
AC-8 (F-006): with `review_policy: "adaptive-v1"`, a nonfinal wave that landed nothing, with an unresolved reproduction on an affected task, gets gate scope `full` from `open_wave_gate`, not `none`. Fails today.
AC-9 (F-006, still possible): the same empty nonfinal wave with no adaptive reason still records scope `none`.
AC-10 (F-007): `CODEX_COMPANION_MODEL= node bin/model-config.mjs build codex` reports `model: null`, and a build executor command built under that setting contains no `--model` argument. An unset variable still gives `gpt-6.2-sol`. Fails today.
AC-11: no file listed in `test/s08-oracles.json` `files` changes, and the S08 byte-pin test still passes.

## Stakes
- Never acceptable: a reproduction, merge check or comparison row credited without the evidence it claims (the defect class these fixes close).
- Routine scale and workflow: single operator; spec-ralph builds with a handful of lanes per wave; reproductions are a few per task; the held-out comparison is a manual, occasional study.
- Acceptable to ship and fix later: an extra blocked reproduction, an extra full gate on an empty wave, a refused `execute` that needs a clean checkout.

## Non-goals
- PR description updates for F-008..F-012.
- Test-integrity findings F-013..F-024 (mirror schema test, two-oracle container test, fake-docker e2e, held-out mutant killability, cmdProblem false refusals, attest retry, bulleted profile, lifetime-state triggers).
- Changing `orbstack.mjs` `snapshot()` or any byte-pinned file.

## Open items
None

Amendment log: 2026-12-08, during planning, the operator replaced Locked decision 4 and AC-6 (HEAD == base_sha and clean tree) with the source-digest rule.

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
Simplifier (round 1): smallest version = fix F-001/F-002 only; rejected by the operator in favour of all seven code findings.
