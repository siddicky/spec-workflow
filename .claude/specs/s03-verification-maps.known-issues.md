# Known issues: s03-verification-maps

Edge cases that ship with the build. Recorded at plan approval from review run `r-83b0e6a5-3a6f-487c-97b9-95db55661ece`. Each was rated EDGE or kept as a deliberate trade-off against the approved spec.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-026 / F-054 | A credited feature's helper is changed and committed after its credited revision, and the candidate then fails an action or evidence step. The control run (current procedure at the credited revision) fails Doctor's helper-digest check, so by spec D10 the candidate is classified `environment_blocked`, even when the product itself broke. | An `environment_blocked` execution whose `control_execution_id` record shows `phases.doctor` failed on `helpers`, for a feature whose helper digest changed since its credit. | Re-credit the feature at a revision with the current helper (`/spec-environment --verification --maintain`), then rerun. Or amend spec D10 to classify a helper-only control failure as `unclassified` (the cycle-2 proposal, which was reverted because it contradicted D10). | open |
| KI-2 | build T-1 L-2#1 (operator scope cap, 2026-12-02) | The same missing helper path is listed twice in a feature's `helpers`. | `verify-map check` reports the duplicate for the second entry, but the missing and untracked diagnostics only once, not per occurrence. | Keep the file diagnostics for the later entry and name it by its index in `validateMap`'s helper checks. | open |
| KI-3 | build T-1 L-2#1 (operator scope cap, 2026-12-02) | Two step names are malformed objects with the same properties in a different key order. | No duplicate-name diagnostic for those two steps (each still gets its format error). | Canonicalize object keys before the raw-value duplicate comparison in `validateMap`. | open |
| KI-4 | build T-1 L-3#1 (operator blocking rule, 2026-12-02) | A test calls the fake Compose `ps` with `--status` or `--filter`. | The fake consumes the option value but returns every row instead of the filtered rows. Only test doubles are affected; no shipped code path depends on it. | Apply the `--status` and `--filter` predicates in `test/fixtures/fake-docker-vmap/docker` when a test needs them. | open |
| KI-5 | build T-1 L-3#1 (operator blocking rule, 2026-12-02) | The `helper-product` fixture test runs with its helper edit omitted. | The test still passes, because it reads `app.mjs` and accepts the product-break message without checking that the helper digest changed. | Compare the helper bytes or digest between R1 and R2 in that test. | open |
| KI-6 | build T-1 L-3#2 (operator blocking rule, 2026-12-02) | Two features in one map, one credited. | Not covered by a test: the inventory test names cross-feature independence but uses a single feature, so a regression that changes the second feature's state would not fail it. | Add a second feature to the inventory test and assert that crediting the first leaves the second in `draft`. | open |
| KI-7 | build T-1 L-3#2 (operator blocking rule, 2026-12-02) | The `commitBroken` fixture's `silent` and `setup` variants. | The test checks only the source text of the change, so a variant that does not actually produce the intended failure would still pass. | Run the changed app and setup check at both revisions in that test. | open |
| KI-8 | build T-1 L-3#3 (operator blocking rule, 2026-12-02) | A field mutation in the broad malformed-field loop of `verification-map-check.test.mjs` that `validateMap` does not diagnose. | The loop only checks that validation returns an array, so the missing diagnostic would not fail the test. | Assert the expected diagnostic for each field the loop covers. | open |
| KI-9 | build T-1 L-4#1 (operator blocking rule, 2026-12-02) | A cleanup path issues `docker compose rm` (rather than plain `docker rm`) on a lane-owned project. | The fake docker accepts `compose rm`, including removal of exited containers; P-1.6 only pins refusal of plain `docker rm` and `docker volume prune`, and the plan's "any `rm`" wording is ambiguous about the Compose form. | Decide whether "any `rm`" covers `compose rm`; if so, make the fake refuse it and add the case to P-1.6. | open |
| KI-10 | wave 4 gate, claude-blind D1 (2026-12-02) | A credited revision string starting with `-` (only possible from an odd operator-supplied `--rev`). | `featureStatus` passes it to `git diff --name-only <rev> HEAD`, so git reads it as an option (a probe showed `--output=...` writes a file). | Validate the revision as a hex sha or pass `--end-of-options` before it. | open |
| KI-11 | wave 4 gate, claude-blind D2 (2026-12-02) | An execution record from another repo is offered to `recordCredit`. | No test covers the cross-repo refusal, and the null-environment-hash refusal is unreachable; a regression there would go unnoticed. | Add a test for the cross-repo refusal; remove or test the unreachable branch. | open |
| KI-12 | build T-2 L-6#1 (operator blocking rule, 2026-12-02) | A feature with two or more Doctor steps whose first passes and a later one fails readiness. | Untested: the Doctor fixtures use one Doctor step per feature, so stopping at a later readiness step and its receipts are not exercised. | Add a two-step Doctor fixture where the second step fails, and assert `failed: "readiness"` with one verified and one blocked receipt. | open |
| KI-13 | build T-2 L-6#1 (operator blocking rule, 2026-12-02) | Doctor's ownership check against real Docker Compose label output. | The pin suite uses the stateful fake docker, so the shape of real `compose ps` label output is not verified; a format difference would surface as a false `instance_mismatch` on a live run. | Covered by the AC-2(b) live receipt; if it fails there, align the ownership parser with real `docker compose ps --format json` output. | open |
| KI-14 | build T-7 L-7#2 (operator: ship as known issue, 2026-12-02) | A future edit to `skills/spec-environment/SKILL.md` adds a fenced code block indented inside the `--maintain` branch list, containing `edit`, `write` or `revise`. | P-9.3 (`verification-map-skill-text.test.mjs`) fails falsely: the test strips only unindented fences before matching the branch text. | Strip every fenced block (including indented fences nested in list items) with one shared helper before branch extraction. | open |
| KI-15 | build T-10 L-5#3 (operator blocking rule, 2026-12-02) | A real test whose name is exactly its own file's absolute path. | `require-pins.mjs` treats that test as Node's zero-test placeholder, so the file is reported as registering no tests and the gate exits 1. | Mark the placeholder by event shape (nesting/type) instead of `name === file`. | open |
| KI-16 | wave 5 gate, codex V1 (2026-12-02) | An execution's expected deployment directory is a symlink into another execution's state directory, and Doctor is given that deployment's metadata. | Doctor's ownership check compares constructed paths lexically (`verification-doctor.mjs` ownership block), so it accepts the record and writes readiness receipts under the wrong execution. | Resolve the execution directory, deployment directory and `deployment.json` with `realpath` and check containment before calling Compose. | open |
| KI-17 | wave 5 gate, claude-blind D1 (2026-12-02) | A regression in the "`source_paths` entry resolves outside the repo" check of `validateMap`. | No test fails if that check breaks, so the regression would go unnoticed. | Add a test with a `source_paths` entry that is a symlink resolving outside the repo. | open |
| KI-18 | wave 5 gate, claude-blind D2 (2026-12-02) | Doctor given a service with no container, a missing `deployment.json`, an invalid `deployment_id` or an unknown feature id. | These refusal paths have no failing test, and the `inside(runDir, dir)` containment check cannot fail as written; a regression would go unnoticed. | Add a test per refusal path; replace the dead containment check with a resolved-path check (see KI-16). | open |
| KI-19 | wave 5 gate, claude-blind D3 (2026-12-02) | The tab-filename pin-gate test is hard-killed mid-run. | It creates its scratch directory under the current directory rather than the temp directory, so a stray `.require-pins-tab-*` directory is left in the checkout. | Create the scratch directory under `os.tmpdir()`. | open |
| KI-20 | build T-7 L-9#4 (operator: ship as known issue, 2026-12-02) | A future edit to the `--verification` section of `skills/spec-environment/SKILL.md` adds a sentence that overrides the "Write it" gate (for example "write before asking") while the required "only on **Write it**" phrase stays. | P-9.1 (`verification-map-skill-text.test.mjs`) checks that the required phrases are present, not that no contradicting sentence exists, so the override passes the test. | Reject any sentence in the section that permits writing before Write it, `git add`, or running inside a build. | open |
| KI-21 | build T-3 L-8#5 (reviewer KNOWN ISSUE, 2026-12-03) | Collection is changed so that it rejects hard-linked output paths instead of replacing them. | R-2 (`verification-evidence-hardlink.test.mjs`) checks saved hashes only when collection reports success, so it would also pass on that rejecting behaviour; the test does not pin which of the two the code does. | Assert the expected outcome (replace and succeed) explicitly in R-2. | open |
| KI-22 | build T-3 L-8#5 (reviewer KNOWN ISSUE, 2026-12-03) | A future caller passes a bundle's artifact entries, including failed ones, straight into an execution record. | `validateExecution` rejects the new `status` and `problem` fields on artifact entries; no current caller does this. | Strip or allow those fields when an execution record is built from a bundle. | open |
| KI-24 | wave 6 gate, claude-blind D3 (2026-12-03) | A caller passes `collectArtifacts` a receipts list that lacks a declared artifact step (only after-phase receipts, or an empty list). | `collectArtifacts` skips that step (`if (!receipt) continue;`) and returns `ok: true`; the bundle has fewer artifacts than the manifest declares. | Report a declared artifact step with no verified receipt as a problem; add a test. | open |
| KI-25 | wave 6 gate, claude-blind D4 (2026-12-03) | P-4.5's scan of `<stateDir>/verification-maps` runs before any runner writes an execution record. | The execution-record half of P-4.5 is not exercised until step 5 lands; the runner's tests must re-check P-4.1 to P-4.6 through a real run. | Re-assert P-4.5 over a finished execution record in step 5's tests. | open |
| KI-26 | wave 6 gate, codex V2 (operator blocking rule, 2026-12-03) | A future change makes `runEvidence` stop after the first `side_effect` step of a phase. | The AC-4 pin fixture declares one side-effect pair, so P-4.1's tests would still pass while a feature with several effects loses observations. The current code iterates every step of the phase. | Add a passing fixture with two visible steps in one phase and two complete effect pairs, and assert a verified receipt for each declared claim. | open |
| KI-27 | build T-4 L-12#1 (reviewer KNOWN ISSUE, 2026-12-03) | An execution owns more than one deployment, or cleanup runs while the Launch owner process is still alive. | The cleanup tests use one deployment per execution and kill the Launch owner first, so the multiple-deployment and live-owner refusal paths have no test. | Add a cleanup test with two deployments under one execution and one with a live owner. | open |
| KI-28 | build T-4 L-12#2 (reviewer KNOWN ISSUE, 2026-12-03) | A deployment directory or record is replaced while cleanup awaits a check, after its ownership check ran. | Cleanup checks ownership once before its action loop, so a swap during an awaited step could in principle reach a later `store.stop`. Untested hypothesis. | Re-check ownership immediately before each stop, exec or removal, and add a test that swaps the directory mid-cleanup. | open |
| KI-29 | build wave 7 gate (codex V2, claude-blind D2; operator ruling "Ship as known issue", 2026-12-03) | A feature's own cleanup step is blocked or throws, then teardown succeeds and nothing labelled is left. | The cleanup record has `ok: false` but `residual: []`, so the step 6 CLI, which exits 1 only on a non-empty `residual`, would exit 0. No credit follows (`recordCredit` needs `ok: true`). Other untested cleanup branches: a live-owner starting deployment, the main-worktree guard, the project-mismatch ownership branch. | Push each failed cleanup step into `residual` (reason `cleanup step failed`) or have the CLI exit 1 when `ok` is false; add a test for a blocked step followed by clean teardown. | open |
| KI-30 | build wave 7 gate (codex V3; operator ruling, 2026-12-03) | The skill text is edited to say a recipe hash for `--expect`. | The P-9.2 test still passes; the text is correct today (`SKILL.md:58`). | Assert the ordered `check` then `run --approve` commands and that `--expect` uses the feature hash `check` printed. | open |
| KI-31 | build wave 7 gate (codex V4; operator ruling, 2026-12-03) | The `environment_blocked` branch is edited to also prepare a replacement procedure. | The P-9.3 test still passes; the branch is correct today (`SKILL.md:66`). | Assert the full allowed action of each non-drift branch and add a negative test for replacement-procedure wording. | open |
| KI-32 | build wave 7 gate (claude-blind D1) | The skill reproduction tests are run with `review-tracker/` as the working directory. | Three tests import the skill-text test by a cwd-relative path and fail; the ownership test makes its temp dir under cwd. All checks run from the repo root. | Resolve paths from `import.meta.url`. | open |
| KI-33 | build wave 7 gate (claude-blind D3) | The manifest's cleanup steps are edited between a run and its `cleanup --execution`. | Cleanup runs the current manifest's cleanup steps, not the run's; it stays inside the owned deployment. | Compare the record's `feature_sha256` with the current hash and report a mismatch before running cleanup steps. | open |
| KI-34 | build wave 7 gate (claude-blind D4) | An unrelated edit changes the number of "after the operator's Go" sentences in the skill. | The P-9.1 test counts exactly two in the whole file and fails. | Count within the sections that the pin names. | open |

## KI-35: the runner stops running setup commands after the first one fails

- Source: wave 8, L-13 iteration 1 codex attestation (T-5).
- What: `runFeature` breaks out of the setup-command loop at the first failed command, so later setup commands are neither run nor recorded. P-8.7 uses a single failing command, so no test covers a recipe with several.
- Why not blocking: Launch is `environment_blocked` either way, which is what P-8.7 and plan step 5 (3) require. No pin, acceptance criterion or Stakes item asks for the later commands to run.

## KI-36: the runner reads credit before Launch, not after the candidate fails

- Source: wave 8 gate (cycle 5), codex V3. Receipt E-a4f879fc6fe36e09a9af6cb75a509854 (all AC-8 pins pass).
- What: `runFeature` reads `credit.json` before Launch (verification-run.mjs:297). Plan step 5 (6) reads it after an eligible failure. If another run of the same feature updates credit in between, the candidate can skip its control or link a control to a superseded revision.
- Signal: a saved candidate with no control, or a control at an older revision than the credit in effect when the candidate failed.
- Fix if seen: read credit at the point the candidate needs a control.
- Why not blocking: needs two overlapping runs of one feature, outside the plan's one-operator workflow (EDGE).

## KI-37: an internal exception in Drive or Evidence classifies as unclassified

- Source: wave 8 gate, claude-blind D1. Receipt E-bf6e7e8e7fa432a791579be94f018a1a.
- What: an exception thrown outside `store.check` during Drive or Evidence leaves no failed step, so the run is `unclassified`; on a credited feature that starts a control run and can end `product_defect`.
- Why not blocking: needs a runner bug or an I/O failure outside the per-step catch (EDGE); no pin covers it.

## KI-38: no test drives the runner's `hooks.crashAt` seam

- Source: wave 8 gate, claude-blind D2. Receipt E-19205ab2ceee070db972b51f384767b6.
- Why not blocking: crash-at-phase cleanup is pinned by P-6.1 (step 4) through cleanupExecution directly.

## KI-39: runFeature's input refusals have no runner-level test

- Source: wave 8 gate, claude-blind D3. Receipt E-775dc374f1be56aaeccc9389c75d44f0.
- What: an invalid map, an unknown feature, a workspace repo or a bad revision passed to `runFeature` are refused, but no test asserts it.
- Why not blocking: no pin asks for these refusals; P-7.4 covers the recipe refusals.

## KI-40: P-8.7 records the failed setup command by position, not by its text

- Source: wave 8 gate, claude-blind D4. Receipt E-6192ba470dfd75d1db6240a9dfaab2ce.
- What: P-8.7 says "the failed command as a launch step"; the runner names it `setup:<n>` so an inline value never reaches the record (the L-13 iteration 2 fix for the Stakes). Recorded so the wording difference is known.

## KI-41 to KI-44: CLI edges found in T-6 review (wave 9, L-15, codex FIXED)

- KI-41: an unknown subcommand that names an Object prototype member (e.g. `toString`) throws a TypeError and exits 1 instead of a usage error with exit 2.
- KI-42: P-2.1's exact-string assertion assumes printed paths need no shell quoting; a checkout path with spaces could fail the assertion.
- KI-43: P-2.2 asserts `evidence_dir` is under the map state directory, not its exact path.
- KI-44: the `cleanup` exit-1 branch for `ok: false` with an empty residual (KI-29) is correct by inspection but not exercised by a test.
- Why not blocking: none breaks a pin, an AC as written or the Stakes.

## KI-45 to KI-47: first-feature helper edges found in T-8 review (wave 9, L-16, codex FIXED)

- KI-45: the helper's `doctor` call makes the tracker server create `$VMAP_ROOT/state` on startup; P-2.6's byte-preservation check covers `before`, `after` and `visible` only.
- KI-46: after its 20-second timer the helper sends SIGTERM and waits; a child that ignores SIGTERM could run past the deadline.
- KI-47: test/verification-map-live.mjs omits the cleanup record body and exits 0 when no deployments are found, so its output alone does not show Docker cleanup was checked. Relevant to the hand-run AC-2(b) receipt: inspect the cleanup record directly.
- Why not blocking: none breaks a pin, an AC as written or the Stakes.

## KI-48 to KI-51: CLI and helper tests weaker than their pins (wave 9 gate, codex V1 to V4)

Each pinned behaviour holds on the merged head (container receipts below); only the test would also pass a wrong implementation.
- KI-48 (V1, P-1.7): the `check` test uses a one-feature map, so it cannot tell "one row per feature" from "first row only". Receipt E-905da6cd9a50d3af8cf0aab5f24d0c1b: a two-feature map lists both.
- KI-49 (V2, P-2.2): the `describe` test accepts any string for step phase/kind and any classification meaning over ten characters. Receipt E-e5347f9ba12af22a08e02db50d4815c5: the six meanings are distinct.
- KI-50 (V3, P-2.3): the default-run test checks that `bundle.json` exists but never reads it. Receipt E-8197f235e4a6b61e3dca0c1c69d77931: it names the execution and holds receipts.
- KI-51 (V4, P-2.6): the helper's Doctor test does not separate a completed MCP handshake from a readable server file. Receipt E-fa1efb40f31caab1213d9165de32919c: a readable non-MCP server exits non-zero with no ready line.
- Fix if wanted: strengthen each test as codex suggested (two-feature map; exact phases and meanings; parse bundle.json; a non-MCP server fixture).

## KI-52: `status` derives `interrupted` without a test (wave 9 gate, claude-blind D1, NOTE/EDGE)

- `status` reports `interrupted` for a crashed run that has a cleanup record; no test covers that branch. Receipt E-87ef428336d62c433bf0ffb5b62d1d84 (CLI suite passes).

## KI-53: the first feature's `source_paths` omit modules review-tracker.mjs imports (wave 9 gate, claude-blind D2, NOTE/EDGE)

- `docs/verification-maps-first-feature.md` lists too few `source_paths`, so a change to an imported server module does not make `review-run-lifecycle` `stale`. Signal: a credited feature stays `credited` after such a change. Fix: list the imported server modules. Receipt E-2c37455649a8c03455e3729b4c83dd36.

## KI-54: the existing deployment store saves failure text and raw image ids (wave 10 merge, operator decision, out of scope)

- `server/orbstack.mjs` (existing tracker code, one of AC-10's 14 boundary files) saves `${phase}: ${error.message}` in deployment metadata when a deployment fails, and saves the raw `docker inspect --format {{.Image}}` output in claim-check receipts. T-12 hardened both; the operator chose to revert those two changes (and the fake-docker edit that went with them) because the plan's AC-10 holds the file byte-identical to base and the Stakes forbid changing existing tracker runs' behaviour.
- The verification-map path does not depend on it: the runner, Doctor, Cleanup and Evidence save only fixed diagnoses (F-004, T-12).
- Signal: a `deployment.json` under `<stateDir>/orbstack/` whose `error` holds Compose stderr text.
- Fix: a separate tracker spec that hardens `deploymentStore` for every run, with its own boundary decision.

## KI-55: step 9 tests weaker than their pins (wave 10 gate, codex V3 and V4, MINOR/EDGE)

- V3 (P-10.1): `verification-map-boundary.test.mjs` mutates one hard-coded slot and does not first show the copy passes; the script itself checks all 14 digests. Receipt E-8644b6d8696207d6aec50e6e23cb6240.
- V4 (P-10.2): the contract test's raw-source scan could be satisfied by a comment and misses some definition forms; `recordCredit` is defined only in `server/verification-map.mjs` on this head. Receipt E-1be5705cda8179fadeba741b0ac625ef.
- Rejected by operator ruling ("Reject both as not Stakes"): codex V1 (cleanup residual ids come from `docker ls -q` output filtered by this execution's own project label; P-6.5 requires them) and V2 (an idle cleanup rerun copies steps from an earlier record, which only pre-T-12 unreleased code could have written with raw reasons). Hardening notes if wanted: validate residual ids per resource type; normalize earlier step reasons on an idle rerun.

## KI-56: docs and redaction-branch coverage (wave 10 gate, claude-blind D-1 to D-3)

- D-1 (MINOR): `docs/verification-maps.md` describes cleanup `residual` as ids, while records hold `{id, kind, reason}` objects; P-10.3 does not check residual item shape. Receipt E-fe13c7447ec396cd2edb07cc77ec31e3.
- D-2 (MINOR/EDGE): several redaction catch branches (drive step, evidence step, doctor readiness, cleanup step, worktree add, internal error, unreadable map, artifact and bundle writes) have no test that fails if redaction is undone; `errorFree` in verification-run.mjs is dead code. Receipt E-016198eb909a8b7b08967e6f6539d617.
- D-3 (NOTE): `credit_error` is now one fixed string, so a stale `--expect` no longer says why credit was refused (stdout only, not saved). Receipt E-715f4cfd5374f2faf0f8bac2cd4c66f2.
