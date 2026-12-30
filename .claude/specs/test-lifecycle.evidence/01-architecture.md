# How spec-workflow makes, requires, protects and runs tests

Worktree at `b8d4f686` (plugin 0.50.0, tracker 1.49.0). Paths are relative to `plugins/spec-workflow/` unless they start with `docs/`. `RT/` = `review-tracker/`. **V** = VERIFIED (lines read; where a long line was read truncated, only the visible part is claimed). **H** = HYPOTHESIS. No test was run and no tracker run started. Two parser probes (node, scratch folder) checked the pin-line behaviour in section 7.

## 1. Where new tests are explicitly required

| Source | What it asks | Evidence |
|---|---|---|
| Executor prompt, every lane | "New behaviour gets a test that fails without your change"; "A bug fix starts with a test that reproduces the bug" | `RT/server/impl.mjs:7308-7314` V |
| Task with no check | "Add a test that fails without your change... or say why no test is possible". Gate-finding task without a check: "Start with a test that reproduces the finding" | `RT/server/impl.mjs:7283-7288` V |
| Attester on that task | No test and no reason given means PARTIAL | `RT/server/impl.mjs:9333` V |
| Lane baseline | A check that already passes: "Add or extend a test that fails without your change" | `RT/bin/lane-iter.mjs:781-798` V |
| `[new]` check naming absent files | Executor must create them; the check fails until they exist | `RT/bin/lane-iter.mjs:700-703`, `:791-796`, `:1928-1940` V |
| Plan authoring | The delivering step creates the named test files; every AC has pins or `no test:`; every pin has `Wrong answer:` or `no twin:` | `skills/spec-ralplan/SKILL.md:53-55`, `:74` V |
| Plan lint | Warns when a test-running check has no pin and no `no test:` | `RT/server/impl.mjs:1496-1497` V |
| Plan review | A pin whose wrong answer the check would accept, or an unjustified `no twin:`, is must-fix with `coverage: true` | `RT/server/prompts.mjs:130-135` V |
| Must-fail twins | One JSON edit file per owed pin; the check must reject it, else "strengthen the test, not the twin" and the iteration fails | `RT/server/twins.mjs:88`, `:269-275`, `:289-322` V |
| Mutation survivors | "Add or strengthen a test so that it fails with this change", or claim equivalence (max 20%, confirmed by another model family) | `RT/server/mutation.mjs:122-133`, `:337-366` V |
| Wave gate | "REQUIRED COVERAGE... each pin needs a test on the merged head, and a pin without one is a finding" | `RT/server/impl.mjs:10788-10795`; `RT/server/prompts.mjs:434-437` V |
| Gate, multi-step criterion | Name the test that would reject the wrong answer | `RT/server/twins.mjs:325-328` V |
| Attester repro handoff | Up to 5 per attestation, each a complete **new** test file | `RT/server/impl.mjs:2126-2141`, `:1782-1783` V |
| Failed reproduction | Becomes a check of the task, then a merge check | `RT/bin/lane-iter.mjs:994-1089`; `RT/server/impl.mjs:7812-7840` V |

Plan format: a single-step criterion's check runs in the lane and at every merge; a multi-step one is a merge check (`docs/plan-format.md:161-162` V). No lane writes pin tests first (`docs/plan-format.md:178` V).

## 2. Where the workflow implicitly rewards unnecessary tests

1. **Surviving small change.** Only tests in the lane's own acceptance checks can catch it: `checksToRun` takes the lane's `behavioral_test` / `regression_check` commands (`RT/bin/mutation-run.mjs:38-41`), and those are `task.local_checks` (`RT/server/impl.mjs:8516`). V. A test elsewhere in the repo that would catch it is never run, so the prompt asks for a new or stronger one. Up to 20 changes and 10 minutes per green iteration (`RT/bin/mutation-select.mjs:110-132` V).
2. **`[new]` must fail on base.** A `[new]` check naming an existing test file that the step is meant to extend runs green on base (the extension does not exist yet), is recorded as `passed_on_base` "does not test the AC" (`RT/server/impl.mjs:8887-8895`), and the executor is told it "cannot prove your change" (`RT/bin/lane-iter.mjs:788`). V. It only records; it blocks nothing. Plan authors learn to name new files (H).
3. **`[existing]` checks get the same nudge.** `baselineSection` has no `behavior` filter, so a regression check that is meant to pass also produces "Add or extend a test" (`RT/bin/lane-iter.mjs:781-790` V), although the plan record excludes it (`RT/server/impl.mjs:8890` V).
4. **Edit ban vs extend rule.** "Never edit, weaken, skip, or delete an existing test... that this step does not name" (`RT/server/impl.mjs:7311`) sits in the same prompt as "Before you add a test, extend or replace one that covers the same behaviour" (`RT/server/prompts.mjs:163`, added at `RT/server/impl.mjs:7317`). V. Adding is likely the safer reading for an executor (H). Modified tests also raise flags the attester must answer (`RT/server/impl.mjs:9313-9317` V).
5. **One pin per behaviour, one wrong answer per pin, one gate test per pin** (section 1). Parametrised or shared coverage is allowed by the text but nothing says it satisfies several pins (H).
6. **New file per reproduction.** "A new file: never a path that already exists" (`RT/server/impl.mjs:2133`; enforced `RT/bin/lane-iter.mjs:1016-1021`). V. The attester cannot extend an existing test.
7. **Check strength table.** A weak check that is the only evidence for a routine behaviour is MAJOR (`RT/server/prompts.mjs:122-128` V). The gate discover lane still lists "Tests missing or weak" (`RT/server/prompts.mjs:446` V).

## 3. When existing coverage satisfies an obligation, and when it cannot

**Can:**
- Twins: any test in the check's report that passes unchanged and fails with the wrong answer counts, old or new (`RT/bin/twin-run.mjs:338`, `:457-481` V). A test new or skipped versus the control run does not.
- Gate required coverage: the lane names any test on the merged head (`RT/server/prompts.mjs:436` V).
- A task with no check: `No test: <reason>` when behaviour does not change (`RT/server/prompts.mjs:166` V).
- A regression or static check may pass on base (`RT/server/impl.mjs:9329` V).

**Cannot, though it should:**
- Mutation: coverage outside the step's checks is invisible (2.1).
- `[new]` AC check naming an existing test: `passed_on_base` as in 2.2. Three distinct states: `passed_on_base` = exit 0 on the run's base, tests ran, behaviour `new` (`RT/server/impl.mjs:8890-8894`). `vacuous_on_base` = exit 0 only because named files are absent (`:8899-8903`; harness fails it until they exist). A selector matching no test is `ran_no_test`, not a pass (`:8890`). V.
- There is no "extends" declaration in the plan format. The only occurrences are prose in TEST_DISCIPLINE and `baselineSection`; `parsePlan` reads `[new]` / `[existing]` only (`RT/server/impl.mjs:1415`; `skills/spec-ralplan/SKILL.md:379`). H for "no other handling", based on grep.
- Cycle health counts a pin as covered only if another test has the pin id **in its title**, or caught that pin's twin (`RT/bin/cycle-health.mjs:187-188` V). An equivalent existing test without the id does not count. A grep of `prompts.mjs`, `impl.mjs` and both skills found no instruction to put pin ids in test titles (H, grep-scoped).

## 4. Temporary checks against protections

- **Leftover files.** The harness commits every file left in the worktree (`git add -A`), excluding only caches, `node_modules`, `.coverage` and secrets (`RT/bin/lane-iter.mjs:36-42`, `:1593-1616`) V. The only defences are the prompt (`RT/server/prompts.mjs:165`) and the health audit's filename heuristic (`RT/bin/cycle-health.mjs:23`, `:239`) V. A temporary test the runner can load only inside the tree must be deleted by the agent.
- **Test-edit flags.** Changed hunks of existing tests are judged for removed assertions or skips; the attester must answer each, PROBLEM means not FIXED (`RT/server/impl.mjs:9313-9319` V). A test-removal (prune) task hits these and relies on the reviewer answering OK (`skills/spec-ralph/SKILL.md:347` V).
- **Check files.** A modified or deleted program script of a check is tamper unless the step names it (`RT/server/impl.mjs:1748-1757`). Deleting a named test file makes the `[new]` check a non-run (`RT/bin/lane-iter.mjs:1933-1940`). V.
- **Protected paths.** Any change fails unless the step names the file or `approve_protected_edit` records it (`RT/server/impl.mjs:1731-1778`, `:12612-12640`) V. A temporary file added under one also fails.
- **Stored repros.** Bytes are kept as `<output>/repros/T-n/R-n.src` (`RT/server/impl.mjs:7547`, `:7609`) and written back when a worktree lacks them (`RT/bin/lane-iter.mjs:1049-1064`). A deleted one fails the iteration (`:1274-1278`). Only `disposition_repro` retires or supersedes (`RT/server/impl.mjs:12580-12610`); a successor must be verified on the original reviewed source (`:1301-1310`). V.
- **Where evidence lives.** Lane logs: `<repo>/.spec-ralph/<run8>/lanes/L-n/iter-k/`, per iteration, with `twin-runs/` and `mutation-runs/` inside (`RT/server/impl.mjs:2757-2762`, `:8480`; `RT/bin/mutation-run.mjs:231`) V. Container receipts: `<state dir>/orbstack/<run>/E-*.json`, default `~/.local/state/review-tracker` (`RT/bin/review-tracker.sh:32-34`, `RT/server/orbstack.mjs:1068`, `:2006-2012`) V. Raw container output is not kept (`RT/server/orbstack.mjs:1341-1343` V).
- **How long.** No age-based deletion found by grep of `orbstack.mjs`, `impl.mjs`, `review-tracker.mjs`; `cleanup` stops deployments only (`RT/server/orbstack.mjs:1976-1983`). Retention is "until someone deletes the folder" (H). Worktrees are removed (`RT/server/impl.mjs:2822`, `:2854`).
- **Replay after removal.** Repros: yes, bytes, command and reviewed SHA are stored. Committed tests: yes from git while the commit is reachable (H: lane branch retention not checked). Twins and mutants: rows keep edits / original, replacement, line and file digest (`RT/server/mutation.mjs:57-61` V), so they can be re-applied by new code; no replay command exists for them (H). Container receipt replay is definition-based (`argv`), so it fails once the test file is gone (`RT/server/impl.mjs:3106-3129`, H for the failure). `check_replay` is campaign mode and unrelated (`RT/server/review-tracker.mjs:6666-6672` V).

## 5. Reviewer-created obligations; what 0.49.0 and 0.50.0 changed

**Permanent regression checks.** A gate finding with a check gets it as `local_checks` and `regression_check` (`RT/server/impl.mjs:11361-11363`, `:11417`). Once fixed it is appended to the run's `merge_checks` (`:4451-4459`) and runs at every later merge, never deferred (`RT/server/impl.mjs:103-110`). I found removal only through `replace_finding_check`, which swaps in a replacement (`:12997-12998`). V for those lines; H that no other path removes one.

**Sources:** plan review (wrong answers, strength table), attester (REPRO files, PARTIAL for no test, weak-check verdicts), gate verify/discover/attack. Any adopted CRITICAL or MAJOR gate finding becomes a task (`RT/server/impl.mjs:11253-11255`, `:11355-11368` V).

**0.49.0 (`dfb8ccfa`):** `TEST_DISCIPLINE` in every executor prompt, including the three self-report lines (`RT/server/prompts.mjs:159-169`); a per-wave health lane and `cycle-health.mjs` with collect / check / prune (`skills/spec-ralph/SKILL.md:339-348`). V (diff and current code).

**0.50.0 (`b8d4f686`):**
- Reviewer tests go by rule once the fix landed, unless a build check names the file, it alone covers a cited pin, or it alone catches a recorded change (`RT/bin/cycle-health.mjs:189-197`, `:252-258`).
- Gate findings about tests or wording are MINOR known issues (`RT/server/prompts.mjs:73-79`, `skills/spec-ralph/SKILL.md:205`).
- A check-less task needs a test only when behaviour changes (`RT/server/prompts.mjs:166`).
- Container claims with the same command share one run in a batch, pass or fail (`RT/server/orbstack.mjs:1733-1737`, `:1886`). V.

**Left open:**
- The test-finding downgrade is **prompt and skill text**, added to gate skeletons on `monotonic_gate` runs. The tracker does not apply it: a finding holds the gate alone if CRITICAL, protected, or MAJOR and not `test_hardening` and not (fix-locked and `coverage`) (`RT/server/review-tracker.mjs:3504-3507`). The orchestrator has to lower it, which the tracker accepts with `downgrade_evidence` (`:3616-3622`). Only `test_hardening`-only and fix-locked findings are capped by code (`RT/server/gate-model.mjs:294-308`). V. The rule does not reach plan review or the attester.
- Batch sharing of container claims covers one record only, keys on `timeout_sec` and `level` too, and excludes `artifact_path` and `baseline-delta` claims (`RT/server/orbstack.mjs:966-971`, `:1735-1736`).
- Neither commit changed `impl.mjs`, `lane-iter.mjs`, `mutation.mjs` or `twins.mjs`, so every "add a test" sentence in section 1 survives. `impl.mjs:7286` and `:7310` contradict or out-rank the conditional rule at `prompts.mjs:166`. V.
- Pins still must have a test each ("REQUIRED COVERAGE... rated as usual", `prompts.mjs:76`).
- Repros are still mandatory new files and permanent merge checks until an operator-approved retire. Pruning is never automatic, `--auto` included (`skills/spec-ralph/SKILL.md:346` V). With `--health off` only rule-marked reviewer tests are offered.
- `remove (temporary)` is parsed (`RT/bin/cycle-health.mjs:311-319`) but I saw no consumer of the `temporary` flag (H).

## 6. Execution map

"Host" = the operator's machine in a git worktree. "Container" = a deployment of the approved recipe. Default check limit is 600 s (`RT/server/impl.mjs:6278`, `RT/bin/lane-iter.mjs:1633`); the 5-minute budget is prompt text and a health flag only (`RT/server/prompts.mjs:160`, `:168`). V.

| # | What runs | Revision | Environment | Trigger | Limit | Result reused? | Evidence (V unless noted) |
|---|---|---|---|---|---|---|---|
| 1 | Plan lint: `grep`-style checks are executed | working tree | host | preview, preflight, create | 10 s | no | `RT/server/impl.mjs:954-975` |
| 2 | Preflight: setup, tools, deployment, Verification probes | base | temp worktree + container | `preflight_impl_run` | setup 900 s, tool 600 s, probe 120 s | identical probes within one preflight; container baselines adopted by the run | `RT/server/env-preflight.mjs:27-28`, `:375-381`; `impl.mjs:5552` |
| 2a | Agreed-rule baseline (a review rule with no earlier failure) | lane head before executor | host | repair task with an agreed check | 600 s | no | `lane-iter.mjs:1788-1803` |
| 3 | Lane setup | lane base | host | fresh lane, iteration 1 | 900 s | no (host) | `lane-iter.mjs:1744-1752`, `:1774-1785` |
| 4 | Base checks (all acceptance checks) | lane base | host | first run of a lane from wave base | 600 s | no | `impl.mjs:8673`; `lane-iter.mjs:1806-1821` |
| 5 | Stored repros before the executor | lane base + file | host (skipped when judged in container) | every iteration | 600 s | no | `lane-iter.mjs:994-1089` |
| 6 | Executor's own runs | uncommitted | host | agent's choice; told to run all checks | prompt 5 min; executor 1800 s | no, unrecorded except self-report | `impl.mjs:7281`; `prompts.mjs:167-169` |
| 7 | Acceptance checks | lane head | host | after commit | 600 s | no | `lane-iter.mjs:1928-1945` |
| 8 | Repro checks after | lane head | host | same | 600 s | no | `lane-iter.mjs:1947`, `:1266-1302` |
| 9 | Twins: **control, patched, confirm** per pin, serially | lane head, throwaway tree with own setup | host | all checks pass and twins owed | 600 s | no, not even control across pins with one command | `twin-run.mjs:457-481`, `:485-488` |
| 10 | Mutation: all test checks **before**, each change (retry on timeout), all **after** | lane head, throwaway tree | host | checks and twins pass | 20 changes / 10 min; per change min(limit, max(20 s, 4x)) | `before` times set limits; no verdict reuse across iterations | `mutation-run.mjs:21`, `:111-112`, `:166-169`; `mutation-select.mjs:110-132` |
| 11 | Iteration 2..5 | new or same head | host | rejection or failure | as above | **nothing**; a claim-only or twin-file-only iteration needs no commit and reruns everything | `lane-iter.mjs:1924-1975`; `impl.mjs:89`; `twins.mjs:315` |
| 12 | `rerun_lane_checks` | same head | host | infrastructure spoil | 600 s | replaces rows; reruns twins and mutation | `lane-iter.mjs:1703-1741`; `impl.mjs:12153-12165` |
| 13 | Container claims for the lane | lane head | container | `record_lane_iteration` after host checks, twins, mutation pass | claim 120 s default, ceiling 600 | receipt reused only for an identical `source`; identical commands share one run within the batch | `impl.mjs:8816-8818`, `:3131-3205`; `orbstack.mjs:966-971` |
| 14 | Container repros | reviewed head, lane head, merged head | container, one deployment **per repro** | record attest / iteration / merge | run's check limit | creditable per phase and attempt | `repro-container.mjs:42-90`; `docs/how-it-works.md:70` |
| 15 | Attester's own commands | lane head | host, read-only | attestation | none set by harness | not recorded | H (prompt implies, `impl.mjs:2140`) |
| 16 | Verification baseline | run base | host, `_merge` tree + setup | first merge only | 600 s | **stored on the run and reused** | `wave-merge.mjs:524-556`, `:719-745`; `impl.mjs:9904`, `:10296-10301` |
| 17 | Wave merge: setup, Verification, merge checks incl. repros, **every done task's local checks**, assumption and activated checks | merged head | host | every wave | 600 s; Verification 4 concurrent, rest serial | same command runs once **within** one merge only; none from lanes or earlier merges | `impl.mjs:9897`, `:9926-9933`; `wave-merge.mjs:61`, `:127-133`, `:583-595` |
| 18 | Merge attribution bisect (multi-repo) | wave bases | host | new Verification failure | 600 s | no | `wave-merge.mjs:619-660` |
| 19 | `retry_wave_verification` | same merged head | host | failed merge, 2 per wave | as 17 | deliberate repeat | `impl.mjs:9979` |
| 20 | Container claims at merge: every completed AC, row, manual item, unchecked step | merged head | container | `record_wave_merge`, host checks passing | as 13 | receipt per `source`; **re-proved every wave** | `impl.mjs:10054-10064`, `:10224` |
| 21 | Wave gate lanes' probes and receipts | merged head | host read-only / container | `open_wave_gate`; must-fix adoption | gate lane timeouts | `carries` keeps ledger **credit** across merges by changed paths; it sets status and skips no run | `obligations.mjs:106`, `:216`, `:404`; receipts never carry (`:402`) |
| 21a | Orchestrator-run `start_deployment` + `run_claim_check`: manual claims, F-NNN adoption receipts, `replace_finding_check` pairs, the prune task's receipt | base, lane or merged head | container | operator/skill steps | claim 120 s default | later targets replay a cited definition automatically | `impl.mjs:3091-3129`, `:12934`; `skills/spec-ralph/SKILL.md:347` |
| 22 | Health audit | merged head | none | each landed wave | n/a | runs no test; reads logs | `skills/spec-ralph/SKILL.md:339-344` |
| 23 | Closing | head | n/a | `close_impl_run` | n/a | checks recorded merge and receipts, runs nothing (description only) | `impl.mjs:13555-13557` |
| 24 | QA: verification maps, browser pass, plan receipts | merged head | container / browser | user-visible ACs; skipped unattended | n/a | no | `skills/spec-ralph/SKILL.md:393-399`, `:430` |
| 25 | After close: `/spec-guard` model checks and replay; `/spec-pr-review` repro deployments | given head | Java/Docker, container | operator | n/a | outside a build | `skills/spec-guard/SKILL.md`; H, not traced |

Gate-finding regression checks are inside row 17 (section 5). Each automatic container pass starts and stops its own deployment (`impl.mjs:3147`, `:3184`).

**Regression or baseline "tier".** `verificationTier` (static / behavioral / runtime, `verification-tier.mjs:5-24`) is stored on the lane attempt (`impl.mjs:8538-8543`); grep found no reader that skips a run, so it records only (H on absence). `adaptiveReviewReason` and the light gate change which review lanes run, not which tests (`impl.mjs:10673-10690`). V. The base-side tiers that do run are rows 4 and 16.

Rough count (an upper bound: a failed check stops before twins and mutation) for one step with one check and P pins with twins (`twins` is on when the plan names wrong answers, `impl.mjs:6096`), green on the first try, mutation judging M changes: host executions = 1 base + 1 head + 3P twins + (1 + M + 1) mutation + 1 per later merge of the wave and every following wave, plus container runs at iteration and at each merge. With P = 4, M = 20 that is about 36 host runs of one command before its first merge (arithmetic from rows 4-17, V for the loop structure, H for typical P and M).

### Reuse candidates

**A. Same revision, same command (no evidence rule changes):**

| Runs | Condition | Note |
|---|---|---|
| Twin control for pins 1..P with one command | same throwaway tree, head, env | saves P-1 runs |
| Twin control and mutation `before` | same head and command; two throwaway trees, same setup | |
| Lane head check (row 7) and a control | row 7 would have to ask for the per-test report that `runWithReport` asks for; `SPEC_RALPH_QA_DIR` differs | |
| Iteration with no commit | identical head | not for `rerun_lane_checks`, where the rerun is the point |
| Lane base check and Verification baseline at the same base SHA | only when the commands match | |

Twin `confirm` and mutation `after` also repeat the same run, but they are the anti-flake repeats: keep them.

**B. Different commit, same content (needs the revision rule restated):**

| Runs | Condition |
|---|---|
| Lane head check and merge check | merged tree equals the lane head tree (one lane on an unchanged base); `--no-ff` gives a new commit SHA |
| Container receipts, lane head and merge | `source` carries commit heads, so never equal today |
| Merge wave N local checks and wave N+1 | inputs unchanged; needs a dependency set |

B collides with a protection in section 8: a result credited to a revision other than the one it ran against is a gate defect (`prompts.mjs:33`, `:69`, `:127`). It also has a recorded decision. Evidence-ledger D7 lets merge rows carry when no later merge touched the dependency set, and was amended: "a receipt never carries; its entry always takes the head rule" (`.claude/specs/evidence-ledger.md:42`; code `obligations.mjs:402`). V. A spec that wants B must define content identity (tree plus environment) as the revision, and reopen D7 for receipts.

**Identity the code already computes:**
- Revision: `head_sha` / `base_sha` on rows (`check-delta.mjs:1616`); `snapshot` returns `{heads, digest}`; `digest` hashes per-repo file names, modes and bytes of tracked and unignored files (`.git`, `.spec-ralph`, `review-run` skipped) and does **not** include commit ids; `heads` does (`orbstack.mjs:91-166`). V. So `digest` is already a content key; receipts miss only because they compare `{heads, digest}` whole.
- Environment: `environmentReceipt` = toolchain, executables, PATH, setup commands, dependency and lockfile hashes, as `fingerprint` and `toolchain_fingerprint` (`check-delta.mjs:549-600`); recipe `environment_sha256` and image vector (`orbstack.mjs:966-971`). V.
- Command: merge `runKey` (cmd + bound files) `wave-merge.mjs:61`; `proofBatchKey` `orbstack.mjs:966`; `stepCacheKey` `runtime-proof-batch.mjs:272-281`; preflight key `env-preflight.mjs:378`.
- Dependencies: `setupCacheKey` (recipe, setup commands, PATH, platform, head, content hash, lockfiles) `orbstack.mjs:286-300`; changed paths and dependency sets `obligations.mjs:106`.
- Test and mutant identity: `content_sha256` of repros, twin `file_sha256`, mutant `file_sha256`.

**Missing from host-check keys:** a content digest (host rows are keyed by commit SHA only; no `^{tree}` use outside study tooling), and check-visible variables. `SPEC_RALPH_CHANGED_FILES` differs between base and head and a check may select tests from it (`lane-iter.mjs:1680`, `:1926`), so a reuse key must include the changed-file list's digest, plus port and QA dir if the command reads them. V.

## 7. Mechanisms that could carry a retention decision

| Mechanism | Parser / entry point | Unknown field today |
|---|---|---|
| Plan `## Pins` | `parsePins` / `addPinsOfSection` `impl.mjs:1012-1071`; `readPinTwins` `contract.mjs:561`; `pinLines` `contract.mjs:638`; `pinCitations` `contract.mjs:385` | depends on position, below |
| AC trace table tags | `parsePlan` `impl.mjs:1319`; `checkKindOf` `:1072`; `[new]`/`[existing]` in the same function | unknown `[tag]` ignored silently |
| New plan `##` section | `sectionByPrefix` in `parsePlan` | ignored silently |
| Contract blocks (spec) | `parseSpecContracts` `contract.mjs:157`; `ALLOWED_KEYS` `:14` | **rejected**: "unknown key" `:207` (assumptions `:302`) |
| Obligations | derived in `obligations.mjs:453`; no authored input | n/a (would need code) |
| Repro retirement | `disposition_repro` `impl.mjs:12580-12610`, stores `{prior_status, reason, decision_ref, successor_id, at}` | extra args **accepted and dropped** (`schema.mjs:4`) |
| `route_wave` candidate `operator_decision` | `impl.mjs:6926`; used by prune (`cycle-health.mjs:393`) | extra properties accepted (`schema.mjs:4`); storage of extras not checked (H) |
| Known issues | `record_build_known_issue` `impl.mjs:13045`; row test `knownIssuePresent` `:1312` needs `\| id \| ... \|` | extra cells ignored |
| Cycle-health answer rows | `readAnswer` / `answerProblems` `cycle-health.mjs:311-350` | unknown verdict: row not read, then "has no row" (`check` exits 1); nothing is persisted to `tracker.json` |
| Review findings | `review-tracker.mjs:3458-3468` | booleans type-checked; other fields not checked here (H) |

**Leading bracket (the natural syntax).** `[retention: x] [AC-1.E1]` loses the citations, because `CITE_BRACKET_RE` is anchored at the start (`contract.mjs:21`): the clause comes out `unmapped` and `contract-check` blocks. `[AC-1.E1] [retention: x]` keeps them, and the tag stays in the pin text. V (probe).

**Unknown line under a pin** (probe plus `contract.mjs:561-640`, V):

| Where `Retention: temporary` sits | Result |
|---|---|
| indented line before `Wrong answer:` | silently appended to the **pin text** |
| indented line after it, same column | silently appended to the **wrong answer** |
| `- Retention:` list item before | silently ignored |
| list item after | `twin_problems`: "cannot read the line"; `contract-check` fails |
| `[retention: x]` or `[temporary]` on the pin line after any citation bracket | stays in pin text |

So a retention field must be added to these parsers explicitly; older trackers will corrupt pin or wrong-answer text rather than warn. `parsePlan` and `contract.mjs` each read pins, so both need it.

## 8. Protections that must stay

| Protection | Enforced at |
|---|---|
| A test check that ran no test is not a pass; cached Go results do not count | `check-delta.mjs:1616-1640` |
| `[new]` check with absent named files is a non-run | `lane-iter.mjs:700-703`, `:1928-1940` |
| Twin must fail by assertion, pass unchanged, and pass again | `twin-run.mjs:338`, `:457-481` |
| Mutation "caught" is void if the unchanged code no longer passes | `mutation-run.mjs:166-169` |
| Test-edit flags and attester test integrity | `impl.mjs:9313-9333`; `jev-integrity.mjs:155` |
| Tamper: check scripts, protected paths, frozen references, append-only corpus | `impl.mjs:1731-1778` |
| Deleted or swapped repro fails; successor must be verified on original source | `lane-iter.mjs:902`, `:1266-1302`; `impl.mjs:1301-1310` |
| Pruning may not remove the last catcher, a plan-named test, or empty a check's file; merge target must survive | `cycle-health.mjs:252-258`, `:321-350` |
| Hand-over that would leave an open test unrun is refused | `impl.mjs:5042-5070` |
| Receipts bound to source and approved recipe; no cross-revision credit (receipts never carry) | `impl.mjs:3005`, `:3091-3105`; `orbstack.mjs:2006-2012` |
| Merge of moved or unverified lane heads refused; merged head checked | `impl.mjs:9870-9895` |
| Test-hardening findings capped and never gate defects | `review-tracker.mjs:3468` |

Weak spot: pruning rules live in a CLI that only prints calls; `disposition_repro` itself does not apply them (`impl.mjs:12590-12610`). V.

## 9. What is recorded per run

| Wish | Status | Where / derivation |
|---|---|---|
| Tests added | derivable | `test_files_changed` file lists (`lane-iter.mjs:757-779`); names only in health `evidence.json` for tests seen in twin or mutation reports (`cycle-health.mjs:154`). Lane's `Tests added:` line is checked for presence only (`:218`) |
| Tests removed | derivable | deleted **files** only; single-test removals need a diff |
| Retained, with reason | missing | health answer is a file; `keep` rows are not persisted |
| Rejected, with reason | partial | repro `reject_reason`, `repro_notes`, `retirement`; prune tasks carry `operator_decision`; operator's "keep" is not stored |
| Test LOC | derivable | `linesOf` from git (`cycle-health.mjs:80-83`), written to `health/`, not `tracker.json` |
| Duration by stage | partial | executor timestamps in `result.json`, `ready-time.mjs` worker/ready split, mutation `took_sec`, some receipt `duration_ms`. Host check rows have **no duration** (`runGroup` returns exit and timeout, `lane-iter.mjs:301`); health reads log birth/mtime (`cycle-health.mjs:37-38`) |
| Run frequency | derivable, lossy | rows in lane history and merge results plus log files; executor and attester runs invisible |
| Mutation results | recorded | lane history rows (`mutation.mjs:57-61`, `:110-120`); failing test names mostly in `result.json` |
| Unique faults | derivable | `only_catch` in health evidence, sampled changes only |
| Inference cost | derivable | `SPEC_FLOW_TELEMETRY` in stderr (claude, codex, agy companions); aggregated only by experiment export (`experiment.mjs:353-422`); reported cost can be null |
| Model and effort | recorded | `lane.attempts[].execution` (`impl.mjs:8588`), companion headers |
| Workflow version | recorded | `server_version` (`impl.mjs:5827`); plugin version hashed into experiment captures (`experiment.mjs:20`) |
| Receipts | recorded | state dir, per claim |

## Root causes, ranked

1. **Test-adding obligations stack, and none is discharged by existing coverage by default.** Plan files, pins, four executor-prompt sentences, baseline nudge, gate-finding start rule; the one "extend" sentence collides with the edit ban (2.2-2.4, section 1). Sure of the mechanism: high. Share of bloat: medium.
2. **Every merge re-runs everything landed so far**, host and container, Verification and repros included (rows 17, 20). Cost grows with waves times landed tasks. High.
3. **Per-iteration multiplication with no memo:** 1 + 3P + up to 22 runs, repeated on each further iteration that gets that far (cap 5), even with no commit (rows 7-11); an upper bound. High; size depends on P and check time (not measured).
4. **Mutation sees only the step's own checks**, and a survivor is a failure whose first remedy is a test (2.1). High for mechanism, medium for share.
5. **Reviewer tests are born permanent:** new file, lane check, merge check each wave; removal needs a health pass, operator approval and a lane (sections 4, 5). 0.50.0 improved the decision, not the default. High.
6. **Retention is opt-out and name-based.** A plan id in a title means keep; "covered" needs an id nothing asks for; no decision is recorded (sections 3, 9). Medium.
7. **Review rewards strictness at plan and attest time.** Weak check MAJOR, wrong answer per pin, one test per pin; the 0.50.0 brake covers the gate only, and the tracker does not apply it (section 5). Medium.
8. **Nothing measures the cost while building.** No duration, test count or LOC in the run; the 5-minute budget is advisory against a 600 s limit (sections 6, 9). High that it is missing, low that it is a direct cause.

## Surprises

- "Extend or replace an existing test" and "never edit an existing test this step does not name" are in the same prompt.
- A `[new]` check that names an existing file is reported as a plan defect even when extending it is the plan.
- A one-lane wave produces the same tree as the lane head and is still fully re-proved, because identity includes commit ids.
- "Findings about tests open no work" holds only if the orchestrator downgrades them; the tracker does not.
- A retention tag placed before a pin's citation bracket silently drops the citations.
- Twins run their control once per pin, not once per command.
- `carries` sounds like reuse; it carries credit, not execution.
- The health audit is one paid lane per wave that never changes a test by itself.
- A new line under a pin is not rejected: it silently changes the pin or the wrong answer.

## Could not verify

- Real frequencies, durations or bloat ratios: no run data was read.
- `.claude/specs/failure-fixes.md` does not exist (only `failure-fixes.evidence/`). A grep of the other five named specs for retention or test-removal wording returned nothing; they were not read in full.
- Rows 15, 23 and 25 of the execution map; lane branch retention after close; `jev-integrity.mjs`, `gate-model.mjs`, `experiment.mjs` and `reference-oracle.mjs` were only sampled or not read; `reference-oracle` property runs are a further executor of checks I did not trace.
- `docs/how-it-works.md`, `docs/experiments.md` and `docs/plan-format.md` were searched, not read through.
