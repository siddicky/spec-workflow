# Trace: the 7 pre-existing `node-tests.sh --regression` failures
> Status: TRACED on 2026-12-13

## Observed result
`zsh plugins/spec-workflow/review-tracker/test/node-tests.sh --regression`, run from the repo root on `feat/json-model-config-effort-routing-auto` (PR #77), gives `1307 passed, 8 failed`. Seven tests fail on their own assertions. The eighth (test 429, `P-6.6`, `ENOTEMPTY` in the `after` hook of `guided-compare-source.test.mjs:36`) is cleanup fallout from the P-6.9 failure in the same file.

All five failing files fail the same way on a clean `main` worktree (`85f5509`), so none of them comes from PR #77. Run from the test directory instead of the root, the tier reports 54 failures because of relative-path fixtures. That is a separate gotcha, not part of this trace.

| # | Test | File |
|---|---|---|
| 1 | a directly started tracker can retry preflight cleanup with its default state configuration | `env-preflight-direct-stop-retry.test.mjs` |
| 2 | an unformattable create_impl_run exception saves a replayable tape | `t18-unformattable-throw.test.mjs` |
| 3 | P-6.9 the default driver scores a clean row of a budget-2 campaign as survived (+ P-6.6 hook) | `guided-compare-source.test.mjs` |
| 4 | P-9.2 every spawn/exec call with a non-literal command is in the frozen list | `no-rust-dependency.test.mjs` |
| 5 | guard: executed-count (follows from 4) | `no-rust-dependency.test.mjs` |
| 6 | P-1.1 protected harness bytes match the current-main integration base | `s08-oracles.test.mjs` |
| 7 | P-1.3 the oracle guard diagnoses changed, missing and additional files (same cause as 6) | `s08-oracles.test.mjs` |

## Ranked hypotheses
| Rank | Hypothesis | Confidence | Evidence strength | Why it leads |
|---|---|---|---|---|
| 1 | Fixture drift: source moved on, but the tests' partial tracker copies, frozen lists and byte pins did not | High | reproduced | Every failure was reproduced on `main` and traced to a dated commit |
| 2 | A real product defect | Refuted | reproduced | The same code passes when it runs against the full tree (impl-seq against the live `server/` returns `SUMMARY ... failed:0`) |
| 3 | Environment (Node 26, sandbox, cwd) | Refuted for the root run | reproduced | Only the wrong cwd changes the result |

## Evidence by hypothesis

**Group A: partial tracker copies leave out modules that `server/` now imports from outside itself (tests 1, 2, 3).**
- `server/rex.mjs:12` imports `../companions/_shared/process-tree.mjs`. The import was added in `272069b` (2026-12-10, reap escaped process trees).
- `server/repro-evidence.mjs:3` imports `../bin/check-delta.mjs`. The import was added in `05783e2` (2026-12-08).
- Test 1 (`env-preflight-direct-stop-retry.test.mjs:18-22`) copies `server/` and `bin/` only: `ERR_MODULE_NOT_FOUND .../companions/_shared/process-tree.mjs`.
- Test 2 (`t18-unformattable-throw.test.mjs:21-25`) copies `server/` only: `ERR_MODULE_NOT_FOUND .../bin/check-delta.mjs`. Once `bin/` is copied, it will also need `companions/`.
- Test 3: the copy is made by the harness `test/guided-compare.mjs:186-188` (`copyTracker` copies `["server", "bin"]` into each row). The row's impl-seq child exits 1 with `missing or malformed SUMMARY`, guided-seq exits 3 (`guided-seq.mjs:156`) and every row is scored `infra_error, driver exit 3`. Reproduced: all 4 rows `infra_error`. The same impl-seq command against the live `server/` completes.

**Group B: the AC-9 frozen spawn-site list is missing three new test files (tests 4, 5).**
- `no-rust-dependency.test.mjs:238` `FROZEN_SITES` has no entries for:
  - `test/preview-plan-login-path.test.mjs` (2 × `spawnSync(NODE, ...)`, `NODE = process.execPath`), added in `f299170` (2026-12-10)
  - `test/repro-node22-entry-file.test.mjs` (1 × `spawnSync(NODE22, ["--version"])`), added in `8c02e9d` (2026-12-09)
  - `test/workspace-info-concurrent-status.test.mjs` (1 × `spawnSync(NODE, ...)`), added in `3df7e08` (2026-12-10)
- Each one only starts a Node binary. None is a new class of child process.

**Group C: S08 oracle byte pins went stale after intended edits (tests 6, 7).**
- `test/s08-oracles.json` pins 34 files at revision `88163db`. Three no longer match:
  - `companions/claude/2.1.0/scripts/claude-companion.mjs` changed in `58d2cee` (2026-12-10)
  - `companions/codex/2.1.0/scripts/codex-companion.mjs` changed in `5d7148e` and `58d2cee` (2026-12-10)
  - `test/diagnostic-fields.mjs` changed in `58d2cee`
- PR #77 changes both companion files again (`git diff --stat main...HEAD`: +8/-11). A re-pin on `main` would therefore fail again on PR #77, and the reverse is also true.
- P-1.3 copies the pinned files and expects `oracleProblems` to be empty before it injects its faults, so it fails on the same three files.

## Rebuttal round
- Is P-6.9 a real guided-search regression? No. The driver's own result names `infra: missing or malformed SUMMARY` at child 0 with 0 calls, and the same child against the full tree completes `failed:0`. The cause is the copy, not the search.
- Do the s08 pins mean the companion edits broke a protected oracle? The pins guard against accidental edits to the harness. `58d2cee` and `5d7148e` were deliberate commits with their own messages, and the test still detects drift. A pin refresh is what the pin is designed for, so these tests are not obsolete.

## Most likely explanation
All seven are test-side drift left behind by three December 8-10 commits on `main`. Each test still guards something real, so none should be removed: every one needs an update.
- A: add `companions/` (and `bin/` where it is missing) to the three partial-copy lists.
- B: add three entries to `FROZEN_SITES`.
- C: re-pin three digests in `s08-oracles.json`, computed at the tree that will merge.

Realism: EXPECTED. This happens every time `server/` gains a sibling-directory import or a test adds a spawn site.

## Critical unknowns
- Lane 1: settled by the operator on 2026-12-13: a separate PR against `main`. PR #77 re-pins the two companion digests after it rebases.
- Lane 2: settled. `test/guided-compare.mjs` is not in `s08-oracles.json` `files` (the only pinned guided/impl-seq entries are `test/impl-seq.mjs`, `test/test-impl-seq.sh` and the two corpus seeds), so editing `copyTracker` does not trip an oracle.
- Lane 3: does `repro-node22-entry-file.test.mjs` pass on machines without `~/.nvm/.../v22.23.5`? (out of scope; noted only)

## Fix surface
One repo, about 6 files, all under `plugins/spec-workflow/review-tracker/test/`: `env-preflight-direct-stop-retry.test.mjs`, `t18-unformattable-throw.test.mjs`, `guided-compare.mjs`, `no-rust-dependency.test.mjs`, `s08-oracles.json`. No product code changes.

## Known-issue link
None. Checked all `.claude/specs/*.known-issues.md`. The only nearby entries (`bidirectional-reliability-eval` KI-3 and KI-13, `s01-property-reliability` KI-39) describe different triggers.

## Addendum (2026-12-13, after the fix)
With the fix applied on a branch off `main`, the regression tier reports `1294 passed, 1 failed`. The one failure is `routing-ac01.test.mjs` P-1.1. It also fails on unmodified `main`, and it does not fail on PR #77. `878480f` (2026-12-10, agy companion) added an `agy` tier to `server/routing-menu.json` but left the test's `DEFAULT_MENU` unchanged. PR #77 rewrites both files and fixes it, so it is left out of the fixture-drift PR to avoid a conflict.
