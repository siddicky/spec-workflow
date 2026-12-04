# Persistent Spec Guard lifecycle
> Status: APPROVED by user on 2026-12-02

## Goal

Turn Spec Guard from a one-time model check into a guard that stays honest as the code changes (program S06). A guard records which code it covers; a later check notices when that code changed and stops presenting the old pass as current; a maintain operation finds renamed code, moved functions and new writers to the guarded state, separates verification drift from product defects, and cannot change the approved property without an explicit approval. The lifecycle is proven on one real guard: the guard recorder's own publication lifecycle against the approved property S02 AC-8 ("a historical pass cannot appear current after a failed or stale recheck"), including an interruption between evidence persistence and status publication.

## Project state

- Work: existing. Spec Guard ships today as stage 4 (`plugins/spec-workflow/skills/spec-guard/`).
- What exists that the change must fit:
  - `skills/spec-guard/scripts/guard-record.mjs` (1187 lines at 670914b): refuses unless a tracker shows the slug's build `closed complete` (`checkBuild`, :70-84); binds each attempt to the repos' build head and HEAD, the model digest, the config hashes, the checker and `Property.md`'s sha256 (`bindingOf`, :227-233; `checkRevision`, :682-701; `checkModel`, :610-638); keeps append-only attempts under `<slug>.guards.evidence/<id>/<attempt>/result.json` (`readAttempts`, :203-217); derives the guards section and the Status cell from all attempts (`renderSection`, :254-295; `nextStatus`, :298-309); writes ahead under a publication lock (`writeAhead` :1066, `publishAttempts` :1120, `publishResult` :1152, `acquireLock`/`reclaimStale`/`releaseLock` :420-503, `writeAtomic` :49).
  - `skills/spec-guard/scripts/tlc-check.sh` (TLC runner: pinned jar or container, witness and per-rule negative controls); `SKILL.md`; `property-checks.md` (method).
  - Status vocabulary `guarded <date>` / `guard failed <date>: <fix slug>` / `guard blocked <date> (last pass <date>)`, named in `skills/spec-flow/SKILL.md`, `skills/spec-deep-dive/SKILL.md` and the spec-guard tests.
  - Tests: `review-tracker/test/guard-record-*.test.mjs`, `spec-guard*.test.mjs`, `tlc-live.sh`; `test/node-tests.sh` globs `test/*.test.mjs`, so new test files need no shared-file edit.
- Limits:
  - Spec Guard stays optional: never a build gate, never started by a build.
  - The build-bound recording path and its exit codes and Status rules stay as they are (S02 AC-1..AC-9 tests keep passing).
  - Orchestrator-serialized shared files are not touched unless a plan step names them: `review-tracker/server/impl.mjs`, `server/review-tracker.mjs`, `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `docs/development.md`, `docs/how-it-works.md`, version and release pins.
  - TLC stays the only backend. No new runtime dependency (no AST library). No new state store beside the model dir and the attempt records.
  - Base 670914b; the session never pushes, opens a PR or merges.

## Fact base

- Codebase: single repo `spec-workflow` at `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s06/spec-workflow`, base 670914b, branch `program/s06-guard-lifecycle`.
- Research (verified):
  - A pass stays `guarded` whatever changes in the code later, as long as HEAD descends from the build head and the tree is clean outside `.claude/specs` (verified: guard-record.mjs:682-701, :227-233; nothing hashes source files).
  - History labels a pass `stale` only when a later attempt did not pass or passed under another binding (verified: guard-record.mjs:238-243).
  - A blocked attempt demotes `guarded` to `guard blocked … (last pass …)`; other Status values stay (verified: guard-record.mjs:298-309).
  - The recorder refuses without a closed-complete build of the slug in a tracker file (verified: guard-record.mjs:70-84).
  - The S02 build tracker (`wave-1/s02/spec-workflow/.spec-ralph/tracker.json`) is `guard-integrity`, closed complete, final head 51dc03e (an ancestor of 670914b), but its `repo` is the s02 checkout, so the revision check would read that checkout.
  - Java 27 and Docker are available on the host.
  - New `test/*.test.mjs` files are picked up by `test/node-tests.sh` (verified: node-tests.sh:7).
- Research (unverified): `02-spec-guard-formal-verification.md` §2-§8 (registry shape, evidence classes, drift detection of renames, callers and writers, revision vectors, visualization, Ralph integration) is a proposal, not shipped behaviour.
- User (operator rulings carried in `wave-1/REGISTRY.md` "Carried into S06" and the S06 session brief):
  - Every modeled action cites the `file:line` it mirrors at a recorded commit.
  - Counterexample review walks each trace against that commit; verdict classes Real bug, Unverified (names what would settle it), Model artifact; the report lists what was not modeled and the bounds.
  - A Real bug verdict from source inspection is a judgment; attach an executable replay when one exists.
  - First target: the guard recorder lifecycle with S02 AC-8; model an interruption between evidence persistence and status publication. The 510b1c9 verification left AC-8 PARTIAL (live KI-55, lock races P-8.10..P-8.14 and a recorder SIGKILL not exercised).
  - Keep TLC the default backend; keep Spec Guard optional; do not confuse formal verification, bounded model checking and empirical testing; reuse plain `node --test` (S03's pin helper is not on main).

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | The registry is a `Coverage.json` file in each guard's existing model dir (`<slug>.guards/<id>/`): per repo alias the synced revision; per covered item the repo alias, path, symbol, a definition pattern, the covered line range, and the guarded-state writer patterns; optionally a replay command. Attempts record the covered-source hashes; `<slug>.guards.md` stays derived from attempts. | 1 | Reuses the model dir and attempt records; no second store to drift from them. |
| D2 | Commit-bound guards: a create path binds a guard to an approved spec's property and a recorded commit, with no build tracker, for code not built through spec-ralph. Build-bound guards keep today's tracker check. | 1 | The first target has no closed build in this checkout; the S02 tracker points at another checkout. |
| D3 | First slice = lifecycle core: coverage registry, check (stale on covered-code change), maintain (renames, moved functions, new writers; drift vs defect; property-change refusal), revision vectors in the record, the six evidence classes, counterexample replay as an executable test, the first target modeled and recorded. Deferred: see Non-goals. | 1 | Brief: one lifecycle proven on the first target over every bullet. |
| D4 | Drift detection = git + declared patterns: from each repo's synced revision to HEAD, git rename detection on covered paths; re-locate each covered symbol by its definition pattern anywhere in the repo; grep the writer patterns and report hits outside covered ranges as new writers. | 2 | No new dependency; works for any language. Misses indirect or dynamic writes (a known limit). |
| D5 | Evidence classes are assigned only when earned: `model_checked` = credited TLC pass with coverage current; `violated` = TLC VIOLATED or a replay that reproduces; `blocked` = not checked; `stale` = covered code or coverage changed since the synced revision; `empirically_tested` = a registered replay or regression test passed on real code at the bound commit; `implementation_verified` = defined, never assigned in this slice (no implementation verifier backend), shown as unavailable. | 2 | Program constraint: never present testing or bounded model checking as verification. |
| D6 | Stakes as in `## Stakes`. | 2 | Operator choice. |
| D7 | Property changes need an explicit approval, for guards that have a `Coverage.json`: a recording whose `Property.md` sha256 or any rule definition hash differs from the approved baseline is `blocked` ("property changed; not approved") unless the run passes `--approve-property <new sha256>`; the approval is recorded in the attempt and listed in the section's History. The baseline is the property of the first credited pass, or the last explicitly approved sha256, never simply the latest attempt's. Guards with no `Coverage.json` keep S02's behaviour (S02 P-8.1 and P-8.3 expect a pass under a changed property to be current). | 3; baseline from repo check | "Guard maintenance cannot silently change the approved property", without breaking AC-13. |
| D8 | New Status value `guard stale <date> (last pass <date>)` demotes `guarded` when covered code drifted; other Status values unchanged. spec-guard and spec-flow text name it. A drifted guard never reads `guarded`. | 3 | Keeps drift distinguishable from blocked in the cell. |
| D10 | The first-target guard is a new known-issues row in `guard-integrity.known-issues.md` (KI-69: the AC-8 publication lifecycle is not checked over every interleaving; live KI-55, the lock races and a recorder kill not exercised), guarded as `KI-69` with the existing id grammar, pin `P-69.1` and fix slug `guard-integrity-ki-69`. | 4 | The recorder accepts only `KI-n` ids (verified: guard-record.mjs:802-805); reuses every path unchanged. |
| D11 | The first-target guard is bound after the recorder changes: its model mirrors the recorder as this build leaves it, and recording it is the plan's last step, bound to the integration commit at that point. The stale, maintain and resync path is proven on fixture repos. | 4 | Its coverage is code this build changes; a pass at 670914b would be stale on the branch. |
| D12 | Every Status-cell and guards-file write stays on the recorder's path (publication lock and write-ahead). `stale` is a new attempt outcome the recorder writes (`readAttempts` accepts `pass`, `failed`, `blocked`, `stale`); `--check` is a recorder run that hashes the covered code first and, on drift, records a `stale` attempt without running the checker. `guard-maintain.mjs` is a library plus a read-only drift reporter; its resync edits only `Coverage.json` in the model dir, and a recorder run then records the result. | advisor review, design | A second writer to the Status cell would itself be a new unguarded writer. An older recorder reading a `stale` attempt treats it as unreadable, i.e. blocked, which never shows `guarded`. |
| D13 | A commit-bound recording takes `--commit <sha>` for one repo or `--commit <alias>=<sha>` repeated for a workspace; it needs no tracker file, refuses when a commit is not an ancestor of its repo's HEAD or the slug's spec is not `APPROVED by user`, and otherwise behaves like the build-bound path. | design | Revision vectors need one synced revision per repo alias. |
| D14 | Replay and review: a replay command registered in `Coverage.json` runs only when the operator passes `--run-replay`, in a temporary git worktree at the bound commit, never in the operator's tree. The counterexample review is a `Review.md` in the model dir, written at the guard stage with the operator: one row per trace step with the `file:line` at the bound commit and a verdict class, plus `Not modeled:` and `Bounds:` lines. The recorder validates and renders it. | design | Keeps command execution an explicit operator act; makes the review observable by a test. |
| D9 | Interface: `/spec-guard <slug>` (create/record, as today), `/spec-guard <slug> --check` (rerun registered guards, classify stale), `/spec-guard <slug> --maintain` (drift report, resync with approval). `guard-record.mjs` keeps recording; a new `skills/spec-guard/scripts/guard-maintain.mjs` does coverage hashing and drift detection. | 3 | Smaller blast radius on the recorder that is itself the first target. |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Central `<slug>.guards.json` registry (research §6) | Closest to the research shape; duplicates the binding attempts already hold, a second store to keep consistent | Rejected | 1 |
| Hash check only, no registry | Smallest; cannot find renames, moved functions or new writers (fails an acceptance item) | Rejected | 1 |
| Bind the first target to the S02 tracker | No create path needed; its repo path is the s02 checkout, so revision checks read the wrong tree without an override | Rejected | 1 |
| Prove on a synthetic fixture only | Cheapest; leaves AC-8 PARTIAL, the stated first target | Rejected | 1 |
| JS AST drift analysis | More precise for JS; adds a dependency, JS-only | Rejected | 2 |
| Treat a passing replay as `implementation_verified` | Simpler; conflates testing with verification | Rejected | 2 |
| A changed property requires a new guard | Simplest; loses history continuity | Rejected | 3 |
| Reuse `guard blocked` for drift | No new vocabulary; drift and blocked look alike | Rejected | 3 |
| All operations inside `guard-record.mjs` | One file; larger blast radius on the guarded code | Rejected | 3 |

## Unconfirmed assumptions

- Guards with no `Coverage.json` (every guard recorded before this change) keep today's behaviour; their section says "coverage: none declared; drift not detected" and they are never classed `stale` by drift.
- The KI-69 number is free at plan time (KI-68 is the last row at 670914b); the plan takes the next free number if that changes.

## Acceptance criteria

AC-1 Coverage registry. A guard's model dir may hold `Coverage.json` (schema_version 1) naming per repo alias the synced revision, and per covered item the repo alias, path, symbol, definition pattern, line range and writer patterns, and optionally a replay command. A recording hashes each covered range at HEAD into the attempt's `result.json` and the section lists the covered items. A `Coverage.json` that does not parse, or names a path or symbol not found at its synced revision, makes the attempt `blocked` with that reason. Fails today: the recorder ignores `Coverage.json` and records no source hashes.

AC-2 Check invalidates on covered-code change. `--check` (a recorder run) recomputes the covered hashes. If any covered range's content differs from the latest credited pass's hashes, or its path is gone, it records a `stale` attempt without running the checker: Status `guard stale <date> (last pass <date>)`, section current result `stale` with the changed items listed. A check with all covered code unchanged reruns the checker, and a credited pass keeps `guarded`. Fails today: no check mode; a changed covered file leaves `guarded`.

AC-3 Revision vectors. A guard covering two repos of a workspace records the synced revision and covered hashes per repo alias (build-bound: from the tracker's final heads; commit-bound: from `--commit <alias>=<sha>`). A change to covered code in one repo makes the guard `stale` and the section names that repo; the section shows both revisions. Fails today: no per-repo coverage.

AC-4 Maintain finds renames, moved functions and new writers. On a fixture repo whose history (a) renames a covered file, (b) moves a covered function to another file, (c) adds a write matching a writer pattern outside every covered range, `guard-maintain.mjs` reports each as `renamed <old> -> <new>`, `moved <symbol> -> <path>:<line>` and `new writer <path>:<line>`, and a `--check` keeps the guard `stale` until a resync. Fails today: no maintain mode.

AC-5 No silent resync. Resync rewrites a repo's synced revision in `Coverage.json` only when the drift report has no unlocated symbol and every new writer is acknowledged (added to coverage or listed as excluded with a reason); otherwise it changes nothing and exits non-zero. The guard reads `guarded` again only after a recorder run under the updated coverage gives a credited pass. Fails today: no resync exists (the check is new behaviour).

AC-6 Property changes need approval. For a guard with `Coverage.json`, a recording with a changed `Property.md` sentence or a changed rule definition against the approved baseline (D7) is `blocked` with reason "property changed; not approved" and never reads `guarded`; the same run with `--approve-property <new sha256>` records the approval in `result.json` and the section's History and can then be credited. A sha256 that does not match the current `Property.md` is refused. A guard without `Coverage.json` behaves as today. Fails today: a changed `Property.md` re-binds and can pass.

AC-7 Drift and defects get different dispositions. The section shows `Disposition: verification drift` for a `stale` result (next step: maintain) and `Disposition: product defect` for a `failed` result (next step: a fix spec through spec-flow; Status `guard failed`). A drift-only change never writes `guard failed`; a violation never writes `guard stale`. Fails today: the section has no disposition and there is no drift result.

AC-8 Evidence classes. Each evidence item in the section carries one class from: model checked, implementation verified, empirically tested, violated, blocked, stale. A credited TLC pass with current coverage is `model checked`; a replay that exited 0 at the bound commit is `empirically tested`; `implementation verified` is never assigned in this slice and the section says no implementation verifier is configured. A TLC pass under drifted coverage is never classed `model checked`. Fails today: the section has no evidence class.

AC-9 Counterexample replay and review. With `--run-replay`, the recorder runs the guard's registered replay command in a temporary git worktree at the bound commit on a `failed` result and records its exit code and output in the attempt. A replay that reproduces makes the verdict basis `observed`; with no replay, or one that does not reproduce, a `Real bug` verdict is shown with basis `judgment`. A `Review.md` in the model dir is validated and rendered: each trace step has a `file:line` at the bound commit and a verdict class (Real bug, Unverified naming what would settle it, Model artifact); `Not modeled:` and `Bounds:` lines are present. A `failed` result without a valid `Review.md` shows "review: missing". Without `--run-replay` no command runs. Fails today: no replay or review handling.

AC-10 A stale-model pass never appears current (a promise over every sequence). For one guard with `Coverage.json`, across any sequence of record, check and resync runs, covered-code changes, property changes and interrupted runs, the Status reads `guarded` and the section's current result reads `pass` only when the latest attempt is a credited pass whose covered hashes equal the covered code at the current HEAD and whose property is the approved one. Tests cover at least: pass → covered edit → check; pass → rename → maintain → check; pass → property edit without approval; pass → interrupted check. What must remain possible: a recheck with nothing changed reads `guarded` (AC-2). Fails today: pass → covered edit leaves `guarded`.

AC-11 Commit-bound create. `guard-record.mjs` records a guard bound to `--commit` (D13) with no tracker file; it refuses (exit 3, nothing written) when a commit is not an ancestor of its repo's HEAD or the slug's spec is not `APPROVED by user`. The build-bound path and its exit codes are unchanged. Fails today: a recording without a tracker file is refused.

AC-12 First target recorded. `guard-integrity.known-issues.md` has row KI-69 (D10), and `.claude/specs/guard-integrity.guards/KI-69/` holds a model of the recorder's publication lifecycle as this build leaves it (write-ahead, attempt persistence, section and Status publication, the lock) including an interruption between evidence persistence and status publication. Every modeled action cites the `guard-record.mjs` `file:line` it mirrors at the bound commit; `Coverage.json` covers `writeAhead`, `publishAttempts`, `publishResult`, `nextStatus`, `renderSection`, `putSection`, `writeAtomic` and the lock functions, with writer patterns for the Status cell and the guards file. It is recorded commit-bound with the pinned TLC on the host as the plan's last step (D11), result `pass` or `failed`; a `failed` result carries the `Review.md` of AC-9. `Property.md` and `Review.md` (or the section) list what was not modeled and the bounds. Fails today: no such guard exists.

AC-13 Optional, and the old path holds. Spec Guard stays optional: no build, gate or plan stage runs or requires it. The existing guard-record and spec-guard tests pass unchanged. Regression check: passes today by design.

## Stakes

- Never acceptable:
  - A guard reads `guarded` / `model_checked` when its covered code drifted, its latest check failed or was blocked, or its evidence came from another binding.
  - Maintain changes the approved property (the `Property.md` sentence or a rule definition) without an explicit operator approval recorded in the attempt.
  - Spec Guard becomes a build gate or runs from a build.
  - Plus the defaults: no data loss (attempt records stay append-only), no security exposure.
- Routine scale and workflow: a few guards per slug, run by hand by the operator after a build or before a release; one repo, sometimes a two- or three-repo workspace.
- Acceptable to ship and fix later: over-reporting drift (a false `stale`); pattern-based writer detection missing indirect or dynamic writes; a replay unavailable for some traces; Mermaid or other visualization absent.

## Non-goals

- Counterexample visualization (Mermaid/statechart rendering): presentation only; deferred to keep the slice buildable.
- Implementation-level mutation negative controls (mutate real code in a scratch copy, confirm a test catches it): deferred; this slice records replay against real code, which covers the "replay when practical" item.
- Other verifier backends (Kani, CBMC, SMT, PBT): TLC stays the only backend; no concrete use case in this slice.
- Ralph / ralplan awareness of guards (marking guards stale from a build, plan-review context): touches orchestrator-serialized `impl.mjs`; deferred.
- An AST-based drift analysis.
- Fixing any defect the first-target guard finds: a failure is offered as a fix spec, not fixed here.

## Open items

- Whether any step must touch a shared file (`test/skill-text.test.mjs` if the spec-flow Status vocabulary is pinned there, `docs/how-it-works.md`): the plan names it if so.
- The first-target model's bounds (number of concurrent recorders, interruption points) are drafted with the operator per the guard stage method; the plan states them.
- KI-69's row text is written by the plan step that records the first target.

## Ambiguity

Score 5% (threshold 10%, source: default). Weight changes: none. Rounds: 4. Remaining Assumed: acceptance wording (confirmed at the gate), shared-file touch (weight 1).

## Challenge mode

None ran. The smallest version ("hash check only") was weighed as an alternative in round 1 and rejected because it cannot find renames, moved functions or new writers.
