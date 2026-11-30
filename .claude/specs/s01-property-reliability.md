# S01: Property-based reliability test infrastructure for the review-tracker
> Status: APPROVED by user on 2026-11-28

## Goal

Extend the tracker's seeded sequence testing (`test/impl-seq.mjs`, `test/impl-invariants.mjs`) into a reproducible reliability framework at the implementation level. It covers state transitions and acceptance-receipt parsing (`bin/check-delta.mjs`) with independent oracles, deterministic generation, shrinking, counterexample replay, and detection of seeded faults and historical defects. The ordinary suite makes no paid model calls, and Rust stays optional.

Starting material: the unmerged, unreviewed prior art `a5adfa5` (`origin/test/property-phase-a`), taken in on the operator's decision (R1). It is reviewed against this spec and its gaps are filled. It is not trusted as is.

## Project state

- Work: existing. This changes the review-tracker's test suite. No server or bin behaviour changes unless a property finds a real defect (see Non-goals).
- What exists that the change must fit:
  - `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (933 lines): a seeded mulberry32 `rng` (verified: `:42-58`), generated plans (`makePlan` from `:59`), an in-process backend (`InProc`) and a real-server backend (`Real`). The `call` wrapper (from `:587`) checks after every call that the invariants hold, that a refused call left `raw()` unchanged (`:608`), and that `impl_status.next[0]` is a known form. `raw()` drops `events` and `revision` before comparing (verified: test/impl-seq.mjs:318-322, :437-441).
  - `test/impl-invariants.mjs` (139 lines): `record`, `lateChanges`, `checkManifest` and `checkInvariants`. It shares no code with `server/impl.mjs` (verified: test/impl-invariants.mjs:1-10).
  - `test/test-impl-seq.sh`: 400 in-process seeds, the defect seeds 12684 and 1199, 3 real-server seeds, and COVER assertions (verified: whole file read).
  - `bin/check-delta.mjs`: `nonRunReason` (`:165`), `passedWithoutRunning` (`:178`), `shellCommands` on `sh-syntax` (`:299`), `goPlainCounts` (`:320`), `nodeFileEntries` (`:440`), `checkResult` (`:461`). This is the acceptance-receipt parsing in scope.
  - The server writes events through `pushEvent` (verified: server/review-tracker.mjs:494-505), and `ready_log` follows every event. `revision` is bumped on save (verified: server/review-tracker.mjs:449-463).
  - Oracle files the build must protect once they are imported (an executor may not edit them to pass its own task): `test/impl-invariants.mjs`, the independent run model in `test/zero-test-property.test.mjs`, the preflight Map model in `test/preflight-generation-model.test.mjs`, the expectations (`set`, `killed_by`, `corpus`) in `test/mutants/*.json`, and the diagnostic allowlist constant (AC-7).
  - The shard list in `test/run-all.sh`, the `node-tests.sh` shard, and `server/node_modules` committed as the vendoring convention.
- Limits: no Rust dependency; no paid model call in the ordinary suite; existing checks are not weakened or removed; no TypeScript rewrite; local only (no push, PR or remote merge); the base is 4c6a4fb; `server/` and `bin/` behaviour is unchanged except for a fix that a confirmed defect justifies through its own approval.

## Fact base

- Codebase: single repo, `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s01/spec-workflow`, at 4c6a4fb (plugin 0.23.0, tracker 1.26.0).
- Research (verified):
  - At base the repo has no fast-check, shrinking, corpus, mutants or receipt-parser property tests (verified: server/package.json; `ls test`).
  - The refused-call check compares whole state minus `events` and `revision`. Nothing documents that exclusion (verified: test/impl-seq.mjs:318-322, :437-441, :608).
  - `route_wave` saves new proposals before it decides whether routing happens ("proposals survive a refused or blocked routing (F-008)", verified: server/impl.mjs:3920). That makes it a candidate authoritative or diagnostic effect of a non-routed call, which the allowlist work has to classify.
  - a5adfa5 contents, non-vendored: `test/helpers/pbt.mjs` (pinned seed and run count, `RT_PBT_SEED`/`RT_PBT_RUNS`, `RT_TRACKER_ROOT`); `test/zero-test-property.test.mjs` (P1-P4 against an independent run model); `test/preflight-generation-model.test.mjs` plus `helpers/preflight-gen-child.mjs`; impl-seq tapes, span and chunk shrinking with a failure class (the message with numbers and ids removed), `--tape`/`--corpus`/`--gen`/`--record-tapes`; `test/corpus/impl-seq/seed-{1199,12684}.json`; `test/mutants-run.mjs` plus 14 mutants, all `set: tuning` (one is an expected survivor, `impl-rollback-ignores-generation`; only `impl-resolve-keeps-branch` names a corpus tape, seed 1199); `test/test-mutants.sh`; a `mutants` shard in run-all.sh; doc updates in docs/development.md and the review-tracker README; `test/package.json` pinning fast-check 4.11.0 with `test/node_modules` committed (verified: `git show a5adfa5` of each file).
- Research (unverified): the orchestrator measured a5adfa5 at impl-seq 69 passed, mutants 26 passed, node tests 413 from the repository root (/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/prior-art-evidence/a5adfa5-*). Not re-run in this interview.
- User: the session brief (contract verbatim, operator additions, constraints) at /Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s01/SESSION-BRIEF.md. The research evaluation /Users/siddicky/Projects/spec-workflow-reliability-program/01-ephyra-evaluation.md is a source of proposals only. S08 (adaptive PBT) owns generator optimization, coverage-guided generation, held-out mutant separation and companion protocol tests.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Adopt a5adfa5's S01-scope files as starting material (commit a5adfa5075d37644eee1b7803a50f36354457d57). They come in per path (`git checkout a5adfa5075d3 -- <path>` or an equivalent export), never by merge or cherry-pick. `origin/test/property-phase-b` and `origin/feat/spec-explore` stay excluded. Each file is reviewed through stage 2 and the build gates, and gaps against the ACs are filled | R1 | Covers most of the contract already; rebuilding repeats work. Unreviewed, so nothing is trusted without the gates |
| D2 | fast-check 4.11.0 pinned in `test/package.json`, `test/node_modules` committed (test-only) | R1 | Offline and deterministic, and matches the committed `server/node_modules` convention |
| D3 | Keep a5adfa5's preflight-generation model and env mutants, and generator 2 with its fixed transition-coverage floor. No generator optimization or coverage guidance | R2 | Preflight generations are state transitions behind a historical defect (PR #32). Optimization belongs to S08 |
| D4 | Diagnostic effects are an explicit allowlist. Authoritative state is the tracker minus named fields; each allowlisted field is documented with its source line; both backends assert it; a mutant that makes a refusal change an authoritative field must be killed | R2 | Today's exclusion is implicit and could hide a real change |
| D5 | Historical defects are shown as history mutants (the reverse of each fix), each killed with a replayable counterexample | R2 | Corpus replay alone shows nothing about detection |
| D6 | Tuning and history mutants run in the ordinary `run-all.sh` as a shard | R3 | Detection gets re-proven on every run at no paid cost |
| D7 | The 5 pre-existing run-all node-tests failures (cwd-relative import of skill-text.test.mjs) are out of scope | R3 | Pre-existing; S01 checks run node tests from the repo root |
| D8 | Mutants keep a `set` field. S01 ships tuning and history sets; held-out separation and fresh-discovery measurement are S08 | R2 + program brief S08 | Avoids overlapping S08's acceptance criteria |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Adopt a5adfa5, review, fill gaps | Least work; inherits its design, which the gates must review | Chosen | R1 |
| Mine a5adfa5 for ideas, build from main | Clean provenance; repeats most of the work | Rejected | R1 |
| Build from main, ignore prior art | Independent; highest cost for ground already shown coverable | Rejected | R1 |
| fast-check via `npm ci` | Small diff; needs network and an install step, and run-all has to cope with a missing install | Rejected | R1 |
| No fast-check (native shrinker only) | No dependency; weaker shrinking for parser inputs | Rejected | R1 |
| Drop preflight model / generator 2 | Smaller surface; leaves pause, unpause, retry and preflight generations untested | Rejected | R2 |
| Document today's refused-call exclusion only | No work; cannot show the exclusion hides nothing | Rejected | R2 |
| Corpus replay as the history evidence | Cheap; doesn't show detection | Rejected | R2 |
| Mutants as an opt-in script | Faster ordinary suite; detection not re-proven per run | Rejected | R3 |

## Unconfirmed assumptions

- a5adfa5's tests pass on 4c6a4fb as the orchestrator measured. Not re-run here; the plan's first step re-measures them.
- The fixed zero-test receipt KIs that become history mutants (harness-realign KI-22, KI-42, KI-53 and the verification-integrity KIs) can each be reintroduced by a single source replacement. The plan picks them with citations; any that cannot be is named with the reason.
- Today's refusal paths write only `events`, `revision` and event-derived fields (`ready_log`). The allowlist work confirms or corrects this from source, including the `route_wave` proposal save (server/impl.mjs:3920).

## Acceptance criteria

AC-1 to AC-7 fail on 4c6a4fb, because none of their mechanisms exist there. AC-8 and AC-9 are absence checks that already hold at base and must keep holding. AC-10 is a process receipt.

"The ordinary suite" below means: the `run-all.sh` shards `impl-seq`, `mutants`, `reliability`, `orchestration`, `state-dir` and `experiment`, plus `node --test` over `plugins/spec-workflow/review-tracker/test/*.test.mjs` run from the repository root. The run-all `node-tests` shard carries 5 pre-existing failures (D7). There it must show exactly those 5 failures and no others; a sixth is a regression.

Contract trace (the session brief's acceptance lines, verbatim, mapped to the ACs):

| Contract acceptance line | ACs |
|---|---|
| A generated failing sequence can be reproduced from its saved seed and minimized input. | AC-1 |
| Shrinking preserves the relevant failure predicate. | AC-2 |
| Known historical tracker defects and deliberately introduced faults are detected. | AC-3, AC-4, AC-6 |
| Clean controls do not produce false defects. | AC-5 |
| Refused operations preserve authoritative state, except documented diagnostic effects. | AC-7 |
| No paid model calls are required to run the ordinary property suite. | AC-8 |
| (Scope) Do not introduce Ephyra's Rust runtime as a mandatory dependency. | AC-9 |

- AC-1 Replay: for a sequence the generator makes fail (on a mutant), the saved counterexample (seed, generator version and minimized tape) replays to the same failure with `impl-seq.mjs --tape <file>`, and `--corpus <dir>` replays every saved entry. For a receipt property, the fast-check seed and path printed on failure reproduce the same counterexample.
- AC-2 Shrinking preserves the predicate: a test asserts that the shrunk counterexample fails with the same failure class as the unshrunk one (normalized message, the same invariant or check), and is no longer than the original (tape draws, or fast-check's shrunk value). A shrink that changes the failure class is rejected by the shrinker and makes the test fail.
- AC-3 Seeded faults detected: every `tuning` mutant in `test/mutants/` is killed by the suite it names, and an impl-seq kill also replays from its tape. Every declared expected survivor survives and carries its reason. A mutant whose `find` doesn't match exactly once is an error, not a pass.
- AC-4 Historical defects detected: a `history` set of mutants, each reintroducing one fixed defect with a citation to its fix, includes at least impl-seq seeds 1199 and 12684, PR #32's superseded-preflight authorization, and the fixed zero-test receipt KIs the plan lists. Each one is killed, with a replayable counterexample.
- AC-5 Clean controls: on the unmutated tracker, every property suite, the corpus replay, the 400 or more generated sequences and the mutant runner's clean pass report zero failures across the suite's pinned seeds and at least two extra fixed seeds recorded in the evidence. This is scoped to the ordinary suite as defined above.
- AC-6 Receipt oracle: the receipt properties (a5adfa5's P1-P4 or their successors) derive the executed-test count from an independent run model, never from check-delta. P1, "a behavioral or regression check never passes when no qualifying test executed", holds over generated commands, wrappers, reporters and logs.
- AC-7 Refused operations: authoritative state is defined as the tracker minus a documented allowlist of diagnostic fields, each with its source line, in docs/development.md and in one constant the tests use. In both backends, every refused call leaves authoritative state byte-equal. A mutant that makes a refused call change an authoritative field is killed, and one that changes only an allowlisted field is not (it is a declared survivor).
- AC-8 No paid calls (absence check): the ordinary suite runs with no companion or model CLI on PATH and no API key set, and passes, apart from the 5 known node-tests shard failures (D7).
- AC-9 Rust optional (absence check): no new dependency outside Node and the vendored test packages. The suite adds no cargo, rustc or ephyra invocation: every such invocation in the scanned files is one already at 4c6a4fb, and the only one there is check-delta's optional `rustc --version` metadata probe (bin/check-delta.mjs:232-245), which tolerates rustc being absent and is not a Rust dependency. The ordinary suite passes with no Rust toolchain on PATH. (Amended A1.)
- AC-10 Evidence (plain manual receipt, not a lane check and not a test): build lanes and merge checks write their logs, seeds, counterexamples and mutant results to per-run directories that each check names in its output, so the merge-check log identifies them. After the build, the orchestrator copies the ones behind AC-1 to AC-9, named in the final integration head's accepted merge-check log, to /Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s01/evidence with the command and the commit they ran on. There is no self-verifying evidence collector and no root-binding line. (Amended A1.)

## Amendments

- A1 (2026-11-28, operator via the program orchestrator, after plan review hit its cycle cap): AC-10 is a plain manual receipt (the orchestrator copies the final merge-check logs, seeds and counterexamples); the self-verifying evidence collector and the S01-ROOT binding the plan had added are dropped. AC-9 is an absence check relative to base: the existing optional `rustc --version` probe in bin/check-delta.mjs is not a new Rust dependency, and the unchanged base passes AC-9.
- A2 (2026-11-29, operator ruling relayed by the program orchestrator, after T-10 broke F-008's replay rule six times): the Stakes replay guarantee covers failures confined to a single sequence (in-process, or one server per sequence). A failure that depends on state left by earlier sequences on a shared backend (`--mode real`, or a corpus run on one server) ships as known issue KI-15 for the Spec Guard phase. Codex's R-6 (a seed-2 tool error that needs seed 1 first) is not a required check. The plan file is unchanged because the open build has locked its hash; P-1.2 is read with this amendment.

## Stakes

- Never acceptable: an existing check weakened or removed; a property that passes on a mutated tracker it claims to detect (a false kill or a vacuous property); a paid model call needed by the ordinary suite; a reported failure confined to a single sequence (in-process, or one server per sequence) that doesn't reproduce from its saved seed and input (narrowed by A2: a failure that depends on earlier sequences on a shared backend is known issue KI-15); an executor editing the oracles (invariants, the receipt run model, the mutant expectations) to make its own task pass.
- Routine scale and workflow: run locally by developers and by spec-ralph wave merges through `run-all.sh`, on the order of 50 shards at once. The ordinary suite adds about a minute (mutants) plus seconds (properties, corpus).
- Acceptable to ship and fix later: slow shards, timing flakiness in the real-server backend, a mutant killed by a weaker suite than intended, gaps in generator coverage (S08).

## Non-goals

- Generator optimization, coverage-guided generation, held-out mutant measurement, fresh-discovery benchmarks, companion and provider protocol tests (S08; a5adfa5's sibling `origin/test/property-phase-b` stays out).
- /spec-explore (S12, `origin/feat/spec-explore`).
- Ephyra or any Rust runtime.
- Fixing the 5 pre-existing run-all node-tests failures (D7).
- Changing server or bin behaviour. A confirmed defect that a property finds is reported, and its fix goes through its own approval.
- The untracked `test/bench/history-mutants.mjs` and `test/bench/explore-bench.mjs` in the operator's live checkout, which this session doesn't read.

## Open items

- Prior art: resolved, adopt (D1). The plan states which a5adfa5 files come in unchanged, which change, and which stay out, and logs the import as unreviewed material entering review.
- Files: overlap with S02 is likely in `test/run-all.sh`, `docs/development.md` and version pins. The orchestrator compares approved Files: sets before parallel builds.
- The exact allowlist of diagnostic fields, including whether the `route_wave` proposal save (server/impl.mjs:3920) is authoritative.
- The exact list of history mutants and their fix citations.

## Ambiguity

Score 7%, threshold 10% (source: default). Weight changes: none.

| # | Entity | W | State |
|---|---|---|---|
| 1 | Scope | 3 | Locked (R2) |
| 2 | Project state | 3 | Locked (verified) |
| 3 | Approach | 3 | Locked (R1) |
| 4 | fast-check form | 2 | Locked (R1) |
| 5 | Diagnostic effects | 3 | Locked (R2) |
| 6 | Counterexample format | 2 | Locked (R1, adopted design) |
| 7 | Mutants / held-out | 2 | Assumed (D8) |
| 8 | Historical defects | 2 | Locked (R2) |
| 9 | Suite integration | 2 | Locked (R3) |
| 10 | Stakes | 2 | Locked (R1) |
| 11 | AC mapping | 2 | Assumed (pending approval) |
| 12 | Baseline failures | 1 | Locked (R3) |

## Challenge mode

None run. The prior art made the Simplifier question concrete in R1 (adopt rather than rebuild), and S08's scope set the upper bound.
