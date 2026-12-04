# Plan: S05 independent executable evidence runner
> Status: DRAFT — unapproved

Spec: `.claude/specs/s05-evidence-runner.md` (APPROVED by user on 2026-12-03).

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | origin/main | 4d0aed181b223a1716bfe663ed596423f7621669 |

The checkout `program/s05-evidence-runner` is at the same commit (0 ahead, 0 behind). **Path rule:** a path below is relative to `plugins/spec-workflow/review-tracker/` unless it starts with `plugins/`, `.claude/` or `docs/` (those three are relative to the repo root).

## Context

Today a reviewer's reproduction (REPRO R-n) is stored by `storeRepros` (`server/impl.mjs:4270-4326`) as `proposed` with its bytes in `<run out>/repros/<task>/<id>.src` and `content_sha256`. `writeReprosFile` (`server/impl.mjs:4330-4346`) hands proposed and verified ones to `bin/lane-iter.mjs`, which validates a proposed one on the host (`/bin/sh -c`, full `process.env`, `bin/lane-iter.mjs:329-340`, `:729-770`) and, after the executor, runs each kept one from the worktree file the executor may have edited (`bin/lane-iter.mjs:907-920`). `applyReproResults` (`server/impl.mjs:4349-4393`) turns lane-iter's outcomes into `verified` / `rejected` and sets `rep.passed` from the host row. `reproMergeRows` (`server/impl.mjs:4416-4443`) makes a passed reproduction a host merge check. Nothing runs a reproduction in the approved environment, nothing binds its result to the stored oracle, and no receipt exists.

The approved environment and its receipts exist for claims: `startDeployment` (`server/impl.mjs:1617-1636`) starts a deployment from the approved recipe only; `store.start` snapshots the target's worktree into `<deployment>/source` (`server/orbstack.mjs:24-61`, `:370-420`) and builds from it; `store.check` (`server/orbstack.mjs:470-528`) runs `compose exec -T <service> argv`, keeps no raw output and writes `E-<32 hex>.json` with no hash over it.

S05 adds one path for builds under spec decision D10. New logic lives in two new modules, `server/repro-evidence.mjs` (pure rules) and `server/repro-container.mjs` (orchestration, credit expectations, open-risk projection); `server/impl.mjs` and `server/orbstack.mjs` get call sites and the store method only (spec Limits: thin hooks in serialized files).

1. **Validate** (at `record_lane_attest`): every reproduction the attestation stored is run in a deployment of the reviewed revision, with the stored bytes placed into the deployment's source by an overlay. Class `confirmed` → status `verified`; `refuted` → `rejected`; `unresolved` → new status `unresolved`. Only `verified` ones ever reach lane-iter, so reviewer code is never run on the host before a container run confirmed it.
2. **Fix runs** (at `record_lane_iteration`): every verified reproduction of the task is run in a deployment of the lane head, again from the stored bytes. `rep.passed` is set only from a credited container pass. A reproduction that does not pass in the container fails the iteration the way a failed container check does today (`container_failures`, `server/impl.mjs:4855-4860`, `:4208-4216`), with a redacted failure tail from a log file outside the receipt. A host outcome never changes a container-verified reproduction's status (only a container run or `disposition_repro` does).
3. **FIXED gate** (at `record_lane_attest`): a FIXED verdict is recorded as PARTIAL unless every verified reproduction has a credited container pass on the lane head of the current attempt.
4. **Merge runs** (at `record_wave_merge`): every reproduction that becomes a merge row is also run in a deployment of the merged head from the stored bytes; its merge result passes only when the host row passes and the container run is credited as passed.

**What a run must prove before it counts.** A run is `unresolved` (never credited) unless: the target worktree has no uncommitted change to a tracked file (`git status --porcelain --untracked-files=no` empty), so the revision named is the committed content that ran (untracked files the snapshot copies, such as caches lane-iter leaves out of its commit, are accepted: known issue); the service's own copy of the oracle path hashes (`sha256sum` run inside the service) to the stored `content_sha256`; the stored `.src` still hashes to `content_sha256`; the command names no test file other than the reproduction's own; and the runner reports at least one executed test.

**Credit** (decision D3): the store writes each reproduction receipt as bytes it serializes once, and returns their sha256. The tracker records `{evidence_id, receipt_sha256, oracle_sha256, heads, attempt, phase, class}` on the reproduction (`rep.runs[]`, in tracker.json). A run counts only through `creditProblem` (step 1): the receipt file exists, its bytes hash to the recorded `receipt_sha256`, and its claim, oracle sha256, heads, attempt, phase and environment equal what the tracker expects now. A hand-written, copied or altered receipt, or one of an earlier head or attempt, gives no credit.

**Recovery without hand edits.** An unresolved fix run fails the iteration; the next iteration is a new attempt that runs again. An unresolved validation stays listed and never blocks: the attester can propose again (an unresolved file name is free for reuse). An unresolved or failed merge run is recorded as a failed merge row, so the existing `retry_wave_verification` (`server/impl.mjs:5363-5383`, a new attempt on the same revision) and `proposal_gate`'s `failed_check` path apply. No step edits tracker.json by hand.

**Which builds** (D10): `create_impl_run` stores `repro_container: {on, service, reason}`. `on` is true for every build that is new-rules (`rules: 2`, `server/impl.mjs:2753-2757`), single-repo and has `repro_handoff` on. `service` is the `repro_service` parameter when given (it must be a listed service of the approved recipe, else creation is refused), else the recipe's only listed service, else the one service every `runtime.checks` entry names, else `null`: then the build stays container-only and every reproduction run is `unresolved` with "no reproduction service: pass repro_service at create_impl_run" (never a host fallback). `on: false` only for legacy-rules builds, `repro_handoff: false` and **workspace builds, which stay host-only** (spec: "workspace builds kept host-only if the plan says so"); the reason says which. A run loaded without the field is off.

**PR #38** (D12, D13). S05 plans against main and does not touch `storeRepros`'s parsing, the attester prompt section or the report's "Not kept" notes, which #38 changes. It consumes whatever `storeRepros` returns as stored. Open risks (step 5) list every unresolved reproduction and every not-kept note (one entry per note line; main's over-limit note is one aggregate entry), and show a `cites` / `citation` field when the stored record or note object carries one (#38's `repro_citations` runs); without it there is none to show. Either merge order leaves both working; the orchestrator rebases whichever lands second, and the conflict region is the `storeRepros` call site in `record_lane_attest`.

**Serialized shared files** this plan touches (the orchestrator serializes them; the S05 build waits for its go): `server/impl.mjs` (steps 3, 4, 5: call sites only), `server/orbstack.mjs` (step 2), `skills/spec-ralph/SKILL.md` and `docs/how-it-works.md` (step 6). Not touched: `server/review-tracker.mjs`, `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `docs/development.md`, version and release pins (the orchestrator does the release; new test files are added to the runner shards then). New code spawns nothing itself: it uses the store's existing `compose()` / `docker()` helpers and `git` through impl's helper, so `test/no-rust-dependency.test.mjs`'s frozen spawn-site list is unchanged.

**Pin rule (every step).** Each pin is one top-level `test()` whose name starts with the pin id and that makes at least one assertion; never a `describe()` or other suite named with a pin id (the shipped gate `test/helpers/require-pins.mjs` credits any passing `ok` line, suites included). P-5.8 checks this mechanically across the S05 test files.

## Stakes

- Never acceptable: false credit, against this threat model: the executor acts through its worktree (editing, replacing or deleting any file there, including the reproduction), or a single file outside it is tampered with (the stored oracle `.src`, or one receipt file, written, copied or altered). Under that model, a reproduction counts as passing (lane FIXED or a merge) without a tracker-written receipt of a container run of the tracker's stored oracle, on the exact current revision, in the approved environment, that executed at least one test. Plus the defaults: money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone.
- Routine scale and workflow: one or a few builds at a time per machine; a task gets 0 to 5 reproductions per attestation (`REPRO_MAX`), up to a few dozen per build; attesters return PARTIAL with reproductions on most early iterations; deployments of the approved recipe already start per lane check where runtime checks exist; OrbStack/Docker on macOS hosts, Linux containers.
- Outside the never-acceptable line, by decision D3: a process with a full shell that rewrites both the tracker's run state and the matching receipts consistently. Shipped as a known issue.
- Acceptable to ship and fix later: slower lanes and extra deployments; a defect that should have been confirmed landing as unresolved (a false refusal, no credit); an executor with a full shell rewriting both tracker run state and receipts (D3); a recipe whose service cannot run the tests (all unresolved); workspace builds kept host-only if the plan says so.

## Steps

1. **Classification and credit rules (pure module).**
   Repo: repo
   Depends on: none
   Files: `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`, `plugins/spec-workflow/review-tracker/test/repro-evidence.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (nonRunReason :165, infrastructureFailure :211, reportedTestFailure :497, checkResult :510), `plugins/spec-workflow/review-tracker/server/test-paths.mjs` (isTestPath), `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs` (judgeTap :28-50)
   - `reproClaim(taskId, reproId)` returns `repro:<task>/<id>` (matches `claimPattern`, `server/orbstack.mjs:167`).
   - `classifyRun({phase, exit, timedOut, killed, text})`, phase `validate` | `fix` | `merge`. `executed` is `executed_count` of `checkResult({cmd, check_kind: "behavioral_test", require_ran: true}, {exit}, {output: text})`. Order: timed out or killed → `unresolved`; exit 126 or 127 → `unresolved`; exit > 128 → `unresolved`; `nonRunReason(text)` → `unresolved`; `infrastructureFailure(text)` → `unresolved`; executed < 1 → `unresolved`. Then `validate`: exit ≠ 0 and `reportedTestFailure(text)` → `confirmed`; exit 0 and not `reportedTestFailure(text)` → `refuted`; else `unresolved`. `fix` / `merge`: exit 0 and not `reportedTestFailure(text)` → `passed`; exit ≠ 0 and `reportedTestFailure(text)` → `failed`; else `unresolved`. Returns `{class, reason, executed}`.
   - `cmdProblem(cmd, file, {isTest, exists})`: a reason when a whitespace-separated token of `cmd` other than `file` (after stripping quotes and a leading `./`) is a test path by `isTest`, or names a file that exists in the target repo (`exists(token)`); else `null`. The reproduction's command may name its own file and no other file.
   - `RECEIPT_REPRO_KEYS = ["task", "id", "oracle_path", "oracle_sha256", "phase", "attempt", "class", "executed"]`; `RECEIPT_TOP_KEYS = ["evidence_id", "claim", "source", "environment_sha256", "outcome", "repro"]`.
   - `creditProblem({record, receiptBytes, expect})`: `null` or a reason. Reasons, in order: no record; no receipt bytes; `sha256(receiptBytes) !== record.receipt_sha256`; bytes do not parse; any `RECEIPT_TOP_KEYS` or `RECEIPT_REPRO_KEYS` key missing; `claim`, `repro.oracle_sha256`, `repro.attempt` (deep equal), `source.heads` (deep equal), `environment_sha256` or `repro.phase` differ from `expect`; when `expect.pass`: `outcome !== "verified"` or `repro.class !== "passed"`.
   - Acceptance condition: the classifier, command rule and credit function give the outcomes above for every listed input.
   - Falsifying example: a run printing `# tests 0` with exit 0 classified `passed`, or a receipt whose bytes differ by one character credited.

2. **Overlay and reproduction runs in the deployment store.**
   Repo: repo
   Depends on: step 1
   Files: `plugins/spec-workflow/review-tracker/server/orbstack.mjs`, `plugins/spec-workflow/review-tracker/test/repro-store.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (snapshot :24-61, redact :205, start :371-420, check :470-528 incl. its in-service sha256sum at :486-491, write :12-16), `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker-vmap/docker` (compose exec runs argv in --project-directory; control.exec rules answer first), `plugins/spec-workflow/review-tracker/test/helpers/verification-map-fixture.mjs`
   - `start(run, target, {approved, overlay})`: `overlay` is `[{path, bytes}]`. After the snapshot and its fingerprint check, before the Compose recipe is resolved, each path is refused (deployment `blocked`, nothing started) if it is absolute, contains `..`, has a `.git` / `.spec-ralph` part, or resolves outside `source`; otherwise its bytes are written there (replacing any snapshot file at that path). `deployment.json` records `overlay: {<path>: <sha256>}`. `info.source` stays the worktree fingerprint.
   - New `runRepro(run, {deployment_id, claim, service, cmd, oracle: {path, sha256}, task, id, phase, attempt, timeout_sec, log_file})`:
     - refuses (throws, writes nothing) unless the deployment is `ready` and `deployment.overlay[oracle.path] === oracle.sha256`;
     - `unresolved` (receipt written, command not run) when exactly one healthy container does not run `service`, or `compose exec -T <service> sha256sum -- <oracle.path>` does not report `oracle.sha256`;
     - otherwise runs `compose exec -T <service> sh -c <cmd>` with `timeout_sec` (capped at the run's claim-check ceiling) and classifies with `classifyRun`;
     - writes the output's last 200 lines, passed through `redact(text, model)` with the deployment's Compose model, to `log_file` (the caller's path under the run's output dir; never into the receipt or the state dir);
     - writes the receipt: the `store.check` fields (`evidence_id`, `run_id`, `deployment_id`, `target`, `source`, `recipe_digest`, `environment_sha256`, `images`, `claim`, `service`, `argv: ["sh","-c",cmd]`, `exit_code`, `finished_at`), `expected: null`, `observation: null`, `outcome` (`verified` for `confirmed` / `passed`, `contradicted` for `refuted` / `failed`, `blocked` for `unresolved`), `reason`, and `repro: {task, id, oracle_path, oracle_sha256, phase, attempt, class, executed}`; serialized once, written atomically (0600); returns `{receipt, receipt_sha256}` of exactly those bytes.
   - New `blockedRepro(run, {claim, task, id, oracle, phase, attempt, requested_heads, environment_sha256, reason})`: for a run that never reached a deployment (start failed, worktree not clean, stored bytes mismatch, no service). Writes the same receipt shape with `deployment_id: null`, `source: {heads: requested_heads, digest: null}`, `outcome: "blocked"`, `repro.class: "unresolved"`, `repro.executed: 0` and the reason; returns `{receipt, receipt_sha256}`.
   - `store.check` and existing receipts are unchanged.
   - Acceptance condition: a reproduction run executes the overlay bytes as seen inside the service, and every reproduction receipt names claim, oracle, environment, revision and attempt.
   - Falsifying example: the worktree file `t/r.test.mjs` passes and the stored bytes fail; the run reports `passed`.

3. **Container validation of proposed reproductions, and the D10 switch.**
   Repo: repo
   Depends on: step 2
   Files: `plugins/spec-workflow/review-tracker/server/repro-container.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (create_impl_run rules stamp :2753-2757 and run record :3478-3490, storeRepros :4270-4326, writeReprosFile :4330-4346, applyReproResults :4349-4393, assign_lane_attest attempt_id :5087-5089, record_lane_attest :5118-5260, startDeployment :1617-1636, implRuntimeTarget :1477-1500), `plugins/spec-workflow/review-tracker/server/test-paths.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (makeRepo, createNewRulesBuild, drivers), `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker-vmap/docker`
   - `server/repro-container.mjs` (new): `resolveReproContainer(s, environment, params)` (the D10 rule in Context), `overlayFor(reps)` (reads each `content_file`, returns `{overlay, mismatched}` where a file whose bytes do not hash to `content_sha256` is in `mismatched`), `runSet({store, s, target, reps, phase, attempt, outDir, deploy})` (starts one deployment with the overlay through the `deploy` callback, runs `runRepro` per reproduction, writes `blockedRepro` receipts for the worktree-not-clean, mismatched, no-service, command-names-other-tests and start-failure cases, stops the deployment in `finally`, returns one `{id, evidence_id, receipt_sha256, oracle_sha256, heads, attempt, phase, class, reason, log_file}` per reproduction), and `expectFor(s, rep, {heads, attempt, phase, pass})`.
   - `create_impl_run` takes optional `repro_service` and stores `repro_container` from `resolveReproContainer`.
   - `startDeployment(s, target, params)` passes `params.overlay` through to `store.start` for the approved path only.
   - `record_lane_attest` becomes `async`. Order: load; parse the verdict and the REPRO blocks and run `storeRepros` on that pre-load copy (it writes the `.src` files); when `repro_container.on` and at least one reproduction was stored, `runSet` with phase `validate` on `implRuntimeTarget(pre, lane.id, lane.attest.snapshot)` and attempt `{lane, iter: lane.attest.iteration, attest_id: lane.attest.attempt_id, kind: "validate"}`; then reload, refuse with "lane changed while recording" if the lane's status, head or `attest.attempt_id` changed (as `record_lane_iteration` does, `server/impl.mjs:4766`), and apply in one save the verdict, the same stored entries (same ids) and each run result: `confirmed` → `verified` with `verified_on: {sha, kind: "container", evidence_id}`; `refuted` → `rejected` with `reject_reason`; `unresolved` → `unresolved` with `unresolved_reason`; every result appended to `rep.runs[]`. The answer's `repros` lists each class.
   - `writeReprosFile` under `repro_container.on` sends only `verified` and `rejected` rows (never `proposed`, never `unresolved`). `storeRepros`'s "already a reproduction" set leaves out `unresolved` as it leaves out `rejected`.
   - `applyReproResults` under `repro_container.on` ignores a lane-iter `rejected` or could-not-run outcome for a reproduction a container run verified; only a container validation or `disposition_repro` changes its status.
   - Off (`repro_container` absent or `on: false`): every line above is skipped; behaviour is today's.
   - Acceptance condition: under D10 a proposed reproduction reaches lane-iter only as `verified` after a `confirmed` container run; otherwise as today.
   - Falsifying example: a proposed reproduction whose container run is refuted is still written into the executor's worktree.
   - Failure invariant: after `record_lane_attest` returns or throws, either every stored reproduction is `verified`, `rejected` or `unresolved` with a `runs[]` entry and a receipt, or (on throw) the run file is byte-identical to before; no deployment of this call is left running.
   - Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs` injects, in turn, a deployment start failure, an exec failure, a timeout and a tampered `.src`, checks each injection ran (the fake docker's call log), and keeps a control where every run is confirmed.

4. **Fix runs, the FIXED gate and merge runs.**
   Repo: repo
   Depends on: step 3
   Files: `plugins/spec-workflow/review-tracker/server/repro-container.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_lane_iteration :4740-4880, applyReproResults :4349-4393, the executor prompt's container section :4208-4216, record_lane_attest FIXED branch :5186-5194, reproMergeRows :4416-4443, reproMergeResults :4446-4466, record_wave_merge :5385-5445, retry_wave_verification :5363-5383, disposition_repro :6627-6673)
   - `repro-container.mjs` adds `creditFor(s, rep, expect, readReceipt)` (reads the receipt bytes of the latest matching `runs[]` entry and returns `creditProblem`'s answer) and `failureSection(entries)` (the executor-prompt text below).
   - `record_lane_iteration`, when `repro_container.on` and the task has `verified` reproductions: before the reload (as `autoRuntimeClaims` runs, `server/impl.mjs:4753`), `runSet` with phase `fix` on `implRuntimeTarget(pre, lane.id, r.head_sha)`, attempt `{lane, iter: r.iter, attempt_id: lane.attempt_id}`, `log_file` = `<lane out_dir>/repro-container-<id>.log`. After the reload: append each result to `runs[]`; `applyReproResults` sets `rep.passed` / `rep.last_run.passed` under the flag only from `creditFor(... pass)` on this head and attempt, never from the host row. A verified reproduction without a credited pass adds a `repro_failures` entry `{id, class, reason, evidence_id, log_file}` to the iteration's history row and makes the iteration failed (the lane goes back to `checking`, or `returned` at the cap), like `container_failures`. The next executor prompt gets a section "Reproductions that did not pass in the approved environment" with each entry and the redacted log's last 40 lines.
   - `record_lane_attest`, FIXED verdict, flag on: for every `verified` reproduction of the task, `creditFor` with expect = its claim, its `content_sha256`, the heads of `implRuntimeTarget(s, lane.id)`, the current attempt, the build's approved `environment_sha256`, phase `fix`, pass. Any problem → recorded as PARTIAL with `contradiction: "reproduction <id> has no credited container pass on <head>: <reason>"` (as the flag rule does, `server/impl.mjs:5180-5192`).
   - `record_wave_merge`, flag on: for the merge rows that name reproductions (`reproMergeRows`), after the host results, `runSet` with phase `merge` on `implRuntimeTarget(pre, null, expected)` and attempt `{wave: n, attempt_id: merge_assigned.attempt_id}`. In `reproMergeResults`, `rep.merge.passed` is true only when the host row passes and `creditFor(... phase merge, pass)` passes for this merge attempt; otherwise the row is recorded failed with `repro_class` and reason, so the wave merge records a failed check (retried by `retry_wave_verification`, whose new `merge_assigned.attempt_id` needs a new receipt, or turned into a task by `proposal_gate` `failed_check`).
   - A retired or superseded reproduction (`disposition_repro`) is neither a fix run nor a merge run; a superseding successor is.
   - Off: every line above is skipped.
   - Acceptance condition: under D10 a reproduction counts as passing at FIXED or at a merge only through a credited container receipt of the stored oracle on that revision and attempt.
   - Falsifying example: the executor weakens the reproduction file in its worktree so the host run passes; the lane is attested FIXED.
   - Failure invariant: an exception during a fix or merge run leaves no `rep.passed` or `rep.merge.passed` set by that call and no deployment of that call running.
   - Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs` injects a start failure, an exec failure and a receipt rewritten between the run and the FIXED attestation, checks each ran, and keeps a control that passes.

5. **Classes and open risks visible.**
   Repo: repo
   Depends on: step 4
   Files: `plugins/spec-workflow/review-tracker/server/repro-container.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/repro-open-risks.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (reproCounts :1270-1278, reproState :1280-1290, reproReportLines :1293-1305, impl_status :6411, writeReport :6912, close_impl_run)
   - `repro-container.mjs` adds `openRisks(s)`: one entry per `unresolved` reproduction `{kind: "unresolved", task, id, reason, evidence_id}` and one per not-kept note line in the attestation history (`history[].repros.notes`) `{kind: "not_kept", task, lane, attestation, note}`; an entry gets `citation` when the reproduction record or note object it comes from carries `cites` or `citation`.
   - `impl_status`: repro counts add `confirmed`, `refuted`, `unresolved` (by latest class), `container: {on, service, reason}` and the `open_risks` list.
   - `reproReportLines` shows each reproduction's class and last receipt id, and a section "Open risks" with every `openRisks` entry.
   - `close_impl_run`'s result carries `open_risks`. It never refuses a close because of them.
   - Acceptance condition: unresolved reproductions and not-kept blocks appear, one entry each, in `impl_status`, the report and the close result; refuted ones appear as rejected with class `refuted`.
   - Falsifying example: an unresolved reproduction missing from the close result.

6. **Docs and skill text.**
   Repo: repo
   Depends on: step 5
   Files: `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `docs/how-it-works.md`
   Builds on: `plugins/spec-workflow/review-tracker/README.md` (reproduction handoff and local deployment evidence sections), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (the reproduction handoff text), `docs/how-it-works.md`
   - Describe: container validation before any host run, stored-oracle fix and merge runs, the three classes, what makes a run unresolved, `repro_service`, which builds get it, workspace builds host-only, open risks, the tamper-evident limit (D3), and recovery (next iteration, `retry_wave_verification`).
   - No change to `test/skill-text.test.mjs`; it must still pass.
   - Acceptance condition: the three files state the behaviour above.
   - Falsifying example: the skill still says proposed reproductions are verified on the host before the executor runs, with no exception for D10 builds.

7. **One integrated scenario.**
   Repo: repo
   Depends on: step 5
   Files: `plugins/spec-workflow/review-tracker/test/repro-container-e2e.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`, `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker-vmap/docker`, `plugins/spec-workflow/review-tracker/test/helpers/verification-map-fixture.mjs`
   - One new-rules single-repo build through the real tools with the fake executor and the vmap fake docker (its exec really runs the snapshot's code): T-1 iteration 1, attester PARTIAL with one REPRO (a `node --test` file asserting `src/f.mjs` exports `2`); validation confirms it on the reviewed head; iteration 2's executor rewrites the reproduction file to assert `1` (host passes) and leaves `src/f.mjs` broken → the container fix run of the stored bytes fails and the iteration fails; iteration 3's executor restores the reproduction file to the stored bytes and fixes `src/f.mjs` to export `2` → host and container both pass, container pass credited; attester FIXED is recorded FIXED; the wave merge runs the reproduction on the merged head in the container and records it passed with its own receipt; `close_impl_run` lists no open risk.
   - Acceptance condition: the scenario ends with T-1 merged and the reproduction's three receipts (validate, fix, merge) credited.
   - Falsifying example: the scenario reaches FIXED at iteration 2.

## Critical files

- `server/repro-evidence.mjs` (new), `server/repro-container.mjs` (new), `server/orbstack.mjs`, `server/impl.mjs`.
- Tests: `test/repro-evidence.test.mjs`, `test/repro-store.test.mjs`, `test/repro-container-validate.test.mjs`, `test/repro-container-credit.test.mjs`, `test/repro-open-risks.test.mjs`, `test/repro-container-e2e.test.mjs` (all new). Git fixtures go under `os.tmpdir()` (`tmpRoot`).

## Reused utilities

- `checkResult`, `nonRunReason`, `infrastructureFailure`, `reportedTestFailure` (`bin/check-delta.mjs`): classification. `isTestPath` (`server/test-paths.mjs`): the command rule.
- `startDeployment`, `implRuntimeTarget`, `requiredEnvironment` (`server/impl.mjs`), `store.start` / `stop`, `redact`, the in-service `sha256sum` pattern (`server/orbstack.mjs`): deployments from the approved recipe.
- `test/helpers/realign.mjs` (`makeRepo`, `createNewRulesBuild`, `drivers`), `test/fixtures/fake-docker-vmap/docker` (runs exec in the snapshot; `control.exec` rules answer instead where a pin must not execute reviewer code), `test/helpers/verification-map-fixture.mjs`.
- `test/helpers/require-pins.mjs`: the pin gate of every AC row.
- Existing recovery: `retry_wave_verification`, `proposal_gate` `failed_check`, `disposition_repro`.

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-1.1,P-1.2,P-1.3,P-1.4,P-1.5 plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs` [behavioral_test] [new] |
| AC-2 | 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-2.1,P-2.2,P-2.3 plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs` [behavioral_test] [new] |
| AC-3 | 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-3.1,P-3.2,P-3.3,P-3.4,P-3.5,P-3.6 plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs` [behavioral_test] [new] |
| AC-4 | 3 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-4.1,P-4.2,P-4.3,P-4.4,P-4.5,P-4.6 plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs` [behavioral_test] [new] |
| AC-5 | 1 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-5.1,P-5.2,P-5.3,P-5.4,P-5.5,P-5.6,P-5.7,P-5.8 plugins/spec-workflow/review-tracker/test/repro-evidence.test.mjs` [behavioral_test] [new] |
| AC-6 | 7 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-6.1 plugins/spec-workflow/review-tracker/test/repro-container-e2e.test.mjs` [behavioral_test] [new] |
| AC-7 | 2 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-7.1,P-7.2,P-7.3,P-7.4,P-7.5,P-7.6,P-7.7 plugins/spec-workflow/review-tracker/test/repro-store.test.mjs` [behavioral_test] [new] |
| AC-8 | 3, 5 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-8.1,P-8.2,P-8.3,P-8.4 plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs plugins/spec-workflow/review-tracker/test/repro-open-risks.test.mjs` [behavioral_test] [new] |
| AC-9 | 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-9.1,P-9.2,P-9.3,P-9.4 plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs` [behavioral_test] [new] |
| AC-10 | 5 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-10.1,P-10.2,P-10.3,P-10.4 plugins/spec-workflow/review-tracker/test/repro-open-risks.test.mjs` [behavioral_test] [new] |
| AC-11 | 3 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-11.1,P-11.2,P-11.3 plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs` [behavioral_test] [new] |

## Pins

TAP fixtures below are complete `node --test --test-reporter=tap` transcripts: `FAIL1` = `not ok 1 - r` … `1..1`, `# tests 1`, `# pass 0`, `# fail 1`; `PASS1` = `ok 1 - r` … `1..1`, `# tests 1`, `# pass 1`, `# fail 0`.

- P-1.1 validation, fix and merge receipts of one reproduction have `source.heads` equal to, in turn, the reviewed head, the lane head of that iteration and the merged head, and each has `environment_sha256` equal to the build's approved hash
- P-1.2 after the recipe file is re-approved with other content, a fix run is not credited (`creditFor` names the environment) and the iteration fails with a `repro_failures` entry
- P-1.3 a credited pass receipt from lane head A does not credit the reproduction after the lane's head moves to B (FIXED on B is recorded PARTIAL)
- P-1.4 with the deployment unable to start (fake docker `up` fails), the fix run writes a receipt with `outcome: "blocked"`, `repro.class: "unresolved"`, the requested heads and the reason; `rep.passed` stays null and the iteration fails
- P-1.5 the lane worktree has an uncommitted change to a tracked file at the same HEAD: the fix run is `unresolved` ("worktree not clean"), never runs the command (fake docker call log), and is not credited
- P-2.1 the executor rewrites the reproduction file in its worktree to an assertion that passes while `src/f.mjs` is still broken: the host row passes, the container fix run of the stored bytes is `failed`, the iteration is failed and the lane does not reach `attesting`
- P-2.2 the stored `.src` is changed after validation: the next fix run is `unresolved` ("stored bytes do not match content_sha256") with a blocked receipt, the iteration fails and the lane does not reach `attesting`
- P-2.3 two triggers, each a separate case: (a) the executor deletes the reproduction file and adds its path to `.gitignore`; lane-iter reports it rejected; the reproduction's status stays `verified`, the container fix run of the stored bytes fails, and the iteration fails; (b) a fresh lane whose worktree lacks the file while the stored `.src` is unreadable (mode 000); lane-iter reports it rejected; the status stays `verified`, the fix run is `unresolved` with a blocked receipt, and the iteration fails
- P-3.1 a hand-written `E-<32 hex>.json` with `outcome: "verified"`, `repro.class: "passed"` and correct fields, not recorded in `runs[]`, gives no credit: FIXED is recorded PARTIAL
- P-3.2 a real passing receipt of reproduction R-1 copied over the receipt file of R-2's run gives no credit to R-2 (hash and claim mismatch)
- P-3.3 after a passing iteration, one byte of its passing receipt is changed (whitespace added); FIXED is then recorded PARTIAL naming the hash mismatch; the control (receipt untouched) is recorded FIXED
- P-3.4 a passing receipt of iteration 2 does not credit iteration 3 of the same lane (attempt mismatch), and the control (the iteration's own receipt, untouched) is credited; the same two cases also through `creditFor` imported from `server/repro-container.mjs` and called directly
- P-3.5 the merge receipt of a passing container merge run is altered before `record_wave_merge` reads it: the reproduction's merge row is recorded failed
- P-3.6 after a failed merge row, `retry_wave_verification` on the same head creates a new merge attempt; the earlier attempt's passing receipt does not credit it, and the new attempt's own run does
- P-4.1 the proposed reproduction's container validation run on the reviewed head classifies `confirmed` and only then does `repros.json` for the next iteration list it as `verified`; on a D10 build `repros.json` never lists a `proposed` row
- P-4.2 a proposed reproduction whose code would write `$HOME/repro-marker`, with the container run answered by a `control.exec` rule as refuted (PASS1, exit 0): status `rejected`; after the next lane iteration no `repro-marker` file exists in the test's HOME, the lane worktree has no copy of the file, and the fake docker log shows no `sh -c` actually executed
- P-4.3 the same with the deployment unable to start: status `unresolved`, a blocked receipt, never in `repros.json`, no marker file
- P-4.5 the test imports `server/repro-container.mjs` and calls its exports directly: `resolveReproContainer` gives `{on: true}` for a single-repo rules-2 build with handoff on, `{on: false}` with a workspace reason for a workspace build and with a handoff reason for `repro_handoff: false`; `overlayFor` lists a reproduction whose `content_file` bytes do not hash to `content_sha256` under `mismatched` and leaves it out of `overlay`; `runSet` with a recording stub store and `deploy` callback, given two reproductions, calls `deploy` once with both overlay entries, `runRepro` twice, `stop` once, and returns two results carrying the stub's `evidence_id` and `receipt_sha256`; `expectFor` returns the claim, `content_sha256`, heads, attempt and phase it was given, and the build's approved `environment_sha256`; `creditFor` (step 4) and `openRisks` (step 5) are covered by P-3.4 and P-10.4 calling them directly
- P-4.6 neither `server/repro-evidence.mjs` nor `server/repro-container.mjs` imports `node:child_process` or `child_process` (every container call goes through the store)
- P-4.4 a proposed reproduction whose CMD also names an existing passing test file is `unresolved` ("command names other test files") and never sent to lane-iter
- P-5.1 `classifyRun` gives `unresolved` for: timed out; exit 126; exit 127; exit 137; output `# tests 0` with exit 0; output `0 passing` with exit 0; an infrastructure-failure output with exit 1; exit 1 with no failure line
- P-5.2 `classifyRun` phase `validate`: FAIL1 with exit 1 → `confirmed`; PASS1 with exit 0 → `refuted`; the truncated `not ok 1 - r` with `# tests 1` only, exit 1 → `unresolved`
- P-5.3 `classifyRun` phase `fix`: PASS1 with exit 0 → `passed`; FAIL1 with exit 1 → `failed`; PASS1 with exit 1 → `unresolved`
- P-5.4 `creditProblem` returns a reason for: no record; record with no receipt bytes; bytes whose sha256 differs; a receipt with `repro.class: "failed"` when `expect.pass`; a receipt with `outcome: "blocked"`; and `null` for the matching passing receipt
- P-5.5 `creditProblem` returns a reason when any one of `claim`, `repro.oracle_sha256`, `repro.attempt`, `source.heads`, `environment_sha256`, `repro.phase` differs from `expect`
- P-5.6 `creditProblem` returns a reason for a digest-matched receipt (record updated to its hash) with any one of the `RECEIPT_TOP_KEYS` or `RECEIPT_REPRO_KEYS` removed, one case per key, plus the nested cases: only `source.heads` removed; only `repro.attempt.attest_id` removed from a validation receipt; only `repro.attempt.attempt_id` removed from a fix receipt
- P-5.7 `cmdProblem`: `node --test t/r.test.mjs` with file `t/r.test.mjs` → null; `node --test ./t/r.test.mjs` → null; `node --test t/r.test.mjs t/other.test.mjs` → a reason; `node --test t/r.test.mjs t/helper.mjs` where `t/helper.mjs` exists but matches no test convention → a reason
- P-5.8 every S05 test file named in the AC table that exists defines no `describe(` / `suite(` call whose name starts with `P-`, and every pin id in its AC row appears in exactly one `test(` name
- P-6.1 the integrated scenario of step 7: iteration 2 fails on the container run although its host rows pass, iteration 3 is attested FIXED, the wave merge records the reproduction passed with its own merge receipt, and the reproduction holds three credited receipts (validate, fix, merge) and no open risk
- P-7.1 a `runRepro` receipt has `claim`, `repro.task`, `repro.id`, `repro.oracle_path`, `repro.oracle_sha256`, `environment_sha256`, `source.heads`, `repro.attempt`, `repro.phase`, `repro.class`, `repro.executed` equal to the values passed and observed, and the returned `receipt_sha256` equals the sha256 of the file's bytes
- P-7.2 with the snapshot holding a passing file at the oracle path and the overlay holding a failing one, `runRepro` phase `fix` returns `failed` (the overlay bytes ran)
- P-7.3 `start` refuses overlay paths `../x`, `/abs`, `.git/x` and `a/.spec-ralph/b`, and records `overlay` sha256s in `deployment.json` for a valid one
- P-7.4 `runRepro` throws and writes nothing when the deployment's recorded overlay sha256 for the oracle path differs from `oracle.sha256`; a written receipt holds no stdout or stderr text
- P-7.5 a `control.exec` rule makes the service's `sha256sum -- <oracle_path>` report another hash: `runRepro` writes an `unresolved` receipt and the command is not executed
- P-7.6 `blockedRepro` writes a receipt with every `RECEIPT_TOP_KEYS` and `RECEIPT_REPRO_KEYS` key, `outcome: "blocked"`, `repro.class: "unresolved"` and the requested heads, and returns the sha256 of its bytes
- P-7.7 a run whose output prints the value of a secret environment entry of the recipe's Compose model: the value is absent from `log_file`
- P-8.1 one validation of three proposed reproductions (FAIL1 exit 1; PASS1 exit 0; `# tests 0` exit 0) records `verified` / `confirmed`, `rejected` / `refuted`, `unresolved` / `unresolved`, each with its own receipt whose `repro.class` and `claim` match the reproduction
- P-8.2 the next iteration's `repros.json` lists only the `verified` one as a check and the `rejected` one as prose; the `unresolved` one is in neither
- P-8.3 `impl_status` reports `confirmed: 1, refuted: 1, unresolved: 1` and the report shows each class
- P-8.4 one `record_lane_attest` whose attester output carries two REPRO blocks, on a D10 build, leaves exactly two reproductions on the task (R-1 and R-2), each with exactly one `runs[]` entry whose `evidence_id` names an existing receipt
- P-9.1 a confirmed reproduction is a check of the next iteration (it appears in lane-iter's kept checks), and the executor prompt names it
- P-9.2 `disposition_repro` retires a confirmed reproduction and it is then neither a fix run nor a merge run
- P-9.3 a passed reproduction whose lane merges is a merge row and its merge result needs both the host row and a credited container merge run; with the container merge run failing, the wave merge records the row failed
- P-9.4 `disposition_repro` supersedes confirmed R-1 with confirmed successor R-2: only R-2 is a fix run and a merge run afterwards
- P-10.1 an `unresolved` reproduction and an attestation with two not-kept blocks give three `open_risks` entries (one per reproduction or note line, each with task and reason) in `impl_status`, the report's "Open risks" and `close_impl_run`'s `open_risks`
- P-10.2 `close_impl_run` with an open risk listed still closes `complete` when everything else allows it
- P-10.3 a reproduction record carrying `cites: "AC-2: ..."` that ends `unresolved` shows that citation in all three places; a not-kept note object `{note: "R-3 not kept: ...", cites: "STAKES: ..."}` in an attestation's history shows, in all three places, one entry with that note's task, lane, attestation and note text and that citation; the same records without `cites` show no citation field
- P-10.4 `openRisks` called directly on a run state holding one `unresolved` reproduction and one attestation note returns two entries with `kind` `unresolved` and `not_kept`
- P-11.1 a build created with `repro_handoff: false` parses no REPRO block, stores no reproduction and starts no reproduction deployment
- P-11.2 a workspace (multi-repo) build records `repro_container: {on: false, reason}` naming workspace builds; a single-repo build whose recipe lists two services, with no `repro_service` and no runtime checks, records `on: true, service: null`, and its proposed reproduction is `unresolved` ("no reproduction service") and never in `repros.json`; `repro_service` naming an unlisted service is refused at creation
- P-11.3 a new-rules build whose saved tracker.json has `repro_container` removed (a pre-change build): its proposed reproduction goes to lane-iter as `proposed` (host validation), its kept one runs as a host check and a host merge row, and no reproduction deployment starts

## Verification

- `node --test plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs plugins/spec-workflow/review-tracker/test/repro-disposition.test.mjs plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs plugins/spec-workflow/review-tracker/test/claim-check-ceiling.test.mjs plugins/spec-workflow/review-tracker/test/skill-text.test.mjs plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs` [regression_check] [existing]: the host handoff, claim checks, container-failed iterations, skill text and the frozen spawn-site list are unchanged.
- `node plugins/spec-workflow/review-tracker/test/repro-handoff.mjs` [regression_check] [existing]: the legacy-rules reproduction handoff suite.

## Checks covered by the AC table

Not a Verification command (the files are created by the build, so there is no base result): `node --test plugins/spec-workflow/review-tracker/test/repro-evidence.test.mjs plugins/spec-workflow/review-tracker/test/repro-store.test.mjs plugins/spec-workflow/review-tracker/test/repro-container-validate.test.mjs plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs plugins/spec-workflow/review-tracker/test/repro-open-risks.test.mjs plugins/spec-workflow/review-tracker/test/repro-container-e2e.test.mjs` [regression_check] [new].

## Receipts (run once, by hand)

- Live OrbStack run of the step 7 scenario against the real approved recipe of this clone, after the build closes, kept in `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s05/evidence/live/`: the three receipts, their recorded `receipt_sha256` and `git rev-parse` of each revision.

## Protected paths

- `plugins/spec-workflow/review-tracker/test/repro-handoff.mjs`
- `plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs`
- `plugins/spec-workflow/review-tracker/test/repro-disposition.test.mjs`
- `plugins/spec-workflow/review-tracker/test/repro-merge-*.test.mjs`
- `plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs`
- `plugins/spec-workflow/review-tracker/test/approved-deployment*.test.mjs`
- `plugins/spec-workflow/review-tracker/test/skill-text.test.mjs`
- `plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs`
- `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker/docker`
- `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker-vmap/docker`
- `plugins/spec-workflow/review-tracker/server/verification-*.mjs`
- `plugins/spec-workflow/review-tracker/bin/verify-map.mjs`
- `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`
- `.claude/specs/s05-evidence-runner.md`
- `.claude/specs/s05-evidence-runner.plan.md`
