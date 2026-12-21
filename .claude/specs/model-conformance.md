# KI-69 model-to-code conformance (Spec Guard evidence class E4)
> Status: APPROVED by user on 2026-12-21 (under Sid's standing instruction for S2-S4)

## Goal

Spec 4 of 4 from `docs/proposals/rattle-lessons.md` section 6 (item 6, evidence class E4 of section 3). Spec Guard checks a model (the KI-69 guard: two recorders, four outcomes, one crash, the publication lock and write-ahead) but a model satisfying `NoMasquerade` does not show that `guard-record.mjs` behaves like the model. Close that gap for one guard as an experiment: generate the executions the model permits with the pinned TLC, replay each against the real recorder with controlled scheduling, crash injection and a controlled checker, compare the recorder's on-disk state to the model's state after every step, and report five measurements: model-to-implementation discrepancies, previously undetected defects, transition coverage, mutation detection rate and execution overhead. The result is recorded as E4 ("conformance tested") evidence for KI-69, bound to the recorder's digest and commit and the model's digest. Rattle never becomes a dependency.

## Project state
- Work: existing. New harness files beside an existing recorder; the recorder itself is the subject and is not changed.
- What exists that the change must fit:
  - The KI-69 model: `.claude/specs/guard-integrity.guards/KI-69/` (`Publication.tla`: variables `attempts, section, status, lock, phase, witnessed`; actions `TakeLock, DemoteStatus, WriteAheadSection, CreateAttempt(r,o), PersistResult, PublishSection, PublishStatus, ReleaseLock, Crash, Reclaim, Done`; `Rules.tla` `NoMasquerade == (status = "guarded" \/ section = "pass") => LatestIsPersistedPass`; `Normal.cfg` WriteAhead TRUE, `Broken.cfg` WriteAhead FALSE; both with two recorders and outcomes pass, failed, blocked, stale). verified: .claude/specs/guard-integrity.guards/KI-69/Publication.tla:1-152, Rules.tla:1-7, Normal.cfg:1-6, Broken.cfg:1-6. The model's `status` is read by the rule only as guarded or not (verified: Publication.tla:12-17).
  - The recorder `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (2358 lines), unchanged since the model's bound commit 4e6ce2fc (verified: `git diff --stat 4e6ce2fc HEAD` lists only KI-69/Coverage.json, the bound line of Publication.tla and guard-maintain.mjs). Writes are synchronous calls on the default `fs` object: `writeAtomic` = `writeFileSync` + `renameSync` (verified: guard-record.mjs:89-98); the lock is `fs.openSync(lockFile, "wx")` with stale-holder reclaim inside `acquireLock` (verified: :699-741, :663-696). The checker is the named import `spawnSync("sh", [RUNNER, pin, copyDir])` with `TLC_EVIDENCE_DIR` (verified: :71, :2033).
  - Write-ahead: the Status is rewritten only when `nextStatus` changes it, and `nextStatus` with a non-pass latest attempt leaves a Status that is not `guarded ...` unchanged (an `open` Status stays `open`) (verified: :534-551, :2245-2258).
  - Credit rules: a pass is credited only when the runner's stdout names a pinned checker in a mode other than custom (verified: :2061, :2119). `TLC_CMD` makes the runner custom, so every pass becomes `blocked: unpinned checker`; the existing step hook `seamStep` is honoured only then (verified: :100-108). An `--import` preload that replaces `child_process.spawnSync` for the `tlc-check.sh` call, writes `normal`, `witness` and `broken` evidence files and prints a pinned local identity with `holds` gets a credited `pass` with no Java and no `TLC_CMD` (verified: review-tracker/test/guard-record-property-approval.test.mjs `pinnedPassPreload` and test P-6.3, outcome `pass`, rc 0).
  - Evidence-class lines of an attempt: `model checker`, `counterexample replay`, `implementation verifier: unavailable (no implementation verifier configured)` (verified: guard-record.mjs:404-440).
  - `guard-maintain.mjs` enumerates `<slug>.guards/<KI-n>/` and `<slug>.guards.evidence/<KI-n>/` (verified: guard-maintain.mjs:32-33, :781-785), so nothing new may be placed under those directories.
  - TLC: `tla2tools-1.7.4.jar` cached on the host with Java 27; `tlc-check.sh` pins that jar (verified: scripts/tlc-check.sh:48). A probe of `Normal.cfg` with `-dump dot,actionlabels` gave 1209 distinct states and 1652 edges, 320 of them `Done` self-loops, so 1332 non-stutter edges (verified: scratch run 2026-12-21, anchored edge count).
  - The build container recipe (S3 build clone `.spec-ralph/environment.json`) is `node:26-bookworm-slim` plus git, zsh, perl, jq, procps, uv: no Java, no python3, and a snapshot without a `.git` dir (verified: recipe compose).
- Limits:
  - `guard-record.mjs` and `guard-maintain.mjs` are not changed (they are the subject, and any change drifts KI-69's `Coverage.json`).
  - The KI-69 model dir is not changed (its digest binds the guard and the traces).
  - The guards section format, the evidence-class lines and the build report are not changed.
  - No new npm or Python dependency; Rattle never.
  - Build checks run in the container under the 600 s cap, without Java and without git history.

## Fact base
- Codebase: spec-workflow (this repo): `plugins/spec-workflow/skills/spec-guard/` and `plugins/spec-workflow/review-tracker/test/`.
- Research (verified): see Project state, every line with its `verified:` citation.
- Research (unverified): the size of a trace set that covers every edge (estimated a few hundred traces); replay time per trace with a substituted checker (estimated under 1 s).
- User: Sid's standing instructions for S2-S4; every decision below is taken under them. Operator hold on tracker runs until 0.36.1, lifted 2026-12-21.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Scope: the KI-69 guard only. The trace extractor works on any TLC state graph; the mapping from model actions to recorder file operations is KI-69's. Conformance for other guards is a follow-up. Decided under Sid's standing instruction (advisor: one guard, five measurements). | 1 | First-slice rule: the mapping is the guard-specific work. |
| D2 | Approach: process-level replay. The repo's `guard-record.mjs` runs as two separate child processes, each with a test-only `--import` preload that pauses the recorder synchronously at the file operations mapped to model actions, reports each intercepted operation to the coordinator, and resumes on its word. Crash is `SIGKILL` of the paused recorder, reaped before the next step. A recorder process is started when the trace first schedules its `TakeLock` (lazy start), so a recorder waiting on a held lock is not exercised (the model never enables it). No change to the recorder. Decided under Sid's standing instruction (advisor). | 1 | Reclaim keys on pid liveness and the write-ahead is not exported: only real processes exercise them. |
| D3 | The checker is outside the model (`Property.md`: "Not modeled: ... the checker itself"), so the preload substitutes it as the existing `pinnedPassPreload` does: it answers the `tlc-check.sh` call with a transcript and evidence files for the trace's outcome, so a pass is credited. Outcomes blocked and stale come from fixture inputs the recorder itself reads (an unreadable or invalid model input, a Coverage drift). The recorder that runs is the repo file, its sha256 checked before each run. Decided under Sid's standing instruction. | 1 | Custom mode can never produce `guarded`, so `NoMasquerade` would be vacuous; the container has no Java. |
| D4 | Traces come from the pinned TLC, never a re-implementation: a host-only generator dumps the full state graph of `Normal.cfg` and of `Broken.cfg` (with `-continue`, since `Broken.cfg` violates `NoMasquerade`) with action labels and derives paths from the initial state that cover every non-stutter edge at least once. Graph and traces are committed as a fixture bound to the KI-69 dir digest and the jar sha256; the container replays the fixture and needs no Java. Decided under Sid's standing instruction (advisor). | 1 | A second model in JS would test the harness, not the recorder. |
| D5 | Conformance is defined here (AC-3): the abstraction, comparison after every step, the step mapping, and three admitted divergences written as predicates. Everything else is a discrepancy. Decided under Sid's standing instruction (advisor). | 1 | The headline metric must not be defined by an executor. |
| D6 | E4's home: a conformance record for KI-69 in `.claude/specs/guard-integrity.conformance/KI-69/`, outside the `.guards/` and `.guards.evidence/` trees `guard-maintain.mjs` enumerates. The guards section's evidence-class lines stay as they are (the `implementation verifier` line is E5); wiring E4 into the section is a follow-up. Decided under Sid's standing instruction. | 1 | Changing the recorder in the same slice would change the subject and drift KI-69's coverage. |
| D7 | `Normal.cfg` traces are the verdict's subject. `Broken.cfg` traces (no write-ahead) have no unmutated subject and are replayed only against mutant M1 as a positive control that must reach an observed masquerade; they never enter the verdict. Decided under Sid's standing instruction (advisor). | 1 | The real recorder always writes ahead and cannot execute a Broken trace. |
| D8 | The mutant set is fixed here (AC-4), six mutants on a temporary copy, denominator 6. Decided under Sid's standing instruction (advisor). | 1 | A fixed denominator keeps the rate comparable. |
| D9 | A discrepancy found on the unmutated recorder is reported and filed as a known issue; this build does not fix the recorder. Decided under Sid's standing instruction. | 1 | The recorder is the subject; a fix is its own spec through spec-flow. |
| D10 | The committed report is re-derived by a check: the AC-5 check replays into a temporary dir and compares every field of `conformance.json` except the `timing` object with the committed file. Decided under Sid's standing instruction (advisor). | 1 | A lane must not be able to author a verdict no run produced (Stakes). |
| D11 | The release ships the harness and docs as a minor version bump of spec-workflow and review-tracker over the version live main carries when the build merges; no literal number is written in the spec. Decided under Sid's standing instruction. | 1 | S2's P-9.3 named a number that main had passed by merge time. |
| D12 | Non-pass publication mapping: for a non-pass outcome the harness runs the recorder's optional known-issues rename and the guards rename as the `PublishSection` step; `PublishStatus` of a non-pass maps to no file operation (`guard-record.mjs:2297-2312`). Decided under Sid's standing instruction (post-approval, 2026-12-21). | plan review r-ac03cf6e c1-c3 | The recorder writes the Status first; mapping both writes to one step avoids a spurious discrepancy. |
| D13 | Deterministic report fields: `conformance.json` holds abstract states only (no attempt ids, pids, dates or temp paths); the recorder commit is A-1's; a defect's KI id is looked up by the Trigger token `conformance <trace id> step <n>` followed by a non-digit. Decided under Sid's standing instruction (post-approval, 2026-12-21). | plan review r-ac03cf6e c1-c3 | So a fresh replay re-derives every field except `timing` (D10). |
| D14 | Coverage also reports replayed no-operation edges by action and Crash edges on their own. Decided under Sid's standing instruction (post-approval, 2026-12-21). | plan review r-ac03cf6e c1-c3 | Transition coverage must not read as operation coverage. |
| D15 | Mutants M1-M6 are exact text patches with anchors that must match once, each built from the unmodified original; M4 may go undetected and is reported, not tuned. Decided under Sid's standing instruction (post-approval, 2026-12-21). | plan review r-ac03cf6e c1-c3 | A fixed, reproducible mutant set keeps the denominator meaningful (D8). |
| D16 | The sandbox's model input is the checkout fixture model, not a copy of KI-69; `Coverage.json` over `f` provides the stale recipe. Decided under Sid's standing instruction (post-approval, 2026-12-21). | plan review r-ac03cf6e c1-c3 | The checker is substituted (D3), so the behaviour under test does not depend on the model's content. |
| D17 | The blocked recipe is an untracked file outside `.claude/specs` (reason `uncommitted changes outside .claude/specs: blocked.flag`), not an invalid model input; D3's parenthetical names examples and the Open items left the exact inputs to the plan. Decided under Sid's standing instruction (post-approval, 2026-12-21). | plan review r-ac03cf6e c1-c3 (F-028) | The probed recipe reaches `CreateAttempt` and persists `blocked`; the model has one `blocked` outcome. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Leave it: model checking only | No measurement of whether the recorder follows the model; the proposal's experiment is not run | Rejected | 1 |
| Function-level replay of exported functions | Cheap and fast, but the lock, the write-ahead and the crash window are not exported, and those are KI-69's subject | Rejected | 1 |
| New step seams in the recorder | Changes the subject, drifts KI-69's coverage, and a seam honoured in credited runs is a false-pass risk | Rejected | 1 |
| Seams via `TLC_CMD` custom mode | No recorder change, but a pass is never credited, so `guarded` is unreachable and `NoMasquerade` is vacuous | Rejected | 1 |
| Real pinned TLC for every recording | Faithful checker, but needs Java in the container and ~1-2 s per recording; the checker is not modeled | Rejected | 1 |
| Generic conformance for any guard | A mapping language from TLA actions to file operations; several times the work | Follow-up | 1 |
| Process-level replay with a preload and a substituted checker (D2, D3) | Faithful to processes, the lock and the crash; no recorder change; runs without Java; the checker substitution is already proven by P-6.3 | Chosen | 1 |

## Unconfirmed assumptions
- A covering trace set replays within the 600 s check cap in the container; if not, the plan splits the replay into shards, each its own check.
- A preload can pause a synchronous recorder without changing what it writes (a blocking handshake over a file or pipe), and a killed recorder can be reaped before the next step so `kill(pid, 0)` reports it gone.

## Assumptions
```assumptions
A-1:
  claim: "The recorder under test is byte-identical to its content at 00993ea2"
  check: "node -e 'const c=require(\"crypto\"),f=require(\"fs\"),h=b=>c.createHash(\"sha256\").update(b).digest(\"hex\");const s=\"plugins/spec-workflow/skills/spec-guard/scripts/\";process.exit(h(f.readFileSync(s+\"guard-record.mjs\"))===\"c851a3b62f91271f6bff45c5d4ee0d90a24ad20a890ccc2563d167e6daab17be\"&&h(f.readFileSync(s+\"guard-maintain.mjs\"))===\"37024e9b2004eb602fa5d4c525ba76e32136ba25ecc98f29fc913eaf3f9ff248\"?0:1)'"
A-2:
  claim: "The KI-69 model dir is byte-identical to its content at 00993ea2"
  check: "node -e 'const c=require(\"crypto\"),f=require(\"fs\"),d=\".claude/specs/guard-integrity.guards/KI-69\",h=b=>c.createHash(\"sha256\").update(b).digest(\"hex\");process.exit(h(JSON.stringify(f.readdirSync(d).sort().map(n=>[n,h(f.readFileSync(d+\"/\"+n))])))===\"9512da72a716ba6d3c5e0e4eb199afaa7718312abe1ba438d8ebf55a697526be\"?0:1)'"
```

## Acceptance criteria

AC-1 Trace fixture. A host-only generator runs the pinned TLC on the KI-69 model for `Normal.cfg` and `Broken.cfg` (the latter with `-continue`), reads each state graph with action labels, and writes a committed fixture: per config the states (variable values), the edges (from, to, action with its parameters), and traces, each a path from the initial state listing the action and the expected state after every step; plus the KI-69 dir digest (the A-2 digest form), the jar sha256 and the state and edge counts. A verifier (no Java) checks that every trace is a path of its graph, that every non-stutter edge is covered by some trace, and that the recorded digest equals the KI-69 dir's; it refuses any fixture that fails one of these, naming the failure. Fails today: no fixture or verifier exists.
```contract
ac: AC-1
requires:
  R1: "the pinned tla2tools jar and Java on the host for generation; neither for verification"
ensures:
  E1: "the Normal.cfg fixture has 1209 states and 1332 non-stutter edges, each covered by at least one trace"
  E2: "every step of every trace is an edge of its graph and its expected state is that edge's target"
  E3: "the verifier refuses a fixture whose model digest differs from the KI-69 dir, naming both digests"
  E4: "the verifier refuses a fixture in which some non-stutter edge is covered by no trace, naming the edge"
invariants:
  I1: "the KI-69 model dir is not modified"
assumes:
  - A-2
```

AC-2 Replay harness. For each trace the harness creates a temporary fixture repo (a closed `complete` build, a known-issues file with the entry, a model dir, a git head), checks that the recorder it will run is the repo file by sha256, runs it as two child processes with the test-only preload (D2, D3), and executes the trace's steps in order: it lets the named recorder run to the intercepted file operation that completes the step, kills and reaps the recorder on `Crash`, and after every step compares the observed state to the expected state (AC-3). Each trace ends `conforms`, `discrepancy` (step index, action, expected, observed), `admitted divergence` (AD ids and steps, no discrepancy) or `inconclusive` (reason). An intercepted operation other than the one the step maps to, or a recorder exiting before it, is a discrepancy at that step; only a harness failure (fixture setup, a handshake timeout while the recorder is alive and has made no mapped operation) is inconclusive. The run fails closed: zero traces, a trace whose executed step count differs from its length, a recorder sha256 that differs from the repo file, or any inconclusive trace makes the run's result `not established`, never `conforms`. Fails today: no harness exists.
```contract
ac: AC-2
requires:
  R1: "a fixture that passed the AC-1 verifier"
ensures:
  E1: "every Normal.cfg trace is executed to its last step and given exactly one of conforms, discrepancy, admitted divergence or inconclusive"
  E2: "a run with zero traces, a short trace, an inconclusive trace or a recorder whose sha256 differs from the repo file ends not established, naming the cause"
  E3: "a wrong expected state injected into one trace step is reported as a discrepancy at that step"
  E4: "a recorder that performs an operation other than the one its step maps to is reported as a discrepancy at that step, not as inconclusive"
  E5: "every Crash step leaves the killed recorder reaped (kill(pid, 0) fails with ESRCH) before the next step runs"
invariants:
  I1: "nothing outside the run's temporary directories and the AC-5 report dir is written"
  I2: "guard-record.mjs and guard-maintain.mjs are not modified"
assumes:
  - A-1
  - A-2
```

AC-3 Conformance definition. Observed state of the fixture entry: `attempts` = the entry's attempt dirs in id order; an attempt with a `result.json` that parses is `persisted` with that outcome; one without is compared on existence and `persisted = false` only (its outcome is not observable). `section` = the entry's "Current result" in the guards file: `none` with no section, `blocked` for a recheck in progress, else the shown outcome. `status` = `guarded` when the Status cell starts `guarded `, else `not guarded`; the model's `status` is compared the same way (`guarded` or not), as the rule reads it. `lock` = the recorder whose pid the lock file names, or `none` with no lock file. `phase` and `witnessed` are not observed. Step mapping: for a pass, `PublishSection` maps to the recorder's guards-file write and `PublishStatus` to its Status write, in that order; for any other outcome the recorder writes the Status first, so the harness compares `section` and `status` only after both writes. Admitted divergences, each a predicate reported by id and counted apart from discrepancies: AD-1 (action `PublishSection` with a non-pass latest persisted outcome; observed `status` already equals the expected post-`PublishStatus` value and observed `section` equals the expected pre-`PublishSection` value); AD-2 (action `DemoteStatus` with expected `status` not `guarded`; no file operation observed); AD-3 (action `Reclaim`; observed `lock` names the crashed recorder until the other recorder's next lock acquisition removes it, and every other observed variable equals the expected). Any other difference is a discrepancy, including any write by `settleBlocked` (an error path the model does not have). Fails today: nothing defines or applies it.
```contract
ac: AC-3
requires:
  R1: "a recorder paused at a step boundary, finished or killed and reaped"
ensures:
  E1: "the observed state is read as attempts, section, status and lock exactly as defined, with status compared as guarded or not guarded"
  E2: "a difference satisfying the AD-1, AD-2 or AD-3 predicate is reported as that admitted divergence and not as a discrepancy"
  E3: "any other difference, including a settleBlocked write, is reported as a discrepancy"
invariants:
  I1: "an observed guarded status or pass section over a latest attempt that is not a persisted pass is never classified as an admitted divergence"
assumes: []
```

AC-4 Mutation detection. Six mutants, each applied to a temporary copy of the recorder (never the repo file), are replayed against every `Normal.cfg` trace: M1 no write-ahead (neither the guarded-Status demotion nor the in-progress section); M2 the guarded Status written before the section; M3 `result.json` written after the section and Status; M4 the section and Status computed from the latest attempt dir even when its `result.json` is missing; M5 no demotion of a guarded Status (the in-progress section kept); M6 the lock released before the publication. A mutant is detected when at least one trace ends in a discrepancy. The report gives the rate as detected/6 and, per mutant, its first detecting trace and step or `not detected`. As a positive control, M1 is also replayed against the `Broken.cfg` traces and must reach an observed state where `status` is `guarded` or `section` is `pass` while the latest attempt is not a persisted pass; that result is reported apart and never enters the verdict. Fails today: no mutants or replay exist.
```contract
ac: AC-4
requires:
  R1: "the AC-2 harness and the AC-1 fixture"
ensures:
  E1: "each of M1-M6 is replayed against every Normal.cfg trace and reported detected (with its first trace and step) or not detected"
  E2: "the detection rate is reported with denominator 6"
  E3: "M1 is detected"
  E4: "M1 replayed against the Broken.cfg traces reaches an observed masquerade on at least one trace, reported as the positive control"
invariants:
  I1: "the repo's guard-record.mjs is byte-identical before and after a mutation run"
assumes:
  - A-1
```

AC-5 Report and E4 record. A run writes `Conformance.md` and `conformance.json` to `.claude/specs/guard-integrity.conformance/KI-69/`: the recorder's sha256 and the commit it was taken from, the KI-69 dir digest and the fixture digest; the `Normal.cfg` traces run and their results; discrepancies with trace, step, expected and observed; admitted divergences by id with counts; transition coverage (non-stutter edges replayed / 1332, and the actions exercised); the mutation results and rate (AC-4) and the positive control; the previously undetected defects (each discrepancy on the unmutated recorder, with its known-issue row id once filed); and, under a `timing` object only, overhead (total wall time, per-trace mean and maximum, and the same traces with no pauses). The verdict line reads `conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <recorder sha256 12>` only when the run's result is `conforms` and every non-stutter edge was replayed; otherwise `conformance not established: <cause>`. The AC-5 check replays into a temporary dir and compares every field of the result except `timing` with the committed `conformance.json` (D10). Fails today: no report exists.
```contract
ac: AC-5
requires:
  R1: "a completed AC-2 run and AC-4 mutation run"
ensures:
  E1: "conformance.json and Conformance.md hold every field listed, bound to the recorder sha256, the KI-69 dir digest and the fixture digest"
  E2: "the verdict line says conformance tested only when no trace is a discrepancy or inconclusive and every non-stutter edge was replayed"
  E3: "a run with a discrepancy or an inconclusive trace writes conformance not established with the cause"
  E4: "a committed conformance.json whose non-timing fields differ from a fresh replay fails the check, naming the first differing field"
invariants:
  I1: "no file outside the report dir and the run's temporary directories is written by a run"
assumes:
  - A-1
  - A-2
```

AC-6 Docs, release and dependencies. `skills/spec-guard/SKILL.md` and `docs/how-it-works.md` name the generator, the harness, the report dir `guard-integrity.conformance/KI-69/` and the verdict line, say that trace generation runs on the host with the pinned TLC and replay runs anywhere with Node, and say the guards section's `implementation verifier` line is unchanged; a test asserts these texts. The release is a minor version bump of spec-workflow and review-tracker (D11). No package manifest or lockfile gains a dependency.
```contract
ac: AC-6
requires:
  R1: "AC-1 to AC-5 delivered"
ensures:
  E1: "a test asserts both documents name the generator, the harness, the report dir, the verdict line and the unchanged implementation verifier line"
  E2: "no package.json or lockfile in the repo gains a dependency"
  E3: "the plugin manifests and the tracker's server version carry a minor bump over the base"
invariants:
  I1: "no file names Rattle as a dependency"
assumes: []
```

## Stakes
- Never acceptable: a report or verdict that says `conformance tested` (or 0 discrepancies, or full coverage) when traces did not run to their end, the comparison was vacuous, the recorder that ran was not the repo's, or the committed record was not produced by a run (a false pass); a harness run that writes into the repo's real guards file, known-issues file or any entry's Status, or leaves a substituted-checker "credited" attempt outside its temporary directories; a change to `guard-record.mjs`, `guard-maintain.mjs` or the KI-69 model dir; Rattle as a dependency.
- Routine scale and workflow: one guard (KI-69); a trace set of a few hundred traces; trace generation by hand on the host; replay by hand and by the build's checks in the container; one operator.
- Acceptable to ship and fix later: timing flakiness that makes a trace inconclusive (it fails closed); a mutant not detected (reported as a finding); high overhead; an admitted divergence that later proves too strict; a too-strict refusal of a fixture.

## Non-goals
- Conformance for any guard other than KI-69, or a general mapping language.
- Changing the guards section, its evidence-class lines, the build report, `guard-record.mjs` or `guard-maintain.mjs`; fixing any recorder defect the experiment finds.
- Faults the model does not have: a failed write that is not a crash, non-atomic renames, more than two recorders, more than one crash, a recorder waiting on a held lock.
- Proof-assistant work (item 7).

## Open items
- Trace-set size and replay time in the container are estimates; the plan shards the replay check if one shard would pass 600 s.
- The exact fixture inputs that make the recorder record blocked and stale for a chosen trace step are a plan research item.

## Ambiguity
| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope | 3 | Locked | D1 |
| 2 | Project state | 3 | Locked | verified lines above |
| 3 | Approach | 3 | Locked | D2, D3 (substitution verified by P-6.3), alternatives weighed |
| 4 | Trace source | 3 | Locked | D4, TLC probe |
| 5 | Conformance definition | 3 | Locked | D5, AC-3 |
| 6 | E4 home | 2 | Locked | D6 |
| 7 | Mutant set and controls | 2 | Locked | D7, D8, AC-4 |
| 8 | Environment | 2 | Assumed | container replay time estimated |
| 9 | Stakes | 2 | Locked | Stakes section |
| 10 | Defects found and release | 2 | Locked | D9, D11 |

Score 4% (2 × 0.5 / 25), threshold 10% (source: default). Weight changes: none.

## Challenge mode
Simplifier ran: the smallest version that meets the goal is one guard, a committed trace fixture, process-level replay and a fixed mutant set; generic conformance and wiring E4 into the guards section moved to follow-ups.
