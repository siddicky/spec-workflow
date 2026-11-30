# Spec Guard verification integrity
> Status: APPROVED by user on 2026-11-28

## Goal
Make the guard stage's TLC verification contract trustworthy and reproducible (program session S02). A `guarded` Status or a `pass` section must mean: the shipped revision, these exact model files and configurations, the pinned TLC, and the operator's approved property; the property holds in the normal bounds, its witness is reachable, and every credited rule has a negative control that breaks it by changing only the declared guard. Every attempt keeps its complete raw checker output in an append-only history. A failed, blocked or superseded recheck can never leave an older pass looking current.

## Project state
- Work: existing. This changes the guard stage (stage 4), which ships today at base 4c6a4fb.
- What exists that the change must fit:
  - `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh`: three TLC runs per pin (normal, witness, broken), each in a private temp copy. It writes nothing to the model dir. It prints detail lines, then one anchored outcome line, and exits 0 for holds, 1 for VIOLATED and 2 otherwise (verified: tlc-check.sh:18-33, 319-408).
  - `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`: refuses unless the slug's last tracker run is closed `complete` (verified: :44-56). It runs the runner, decides from the last outcome line only (verified: :167-181), writes the guards.md section and the entry's Status cell atomically, and changes nothing else (verified: :192-221). NOT CHECKED writes nothing (verified: :204-207).
  - `plugins/spec-workflow/skills/spec-guard/property-checks.md`: says "Nothing is bound by digest" (:18). Requires an unconditional `Idle == UNCHANGED vars` (:30). States the one-difference rule for Broken.cfg in prose only (:38).
  - `plugins/spec-workflow/skills/spec-guard/SKILL.md`: the result table (checker → exit → guards file → Status).
  - Tests and fixtures: `review-tracker/test/test-tlc-check.sh` (in run-all, replays `fixtures/tlc/captured/` through `fake-tlc.sh` via `TLC_CMD`); `test/spec-guard.test.mjs` and `spec-guard-comment.test.mjs` (node, drive guard-record through `TLC_CMD`); `test/tlc-live.sh` (real TLC, outside run-all); `fixtures/tlc/checkout/`, `capture.sh` and `record-tlc.sh` (re-record `captured/`).
  - Tracker: a closed implement run records `final_head`, or `final_heads` per repo for a workspace run, plus `repo`/`repos`, `base_sha` and `integration_branch` (verified: review-tracker/server/impl.mjs:6565-6566, 6411, 2906).
  - Consumers of the Status values: `skills/spec-deep-dive/SKILL.md:115` (the list of Status values), `docs/how-it-works.md:100-101`, `skills/spec-flow/SKILL.md:201`.
- Limits:
  - Keep operator authorization: refuse unless the build closed `complete`; check only the entries the operator picked; change only the picked entry's Status cell and guards section, with every other row and section byte-identical.
  - Keep the known-issue semantics: `guarded <date>`, `guard failed <date>: <fix slug>` (default `<slug>-ki-<n>`) and the refusal exit 3 keep their meaning and format. Exit 3 still covers authorization and usage failures; model-content problems move to blocked (D11).
  - Spec Guard stays optional and never a build gate. The tracker keeps refusing plans that run tlc-check.sh (impl.mjs:2585-2635, untouched).
  - S06 scope stays out: no guard manifest of covered files, no drift detection without a recheck, no `--check`/`--maintain` modes, no `affected_guards`.
  - Local only: no push, PR or publication. Work only in this clone. Never edit the plugin pin or the operator's live checkout.
  - No TypeScript rewrite, no new verification backends, no new state store beyond the per-entry evidence directory.

## Fact base
- Codebase: single repo, this clone (`/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s02/spec-workflow`), base 4c6a4fb.
- Research (verified):
  - One violation counts for every rule. `classify` keeps only the first violated invariant (verified: tlc-check.sh:243), and the broken run passes if that one name is anywhere in the rule list (verified: :377). Without `-continue`, TLC stops at the first violation, so a single Broken.cfg can only ever exercise one rule.
  - Raw output is discarded. Each run's output is `$TMP/out/runN.out` (verified: :194), `$TMP` is removed on exit (verified: :84), the path printout is capped at 20 states of 160 characters (verified: :51-52, 307-309), and the recorder keeps only the `State` lines (verified: guard-record.mjs:177-180).
  - The TLC exit code is captured in `TLC_RC` (verified: tlc-check.sh:185) and never read. `clean` needs only the "No error has been found" text and at least 1 distinct state (verified: :247, 257).
  - guard-record ignores the runner's exit status and signal (verified: guard-record.mjs:168-176).
  - Checker identity is not pinned on two paths: `TLC_CMD` replaces TLC entirely (verified: tlc-check.sh:146-149), and an explicit `TLA2TOOLS_JAR` is used without a sha256 check (verified: :118-121).
  - The runner already refuses symlinks and irregular files in the model dir (verified: :198-201, 324-325). Keep that.
  - Prior art ec28eb1 (`origin/feat/spec-guard-lifecycle`, unreviewed) changes tlc-check.sh, test-tlc-check.sh and fixtures/tlc/README.md. It adds: `cfg_delta`, which refuses a broken config that differs from Normal.cfg in anything but exactly one CONSTANT value; a `Broken.<R>.cfg` for each rule that Broken.cfg does not violate; a clean result only with exit 0; `TLC_EVIDENCE_DIR`, which keeps each run's complete output and exit code; and `tlc-check: checker ...` identity lines (verified: `git show ec28eb1`). The orchestrator measured tlc-check 400 pass, and node 403 pass with 1 fail (test 376, block comments in the recorded rule).
- Research (unverified): none relied on.
- User: the SESSION-BRIEF contract and the operator's additions (2026-11-28). Interview rounds 1-3 (decisions below).

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Use ec28eb1's runner diff (tlc-check.sh, test-tlc-check.sh, fixtures/tlc/README.md) as starting material. It goes through plan review and build gates like new code, and its failing node test is fixed in the same work. The S06 commits (a671279, 2199327, 606c703, abfb06f) stay out. Nothing is merged or cherry-picked outside the build. | 1 | Covers most of the runner acceptance and is already measured. Reviewing it is cheaper than rewriting it. |
| D2 | Status values: `guarded <date>` and `guard failed <date>: <fix slug>` are unchanged. New value: `guard blocked <date> (last pass <date>)`. It is written when an attempt ends blocked while the Status reads `guarded …`. A blocked attempt on an entry not currently `guarded` leaves the Status cell unchanged but is recorded in the evidence dir and the guards section. A VIOLATED recheck writes `guard failed`, as today. The Status lists in spec-deep-dive SKILL.md, docs/how-it-works.md and spec-guard SKILL.md gain the new value. | 1 | A historical pass must not stand in the Status cell after a failed or blocked recheck. Falling back to `open` would lose the history. |
| D3 | Evidence is append-only: `<specs>/<slug>.guards.evidence/<KI-n>/<attempt>/` is created exclusively per attempt and never overwritten or deleted by the scripts. It holds the complete output and exit code of every TLC run, the runner's own complete stdout, stderr and exit status, and `result.json` (binding and outcome). The guards.md section is generated: the current result, its binding summary, a link to the attempt, and the earlier attempts with their results. | 1 | Immutable raw history without a registry, which is S06. |
| D4 | Revision binding: record the build's `final_head` / `final_heads` from the tracker, and for each repo the checkout's HEAD and a dirty flag. A result is credited only when HEAD equals the build head or descends from it, and the repo has no tracked or untracked changes outside the specs directory. Changes under `.claude/specs/` are listed in result.json but do not block: the model files are bound by digest, and the guard stage's own outputs are expected changes. A closed run with no recorded head (null, or a run older than the field) is blocked, never bound to `base_sha`. Anything else that fails D4 is `blocked`, with the reason. | 2, 4 | Ties the result to the code the known issue shipped in, and to the code the model was drafted against, without blocking the stage on its own writes. |
| D5 | Only the pinned jar is credited: tla2tools 1.7.4, sha256 `936a2620…`, run by a local java 11+ or a container. Every attempt records mode, jar sha256, tla2tools version, the local `java -version` string, and the image name and digest. A non-default `TLC_IMAGE` is recorded and still credited. A holds or VIOLATED result from `TLC_CMD` or an unpinned jar is recorded as `blocked`, reason "unpinned checker". In run-all, the tests drive the recorder through the fake and expect `blocked`. The credited pass and fail paths are proven by `tlc-live.sh` with real TLC, and its receipt is kept in the session evidence dir. | 2, 4 | A substituted checker must not earn `guarded`. TLC's result does not depend on the JRE vendor. |
| D6 | Approved property: the model dir must hold `Property.md`, with the operator-agreed rule sentence, the bounds and assumptions in product words, and the rule names it credits. result.json binds its sha256 and the digest of each credited rule's definition from Rules.tla. When Property.md is missing, or the rule names it lists differ from the INVARIANTs in Normal.cfg, the attempt is blocked (D11). Approval stays the operator's answer in the skill conversation. The skill writes the file once the operator agrees. | 2, 4 | Records what was approved, so a later change to it shows as a different binding. |
| D11 | Refusals vs blocked. Only authorization and usage failures stay refusals (exit 3, nothing written, no evidence attempt): bad arguments; an unreadable tracker; no build of the slug; a build not closed `complete`; a missing known-issues file or entry. Every model-content problem is a blocked attempt, with its evidence dir and the D2 Status rule: a missing model dir; a missing Rules.tla, Normal.cfg, Broken.cfg or Property.md; a Property.md mismatch. A blocked attempt on an entry that is not `guarded` leaves the Status cell unchanged; the guards section shows it. | 4 | Otherwise a refusal after a pass would leave `guarded` standing (AC-8). |
| D7 | Stakes: false credit is never acceptable. False refusals are acceptable as known issues. | 3 | See Stakes. |
| D8 | Stale means superseded by a recheck. A pass is stale once a later attempt for the same entry did not pass, or passed under a different binding (revision, any model file, config, checker or Property.md digest). The section shows the current result and lists older passes as `stale`. Detecting staleness without a recheck is S06. | 3 | Meets the contract within S02 scope. |
| D9 | Liveness: property-checks.md says a guard checks safety invariants only, and that a pass never establishes liveness. It recommends a terminal-gated `Done` (enabled only in terminal states) over an unconditional Idle, and explains that an unconditional Idle hides deadlocks. The runner refuses (NOT CHECKED) a Normal.cfg with PROPERTY or PROPERTIES. The guards section names the result "safety invariant(s) within the stated bounds". | 3 | Idle behavior cannot be read as progress, and no temporal property is credited by a safety run. |
| D10 | Interrupted, incomplete and inconsistent results are blocked, never pass or fail. The runner treats a TLC run with "No error has been found" and a non-zero exit, a run killed by a signal, or a run with no completion line as not clean. guard-record treats each of these as blocked: no outcome line; an outcome line that disagrees with the runner's exit code (holds↔0, VIOLATED↔1, NOT CHECKED↔2); a runner ended by a signal; a missing raw-output or exit-code file for any run the runner reports; or a credited rule without a recorded negative control. | contract | The contract requires these to be rejected. Putting them in one blocked bucket keeps the Status vocabulary small. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Build the runner from main, mining ec28eb1 for ideas | Re-derives about 170 lines already written and measured. Same review cost, more build cost. | Rejected | 1 |
| Ignore ec28eb1 | Same as above, and throws away evidence the operator already has. | Rejected | 1 |
| Blocked recheck resets Status to `open` | No new value, but loses that a check was tried and when the last pass was. | Rejected | 1 |
| Blocked recheck leaves Status untouched | A historical `guarded` would still look current, which the contract rules out. | Rejected | 1 |
| Raw output and digests inline in guards.md | No new files, but a large, rewritten file holds the history, which is not immutable. | Rejected | 1 |
| JSON guard registry as the source of truth | Overlaps S06 (manifest, drift), and is a second state store. | Rejected | 1 |
| Bind the build head only | A model drafted against later code would still bind to the old head. | Rejected | 2 |
| Bind the checkout HEAD only | Loses the link to the build the known issue shipped in. | Rejected | 2 |
| Credit any checker, labelled | A substituted checker writes `guarded`, which is false credit. | Rejected | 2 |
| Test-only env var that credits a fake checker | Full run-all coverage, but leaves a switch that turns false credit on. | Rejected | 2 |
| Bind rule names and digests only | The approved product-language sentence is still not recorded. | Rejected | 2 |
| `--property` CLI argument | Nothing in the model dir carries the property for a rerun. | Rejected | 2 |
| Stale also checked against HEAD on every record | That is S06 drift detection. | Rejected | 3 |
| Liveness caveat as a doc change only | A PROPERTY directive could still ride along with a credited safety result. | Rejected | 3 |
| Runner refuses an unconditional `UNCHANGED vars` in Next | Needs TLA+ parsing in shell, which is fragile. | Rejected | 3 |

## Unconfirmed assumptions
- The attempt id is a sortable UTC timestamp plus a counter (for example `20261128T221500Z-1`), created with an exclusive mkdir. The plan may choose another sortable, collision-safe form.
- The model digest covers every regular file in the model dir, with each path and sha256 sorted (Property.md included and also bound separately). Hidden files count.
- guard-record exit codes stay 0 (pass), 1 (failed) and 3 (refused). Blocked keeps exit 2.
- Each blocked attempt records one primary reason, chosen in a fixed order: authorization-like model problems first, then revision (D4), then checker identity (D5), then runner consistency (D10), then the runner's own NOT CHECKED reason. Tests assert that reason, so a case cannot pass for the wrong reason.
- A squash or rebase merge of the integration branch makes "descends from the build head" false: the result is a false refusal, which the stakes accept.
- Workspace builds bind one HEAD, dirty flag and build head per repo of the run (`final_heads`). A result is credited only when every repo meets D4.

## Acceptance criteria
Each AC names where it is proven: **run-all** (the `tlc-check` shard or node tests, through the fake checker) or **live** (`tlc-live.sh` with real TLC on the host's Java, receipt in the session evidence dir). Under D5 every recorder run through the fake is blocked, so the credited outcomes (`guarded`, `guard failed`, stale listings after a credited pass) are proven live. In run-all, the recorder logic that turns a credited result into the section, Status and history is covered by a test seam that does not touch crediting. For example, a guards-section and Status function exported for unit tests, fed a result.json. No env var or flag can make a real run credit a fake checker.

AC-1 Binding. Every attempt that reaches the checker writes `result.json` in a new attempt dir. It records: each repo's path, build head (from the tracker), checkout HEAD and dirty flag; the sha256 of every model file; the sha256 of Normal.cfg and of each Broken*.cfg; checker identity (mode, jar sha256, tla2tools version, image, or `custom`); the Property.md sha256 and the digest of each credited rule's definition; the outcome and its reason; the date. The guards section shows this binding in summary. A tracker run with no recorded head is blocked. Proven: run-all (fields present, through the fake, attempt blocked) and live (credited). Fails today: nothing is bound (property-checks.md:18).

AC-2 One-mechanism negative control. A `Broken.cfg` or `Broken.<R>.cfg` is NOT CHECKED, naming the difference, when it differs from Normal.cfg in anything other than exactly one CONSTANT value: another directive, an added or dropped constant, two changed constants, or no change. The constant it changes is recorded as that rule's negative-control mechanism. Fails today: prose only.

AC-3 A negative control for every credited rule. With Normal.cfg naming two rules, where Broken.cfg violates only one and no `Broken.<other>.cfg` exists, the result is NOT CHECKED, naming the uncovered rule. With a `Broken.<other>.cfg` that violates it, the result is holds, and both controls are recorded. Fails today: one violation credits both (tlc-check.sh:377).

AC-4 Witness kept. An unreachable Witness is still NOT CHECKED ("witness never reached"), and the existing witness cases in test-tlc-check.sh keep passing. Regression check: passes today.

AC-5 Rejected results. Each of these yields NOT CHECKED from the runner, or blocked from guard-record, and never holds or pass:
- (a) captured TLC output with "No error has been found" and a non-zero exit;
- (b) TLC ended by a signal, or with no completion line;
- (c) a runner stdout with no outcome line, an outcome line that disagrees with the runner's exit code, or a runner killed by a signal;
- (d) a raw-output or exit-code file missing for a run the runner reports.

Each case's test asserts the specific reason, not just "not pass". Proven: run-all. Fails today for (a), (c) and (d).

AC-6 Raw, immutable history. For each attempt, the complete output and exit code of every TLC run, and the runner's complete stdout, stderr and exit status, are kept byte-identical in the attempt dir. A second attempt on the same entry creates a new attempt dir, and every file of the first attempt is byte-identical afterwards. guard-record never deletes or rewrites an existing attempt dir. Fails today: the raw output is deleted (tlc-check.sh:84).

AC-7 Distinct outcomes. VIOLATED under the pinned checker writes section result `failed` with the trace and Status `guard failed <date>: <fix slug>`, as today. A blocked attempt writes section result `blocked` with its reason. If the Status read `guarded …`, it becomes `guard blocked <date> (last pass <date>)`. A holds or VIOLATED result from `TLC_CMD` or an unpinned jar is blocked, with reason "unpinned checker". Changes outside the specs directory, or a HEAD that is not the build head and does not descend from it, are blocked with that reason. Changes only under `.claude/specs/` do not block. Model-content problems (D11) are blocked, not refused. Proven: run-all for the blocked paths and reasons, live for `failed` with the pinned checker. Fails today: NOT CHECKED and model problems write nothing, and any checker is credited.

AC-8 No masquerade (a promise over every sequence of attempts). For one entry, across any sequence of attempts in any order (pass, failed, blocked, interrupted, a pass under a changed binding), the Status reads `guarded` and the section's current result reads `pass` only when the latest attempt is a credited pass under the pinned checker. Every earlier pass is listed as `stale` once a later attempt did not pass or passed under a different binding. Tests cover at least: pass → blocked (runner NOT CHECKED); pass → blocked (Property.md removed); pass → failed; pass → interrupted; and pass → pass with a changed model file. Proven: live for the credited passes and failures in these sequences, and run-all through the test seam for every sequence. Fails today: pass → NOT CHECKED leaves `guarded`.

AC-9 What must remain possible. On `fixtures/tlc/checkout` with the pinned TLC (tlc-live.sh, real Java), the as-is model records pass, Status `guarded <date>`, and a complete attempt dir with result.json. The model with the guard off in Normal.cfg records failed, with Status `guard failed <date>: <fix slug>` and the trace. A two-rule live model with a control for each rule records pass. The live fixture becomes a throwaway git repo with a commit, and its tracker gets `repo` and `final_head` pointing at that commit, so D4 can be met. The receipt goes in the session evidence dir with the command and commit. Proven: live. Passes partly today (no binding or attempt dir).

AC-10 Approved property. When Property.md is missing, or the rule names it lists differ from Normal.cfg's INVARIANTs, the attempt is blocked, with that reason, its evidence dir and the D2 Status rule. On a credited attempt, the section quotes the Property.md rule sentence. Proven: run-all (blocked), live (quoted on a pass). Fails today: no Property.md exists.

AC-11 Liveness. A Normal.cfg with PROPERTY or PROPERTIES is NOT CHECKED, with a reason saying only safety invariants are checked. property-checks.md states that a pass establishes safety within bounds and never liveness, and that an unconditional Idle hides deadlocks. It recommends a terminal-gated `Done`, and its example uses one. The guards section labels a pass "safety invariant(s) within the stated bounds". Fails today: property-checks.md:30 requires an unconditional Idle, and no caveat exists.

AC-12 Authorization and known-issue semantics kept. guard-record still refuses (exit 3, nothing written, no evidence dir) for bad arguments, an unreadable tracker, a build that is not closed `complete`, another slug's build, or a missing known-issues file or entry. A missing model dir is now blocked (D11). Every non-picked row of the known-issues file and every other guards section stays byte-identical. The formats of `guarded` and `guard failed` and the default fix slug are unchanged. Regression check: the existing P-15.3 and P-16.x assertions, adapted only where D5 turns a TLC_CMD pass into blocked. Their pass-path assertions move to tlc-live.sh (credited) and to the run-all test seam (section and Status rendering), and the plan names each moved assertion. Proven: run-all and live.

AC-13 Suites. `RT_ONLY=tlc-check` passes with no failures. Node tests from the repository root pass with no new failures against the 404-pass baseline, including the ec28eb1 block-comment test (376) fixed. Raw outputs from the fixtures are re-recorded through `capture.sh` with the pinned TLC where the captured set changes.

## Stakes
- Never acceptable: false credit. That is a Status `guarded`, or a guards section whose current result is `pass`, that is not backed by a complete run, on a clean checkout at or descending from the build head, under the pinned TLC, with a reachable witness and a one-constant negative control for every credited rule, under the bound Property.md. Also never acceptable: an earlier attempt's evidence lost or overwritten. (Plus the defaults: data loss, security exposure, anything irreversible.)
- Routine scale and workflow: a handful of guards per build, run by hand by the operator through the skill after a `complete` build. A model is about a dozen to a few hundred states. One person, one checkout.
- Acceptable to ship and fix later: false refusals (a model refused as blocked or NOT CHECKED that is really fine, for example because cfg parsing is stricter than TLC), wording, fixture gaps, and evidence dirs growing without pruning.

## Non-goals
- A guard manifest of covered files, drift detection, `--check`/`--maintain` modes, `affected_guards`, and spec-ralph or spec-flow guard awareness (S06).
- Verification backends other than TLC. Implementation-level negative controls (scratch mutations of the real code).
- Checking or crediting liveness and temporal properties.
- Counterexample visualization.
- Pruning or compaction of the evidence history.
- Changes to the tracker's plan refusal of tlc-check.sh.

## Open items
- Prior art: the operator chose ec28eb1 as starting material (D1). The plan must show which hunks are taken as they are and which are changed, so plan review sees the diff against the contract.
- Files overlap with the parallel session. Likely touched outside the four scope files: spec-guard/SKILL.md, spec-deep-dive/SKILL.md (Status list), docs/how-it-works.md, test/spec-guard*.test.mjs, test/tlc-live.sh, fixtures/tlc/**. The plan's `Files:` lines must be exact for the orchestrator's comparison. Avoid test/run-all.sh, test/skill-text.test.mjs and version pins unless required.
- Pre-existing, not this session's: 5 node-test failures under run-all.sh (cwd-relative imports of skill-text.test.mjs).
- The live check needs real Java: Java 27 is on the host. The live recipe's container image has no Java. The never-acceptable ACs (AC-8, AC-9) are proven only live, so stage 3's environment recipe must run tlc-live.sh on the host, or with TLC_FORCE_CONTAINER through Docker, or the build has to record an operator-given unprovable reason. That is the operator's call at /spec-environment.

## Ambiguity
Score 3%, threshold 10% (source: default). No weight changes. Remaining Assumed items: the attempt-id format, the model-digest coverage, the reason precedence, workspace binding per repo (listed under Unconfirmed assumptions).

## Challenge mode
None.
