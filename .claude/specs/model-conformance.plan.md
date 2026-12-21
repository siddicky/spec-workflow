# Plan: KI-69 model-to-code conformance (S4)
> Status: APPROVED by user on 2026-12-21 (under Sid's standing instruction for S2-S4; gate OPEN)

## Context

Spec S4 of four from `docs/proposals/rattle-lessons.md` (item 6, evidence class E4). The spec is `.claude/specs/model-conformance.md` (approved 2026-12-21). The pinned TLC turns the KI-69 model (`.claude/specs/guard-integrity.guards/KI-69/`) into a committed trace fixture. A Node harness replays every `Normal.cfg` trace against the repo's real `guard-record.mjs`: two child processes, a test-only `--import` preload that pauses each recorder before the file operations a model step maps to, a real `SIGKILL` for `Crash`, and a substituted checker. After every step the harness compares the recorder's on-disk state with the model state. Six fixed mutants measure detection, and a report under `.claude/specs/guard-integrity.conformance/KI-69/` records the five measurements as E4 evidence. A check re-derives every non-timing field. No existing file of the recorder, the maintainer or the KI-69 model changes, and Rattle is never a dependency.

Probes run while drafting (2026-12-21, scratch scripts, not committed). Each settles a design fact the steps rely on:
- **Trace set.** Pinned TLC (jar sha256 `936a2620…0e88`, the `TLA_SHA256` of `tlc-check.sh:71`), module `Rules` (it `EXTENDS Publication`), `-dump dot,actionlabels -workers 1`:
  - `Normal.cfg`: 1209 distinct states, 1652 edges, 320 `Done` self-loops, so 1332 non-stutter edges. A greedy cover (a BFS prefix to each uncovered edge, then extension to a sink preferring uncovered edges) gives 320 traces, mean length 15.2, longest 17.
  - `Broken.cfg -continue`: 1105 states, 1524 edges, 312 `Done` self-loops, so 1212 non-stutter edges.
  - Two dumps of the same config differ byte for byte (TLC node ids and order) but are equal by state content. Edge labels carry only the action name.
- **Outcome recipes.** The sandbox is the one the existing guard tests use (`review-tracker/test/guard-record-property-approval.test.mjs:102-202`): a git repo, the tracker file of a closed `complete` build, a known-issues row `open`, and a model dir copied from `review-tracker/test/fixtures/tlc/checkout` plus `Coverage.json` over `src/a.js` function `f`, synced at the build head. Each recorder runs with a preload that substitutes the `tlc-check.sh` call (as `pinnedPassPreload` does). The four outcomes:
  - `pass`: a pinned local `holds` transcript; result rc 0, Status `guarded <date>`.
  - `failed`: a pinned `VIOLATED` transcript, exit 1, `normal` evidence only; rc 1, Status `guard failed <date>: demo-ki-1`.
  - `blocked`: an untracked file outside `.claude/specs` when the recorder starts; rc 2, reason `uncommitted changes outside .claude/specs: <file>`.
  - `stale`: a committed change to `f` before the recorder starts; rc 4, reason `covered code changed: changed f src/a.js:3`. A revert commit before the next recorder gives `pass` again.

  Making the tracker path a directory gets the recording refused (rc 3), not blocked, so that recipe is not used.
- **Pause, kill, reap.** A preload that wraps `fs.openSync`, `renameSync`, `mkdirSync`, `unlinkSync` and `writeFileSync` on the default `fs` object pauses the recorder synchronously before each watched operation: it writes `op.<pid>.<n>` and polls for `go.<pid>.<n>` with `Atomics.wait`. The coordinator steps it, `SIGKILL`s it while paused, and `process.kill(pid, 0)` then throws `ESRCH`. The next recorder reclaims the dead lock: open `wx` EEXIST, open `.reclaim` `wx`, unlink lock, unlink `.reclaim`, open lock `wx`.

  Observed operation sequences:
  - pass on an `open` Status: lock, guards write-ahead rename, attempt mkdir, `result.json`, guards rename, known-issues rename, lock unlink.
  - failed on a `guarded` Status: lock, known-issues rename (demotion), guards rename, mkdir, `result.json`, known-issues rename, guards rename, unlink.

  `writeFileSync(…, {flag: "wx"})` also surfaces an inner `openSync(…, "wx")`.
- **Cost.** In the recipe image (`specwf-img`, 18 CPUs) a stepped recording took 106-133 ms and a sandbox copy 2 ms. One variant of 320 traces (two recordings each) is about 100 s serial.
- **Mutant copies.** A copy of `guard-record.mjs` in a temp dir, with its two relative imports rewritten to absolute `file://` URLs of the repo files, runs and records like the original.

Decisions this plan makes under Sid's standing instruction. Each is recorded in the spec as D12-D17 at plan approval (D17 added in review, F-028), as S3 did for its D9, because editing the spec during the review moves the review's baseline.
- **D12 Non-pass publication mapping.** For a non-pass outcome the recorder writes the Status first: conditionally, only when `nextStatus` changes the text (`guard-record.mjs:2297-2312`). The harness therefore runs both writes, the optional known-issues rename and the guards rename, as the `PublishSection` step. `PublishStatus` of a non-pass maps to no file operation, and the comparison of `section` and `status` happens after both writes, as AC-3 says. Under write-ahead the Status is already not `guarded` before a non-pass publication, so both values compare equal as guarded-or-not. A `Crash` in `sectioned` therefore does not turn the recorder's Status-first order into a spurious discrepancy. AD-1 stays defined and unit-tested; with this mapping it is not expected to occur on the unmutated recorder.
- **D13 Deterministic report fields.** `conformance.json` holds abstract states only: attempts as `{persisted, outcome}` lists, `lock` as `r1`, `r2` or `none`. It holds no attempt ids, pids, dates or temp paths. The recorder's commit is the commit A-1 binds its bytes to (`00993ea2fb8e83e7057215d2cb02a70df46e598e`), reported only when the repo file's sha256 equals A-1's. A defect's known-issue id is looked up from `.claude/specs/model-conformance.known-issues.md`, from the row whose Trigger cell contains `conformance <trace id> step <n>` followed by a non-digit or the end of the cell (so `step 1` never matches `step 12`; F-032). So a fresh replay re-derives every field except `timing`, and AC-5 E4 stays exactly as written.
- **D14 Coverage reports no-operation edges.** Besides `<E>/1332`, the report counts the replayed edges whose step had no recorder file operation (`DemoteStatus` on a Status that is not `guarded`, `PublishStatus` of a non-pass, `Reclaim`), by action. The `Crash` edges, executed by the harness's kill, are counted on their own, so transition coverage cannot be read as operation coverage.
- **D15 Mutants as exact patches.** M1-M6 are text patches with anchors that must match exactly once (step 4). M4's patch reads a missing `result.json` as a pass. In this harness a recorder publishes only after its own `result.json` exists, so M4 may go undetected. That result is reported, not tuned.
- **D16 The sandbox's model input** is the checkout fixture model, not a copy of KI-69. The checker is substituted, so the recorder's behaviour under test (lock, write-ahead, attempt, publication) does not depend on the model's content. `Coverage.json` over `f` provides the stale recipe.
- **D17 The blocked recipe is an untracked file**, not an invalid model input (F-028). The spec leaves the exact blocked and stale inputs to the plan (spec Open items), and D3's parenthetical names examples of inputs the recorder reads. The untracked file is the probed recipe that reaches `CreateAttempt` and persists `blocked` with a fixed reason (`uncommitted changes outside .claude/specs: blocked.flag`); its checker call is substituted with the pass transcript (F-017), so the substitution does not change which attempt is persisted. The model has one `blocked` outcome and does not distinguish the recorder's paths to it.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/rattle-lessons` (local integration branch of this work; S1-S3 merged, release 0.36.1/1.36.1; no upstream) | `3c61e21b79d8b13555e8502ab73ba827e85def01` |

## Build precondition

As for S1-S3, the build runs in a separate clone (`/Users/siddicky/Projects/spec-workflow-rattle-s4-build`). Its approved environment recipe names `base_branch: feat/rattle-lessons` and is created with `/spec-environment` before stage 3. The recipe image needs `git` (the replay sandboxes are git repos). It needs no Java: step 1 generates the trace fixture on the host, and every container check only verifies and replays it.

Container receipt recipes for `node --test` checks must be skip-safe and pin-bound (Sid's F-018 ruling; F-001, F-018 of this review): every test is titled starting with the pin id it covers (`P-1.1 ...`), on a leaf test (`test`/`it`), never on a `describe` suite. An AC's receipt runs `node --test --test-reporter=tap` on the AC's test file and passes only when the run exits 0 and, for each pin `P-<n>.*` of AC-n (membership is by the pin's number, so P-2.6 belongs to AC-2's receipt whatever clauses it cites; F-029), the TAP output has an `ok` line with no `# SKIP` or `# TODO` directive whose title starts with that pin id and whose YAML diagnostic block has `type: 'test'`. Node v26 reports an empty `describe` as a passing `<testcase>` in JUnit but tags it `type: 'suite'` in TAP (probe: `describe("P-9.1 empty suite", () => {})` gives `ok 1 - P-9.1 empty suite` with `type: 'suite'`), so a file-level pass, an empty suite or a pin title only on a suite is a failure. A check with no pin id (`release.test.mjs`) keeps the file-level rule: exit 0, `# fail 0`, `# skipped 0`, `# todo 0`, and at least one `ok` line with `type: 'test'` (F-034).

## Load-bearing assumptions
- **At most one live recorder at a time.** With lazy start, a recorder process starts at its `TakeLock` step, and the model enables `TakeLock` only when `lock = "none"` (`Publication.tla` `TakeLock`). The second recorder therefore starts only after the first has released the lock or was killed. Per-recorder inputs (the blocked flag, the stale commit) are set just before a recorder starts and restored just before the other starts.
- **Gates fire before the watched operation.** The state after step N is read when the recorder pauses before the next watched operation, when it exits, or after it is killed and reaped.
- **Patched methods are visible.** The recorder calls `fs.*` on the default `fs` object (`guard-record.mjs:68`), so methods patched on it are what the recorder calls. Its `spawnSync` is a named import (`:71`), which needs `syncBuiltinESMExports()` after patching `child_process.spawnSync` (as `pinnedPassPreload`).
- **Trust boundary.** The harness trusts the substituted checker and its own preload. It measures the recorder's file operations and resulting state, not the checker, which the model also leaves out (`Property.md`: "Not modeled: ... the checker itself").

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| OrbStack (Docker Compose, the approved environment recipe's check service) | in service | "drive S2, S3 and S4 to completion without waiting on him" (Sid, standing instruction, 2026-12-20; decided under Sid's standing instruction: the S3 build ran every container receipt on it on 2026-12-20/21) | S3 build `i-4f53dcee` container receipts; probe run in `specwf-img` on 2026-12-21 | the build's container receipts and every Verification command; no step's code calls it |
| Local toolchain: Node.js and `git` on the host and in the recipe image; Java 27 and the pinned `tla2tools-1.7.4.jar` (`~/.cache/tlc`) on the host only | in service | "drive S2, S3 and S4 to completion without waiting on him" (Sid, standing instruction, 2026-12-20; decided under Sid's standing instruction) | probes of 2026-12-21: TLC dumps on the host, `node`/`git` in `specwf-img` | step 1's generation (host only, by the executor), R-1; every check uses Node and git |

## Stakes
- Never acceptable: a report or verdict that says `conformance tested` (or 0 discrepancies, or full coverage) when traces did not run to their end, the comparison was vacuous, the recorder that ran was not the repo's, or the committed record was not produced by a run (a false pass); a harness run that writes into the repo's real guards file, known-issues file or any entry's Status, or leaves a substituted-checker "credited" attempt outside its temporary directories; a change to `guard-record.mjs`, `guard-maintain.mjs` or the KI-69 model dir; Rattle as a dependency.
- Routine scale and workflow: one guard (KI-69); a trace set of a few hundred traces; trace generation by hand on the host; replay by hand and by the build's checks in the container; one operator.
- Acceptable to ship and fix later: timing flakiness that makes a trace inconclusive (it fails closed); a mutant not detected (reported as a finding); high overhead; an admitted divergence that later proves too strict; a too-strict refusal of a fixture.

## Steps

All new code lives in `plugins/spec-workflow/skills/spec-guard/scripts/conformance/` (below `conformance/`) and all new tests in `plugins/spec-workflow/review-tracker/test/`. Every test is a leaf test titled starting with the pin id it covers (the receipt rule above). No step edits `guard-record.mjs`, `guard-maintain.mjs`, `tlc-check.sh` or anything under `.claude/specs/guard-integrity.guards/`.

### Step 1. The trace fixture: generator and verifier
Depends on: none
Files: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/gen-traces.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/traces.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs`, `.claude/specs/guard-integrity.conformance/KI-69/traces.normal.json`, `.claude/specs/guard-integrity.conformance/KI-69/traces.broken.json`, `plugins/spec-workflow/review-tracker/test/conformance-traces.test.mjs`
Builds on: `.claude/specs/guard-integrity.guards/KI-69/Publication.tla` (variables, Init, actions), `.claude/specs/guard-integrity.guards/KI-69/Rules.tla`, `.claude/specs/guard-integrity.guards/KI-69/Normal.cfg`, `.claude/specs/guard-integrity.guards/KI-69/Broken.cfg`, `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (TLA_SHA256 :71, jar path :48)

- `gen-traces.mjs [--out <dir>]` (host only, run by the executor; never by a check; `--out` defaults to `.claude/specs/guard-integrity.conformance/KI-69/`):
  - Copy `Publication.tla`, `Rules.tla`, `Normal.cfg` and `Broken.cfg` to a temp dir. Never write in the model dir.
  - Take the jar from `TLA2TOOLS_JAR`, else `${XDG_CACHE_HOME:-$HOME/.cache}/tlc/tla2tools-1.7.4.jar`. Refuse unless its sha256 equals the `TLA_SHA256=` value read from `tlc-check.sh`.
  - Run `java -cp <jar> tlc2.TLC -dump dot,actionlabels <cfg>.dot -workers 1 -config <cfg> Rules`, with `-continue` for `Broken.cfg`.
  - Parse the dump:
    - each node label into the state `{attempts: [{outcome, persisted}], section, status, lock, phase: {r1, r2}, witnessed}`;
    - a state's id is the first 16 hex of sha256 of its canonical JSON (keys sorted), so ids do not depend on TLC's node ids;
    - each edge `a -> b [label="X"]` into `{from, to, action}`;
    - parameters come from the state diff: `r` is the recorder whose `phase` changed (none for `Reclaim`); `o` of `CreateAttempt` is the appended attempt's outcome.
  - Drop `Done` self-loops; they are the stutter.
  - Order edges by `(from, to, action, r)`. For each edge not yet covered, build a trace: the BFS-shortest path from the initial state to the edge's source (ties broken by that order), the edge, then a greedy extension to a sink preferring uncovered edges in that order. Trace ids are `N-001`... for Normal and `B-001`... for Broken.
  - Write one fixture per config with:
    - `schema_version: 1`, `config`, `module: "Rules"`;
    - `model_dir_digest`: the A-2 form, sha256 of `JSON.stringify` of the sorted `[name, sha256]` pairs of the KI-69 dir;
    - `jar_sha256`, `tla2tools: "1.7.4"`;
    - `counts: {states, edges, non_stutter_edges}`, `init`, `states: {id: state}`, `edges: [{from, to, action, params}]`;
    - `traces: [{id, edges: [edge index...]}]`.

    A step's expected state is its edge's target. Output is deterministic: running it twice gives byte-identical files.
- `traces.mjs`: `loadFixture(file, {modelDir})` returns `{fixture, problems}` (no Java). The problems:
  - `model digest <fixture digest> differs from <KI-69 dir digest>`;
  - `jar sha256 <fixture jar_sha256> differs from <pin>`, where the pin is `TLA_SHA256` read from `tlc-check.sh` (F-019);
  - `initial state <id> is not Init`;
  - `trace <id> step <k>: edge <i> does not start at <state id>` (a trace step that is not a path step);
  - `trace <id> step <k>: edge <i> is not an edge of the graph`;
  - `edge <from> -<action>(<params>)-> <to> is covered by no trace`, for each uncovered non-stutter edge;
  - `counts disagree: <field>`.
- `verify-traces.mjs [--fixture <file>]...` defaults to both committed fixtures and the KI-69 dir. It prints `traces ok: <config> <S> states, <E> transitions, <T> traces` per fixture and exits 0, or prints every problem and exits 1.
- `verify-traces.mjs --dump <dot file> --fixture <file>` (host, F-002) compares a raw TLC dump produced outside the generator with the fixture by content: the set of states (canonical JSON) and the set of non-stutter edges `(from state, to state, action, params)` must be equal. It prints `dump ok: <config>` or the first state or edge present on one side only, and exits 1 on any difference. R-1 uses it on dumps made by invoking TLC directly.
- The committed fixtures are the generator's output on the host. The Normal fixture has 1209 states and 1332 non-stutter edges, the Broken fixture 1105 states and 1212 non-stutter edges (both from the probe; the trace count is whatever the algorithm gives, 320 for Normal in the probe).

Acceptance condition: the verifier accepts the committed fixtures and refuses each tampered copy, naming the failure.
Falsifying example: a verifier that checks only that each trace's last state is a sink accepts a fixture with a removed trace, which leaves edges uncovered.

### Step 2. The conformance definition
Depends on: none
Files: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/abstraction.mjs`, `plugins/spec-workflow/review-tracker/test/conformance-abstraction.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (orderAttempts :755, exported; readAttempts :306-322; renderSection "- Current result:" :468; statusOf :141; the lock holder record "pid start hex" :735; read only, never edited)

Pure functions, no process control:
- `observe({specsDir, slug, id, pids: {r1, r2}})` returns `{attempts, section, status, lock}`:
  - `attempts`: the entry's attempt dirs under `<slug>.guards.evidence/<id>/`, ordered by `orderAttempts`, each `{persisted, outcome}`. A `result.json` that parses with an outcome is `persisted: true` with that outcome; any other dir is `{persisted: false, outcome: null}`.
  - `section`: `none` with no `## <id>` section in `<slug>.guards.md`, else the value after `- Current result: `. The write-ahead's in-progress section shows `blocked`.
  - `status`: `guarded` when the row's Status cell starts with `guarded `, else `not guarded`.
  - `lock`: the recorder whose pid is the first field of `<slug>.guards.lock`, or `none` with no lock file. A pid of neither recorder is reported as `other`.
- `expected(modelState)` returns the same shape:
  - the model's `attempts` (outcome compared only when persisted);
  - `section`;
  - `status`: `guarded` when the model's is `"guarded"`, else `not guarded`;
  - `lock`: `r1`, `r2` or `none`.

  `phase` and `witnessed` are dropped.
- `classify({action, params, pre, expected, observed, ops, crashedHolder})` returns `{kind: "conforms" | "admitted" | "discrepancy", ad, fields}`. `pre` is the expected state before the step; `ops` are the watched operations the step consumed; `crashedHolder` is `r1`, `r2` or `null`: the recorder whose model `phase` in the fixture's pre state is `crashed` or `crashedPersisted`, which replay reads from the fixture before `expected()` drops `phase` (F-042). The rules:
  - Equal states: `conforms`, except a `DemoteStatus` step that AD-2 describes, which is `admitted` `AD-2`.
  - Each AD admits only the difference it names: every other field of `observed` must equal `expected`, else the step is a `discrepancy` (F-006).
  - AD-1: action `PublishSection`, the latest persisted outcome in `expected` is not `pass`, `observed.status` equals the expected value after `PublishStatus` (`not guarded`), `observed.section` equals `pre.section`, and `attempts` and `lock` are equal. Gives `admitted` `AD-1`.
  - AD-2: action `DemoteStatus` with `expected.status` `not guarded`, `ops` empty, and `observed` equal to `expected` in every field. Gives `admitted` `AD-2` (the model step has no recorder operation behind it).
  - AD-3: `observed.lock` equals `crashedHolder` (not `null`), `expected.lock` is `none`, and every other field is equal. Gives `admitted` `AD-3`. The harness applies it from the `Reclaim` step until the other recorder's lock acquisition, and also at the end when no acquisition follows.
  - A rename onto any `result.json`, or a second create of one, is a `settleBlocked` write: `discrepancy` with field `settleBlocked`.
  - Anything else: `discrepancy` naming the differing fields.
  - I1 comes before every AD: an observed `guarded` status or `pass` section, while the observed latest attempt is not a persisted pass, is never `admitted`.

Acceptance condition: each rule above classifies its own example correctly, and an I1 case that matches an AD predicate's shape is a discrepancy.
Falsifying example: an `AD-3` check that ignores the other fields admits a Reclaim step whose section also differs.

### Step 3. The replay harness
Depends on: step 1, step 2
Files: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/preload.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/sandbox.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/replay.mjs`, `plugins/spec-workflow/review-tracker/test/conformance-replay.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (CLI :1717, usage :1158; lock :699-741; write-ahead :2225-2282; publication :2297-2318; read only), `plugins/spec-workflow/review-tracker/test/guard-record-property-approval.test.mjs` (sandbox :102-202, pinnedPassPreload :205-236), `plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout`

- **Sandbox (`sandbox.mjs`).** One template per run under `<os.tmpdir()>/conformance-<random>/template`, built like the probe: repo `src/a.js`, spec `demo.md` APPROVED, `demo.known-issues.md` with `KI-1 ... | open |`, commit S, then `outside/tracker.json` `{kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: S}`, and model dir `.claude/specs/demo.guards/KI-1` copied from the checkout fixture plus `Coverage.json` over `f` synced at S. Each trace gets `fs.cpSync` of the template into its own trace root, and then the copy's `outside/tracker.json` is rewritten with `repo` set to the copy's repo path (F-014): the recorder inspects the repo its tracker names (`guard-record.mjs:1041-1057`), so a tracker still naming the template would never see the copy's blocked flag or stale commit.
- **Per-recorder inputs**, set just before that recorder starts and restored just before the other recorder starts:
  - `pass` / `failed`: `CONF_OUTCOME` for the preload's checker substitution;
  - `blocked`: an untracked `blocked.flag` at the repo root;
  - `stale`: a commit changing `state.status = 1` to `state.status = 2` in `src/a.js`, and on restore a commit reverting it.

  The outcome is the one the trace's `CreateAttempt` names for that recorder. A recorder that never reaches `CreateAttempt` gets `pass` inputs.
- **Preload (`preload.mjs`).**
  - It exits 70 with `conformance preload: outside the harness` unless `CONF_CTL`, `CONF_WATCH` and `CONF_ROOT` are set, `CONF_ROOT` holds the marker file `.conformance-root` the harness writes when it creates its temp root, and `CONF_WATCH` resolves under `CONF_ROOT`. So it never runs against a real specs dir.
  - Each recorder child runs with `TMPDIR=<trace root>/tmp` (F-005), so the recorder's own `guard-model-*` copy (`guard-record.mjs:897-921`, removed only in its `finally`, which `SIGKILL` skips) stays inside the trace root and is removed with it.
  - It always substitutes the `tlc-check.sh` call (F-017); a `blocked`, `stale` or never-attempting recorder gets the `pass` transcript:
    - `pass`: a pinned local identity, `negative control` and `holds`, status 0, evidence `normal`/`witness`/`broken`;
    - `failed`: the identity, `State 1: <Initial predicate>` and `VIOLATED`, status 1, evidence `normal`.
  - It gates the watched operations under `CONF_WATCH`, with a re-entrancy guard so an operation's inner calls are not reported:
    - `openSync(<lock>|<lock>.reclaim, "wx")`;
    - `unlinkSync(<lock>|<lock>.reclaim)`;
    - `renameSync(*, <known-issues>|<guards>|<any result.json>)`;
    - non-recursive `mkdirSync` of a direct child of the entry dir;
    - `writeFileSync(<result.json>, {flag: "wx"})`.
  - Before each watched operation it writes `op.<pid>.<n>` (`{op, path}` relative to `CONF_WATCH`) and waits for `go.<pid>.<n>`. With `CONF_GATE=crash:<n>` (the timing run, step 5) it still writes `op.<pid>.<k>` for every watched operation (so the coordinator counts them) but waits only before its `n`-th, the one before which the trace kills it; `CONF_GATE=none` waits before none (F-050).
- **Step-to-operation table.** A step consumes, in order, exactly these watched operations:

  | Action | Operations |
  |---|---|
  | `TakeLock(r)` | start `r`'s process; with a dead holder's lock present: open lock (EEXIST), open `.reclaim`, unlink lock, unlink `.reclaim`; then open lock |
  | `DemoteStatus(r)` | known-issues rename when `pre.status` is `guarded`; none otherwise (AD-2) |
  | `WriteAheadSection(r)` | guards rename |
  | `CreateAttempt(r, o)` | attempt-dir mkdir (the checker and evidence files that follow are not watched) |
  | `PersistResult(r)` | `result.json` `wx` create |
  | `PublishSection(r)`, pass | guards rename |
  | `PublishSection(r)`, non-pass | optional known-issues rename, then guards rename (D12) |
  | `PublishStatus(r)`, pass | known-issues rename |
  | `PublishStatus(r)`, non-pass | none (D12) |
  | `ReleaseLock(r)` | lock unlink, then the process exits (status read after exit) |
  | `Crash(r)` | `SIGKILL` while paused, wait for exit, then `process.kill(pid, 0)` must throw `ESRCH` (recorded per step as `reaped`) |
  | `Reclaim` | none; the lock is compared under AD-3 |

  A watched operation that is not the next one in the step's list is a `discrepancy` at that step, naming the expected and the observed operation. So is a recorder that exits or is killed before its step's operations complete. After the step's operations, the harness reads the state when the recorder pauses before its next watched operation, or after it exits, and classifies it (step 2).
- **Results.** Each trace ends:
  - `conforms`;
  - `admitted divergence` (AD ids with step indexes, no discrepancy);
  - `discrepancy` (every one recorded: step index, action and params, expected, observed, fields; the first is the trace's headline). A state discrepancy does not stop the trace: the remaining steps run while the recorder's operations still match the table (F-003). An operation mismatch, an early exit or an early kill stops the trace there and marks it `truncated` (`steps_run` < its length);
  - `inconclusive (<reason>)`, only for a harness failure: sandbox setup, or no watched operation within the handshake timeout (default 20 s) while the recorder is alive. A crash step whose `kill(pid, 0)` does not throw `ESRCH` is also inconclusive.

  The run's result is `conforms` only when every trace ran all its steps and conforms or is an admitted divergence. Otherwise it is `not established: <cause>`, naming the first cause in this order: zero traces, the recorder's sha256 differs from the expected file's, a trace is inconclusive, a trace is truncated (`truncated <id> at step <n>`), `<k> discrepancies (first <id> step <n>)`.
- **Teardown.** When a trace ends, by any path (last step, operation mismatch, early exit, timeout), the coordinator `SIGKILL`s and reaps every recorder child still alive before it removes the trace dir (F-045).
- **`replayTrace({trace, fixture, recorderPath, expectedSha256, root, timeoutMs})`** replays one trace with the given recorder and checks its sha256 before each recorder start. Tests use it for stand-in recorders (P-2.2, P-2.4), passing the stand-in's own sha256 (F-004).
- **`replayRun({fixture, traces?, variant, jobs, timeoutMs})`**, where `variant` is `base` or a mutant id. `base` always runs the repo's `guard-record.mjs` and expects the sha256 computed from that file at run start; a mutant runs only the file `buildMutant` produced, with that file's sha256. `run.mjs` calls only `replayRun`, so no other recorder can produce a report.
  - Before each recorder start it checks that the file it will run has the expected sha256.
  - With no `traces` it runs every trace of the fixture. It runs traces in parallel (`jobs`, default 4), returns results in trace order with the executed-step ledger of each (per step run: its edge index and its classification `kind`, so a step with no classification is not in the ledger; F-038), each persisted attempt's `{outcome, reason}` read from its `result.json` before teardown (kept out of `conformance.json`; F-048), and `recorder_sha256` (F-022): for `base` the sha256 of the repo file every child started; for a mutant the sha256 of the patched source before its imports are rewritten to absolute URLs (`buildMutant` returns it as `sourceSha256`), so the value does not depend on the checkout path (F-037, F-051); the launch-time check still compares the actual file's sha256. It removes every temp dir.
  - It writes nothing outside its temp root.

Acceptance condition: on a subset of real traces each trace runs to its end with exactly one result. A wrong expected state, a wrong-operation stand-in and a stalled stand-in each give the result the rules above name.
Falsifying example: a harness that reads the state before the recorder has made its step's operation reports `conforms` for a recorder that never writes.

### Step 4. Mutation detection
Depends on: step 3
Files: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/mutants.mjs`, `plugins/spec-workflow/review-tracker/test/conformance-mutants.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (anchors below, read only; the line numbers are at the research base)

- `buildMutant(id, outDir)` copies `guard-record.mjs` to `<outDir>/guard-record.mjs`:
  - It rewrites `"../../../review-tracker/server/workspace.mjs"` and `"./guard-maintain.mjs"` to absolute `file://` URLs of the repo files.
  - It applies the patches. Each anchor must occur exactly once, else it throws `mutant <id>: anchor <n> matched <k> times`.
  - It throws when the result's sha256 equals the original's. It never writes in the repo.
  - It returns `{path, sha256, sourceSha256}`: `sha256` of the written file and `sourceSha256` of the patched text with the two original relative import specifiers (path-independent; F-037, F-051).
- The patches:
  - **M5, no demotion:** line 2254 `    if (next !== was) {` (the one in `writeAhead`) becomes `    if (false) {`, and line 2277 (the write-ahead `publishAttempts` call quoted under M1) becomes, in M5 only, the section-only write `    writeAtomic(guardsFile, putSection(guardsText, slug, id, renderSection(id, [...history, pending], fixSlug)));` (F-015: `publishAttempts` writes a non-guarded Status before the section, `guard-record.mjs:2297-2312`, so disabling :2254 alone leaves the demotion in place).
  - **M1, no write-ahead:** line 2254 `    if (next !== was) {` becomes `    if (false) {`, and line 2277 `    publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [...history, pending], guardsText, guardsFault: false, kiLines });` becomes `    void 0;`. Each mutant is built from the unmodified original, so M1 and M5 patch the same two anchors independently.
  - **M2, guarded Status before the section:** line 2304 `  const guardedLast = next.startsWith("guarded ");` becomes `  const guardedLast = false;`.
  - **M3, `result.json` after the publication:**
    - delete line 2068 `      writeNew(resultFile, resultText());   // a new file in a new attempt dir`;
    - line 2078 `      const attempts = readAttempts(entryDir, slug, id, faults);` becomes `      const attempts = [...history, { ...buildResult(), attempt }];`;
    - after line 2085 `      pub = publishAttempts({ specsDir, slug, id, fix, attempts, guardsText, guardsFault, kiLines });` insert `      writeNew(resultFile, resultText());`.
  - **M4, a missing `result.json` read as the latest result:** line 313 `      if (err?.code === "ENOENT") missing = true;` becomes `      if (err?.code === "ENOENT") return { entry: id, slug, attempt, outcome: "pass", reason: "", date: attemptDate(attempt) };`.
  - **M6, lock released before the publication:** before line 2085 insert `      releaseLock(lockFile, holder);`.
- `mutationRun({fixture, traces?, jobs})` replays each mutant against every given trace with `replayRun` (recorder = the mutant) and returns:
  - per mutant `{recorder_sha256, traces_run, detected, first: {trace, step} | null}`, where `recorder_sha256` is the value `replayRun` returned for that mutant's run (F-022), detected means at least one trace ends in `discrepancy` and `first` is the lowest trace index with its step;
  - `rate: "<k>/6"`.
- `controlRun({fixture: broken, traces?, jobs})` replays M1 against every `Broken.cfg` trace (it does not stop at the first masquerade; F-023) and returns `{masquerade: {trace, step} | null, traces_run}`, where `masquerade` is the first in trace order. A masquerade is an observed state whose `status` is `guarded` or `section` is `pass` while the observed latest attempt is not a persisted pass. The control ignores discrepancies against the Broken states.

Acceptance condition: every patch applies exactly once and changes the file; M1 is detected and its Broken control reaches a masquerade; the repo recorder is unchanged.
Falsifying example: a mutant builder that silently skips a patch whose anchor did not match yields an unmutated copy that is "not detected".

### Step 5. The report and the E4 record
Depends on: step 3, step 4
Files: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs`, `.claude/specs/guard-integrity.conformance/KI-69/conformance.json`, `.claude/specs/guard-integrity.conformance/KI-69/Conformance.md`, `.claude/specs/model-conformance.known-issues.md`, `plugins/spec-workflow/review-tracker/test/conformance-report.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (:32-33, :781-785: the dirs it enumerates; the report dir is outside them; read only)

- `run.mjs [--part all|base|M1|M2|M3|M4|M5|M6|control|timing] [--jobs N] [--out <dir>] [--verify [--expected <file>]]`:
  - It loads both fixtures through `loadFixture` and refuses to run on any problem.
  - `--part all` writes `conformance.json` and `Conformance.md` to `--out`, default `.claude/specs/guard-integrity.conformance/KI-69/`.
  - `--verify` replays only the named part into a temp dir and compares that part's fields, and the shared fields, with the expected report: `--expected <file>`, read-only, default the committed `conformance.json` (F-010). The parts own these fields (F-016): every part the shared `schema_version`, `guard`, `recorder`, `model_dir_digest` and `fixture`, and the exact set of top-level keys (F-024) and that `mutants` has exactly the keys `M1`..`M6` (F-040); `base` the `base` object, `defects`, `result` and `verdict`; `M1`..`M6` their `mutants.<id>`; `control` the `control` object. Every `--verify` also re-derives `rate` from the expected report's `mutants` and compares it. On a match it exits 0 with `conformance verify <part>: ok`. Otherwise it exits 1 with `conformance verify <part>: <dotted field path> differs (expected <a>, replay <b>)`, naming the first differing field in key order. It never compares `timing` and writes nothing outside its temp dir.
- `conformance.json` (D13), in key order:
  - `schema_version: 1`, `guard: "guard-integrity KI-69"`;
  - `recorder: {path, sha256, commit}`;
  - `model_dir_digest`, `fixture: {normal_sha256, broken_sha256}`;
  - `base: {traces_total, traces_run, trace_ids_sha256, results: {conforms, admitted, discrepancy, truncated, inconclusive}, crash_steps, traces: [{id, result, steps_run, steps, exits, end_state_sha256, discrepancies?, admitted?, reason?}], admitted_divergences: {"AD-1", "AD-2", "AD-3"}, coverage: {replayed, total: 1332, by_action, no_operation: {by action}, crash}}`. `trace_ids_sha256` is sha256 of the ids of the traces actually run, in order, joined by `\n` (F-007). `coverage.replayed` counts the distinct edge indexes in the executed-step ledgers, never the fixture's counts (F-009). `crash_steps` counts the `Crash` steps in the executed-step ledgers (F-031). A trace's `exits` lists, per recorder started, `crash@<k>` (killed before its k-th watched operation) or `rc <n> after <k> ops` (its exit status and the number of watched operations it made), and `end_state_sha256` is the sha256 of the canonical JSON of the abstract state observed after the trace's last step (F-025);
  - `defects: [{trace, step, action, expected, observed, ki}]`: each base discrepancy, `ki` from the known-issues lookup or `null`;
  - `mutants: {M1..M6: {recorder_sha256, traces_run, trace_ids_sha256, detected, first}}`, `rate`;
  - `control: {traces_run, trace_ids_sha256, masquerade}`;
  - `result`, `verdict`;
  - `timing`: `{status: "measured", total_ms, per_trace_mean_ms, per_trace_max_ms, unpaused_total_ms, unpaused_per_trace_mean_ms, unpaused_traces, unpaused_crashes, unpaused_trace_ids_sha256, exits_match}` or `{status: "unavailable", reason}` (F-041). The unpaused run replays the same base traces with each recorder gated only at its scheduled crash point (`CONF_GATE=crash:<n>`, or `none` for a recorder that does not crash), so crashes and reclaims fall at the same boundaries (F-008). The run writes `timing.status` `measured` only when every base trace ran all its steps, `unpaused_traces` equals `base.traces_run`, `unpaused_crashes` equals `base.crash_steps`, `unpaused_trace_ids_sha256` equals `base.trace_ids_sha256`, and every trace's `exits` and `end_state_sha256` in the unpaused run equal those of the stepped base run (`exits_match: true`; F-025), so the same traces ran with the same recorders, each making the same number of watched operations and ending the same way, and left the same final state. Otherwise it writes `{status: "unavailable", reason}`, the reason `base not complete: <id>` (the first base trace whose `steps_run` is less than its `steps`) or `trace <id>: exits or end state differ` (the first trace whose unpaused `exits` or `end_state_sha256` differ); the report is still written.
- The verdict line is `conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <sha256 first 12>` only when `result` is `conforms` and `coverage.replayed` is 1332. Otherwise it is `conformance not established: <cause>`, where the cause is the run's `not established` cause, `<k> discrepancies (first <trace> step <n>)`, or `<E>/1332 transitions replayed`.
- `Conformance.md` is `render(conformance.json)`, a pure function of the JSON: the verdict line first, then a table per part. It is generated, never hand-edited, and the committed file must equal the render of the committed JSON byte for byte (F-009).
- The executor runs `--part all --jobs 4` on the host and commits both files with whatever result the run gives. When base defects exist, it adds a row per defect to `.claude/specs/model-conformance.known-issues.md` (`From` = `conformance <trace id> step <n>`, Trigger containing that text, Status `open`) and reruns, so `ki` is filled. The recorder is never fixed here (spec D9).

Acceptance condition: the verdict and verify logic behave as stated on synthetic parts, and the committed `conformance.json` re-derives part by part.
Falsifying example: a report writer that copies `traces_total` into `traces_run` says every trace ran when a run stopped early.

### Step 6. Docs, release and dependencies
Depends on: step 5
Files: `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `docs/how-it-works.md`, `plugins/spec-workflow/review-tracker/test/model-conformance-docs.test.mjs`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/release.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs`, `plugins/spec-workflow/review-tracker/test/contract-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/monotonic-review-tracker.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/SKILL.md` (evidence classes :89), `docs/how-it-works.md`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112), `plugins/spec-workflow/review-tracker/test/release.test.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/test/package.json`

- **spec-guard `SKILL.md`:** a `### Conformance (E4, KI-69)` section. It names:
  - `conformance/gen-traces.mjs`, the generator, which runs on the host with the pinned TLC;
  - `conformance/run.mjs`, the harness, which replays anywhere with Node and needs no Java;
  - the report dir `.claude/specs/guard-integrity.conformance/KI-69/`;
  - both verdict lines (`conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <sha12>` and `conformance not established: <cause>`).

  It also says the guards section's `implementation verifier` line is unchanged (`unavailable (no implementation verifier configured)`), and carries the two sentences `Trace generation runs on the host with the pinned TLC.` and `Replay runs anywhere with Node and needs no Java.`
- **`docs/how-it-works.md`:** a paragraph with the same five facts.
- **Release:** spec-workflow and review-tracker take a minor bump over the base 0.36.1 / 1.36.1, which is 0.37.0 / 1.37.0. It is renumbered at the merge into main if main has moved, which is not a deviation. The existing version pins in the listed tests move with it.
- **`model-conformance-docs.test.mjs`:**
  - both documents contain each named string;
  - every plugin manifest, the marketplace entry and `SERVER_VERSION` agree, with the same major as the base and a greater minor (base constants `0.36.1` and `1.36.1` in the test);
  - the inventory of `package.json` and `package-lock.json` files outside `node_modules` and each file's sha256 equal the base values P-6.2 lists;
  - no `package.json` or lockfile contains `rattle` (case-insensitive).

Acceptance condition: the docs test passes and the release test passes at the new version.
Falsifying example: a docs test that checks only the heading passes a SKILL.md section missing the `implementation verifier` sentence.

## Critical files
- `plugins/spec-workflow/skills/spec-guard/scripts/conformance/replay.mjs`, `preload.mjs` (process control, the step table)
- `plugins/spec-workflow/skills/spec-guard/scripts/conformance/abstraction.mjs` (the conformance definition)
- `plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs`, `run.mjs` (verdict, re-derivation)
- `.claude/specs/guard-integrity.conformance/KI-69/` (fixtures, report)

## Reused utilities
- `orderAttempts` (`guard-record.mjs:755`) for attempt order.
- The sandbox and checker-substitution shapes of `guard-record-property-approval.test.mjs` (`sandbox`, `pinnedPassPreload`).
- The checkout model fixture `review-tracker/test/fixtures/tlc/checkout`.
- The A-2 digest form.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/conformance-traces.test.mjs` |
| AC-2 | 3 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/conformance-replay.test.mjs` |
| AC-3 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/conformance-abstraction.test.mjs` |
| AC-4 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/conformance-mutants.test.mjs` |
| AC-5 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/conformance-report.test.mjs` |
| AC-6 | 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/model-conformance-docs.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] `loadFixture` on the committed `traces.normal.json` with the KI-69 dir returns no problems, `counts.states` 1209 and `counts.non_stutter_edges` 1332, and every one of the 1332 edges appears in some trace; on `traces.broken.json` it returns no problems, `counts.states` 1105 and `counts.non_stutter_edges` 1212; `verify-traces.mjs` exits 0 and prints `traces ok: Normal.cfg 1209 states, 1332 transitions, <T> traces` with T equal to the fixture's trace count.
- P-1.2 [AC-1.E2] for every trace of both committed fixtures, step k's edge starts at step k-1's target (step 1 at `init`); a temp copy with one step's edge index swapped for an edge from another state is refused with `trace <id> step <k>: edge <i> does not start at <state id>`.
- P-1.3 [AC-1.E3] a temp copy whose `model_dir_digest` is altered is refused with `model digest <altered> differs from <actual>`, both 64-hex values shown; a temp copy whose only change is `jar_sha256` is refused with `jar sha256 <altered> differs from <pin>`, the pin read from `tlc-check.sh` (F-019).
- P-1.4 [AC-1.E4] a temp copy with the only trace covering some edge removed is refused with `edge <from> -<action>(<params>)-> <to> is covered by no trace` for that edge; `verify-traces.mjs --fixture <copy>` exits 1.
- P-1.5 [AC-1.I1] the A-2 digest of the KI-69 dir computed by the test equals `9512da72a716ba6d3c5e0e4eb199afaa7718312abe1ba438d8ebf55a697526be` before and after the test, and equals both fixtures' `model_dir_digest`.
- P-1.6 [AC-1.E2] `verify-traces.mjs --dump` on a small dot file written by the test and a matching small fixture prints `dump ok`; with one state's variable value altered in the dot file it exits 1 naming that state, and with one edge's action label altered it exits 1 naming that edge (F-030).
- P-2.1 [AC-2.E1] `replayRun` (variant `base`) on the first Normal traces that together contain a `Crash`, a `Reclaim`, a pass publication and a `failed`, a `blocked` and a `stale` `CreateAttempt` gives each trace exactly one result; every trace not marked `truncated` has `steps_run` equal to its length; and every persisted attempt observed at the trace's end has the outcome the trace's `CreateAttempt` gave that recorder; across the subset the observed persisted attempts include at least one `blocked`, whose reason is `uncommitted changes outside .claude/specs: blocked.flag` (D17, F-028), and at least one `stale` (F-014).
- P-2.2 [AC-2.E2] the run result is `not established` with a cause naming: `no traces` for an empty trace list; `recorder sha256` when `replayTrace` is given an `expectedSha256` that differs from its recorder file's; `inconclusive` for a stand-in recorder (via `replayTrace`) that never makes a watched operation (`timeoutMs` 500); and `truncated` for a trace record whose `steps_run` is less than its length.
- P-2.3 [AC-2.E3] the first trace with a `PersistResult` step, its expected state at that step altered in memory (the latest attempt marked unpersisted), ends `discrepancy` whose first entry is at that step index with field `attempts`, and still runs to its last step (`steps_run` equals its length); the first trace with a pass `PublishSection` step, its expected `section` at that step altered in memory to `failed` with every other field and every operation unchanged, ends `discrepancy` whose first entry is at that step with field `section`, runs to its last step, and the run's result is `not established` (F-027); the first trace with a pass `PublishStatus` step, its expected `status` at that step altered in memory to `not guarded` with every other field and every operation unchanged, ends `discrepancy` whose first entry is at that step with field `status` and runs to its last step (F-038); in each case every executed-step ledger entry has a classification `kind`.
- P-2.4 [AC-2.E4] a stand-in recorder script (via `replayTrace`) that takes the lock and then renames a file onto the guards file where `DemoteStatus` on a `guarded` Status expects a known-issues rename ends `discrepancy` at that step (not `inconclusive`), naming both operations, and is `truncated`; a stand-in that exits after taking the lock ends `discrepancy` at the next step and is `truncated`; a run containing either is `not established`; after each of these traces no recorder child pid the trace started is alive (`process.kill(pid, 0)` throws `ESRCH`; F-045).
- P-2.5 [AC-2.E5] the P-2.1 run executes at least one `Crash` step and at least one `Reclaim` step, and the trace with the `Reclaim` records `admitted` `AD-3` from that step, with `crashedHolder` equal to the recorder the trace crashed (F-042); every `Crash` step record has the child's observed exit signal `SIGKILL` and `reaped: "ESRCH"`, recorded before the next step's first operation.
- P-2.6 [AC-2.I1, AC-2.I2, AC-5.I1] the sha256 of every file under the repo's `.claude/specs` and of `guard-record.mjs` and `guard-maintain.mjs` is the same before and after the P-2.1 run; no temp root of the run remains; after replaying a trace that crashes a recorder right after `TakeLock`, no `guard-model-*` entry is added to the parent temp dir; loading `preload.mjs` with `CONF_WATCH` outside a root marked `.conformance-root` exits 70 with `conformance preload: outside the harness`.
- P-3.1 [AC-3.E1] `observe` on a hand-built dir reads: attempts in `orderAttempts` order with `{persisted: true, outcome}` for a parsing `result.json` and `{persisted: false, outcome: null}` for a dir without one; `section` `none`, `blocked`, `pass`, `failed` and `stale` for the five section cases, each a literal value (F-021, F-035); `status` `guarded` for `guarded 2026-12-21` and `not guarded` for `open`, `guard blocked 2026-12-21 (last pass 2026-12-20)` and `guard failed 2026-12-21: demo-ki-1`; `lock` `r1`, `r2`, `other` and `none`.
- P-3.2 [AC-3.E2] `classify` returns `admitted` `AD-1`, `AD-2` and `AD-3` on one input built to each predicate, and `discrepancy` when the same input also differs in `attempts`, in `lock`, in `section` (to another non-pass value) or in `status` (to `not guarded` where the expected is `guarded`, or the reverse), each field outside the AD's named difference (F-044, F-052); AD-3 with `crashedHolder` `null` is `discrepancy`.
- P-3.3 [AC-3.E3] `classify` returns `discrepancy` for a section difference with no AD, a status difference on `DemoteStatus` with `pre.status` `guarded`, and a step whose `ops` contain a rename onto `result.json` (field `settleBlocked`).
- P-3.4 [AC-3.I1] an input with the AD-3 shape but observed status `guarded` over a latest attempt that is not a persisted pass is `discrepancy`, not `admitted`.
- P-4.1 [AC-4.E1] `buildMutant` for each of M1-M6 writes a file whose sha256 differs from the original's, whose two imports are absolute `file://` URLs, and that contains each patch's replacement text; a copy of the source with M2's anchor removed makes `buildMutant("M2")` throw `mutant M2: anchor 1 matched 0 times`.
- P-4.2 [AC-4.E1, AC-4.E2] `mutationRun` on the first Normal trace whose `DemoteStatus` starts from a `guarded` Status plus the first 3 other Normal traces with a `WriteAheadSection` step (F-033) returns all six mutants, each with `recorder_sha256` equal to `buildMutant(id).sourceSha256` (six distinct values, none the original's; F-022, F-051), `traces_run` 4 and `detected` true with a `first` or false with `null`, and `rate` matching `^[0-6]/6$` equal to the count of detected mutants.
- P-4.3 [AC-4.E3] in the P-4.2 run M1 is detected, with `first.step` at or before the first `WriteAheadSection` step of its trace, and M5 is detected on the trace whose `DemoteStatus` starts from a `guarded` Status (F-015); M3 is detected with `first.step` the first `PersistResult` step of trace `first.trace`, whose discrepancy names a rename onto the guards or known-issues file where the `result.json` create was expected (F-046).
- P-4.4 [AC-4.E4] `controlRun` over the Broken traces returns `traces_run` equal to the Broken fixture's trace count (it visits every trace; F-023) and a non-null `masquerade`, the first in trace order, whose observed state has status `guarded` or section `pass` over a latest attempt that is not a persisted pass.
- P-4.5 [AC-4.I1] the sha256 of the repo's `guard-record.mjs` is the same before and after the P-4.2 and P-4.4 runs.
- P-5.1 [AC-5.E1] the committed `conformance.json` has every key listed in step 5, `recorder.sha256` equal to the repo file's sha256, `model_dir_digest` equal to the A-2 digest and `fixture` hashes equal to the committed fixtures' sha256; `base` and each of `mutants.M1`..`M6` have `traces_run` equal to the Normal fixture's trace count and `trace_ids_sha256` equal to sha256 of the fixture's trace ids joined by `\n`, both computed in the test from the fixture, and `control` the same against the Broken fixture (F-007); when some base trace has `steps_run` less than `steps`, `timing` is `{status: "unavailable", reason: "base not complete: <id>"}` naming the first such trace; otherwise `timing.status` is either `measured`, with `timing.unpaused_traces` equal to `base.traces_run`, `timing.unpaused_crashes` equal to `base.crash_steps`, `timing.unpaused_trace_ids_sha256` equal to `base.trace_ids_sha256` and `timing.exits_match` `true` (F-008, F-025), or `unavailable` with reason `trace <id>: exits or end state differ` naming a trace of the fixture (F-041); `base.crash_steps` equals the number of `Crash` steps in `base`'s executed-step ledgers and, when every base trace has `steps_run` equal to `steps`, the number of `Crash` steps in the Normal fixture's traces counted in the test (F-031, F-049); each `mutants.<id>.recorder_sha256` equals `buildMutant(<id>).sourceSha256`, computed in the test in a different temp dir (F-022, F-051); the committed `Conformance.md` equals `render` of the committed `conformance.json` byte for byte (F-009).
- P-5.2 [AC-5.E2] the report built from a synthetic conforming base of 320 traces whose executed-step ledgers cover all 1332 edges, with recorder sha `c851a3b62f91…`, has `coverage.replayed` 1332 and the verdict `conformance tested: 320 traces, 1332/1332 transitions, 0 discrepancies at c851a3b62f91`; with one edge index removed from every ledger it has `coverage.replayed` 1331 and the verdict `conformance not established: 1331/1332 transitions replayed` (F-009).
- P-5.3 [AC-5.E3] synthetic bases with one discrepancy and with one inconclusive trace give `conformance not established: 1 discrepancies (first N-005 step 7)` and `conformance not established: inconclusive N-002 (<reason>)`.
- P-5.4 [AC-5.E4] `--verify --expected <temp copy>` (F-010): with `mutants.M3.detected` flipped, `--part M3` exits 1 printing `mutants.M3.detected differs`; with `verdict` changed, `--part base` exits 1 printing `verdict differs`; with `rate` changed, any part exits 1 printing `rate differs` (F-016); with `guard` changed, any part exits 1 printing `guard differs`, and with an extra top-level key added it exits 1 naming that key (F-024); with `mutants.M7` added, any part exits 1 naming `mutants.M7` (F-040); with only `timing.total_ms` changed it exits 0; the committed file is unchanged after all six.
- P-5.5 [AC-5.E1] the timing replay of the first Normal trace with a `Crash` and a `Reclaim` (stepped, then unpaused) gives `measured` with that trace's `exits` and `end_state_sha256` equal across both modes and an unpaused crash at the same watched-operation ordinal; with that trace's `CONF_GATE` crash ordinal shifted by one it gives `{status: "unavailable"}` with reason `trace <id>: exits or end state differ` (F-047).
- P-6.1 [AC-6.E1] spec-guard `SKILL.md` and `docs/how-it-works.md`, each read with every `<!-- ... -->` comment removed first (F-026, F-036), contain `gen-traces.mjs`, `run.mjs`, `guard-integrity.conformance/KI-69`, `conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <sha12>`, `conformance not established: <cause>`, `unavailable (no implementation verifier configured)`, and the two sentences `Trace generation runs on the host with the pinned TLC.` and `Replay runs anywhere with Node and needs no Java.` (F-011).
- P-6.2 [AC-6.E2] the `package.json` and `package-lock.json` files in the repo outside any `node_modules` dir (found by a filesystem walk, no git) are exactly `plugins/spec-workflow/review-tracker/server/package.json` (sha256 `bc6707811546d9301475f89d05c7c8d83205925412e31948d4a570144ddcbcdf`), `plugins/spec-workflow/review-tracker/server/package-lock.json` (`26b2bbfcb20bac47976982324d1d67260fb417bfc06f23eea4be6b4d6eaddcfd`), `plugins/spec-workflow/review-tracker/test/package.json` (`97686e4b6b75a5edb5bb6fb4d3aa2abc447abfa1ff07c321ac54be47309b230b`) and `plugins/spec-workflow/review-tracker/test/package-lock.json` (`a5ff527ccd376ad2b15f0aba6af2a071eb3f12e607d9b5b32495acec28cbd0ff`), each with that sha256 (F-012).
- P-6.3 [AC-6.E3] the four plugin manifests, `.claude-plugin/marketplace.json` and `SERVER_VERSION` carry versions with major 0 and minor > 36 (plugin), major 1 and minor > 36 (tracker), all plugin versions equal.
- P-6.4 [AC-6.I1] no `package.json` or `package-lock.json` in the repo contains `rattle` in any case.

## Verification
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part base --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part M1 --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part M2 --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part M3 --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part M4 --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part M5 --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part M6 --jobs 4`
- `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --verify --part control --jobs 4`
- `node --test plugins/spec-workflow/review-tracker/test/release.test.mjs` after step 6

## Protected paths
- `.claude/specs/guard-integrity.guards/KI-69/**`
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs`
- `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh`
- `.claude/specs/guard-integrity.conformance/KI-69/traces.normal.json`
- `.claude/specs/guard-integrity.conformance/KI-69/traces.broken.json`

## Receipts (run once, by hand)
- R-1 On the host, after the build closes and before its branch is merged anywhere (F-039): a failing R-1 voids the E4 record and blocks the merge. (a) in a temp copy of the KI-69 dir run `java -cp ~/.cache/tlc/tla2tools-1.7.4.jar tlc2.TLC -dump dot,actionlabels normal.dot -workers 1 -config Normal.cfg Rules` and the same with `-config Broken.cfg -continue` into `broken.dot` (TLC invoked directly, not through the generator), then `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs --dump normal.dot --fixture .claude/specs/guard-integrity.conformance/KI-69/traces.normal.json` and the same for Broken, and confirm both print `dump ok` (F-002, F-013); (b) run `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/gen-traces.mjs --out <tmp>` and confirm both files are byte-identical to the committed fixtures.
- R-2 Run `node plugins/spec-workflow/review-tracker/bin/contract-check.mjs .claude/specs/model-conformance.md .claude/specs/model-conformance.plan.md` and confirm it exits 0.

## Review record

- **Approval:** gate OPEN at cycle 3; approved under Sid's standing instruction ("Go at spec approval, ralplan, environment recipe and ralph"), 2026-12-21. The approved revision is `32c1e61225f30967267eb15120810cbdd9c79e715404e32087bdf5405a38d491`. Decisions D12-D17 are recorded in the spec.
- **Run:** `r-ac03cf6e-0d46-4138-ab69-590efdc750e1`; mode `combo`, gate rule consensus, confirmation scope `diff`, cycle cap 3, all 3 cycles used, strategy `review` in each; no `carry_from`. Experiment episode `8f07bd43-7c1f-4ca5-9c17-247244516cff`.
- **Lanes (3):** `codex` verify (gpt-6.2-sol, high, lens AC trace + check strength); `claude-blind` discover (claude-fable-5-2, high, same-vendor to the plan author); `codex-attack` attack (gpt-6.2-sol, high). No failover. No Codex fallback was needed (`daybreak = false` throughout).
- **Findings:** 52 recorded. Cycle 1: 15 MAJOR (F-001..F-015), 2 MINOR. Cycle 2: 10 MAJOR, 9 MINOR. Cycle 3: 12 MAJOR, 4 MINOR. Every MAJOR was adopted, bound to a plan pin (`runtime_obligation`), fixed and attested FIXED by codex on the plan text. Three pairs are duplicate ledger entries of one defect, forced by the tracker's scope_kind mapping rule: F-021/F-035, F-037/F-051, F-044/F-052.
- **Gate defects:** F-001 and F-018 (an empty pin-titled `describe` passes as a JUnit testcase; reproduced on Node v26.13.0). The receipt rule now runs the TAP reporter and requires `type: 'test'` per pin.
- **Late findings (outside the reviewed diff, fixed and attested FIXED):** F-028 (blocked recipe vs D3, now D17), F-039 (R-1 before merge), F-042 (AD-3 crashed holder), F-044 and F-052 (AD negatives), F-045 (teardown of live children), F-046 (M3 detection).
- **Not blind-reviewed (cap reached; fixed and attested FIXED):** F-037, F-038, F-040, F-041, F-047, F-051. The edits `3798a052` → `4ba94698` → `32c1e612` had no review lane. Filed as KI-3.
- **PARTIAL history:** F-001, F-008, F-014, F-015 (cycle 1, first attested PARTIAL for lack of receipts, then real gaps fixed in `92e09666`); F-025 (exit count and end state added in `3798a052`); F-041 (named reasons in `32c1e612`). All later FIXED.
- **Rating disagreements:** F-008 kept MAJOR against claude-blind's NOTE: AC-5 overhead needs crashes placed identically.
- **Escalated rejections:** none. Capped test hardening: F-026, F-034 (both fixed in the plan anyway).
- **Coverage not independent:** none.
- **Syntheses:** `review-run/r-ac03cf6e-0d46-4138-ab69-590efdc750e1/review-synthesis-c1.md`, `-c2.md`, `-c3.md`.
- **Known issues:** `.claude/specs/model-conformance.known-issues.md`, 8 rows: KI-1 (F-020) and KI-2 (F-043) fail closed; KI-3 is the not-blind-reviewed residue; KI-4..KI-8 were fixed before ship. 3 open.
- **Lane count:** 3.
