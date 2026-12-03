# Plan: S03 Reusable application verification maps
> Status: APPROVED by user on 2026-11-30

Spec: `.claude/specs/s03-verification-maps.md` (APPROVED by user on 2026-11-30). All five defaults in its Unconfirmed assumptions were approved as written.

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | `program/s03-verification-maps` (session brief's pinned base; equals `origin/main`, 0 ahead / 0 behind) | `510b1c9d1192236dc29383ac121e2623e989f67b` |

## Context

A repo's approved environment recipe starts services and nothing more. Every build re-derives how to drive the application, claim by claim (`runtime.checks` in `create_impl_run`). This plan adds a separate, independently approved **verification map**:

- `<repo>/.spec-ralph/verification/manifest.json` (schema v1, git-excluded like the recipe) holds a feature inventory and, per feature, Launch, Doctor, Drive, Evidence, Cleanup and Helpers.
- A standalone runner executes one feature end to end against a deployment of the approved recipe. It writes an execution record and an evidence bundle and classifies the outcome: `pass`, `environment_blocked`, `instance_mismatch`, `procedure_drift`, `product_defect` or `unclassified`.
- A feature is credited only by a passing run of its exact hash.

The runner reuses the env preflight's pattern: a temporary detached worktree at a revision, `deploymentStore` with its own `i-<uuid>` id, `store.check` receipts, and `store.stop` (`server/env-preflight.mjs:104-227`). No tracker tool, tracker state machine, recipe schema or shared file changes. S05 integrates maps with the tracker later. It consumes `docs/verification-maps.md`, which step 9 writes.

Limits carried from the spec's Project state:
- No change to `server/impl.mjs`, `server/review-tracker.mjs`, `server/environment.mjs`, `server/orbstack.mjs` or `server/env-preflight.mjs`.
- No change to `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `test/helpers/realign.mjs`, `test/fixtures/fake-docker/docker`, `docs/development.md`, `docs/how-it-works.md` or version and release pins.

New test files are picked up by the `node-tests.sh` glob (`test/node-tests.sh:7`). Schema v1 is single-repo: a workspace manifest is refused with "verification maps are single-repo in schema v1". This is a stated limit for S05 to lift, not a feature of this plan.

Interfaces fixed here (every step uses these names):

- **Paths.** `MAP_DIR = ".spec-ralph/verification"`, `MAP_FILE = "manifest.json"`. Map state lives at `<stateDir>/verification-maps/<sha256 of recipeRoot(repo)>/`. Under it: `credit.json`, `executions/<execution_id>.json` and `evidence/<execution_id>/` (artifacts plus `bundle.json`). Receipts stay where `store.check` writes them: `<stateDir>/orbstack/<execution_id>/E-*.json`.
- **Manifest v1.**
  - Top level: `{schema_version: 1, features: [feature+]}`.
  - Feature: `{id: /^[a-z0-9][a-z0-9-]{0,63}$/, title, covers: [string+], source_paths: [repo-relative+], procedure_doc: "features/<file>.md"` (relative to MAP_DIR), `helpers: [{path: repo-relative, sha256: hex64}], launch: {services: [name+]}, doctor: [step+], drive: [step & {kind: "precondition"|"action"}]+, evidence: [step & {kind: "visible"|"side_effect", phase: "before"|"after", effect?: id}], side_effects?: {none: reason}, cleanup: [step]}`.
  - Step: `{name: /^[a-z0-9][a-z0-9-]{0,63}$/, service, argv, expected, observation, timeout_sec?, artifact_path?, level?}`. It is validated by `claimCheckProblem` with claim `<feature id>.<step name>` (`server/orbstack.mjs:562-578`).
  - Unknown keys are refused at every level.
  - Every step's `service` must be listed in its feature's `launch.services`.
  - `server/verification-map.mjs` exports the key lists `TOP_KEYS`, `FEATURE_KEYS`, `STEP_KEYS`, `EXECUTION_KEYS`, `CREDIT_KEYS` and `CLEANUP_KEYS`, and `CLASSIFICATIONS` (classification value → one-line meaning). It also exports `validateShape(map)`, the schema-only part of `validateMap` (no file system; `validateMap` = `validateShape` plus the file checks), and `validateExecution(record)` and `validateCredit(credit)`, which check every field's type and nested shape as listed below (strings, 64-hex hashes, `i-<uuid>` ids, ISO times, enum values, the `phases` and `steps` objects, `artifacts` rows). `writeExecution` and `recordCredit` refuse a record that fails them.
- **Feature hash.** SHA-256 over `JSON.stringify` of the feature entry with keys sorted recursively, then the bytes of its `procedure_doc`, then each helper's `path:sha256`, in manifest order. The map hash is the SHA-256 of the manifest file's bytes.
- **Execution record** (schema 1):
  - `execution_id`, `repo`, `feature_id`, `feature_sha256`, `map_sha256`, `environment_sha256`, `revision`, `control_of` (null or the candidate's id), `status: "running"|"finished"`.
  - `worktree`: the absolute path of the execution's own temporary worktree. It is written before `git worktree add` runs, so cleanup knows the path even after a crash.
  - `deployment: {run_id, deployment_id, project}` (null before launch).
  - `phases`: launch, doctor, drive and evidence. Each is `{ran, ok, steps: [{name, kind?, phase?, evidence_id?, outcome, reason?}], problems: [string]}`.
  - `artifacts: [{step, artifact_path, sha256, saved_as}]`, `classification`, `control_execution_id`, `environment_changed_since_credit`, `started_at`, `finished_at`.
  - It is written with status `running` before Launch and rewritten after every phase. Its last write sets status `finished`, `classification` and `finished_at`, **before** Cleanup starts, and nothing writes it after that.
  - `validateExecution` rules by status. `running`: `classification`, `finished_at` and `control_execution_id` are null, `deployment` is null or set, and `phases` entries may be `{ran: false}`. `finished`: `classification` is a key of `CLASSIFICATIONS` and `finished_at` is an ISO time. `environment_sha256` is 64-hex, or null exactly when the recipe was missing, invalid or unapproved at start (then `classification` is `environment_blocked` and `deployment` is null).
- **Cleanup record** `executions/<execution_id>.cleanup.json` (schema 1): `{execution_id, ok, steps: [...], removed: [deployment ids], residual: [resource ids], worktree_removed, finished_at}`, exported as `CLEANUP_KEYS` with `validateCleanup`. Cleanup writes only this file. Each later cleanup call rewrites it with the same content when there is nothing left to do.
- **Credit record** `credit.json`: `{schema_version: 1, features: {<id>: {feature_sha256, execution_id, revision, environment_sha256, credited_at}}}`. Its only writer is `recordCredit` in `server/verification-map.mjs`.
- **Classification** (from `classify` in `server/verification-run.mjs`):

  | Condition | Result |
  |---|---|
  | Launch failed or no approved recipe | `environment_blocked` |
  | Doctor ownership or revision check failed | `instance_mismatch` |
  | Doctor environment-hash or readiness check failed | `environment_blocked` |
  | Doctor helper-digest check failed, or a `precondition` Drive step failed | `procedure_drift` |
  | An `action` or evidence step failed, and `credit.json` has no entry for this feature id | `unclassified` |
  | Same failure, the feature id has a credit entry: the control run (the **current** procedure at the credited revision) passes | `product_defect` |
  | Same, control's Launch or any Doctor check fails (ownership, revision, environment, helpers or readiness; spec D10) | `environment_blocked` |
  | Same, control fails elsewhere | `procedure_drift` |
  | Every phase ok | `pass` |

  The control uses the credited **revision**, whatever feature hash was credited. This lets a wrongly edited procedure (new hash, so `draft`) still be told apart from a product change: the procedure fails on the revision that once passed, so it is `procedure_drift`. A feature id never credited has no known-good revision, so it is `unclassified`.

  Cleanup failures never change the classification. They set `residual` in the cleanup record and make the command exit 1, and a run with a failed Cleanup is never credited (`recordCredit` requires the cleanup record to exist with `ok: true` and `residual: []`).

## Stakes

- Never acceptable:
  - Cleanup removing any Docker resource, file or worktree that the verification run did not create, or deleting or altering its evidence (contract AC).
  - A feature credited without a successful execution of its exact current procedure (contract AC).
  - A map change approving or unapproving a recipe, or the reverse (contract AC).
  - A maintenance or executor path that edits a procedure to make a product failure pass (program constraint: no executor weakens its own verifier).
  - Secret values persisted in evidence. Raw output stays discarded, and containers hold only throwaway values.
  - Any change to existing tracker runs' behaviour (program constraint).
- Routine scale and workflow: one operator, local machine, OrbStack. A repo maps a handful of features (1-10). A run takes one or two deployments of the approved recipe, each under the existing 600 s cap. The map is authored and maintained a few times per project and executed several times per build or review.
- Acceptable to ship and fix later: slow or flaky readiness that ends `environment_blocked` and is retried by hand; a `stale` advisory that is a false positive (a `source_paths` change that did not affect the feature); a control run that cannot start because the credited revision no longer builds (it reports `environment_blocked`, and the operator re-credits); verbose `describe` output.

## Steps

1. **Map contract, inventory and test fixtures.**
   - Create `server/verification-map.mjs` with the constants, `loadMap(repo)`, `validateMap(root, map)`, `featureHash(root, feature)`, `mapStateDir(stateDir, repo)`, `readCredit`, `recordCredit`, `readExecution`, `writeExecution` and `featureStatus(stateDir, repo)`, exactly as in Context.
     - `loadMap` returns `{path, root, exists, map, sha256, problems, features: [{id, sha256, entry}]}`, like `loadRecipe` (`server/environment.mjs:270-291`).
   - `validateMap` problems (each a string naming the feature and step):
     - unknown keys;
     - `schema_version` not 1;
     - duplicate feature ids or duplicate step names within a feature;
     - a step that fails `claimCheckProblem`;
     - an empty `drive`, or a `drive` step with no `kind`;
     - a feature with no `visible` evidence step;
     - a feature with neither a `side_effect` step nor `side_effects.none`;
     - a `side_effect` `effect` id without both a `before` and an `after` step;
     - a `procedure_doc` that is missing or outside MAP_DIR;
     - a helper path outside the repo, not tracked at HEAD (`git ls-files --error-unmatch`), or whose bytes do not hash to its `sha256`;
     - a `launch.services` name that the approved or trial recipe does not list (checked only when a valid recipe file exists; without one, `loadMap` reports `recipe: "unavailable"` and this check is skipped, so a run can still persist its `environment_blocked` record);
     - a step whose `service` is not in its feature's `launch.services`.
   - `validateMap` collects every problem; it never stops at the first.
   - `featureStatus`:
     - `credited` when `credit.json` holds the feature's current hash;
     - `stale` when it is credited and `git diff --name-only <credited revision> HEAD -- <source_paths>` is non-empty;
     - `draft` otherwise.
   - `recordCredit(stateDir, repo, {execution_id, expect})`. It reads the execution record and refuses (throws, writes nothing) unless all of these hold: the record is `finished` with `classification: "pass"` and `control_of: null`; its cleanup record exists with `ok: true` and an empty `residual`; its `feature_sha256` equals the feature's hash now; `expect` is a prefix (at least 8 hex characters) of that hash. It writes `credit.json` atomically, as `writeJson` does (`server/environment.mjs:305-310`).
   - It never reads or writes the recipe approval record.
   - Test infrastructure, used by every later step:
     - `test/helpers/verification-map-fixture.mjs`:
       - `makeMapRepo(root, name, opts)`: a git repo with an approved recipe (via `recordApproval`), a fixture app `app.mjs` and a helper `vmap/drive.mjs`. The app writes `<cwd>/.data/<name>.json` on `create <name>` and prints `created <name>`; the helper wraps it with `doctor`, `before`, `drive` and `after` subcommands that print fixed lines.
       - A valid manifest for feature `fixture-create`.
       - `commitBroken(repo, kind)` for the R2 variants of step 5.
     - `test/fixtures/fake-docker-vmap/docker`: a stateful fake that keeps a registry (`registry.json`) of containers, volumes and networks per Compose project label.
       - `compose up` registers one container per service plus a volume and a network labelled `com.docker.compose.project=<-p>` **before** it waits, and `control.upDelaySec` makes it sleep after registering (so a test can kill a run during Launch); `compose down` removes only `-p`'s resources.
       - `compose ps` and `docker ps -a -q / volume ls -q / network ls -q --filter label=...` read the registry, and `inspect --format` returns the image or the label.
       - `compose exec -T` really runs argv with cwd = `--project-directory` (so the snapshot's code at that revision decides the outcome).
       - Every call goes to `calls.jsonl`. `compose config` and `compose up` are allowed for any project named `specwf-<32 hex>` (they come before the project exists: the store resolves the model with `config`, then `up` registers it). `compose ps`, `logs` and `down` on an unknown `specwf-<32 hex>` project are successful no-ops (as real docker behaves after a failed `up`). A `violation` entry with status 1 is logged for: any `rm`, `prune`, `volume rm` or `network rm`; and any `compose exec`, `ps`, `logs` or `down` whose `-p` is a project the test seeded as foreign (`foreign: true` in the registry).
       - `control.json` can pre-seed foreign resources, override a container's label, fail `up`, or make a service unhealthy.
   - `test/helpers/require-pins.mjs`: the pin gate described under the AC table (it spawns `node --test --test-reporter=tap` on the given files), with its own self-test cases in `verification-map-check.test.mjs` on fixture test files (P-1.8: a file with zero tests, a skipped pin, a pin passing twice, a failing test, and a node exit other than 0 each exit 1; five distinct passing pins exit 0).
   - Test `test/verification-map-check.test.mjs` covers each problem above, the inventory, the statuses and `recordCredit`'s refusals.
   - Acceptance condition: P-1.1 to P-1.6 and P-1.8 pass.
   - Falsifying example: a manifest whose `side_effect` has only an `after` step validates clean.
   Depends on: none
   Builds on: `plugins/spec-workflow/review-tracker/server/environment.mjs` (loadRecipe :270-291, recipeRoot :78, keyOf :89, writeJson :305-310, approvedRecipe :314-326, trialRecipe :369, recordApproval :331-340), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (claimCheckProblem :562-578), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (tmpRoot, makeRepo, git, write; not edited), `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker/docker` (pattern only; not edited)
   Files: `plugins/spec-workflow/review-tracker/server/verification-map.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/verification-map-fixture.mjs`, `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker-vmap/docker`, `plugins/spec-workflow/review-tracker/test/verification-map-check.test.mjs`

2. **Doctor.**
   - Create `server/verification-doctor.mjs` exporting `doctor({stateDir, repo, launchRepo, executionId, deployment, feature, store, revision})` → `{ok, failed: null|"ownership"|"revision"|"environment"|"helpers"|"readiness", steps, problems}`. It checks, in this order, stopping at the first failure:
     - (a) **Ownership.** `deployment.json` is under `<stateDir>/orbstack/<executionId>/` and its `project` equals `specwf-<deployment_id>`. Every container in `compose ps` for each `launch.services` name reports label `com.docker.compose.project` equal to that project. Since `validateMap` requires every step service to be in `launch.services`, this covers every service any doctor, drive, evidence or cleanup step execs into.
     - (b) **Revision.** `deployment.source.heads["."]` equals `revision`, and `deployment.source.digest` equals `snapshot([launchRepo]).digest` (`server/orbstack.mjs:24-61`), where `launchRepo` is the exact `{dir, exclude}` entry Launch passed to `store.start` (the runner hands it to `doctor`), so the secret-file exclusions are the same on both sides.
     - (c) **Environment.** `deployment.environment_sha256` equals `approvedRecipe(stateDir, repo).sha256` now.
     - (d) **Helpers.** Each helper file in the worktree hashes to its manifest digest.
     - (e) **Readiness.** Each `doctor` step through `store.check` with claim `<feature>.<step>` is `verified`.
   - It runs no Drive step and writes nothing but receipts.
   - Test `test/verification-map-doctor.test.mjs` calls `doctor` directly on a deployment started through `deploymentStore` with the fake docker, then tampers with `deployment.json` heads, a tracked file in the worktree (same HEAD, different content digest), the fake's label override on a second listed service, the doctor step's output, the approval record or a helper file. The same failures through the runner (`hooks.beforeDoctor`) are step 5's P-3.7.
   - Acceptance condition: P-3.1 to P-3.6 and P-3.8 pass on direct `doctor` calls.
   - Falsifying example: a doctor that checks only container health passes a container labelled for another project.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (snapshot :24-61, deploymentStore :312-445, store.check :468-530), `plugins/spec-workflow/review-tracker/server/environment.mjs` (approvedRecipe :314-326), `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/server/verification-doctor.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-doctor.test.mjs`

3. **Evidence: visible and two-sided side effects.**
   - Artifact rule: `store.check` hashes `artifact_path` before it runs the step and requires the same hash after (`server/orbstack.mjs:486-491, 505`). So a step that declares `artifact_path` must only read a file an earlier step created; it never creates or changes it. `validateShape` cannot check this, so the fixture and the first real feature are written that way and P-4.6 pins the failure when they are not.
   - Create `server/verification-evidence.mjs` exporting two functions:
     - `runEvidence({stateDir, repo, executionId, deployment, feature, phase, store, bundleDir})` runs the feature's evidence steps of one phase (`before` or `after`) through `store.check`.
     - `collectArtifacts(...)` copies each verified step's `artifact_path` out of the container with `docker --context orbstack compose --project-directory <dep dir>/source --env-file /dev/null -p <project> -f <dep dir>/compose.json exec -T <service> base64 -- <artifact_path>` (the same argument shape as the store's `compose`, `server/orbstack.mjs:330-333`; `orbstack.mjs` is not edited). It decodes into `<bundleDir>/<step>-<basename>`, computes the sha256 on the host, and fails the step if that differs from the receipt's `artifact_sha256`. It writes `<bundleDir>/bundle.json` `{execution_id, receipts: [E-ids], artifacts: [{step, artifact_path, sha256, saved_as}]}`.
   - Raw command output is never written (only the receipt's fields and the declared artifact bytes).
   - Test `test/verification-map-evidence.test.mjs` uses the fixture repo and the fake docker (whose `exec` really runs the fixture helper).
   - Acceptance condition: P-4.1 to P-4.6 pass.
   - Falsifying example: an implementation that runs only `after` steps passes when the side effect existed before Drive.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (store.check :468-530, receipt fields :516-526, compose invocation shape :330-333), `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/server/verification-evidence.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-evidence.test.mjs`

4. **Cleanup: owned only, evidence preserved.**
   - Create `server/verification-cleanup.mjs` exporting `cleanupExecution({stateDir, repo, executionId})`. It reads the execution record (the only source of what it owns) and runs, in order:
     - the feature's `cleanup` steps through `store.check`, only while the deployment is `ready`;
     - `store.stop(executionId, id)` for **every** deployment that `deploymentStore(stateDir).list(executionId)` returns with a status other than `stopped` (`compose down -p specwf-<id>`; `server/orbstack.mjs:345-362, 437-441`). The store writes `deployment.json` (status `preparing`) under `<stateDir>/orbstack/<executionId>/` before `compose up` runs (`server/orbstack.mjs:383-392`), so this finds a deployment whose Launch was interrupted, even when the record's `deployment` is still null. `store.stop` refuses while the owner pid of a starting deployment is alive; cleanup reports that as `residual` and exits 1, never forcing it;
     - `git worktree remove --force <record.worktree>` when that path is still registered. Each side is compared after `fs.realpathSync` when the path exists, and as written when it does not, so a stale foreign entry never throws. Never `git worktree prune`, and never any other worktree.
   - Before any step check or `store.stop`, cleanup checks each listed deployment: its directory must be `<stateDir>/orbstack/<executionId>/<id>/` and its `deployment.json` `project` must equal `specwf-<id>`. A deployment that fails this is not touched: no exec, no `down`. It is listed in `residual` with the reason `ownership`.
   - It then lists `docker --context orbstack ps -a -q`, `volume ls -q` and `network ls -q` with `--filter label=com.docker.compose.project=<project>` and records any id as `residual`. It never removes residual resources itself, never calls `rm`, `prune`, `volume rm` or `network rm`, and never deletes under `evidence/` or `executions/`.
   - It writes only the cleanup record `executions/<execution_id>.cleanup.json`; it never writes the execution record or anything under `evidence/`. A crashed run whose execution record was left `running` stays `running`: `status` reports it as `interrupted` from the record plus its cleanup record.
   - It is idempotent: a second call on a finished cleanup returns the same `{removed, residual}` and makes no compose `down` call (`store.stop` already returns early for `stopped`, `server/orbstack.mjs:345-348`).
   - Test `test/verification-map-cleanup.test.mjs` pre-seeds foreign resources: another `specwf-<hex>` project's container and volume, a `postgres-dev` container, and a foreign stale worktree registration (a worktree added in the fixture repo whose directory is then deleted). It runs cleanup:
     - after a pass and after a failure;
     - after a simulated crash at each phase (an execution record left `running` at doctor, drive, evidence);
     - after a real interrupted Launch. The test writes an execution record (status `running`, `deployment: null`, `worktree` set) with `writeExecution`. It then starts a child `node` process (`detached: true`, its own process group) that calls `deploymentStore(stateDir).start(<execution_id>, …)` with the fake's `upDelaySec: 30`, and kills the whole group with `process.kill(-child.pid, "SIGKILL")` only once `deployment.json` exists **and** the fake registry holds that deployment's project resources (container, volume, network), so the leaked-resource path is exercised;
     - then twice more.
   - Acceptance condition: P-6.1 to P-6.7, P-6.9 and P-6.10 pass (P-6.8, the CLI face, is step 6's).
   - Falsifying example: a cleanup that runs `docker volume prune` removes the seeded foreign volume.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (store.stop :345-362, store.list :437-441, deployment.json saved before up :383-392, deploymentStore :312), `plugins/spec-workflow/review-tracker/server/env-preflight.mjs` (worktree add and remove pattern :117-121, :217-219), `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/server/verification-cleanup.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-cleanup.test.mjs`

5. **Runner: execution record, classification, control run, credit, independence.**
   - Create `server/verification-run.mjs` exporting `classify(record, control)` (the table in Context, a pure function) and `runFeature({stateDir, repo, featureId, revision, approve, expect, hooks})`. `hooks` is a test-only seam (`beforeDoctor`, `crashAt`) that no CLI argument reaches.
   - `runFeature` takes these steps:
     - (1) **Load.** Refuse a workspace repo, an unknown feature or an invalid map. Compute `feature_sha256` and `map_sha256`; read `approvedRecipe`. When there is no approved recipe (file missing, invalid or unapproved), write one **finished** execution record directly (`classification: "environment_blocked"`, `environment_sha256: null`, `deployment: null`, every phase `{ran: false}`), with no `running` write, no worktree and no deployment, and return.
     - (2) **Record.** Make `execution_id = "i-" + randomUUID()` and choose the worktree path `path.join(fs.realpathSync(os.tmpdir()), "vmap-" + execution_id)` (resolved, so it equals the path git registers, e.g. `/private/var/folders/…` on macOS). Write the execution record with status `running`, `worktree`, `environment_sha256`, and `environment_changed_since_credit` (credit exists and its `environment_sha256` differs from the approved one), all before any worktree or deployment exists.
     - (3) **Worktree.** `git worktree add --detach <record.worktree> <revision|HEAD>`. Then, as the env preflight does (`server/env-preflight.mjs:127-139`): copy the recipe's `secret_files` with `copySecretFiles` (`bin/lane-iter.mjs:116`) and run each `setup_cmds` entry with `/bin/sh -c` in the worktree, with stdout and stderr discarded (`stdio: "ignore"`; no log file is written). Each is recorded as a launch step with only its exit code and whether it timed out. A missing secret file or a failed setup command fails Launch (`environment_blocked`). The recipe's `tools` are not run, since they are the preflight's host checks.
     - (4) **Launch.** `deploymentStore(stateDir).start(executionId, {key: "verification-map", repos: [launchRepo]}, {approved: {compose, services, environment_sha256}})`, where `launchRepo = {dir: worktree, exclude: secretFiles.map((p) => path.resolve(worktree, p))}`: absolute paths under the worktree, since `snapshot` compares `path.resolve(dir, name)` (`server/orbstack.mjs:33-34`). The same `launchRepo` is handed to Doctor.
     - (5) **Doctor** (step 2), then the evidence `before` phase (step 3), then the `drive` steps in order through `store.check` (stop at the first failure), then the evidence `after` phase and `collectArtifacts`. Each phase is recorded.
     - (6) **Classify.** A run with `control_of` set (a control) never starts a control of its own: it records its phases and returns them to the candidate. For a candidate run, on an `action` or evidence failure, read `credit.json`. When it has an entry for this feature id (any hash), call `runFeature` recursively with `control_of` set, `revision` = that entry's `revision` and the **current** manifest entry, then `classify(record, controlRecord)`. With no entry, the result is `unclassified` and no control runs. A control that fails any Doctor check, helper digests included, makes the candidate `environment_blocked`, as spec D10 fixes ("environment_blocked when its Launch or Doctor fails"). The case where helpers changed since the credited revision is shipped as known issue KI-1 (it can label a product defect `environment_blocked`).
     - (7) **Cleanup** (step 4) in `finally`, for this execution and then the control's.
     - (8) **Credit.** With `approve`, call `recordCredit` only when the classification is `pass` and Cleanup succeeded. A failed run, or a run whose Cleanup left residue, writes nothing and reports `credited: false`.
   - It returns `{execution_id, classification, record_path, bundle_dir, credited}`.
   - One test file per AC, each run without a name filter:
     - `test/verification-map-credit.test.mjs` (AC-5): P-5.1 to P-5.6 and P-5.8, all through `runFeature` and the files it writes (no CLI: step 6 owns it);
     - `test/verification-map-independence.test.mjs` (AC-7): P-7.1 to P-7.4 through `runFeature`, `featureStatus` and the records;
     - `test/verification-map-classify.test.mjs` (AC-8): P-8.1 to P-8.8, on a fixture repo with genuinely credited R1 (credit written by `runFeature` with `approve`, never by hand) and the R2 variants from `commitBroken`;
     - `test/verification-map-run.test.mjs` (AC-3, runner level): P-3.7 through `hooks.beforeDoctor`.
   - Acceptance condition: those pins pass.
   - Falsifying example: a runner that classifies every action failure as `product_defect` without a control passes when only the procedure was broken.
   Depends on: step 2, step 3, step 4
   Builds on: `plugins/spec-workflow/review-tracker/server/env-preflight.mjs` (run id, worktree, secret files, setup commands and deployment lifecycle :104-227), `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (copySecretFiles :116), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (deploymentStore start with approved :383-435), `plugins/spec-workflow/review-tracker/server/environment.mjs` (approvedRecipe :314-326, secretFilesOf :214), `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (step 1), `plugins/spec-workflow/review-tracker/server/verification-doctor.mjs` (step 2), `plugins/spec-workflow/review-tracker/server/verification-evidence.mjs` (step 3), `plugins/spec-workflow/review-tracker/server/verification-cleanup.mjs` (step 4)
   Files: `plugins/spec-workflow/review-tracker/server/verification-run.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-independence.test.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-classify.test.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-run.test.mjs`

6. **CLI `bin/verify-map.mjs` and the cold-start `describe`.**
   - Create `bin/verify-map.mjs` exporting `verifyMap({argv, stdout, stderr, env})`, which writes JSON to stdout and returns 0, 1 or 2 (the `bin/check-environment.mjs` pattern, `:1-60`, `:217-267`). Subcommands:
     - `check <repo>`: `loadMap` problems plus the inventory (each row with `feature_sha256` and status); exit 1 on any problem.
     - `status <repo>`: the inventory, each feature's last execution and `environment_changed_since_credit`.
     - `describe <repo> --feature <id>`.
     - `run <repo> --feature <id> [--rev <sha>] [--approve --expect <sha8>]`: calls `runFeature`; exits 0 only on `pass`.
     - `cleanup <repo> --execution <id>`: calls `cleanupExecution`; exits 1 when `residual` is non-empty.
   - `--approve` without `--expect` is a usage error (exit 2).
   - `describe` prints `{feature, title, covers, procedure_doc_text, run_command, steps, evidence_dir, classifications}`:
     - `run_command` is the exact `node <abs path of this script> run <repo> --feature <id>`;
     - `steps` lists each doctor, drive, evidence and cleanup step with its phase, kind, observation and expected line;
     - `classifications` gives each classification value with its one-line meaning.
     - It is enough for an agent that knows nothing else.
   - Test `test/verification-map-cli.test.mjs` runs everything in-process with the fake docker, including the exit-code and `status` assertions of P-5.7, P-7.5 and P-6.8 (the CLI faces of behaviour step 5 pins through `runFeature`).
   - Acceptance condition: P-2.1 to P-2.4, P-1.7, P-5.7, P-6.8 and P-7.5 pass.
   - Falsifying example: a `run` that needs `--rev` or a recipe path to start.
   Depends on: step 5
   Builds on: `plugins/spec-workflow/review-tracker/bin/check-environment.mjs` (CLI pattern :1-60, :217-267), `plugins/spec-workflow/review-tracker/server/verification-run.mjs` (step 5), `plugins/spec-workflow/review-tracker/server/verification-cleanup.mjs` (step 4), `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/bin/verify-map.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs`

7. **Authoring and maintenance in spec-environment.**
   - Add a section `## Verification maps (--verification)` to `skills/spec-environment/SKILL.md`, after `## Rules`, and extend `argument-hint` with `[--verification [--feature <id>] [--maintain]]`. Every existing sentence stays word for word (P-25.1 and P-25.2 must still match).
   - Add one sentence at the end of the `## Input` section, before `## Flow`: "`--verification` runs only the section Verification maps (--verification) below: Flow steps 1-6 do not apply to it, and an approved recipe does not stop it, since it is that mode's precondition." So an approved recipe (the mode's precondition) no longer stops the skill before the new section.
   - Every command in the section is written in full with its repo argument, as `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs <subcommand> <repo> …`.
   - The section says:
     - Run only on `/spec-environment --verification` or when spec-flow starts it after the operator's Go, never inside a build.
     - The repo needs an approved recipe first.
     - Survey the feature's code. Draft the manifest entry, `features/<id>.md` and any tracked helper with its sha256.
     - Show them and ask **Write it** · **Change** · **Stop**. Write `.spec-ralph/verification/` only on **Write it**, and never `git add` it.
     - Run `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs check <repo>`, then `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs run <repo> --feature <id> --approve --expect <sha8>`, with the feature hash prefix `check` printed.
     - Credit comes only from a passing run: "A failed run credits nothing".
     - `--maintain` runs the feature first and reads its classification:
       - `product_defect` → report the defect and **never edit the procedure**;
       - `procedure_drift` → draft a revision, ask **Write it**, re-run and re-credit;
       - `environment_blocked` → point to `/spec-environment --revise`;
       - `instance_mismatch` → report it and stop;
       - `unclassified` or `pass` → report it and stop. Never edit the procedure.
     - The test (`P-9.3`) strips HTML comments and fenced code blocks before matching. It requires these branches in this order and rejects any of `edit`, `write`, `revise` or `Write it` in the `product_defect` branch's text.
     - Never edit a map to make a run pass, and never read evidence files into chat beyond their names and hashes.
   - Test `test/verification-map-skill-text.test.mjs` asserts these sentences, one top-level test per pin, each named starting with its pin id (`P-9.1 …` to `P-9.5 …`). AC-9's check requires all five named tests to pass in the TAP output, so a file that registers no tests, or fewer, fails.
   - Acceptance condition: the new pins pass, and `test/skill-text.test.mjs` passes unmodified.
   - Falsifying example: a section that lets `--maintain` edit a procedure after `product_defect`.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/skills/spec-environment/SKILL.md` (whole file, 43 lines), `plugins/spec-workflow/review-tracker/test/skill-text.test.mjs` (P-25.1 :199-209, P-25.2 :211-221; not edited)
   Files: `plugins/spec-workflow/skills/spec-environment/SKILL.md`, `plugins/spec-workflow/review-tracker/test/verification-map-skill-text.test.mjs`

8. **First real feature: review run lifecycle (helper and live script).**
   - Create the tracked helper `plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs`. It takes subcommands and uses `VMAP_ROOT` (default `<cwd>/.vmap-review-run`, relative to the working directory, so `/app` in the container and the snapshot directory under the fake docker) and `VMAP_SERVER` (default: the server path resolved from the helper's own location):
     - `precondition`: prints `review-tracker server: present` when the server file is readable.
     - `doctor`: spawns `node <VMAP_SERVER>` with `REVIEW_TRACKER_STATE_DIR=$VMAP_ROOT/state`, completes MCP `initialize`, and prints `review-tracker: initialize ok`.
     - `before` and `after` (the same code): print `review-run tracker.json: absent` or `review-run tracker.json: present` for `$VMAP_ROOT/base/review-run/tracker.json`. They read only and create nothing.
     - `drive` (the only writer): initializes and calls `tools/call create_run {name: "vmap-review-run", lanes: ["codex"], base_dir: $VMAP_ROOT/base, mode: "adversary"}`. When the result has a `run_id` matching `^r-`, it writes `$VMAP_ROOT/evidence.json` `{run_id, tracker_json_sha256}` and prints `create_run: ok`; otherwise it prints `create_run: failed` and writes nothing.
     - `visible` (read only): prints `create_run run_id: recorded` when `$VMAP_ROOT/evidence.json` holds a `run_id` matching `^r-` and its `tracker_json_sha256` equals the sha256 of `tracker.json` now. This step declares `artifact_path: ".vmap-review-run/evidence.json"`, a file `drive` already created and that `visible` does not change, so `store.check`'s before/after hash matches.
   - Order in the manifest entry: evidence `before` (the `tracker-json` effect) → drive `precondition` → drive `drive` (`action`) → evidence `after` steps in manifest order: the `tracker-json` `after` step, then `visible`.
   - Each subcommand exits 0 only when it printed its line, and each has a 20 s internal timeout.
   - The helper's paths resolve from its own location, so it runs the same in the recipe's `/app` copy and in a checkout.
   - Probe (done while planning, 2026-11-30): this exact stdio sequence against the base server in a scratch state dir returned a `run_id` `r-…`, and `tracker.json` went from absent to present (evidence: `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s03/evidence/probe-create-run/`).
   - Create `test/verification-map-live.mjs` (by hand, not a `.test.mjs`, so the glob skips it). It takes `<repo> --execution <id>` (the cold-start agent's execution) and starts nothing. It prints that execution record, its cleanup record and evidence bundle paths with sha256s, and lists `docker --context orbstack ps -a`, `volume ls` and `network ls` filtered by each project label in that execution's own `<stateDir>/orbstack/<id>/*/deployment.json`.
   - Add `docs/verification-maps-first-feature.md`, the operator's manifest entry for `review-run-lifecycle` as one fenced ```json block (a complete manifest with that one feature):
     - service `tracker`, `launch.services: ["tracker"]`;
     - doctor `["node","plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs","doctor"]`;
     - the steps and order above, with the expected lines above;
     - `helpers: [{path: "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", sha256: "<sha256 at build head>"}]`. The test substitutes the real digest.
   - The operator copies it into `.spec-ralph/verification/` through `/spec-environment --verification` after the build.
   - Tests:
     - `test/verification-map-helper.test.mjs` runs the helper on the host against this checkout's server with a temporary `VMAP_ROOT`: P-2.5, P-2.6.
     - `test/verification-map-first-feature.test.mjs` runs the doc's manifest entry, unchanged except for the helper digest, through `runFeature` on a fixture git repo. The repo holds a copy of `plugins/spec-workflow/review-tracker/server/` (with its committed `node_modules`) and `verification/` at this checkout's contents, plus an approved recipe with one `tracker` service. The fake docker really runs each step's argv in the snapshot directory, so `store.check` hashes the real `evidence.json`. Pin P-2.7.
   - Acceptance condition: P-2.5 to P-2.7 pass.
   - Falsifying example: a helper that prints `create_run: ok` without checking the result's `run_id`, or a `visible` step that writes the file it declares as its artifact.
   Depends on: step 5
   Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (MCP stdio server; create_run), `plugins/spec-workflow/review-tracker/server/environment.mjs` (stateDirFor :21-25), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (store.check artifact hashing :486-491, :505), `plugins/spec-workflow/review-tracker/server/verification-run.mjs` (step 5), `plugins/spec-workflow/review-tracker/test/helpers/verification-map-fixture.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-helper.test.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-first-feature.test.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-live.mjs`, `docs/verification-maps-first-feature.md`

9. **Contract document, README and boundary check.**
   - Write `docs/verification-maps.md`, the contract S05 consumes:
     - manifest v1 (every key and its validation);
     - feature hash and map hash;
     - execution record, credit record and evidence bundle (paths and fields);
     - receipts reused from `store.check` under `<stateDir>/orbstack/<execution_id>/`;
     - the classification table;
     - the guarantees: owned-only cleanup, credit only by a passing run, independence from recipe approval;
     - what S03 does not do: no tracker tool, `create_impl_run` or gate integration; single-repo only;
     - how a mapped step maps 1:1 to a `runtime.checks` entry (same fields).
   - The doc carries four fenced ```json examples, each preceded by a line `<!-- example: manifest -->`, `<!-- example: execution -->`, `<!-- example: credit -->` or `<!-- example: cleanup -->`; a markdown table under `## Classifications` with columns `| Condition | Result |`; and, under `## Credit`, the sentence "A feature is credited only by `run --approve` after a run classified `pass` whose cleanup record has `ok: true` and an empty `residual`."
   - Add a short `## Verification maps` section to `plugins/spec-workflow/review-tracker/README.md` linking it, after "Local deployment evidence".
   - Test `test/verification-map-contract.test.mjs` (in the suite glob):
     - the manifest example passes `validateShape` with `[]`, and each of 3 single deletions (a feature's `launch`, a step's `expected`, the top `schema_version`) makes it fail;
     - the execution example passes `validateExecution` and the credit example passes `validateCredit`, with keys equal to `EXECUTION_KEYS` and `CREDIT_KEYS`; and each of these mutations makes them fail: `feature_sha256` set to `"abc"`, `classification` set to `"ok"`, `phases.drive.steps` set to an object, and the credit entry's `credited_at` set to `5`;
     - the classification table's rows equal, in order, the (condition, result) rows of the plan's Context table, which the test holds as literals copied from this plan (not imported from the module), and `CLASSIFICATIONS`' keys equal the set of those results;
     - the cleanup example passes `validateCleanup` (keys equal `CLEANUP_KEYS`) and fails with `residual` set to a string;
     - the `## Credit` section contains that exact sentence;
     - the doc mentions every key in `TOP_KEYS`, `FEATURE_KEYS` and `STEP_KEYS`;
     - no file in `plugins/spec-workflow/review-tracker/{server,bin}` other than `server/verification-map.mjs` defines `recordCredit` or contains the string `credit.json`.
   - Build-time boundary script `test/verification-map-boundary.mjs`. It is not a `.test.mjs`, so the suite glob never runs it after other sessions integrate their own changes to these files. It needs no git, because the recipe container's `/app` has no `.git`. It computes the sha256 of each file below (paths from the repo root) and prints `boundary: <n> of 14 unchanged` and, per changed file, `changed: <path>`. It exits 0 only when all 14 match these values from `git show 510b1c9:<path> | shasum -a 256` (computed 2026-11-30):
     - `plugins/spec-workflow/review-tracker/server/impl.mjs` `5719b86170d7078f1d301b0491f3197187837f66ada96796d371861f8b975cf0`
     - `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` `9a1fe3b95a2e5a1d2df75d5778f84dafb6553c148f29c88717bed161042a5dd6`
     - `plugins/spec-workflow/review-tracker/server/environment.mjs` `75f44994d65da56d2046413d09c8ea7e2fd03b275827c49afcc6630b198532c1`
     - `plugins/spec-workflow/review-tracker/server/orbstack.mjs` `76bb338fbedb2a42563318ca000faa89ef3956cf563d5c0b2bcb68cc793e7ac9`
     - `plugins/spec-workflow/review-tracker/server/env-preflight.mjs` `0ee28036c67873c227a23d8906c969b8f8c9fc772b889285a4d1a6b609e8d2f7`
     - `plugins/spec-workflow/review-tracker/test/run-all.sh` `8606c359067d313573fb59627a20c4dfcdf9a2a3e64404a3bc4476ced42a1a5d`
     - `plugins/spec-workflow/review-tracker/test/node-tests.sh` `4d0dd5fe7e3db147b4c3d1ab445dc818995553547fc374278086279d8c3b5a07`
     - `plugins/spec-workflow/review-tracker/test/skill-text.test.mjs` `faac39f690e8fb72484129c26ea3d9c4c227ed0c20f389aefd5d3413f6fa0d13`
     - `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` `67862ebc615dcfbc5747148427ed80f77becf2079bec288bb78b495717bffab4`
     - `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker/docker` `3af2b009ba8e49b0491991b13dacbcca10356d617a4543bbbd3e5d67b54e54cb`
     - `docs/development.md` `6e8616943ddc0a771c9aaf5c60e4b0043e90a255277263bfd61d41014651a6f3`
     - `docs/how-it-works.md` `5f23210546d88f20e30ddd1f6130db70055a578da92c7a8da376e73dfd82395b`
     - `plugins/spec-workflow/.claude-plugin/plugin.json` `5176cbe1e3e4491c24712a4ae97bfd184e1ef61c4bbb2752f73eff582fe4257b`
     - `.claude-plugin/marketplace.json` `491db7b18d530fca3ba458ced929fe4e025d7ef91a1b7adb493ebef7819e8c90`
   - Acceptance condition: P-10.1 to P-10.3 pass.
   - Falsifying example: a step that edits `server/orbstack.mjs` to add an artifact export, or a contract doc whose classification table drifts from `CLASSIFICATIONS`.
   Depends on: step 5, step 6, step 7, step 8
   Builds on: `plugins/spec-workflow/review-tracker/README.md` (Local deployment evidence :99-169), `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (step 1)
   Files: `docs/verification-maps.md`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/review-tracker/test/verification-map-contract.test.mjs`, `plugins/spec-workflow/review-tracker/test/verification-map-boundary.mjs`

## Critical files

- New: `server/verification-map.mjs`, `server/verification-doctor.mjs`, `server/verification-evidence.mjs`, `server/verification-cleanup.mjs`, `server/verification-run.mjs` and `bin/verify-map.mjs` (all under `plugins/spec-workflow/review-tracker/`).
- Changed: `plugins/spec-workflow/skills/spec-environment/SKILL.md` (addition only) and `plugins/spec-workflow/review-tracker/README.md` (one section).
- Shared files touched: none. Version and release pins: unchanged; the orchestrator serializes any bump.

## Reused utilities

- `deploymentStore(stateDir)` `.start/.check/.stop/.status` and `snapshot`, `claimCheckProblem` (`server/orbstack.mjs`), imported and not edited.
- `approvedRecipe`, `recordApproval` (only in fixtures), `recipeRoot` and `stateDirFor` (`server/environment.mjs`).
- The env preflight's worktree and deployment lifecycle (`server/env-preflight.mjs:104-227`), as a pattern.
- `tmpRoot`, `makeRepo`, `git` and `write` (`test/helpers/realign.mjs`).

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1, 6 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-1.1,P-1.2,P-1.3,P-1.4,P-1.5,P-1.6,P-1.7,P-1.8 plugins/spec-workflow/review-tracker/test/verification-map-check.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs` [behavioral_test] [new] |
| AC-2 | 6, 8 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-2.1,P-2.2,P-2.3,P-2.4,P-2.5,P-2.6,P-2.7 plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-helper.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-first-feature.test.mjs` [behavioral_test] [new] |
| AC-3 | 2, 5 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-3.1,P-3.2,P-3.3,P-3.4,P-3.5,P-3.6,P-3.7,P-3.8,P-3.9 plugins/spec-workflow/review-tracker/test/verification-map-doctor.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-run.test.mjs` [behavioral_test] [new] |
| AC-4 | 3 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-4.1,P-4.2,P-4.3,P-4.4,P-4.5,P-4.6 plugins/spec-workflow/review-tracker/test/verification-map-evidence.test.mjs` [behavioral_test] [new] |
| AC-5 | 5, 6 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-5.1,P-5.2,P-5.3,P-5.4,P-5.5,P-5.6,P-5.7,P-5.8 plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs` [behavioral_test] [new] |
| AC-6 | 4, 6 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-6.1,P-6.2,P-6.3,P-6.4,P-6.5,P-6.6,P-6.7,P-6.8,P-6.9,P-6.10 plugins/spec-workflow/review-tracker/test/verification-map-cleanup.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs` [behavioral_test] [new] |
| AC-7 | 5, 6 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-7.1,P-7.2,P-7.3,P-7.4,P-7.5 plugins/spec-workflow/review-tracker/test/verification-map-independence.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs` [behavioral_test] [new] |
| AC-8 | 5 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-8.1,P-8.2,P-8.3,P-8.4,P-8.5,P-8.6,P-8.7,P-8.8 plugins/spec-workflow/review-tracker/test/verification-map-classify.test.mjs` [behavioral_test] [new] |
| AC-9 | 7 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-9.1,P-9.2,P-9.3,P-9.4,P-9.5 plugins/spec-workflow/review-tracker/test/verification-map-skill-text.test.mjs` [behavioral_test] [new] |
| AC-10 | 9 | `node plugins/spec-workflow/review-tracker/test/verification-map-boundary.mjs && node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-10.2,P-10.3 plugins/spec-workflow/review-tracker/test/verification-map-contract.test.mjs` [static_assertion] [new] |

Every AC check runs whole test files with no name filter through `test/helpers/require-pins.mjs --pins <ids> <files…>` (step 1). The helper runs `node --test --test-reporter=tap <files…>` itself, echoes its TAP unchanged, and exits 1 unless node exited 0, the stream has a final `# fail 0` summary, no `not ok` line, and, for each pin id it is given, exactly one passing test line (top-level or subtest) whose name starts with that id and carries no `# SKIP` or `# TODO`. It then prints `require-pins: <n> of <n> pins passed`. A file that registers no tests, a skipped pin and a duplicated pin all fail. Every test in these files is named starting with its pin id, one test per pin. AC-10's "full suite passes" half is pin P-10.4. The full suite runs longer than the 600 s claim-check ceiling, and a `final` manual procedure needs an artifact that exists before its check (`server/impl.mjs:2860-2875`, `server/orbstack.mjs:486-491`). So at build creation P-10.4 gets an operator-given `unprovable` reason (proposed: "the full suite exceeds the container claim-check ceiling; proven by the strict host receipt in Receipts"), and the strict by-hand receipt below is its evidence. That is the operator's decision at the stage-3 checkpoint; refused, the build cannot close `complete` on P-10.4. The existing `test/skill-text.test.mjs` stays a separate regression check under Verification.

## Pins

- P-1.1 check: `validateMap` on the fixture's valid manifest returns `[]`, and each of these single mutations returns exactly one problem naming the feature: unknown top key, `schema_version: 2`, a duplicate feature id, a step with `expected: "a\nb"`, no `visible` step, a `side_effect` step with no `side_effects.none` and only an `after` step for its `effect`, a missing `procedure_doc`, a helper whose `sha256` is off by one character, an untracked helper, a `launch.services` name the recipe does not list, a step whose `service` is not in `launch.services`, and a feature with visible steps only, no `side_effect` step and no `side_effects.none` (the same feature with `side_effects: {none: "read-only feature"}` returns `[]`)
- P-1.2 check: `featureHash` changes when the feature entry, its `procedure_doc` bytes or a helper's digest changes, and is identical across two loads with the manifest's keys in another order
- P-1.3 check: `featureStatus` is `draft` with no credit, `credited` after `recordCredit` for the current hash, `draft` again after the entry is edited, and `stale` when a file under `source_paths` changes after the credited revision while the hash is unchanged
- P-1.4 check: `recordCredit` throws and leaves `credit.json` absent or byte-identical for: an execution with classification `procedure_drift`; a `pass` execution of an older feature hash; a `pass` with `control_of` set; a `pass` with no cleanup record, or whose cleanup record has `ok: false` or a non-empty `residual`; an `expect` that is not a prefix of the hash; an `expect` of 7 characters
- P-1.5 check: `recordCredit` never reads or writes `<stateDir>/environments/` (the approval record's bytes and mtime are unchanged across a credit)
- P-1.6 the fake docker accepts `compose config` and `compose up` for a new `specwf-<32 hex>` project and treats `ps`, `logs` and `down` on an unknown one as no-op successes; it refuses with status 1 and logs a `violation` for `docker volume prune`, `docker rm <id>`, and a `compose exec` or `down` on a project seeded as foreign; `compose exec` runs the argv in `--project-directory`; `compose up` registers the project's resources before sleeping `upDelaySec`
- P-1.8 `require-pins.mjs --pins <5 ids> <fixture files>` exits 1 for: a fixture file with zero tests, a required pin present only as `# SKIP`, a pin passing twice, a failing test, and node exiting non-zero; it exits 0 and prints `require-pins: 5 of 5 pins passed` for five distinct passing pins
- P-1.7 check: `verify-map.mjs check <repo>` prints the map sha256 and one inventory row per feature `{id, feature_sha256, covers, source_paths, status}`, whose `feature_sha256` equals `featureHash` for that feature; on a manifest with two seeded independent errors (an unknown top-level key and a helper digest mismatch) one invocation lists both problems and exits 1
- P-2.1 check: `describe <repo> --feature fixture-create` prints a `run_command` that, executed verbatim (with the fake docker on PATH), exits 0 and prints `classification: "pass"`
- P-2.2 check: `describe` output contains every doctor, drive, evidence and cleanup step's `observation` and `expected`, the procedure doc's text, the evidence directory path and all six classification values
- P-2.3 check: `run <repo> --feature fixture-create` with no other argument (no `--rev`, no recipe path, no deployment id) produces a finished execution record with classification `pass` and an evidence bundle
- P-2.4 check: `run --approve` without `--expect` exits 2 and writes no credit
- P-2.5 check: on a fresh `VMAP_ROOT`, `drive-review-run.mjs before` prints `review-run tracker.json: absent` and creates no file; `drive` prints `create_run: ok`, the result's `run_id` matches `^r-`, and it writes `evidence.json`; `after` prints `review-run tracker.json: present`; `visible` prints `create_run run_id: recorded`; and `before`, `after` and `visible` leave every file under `VMAP_ROOT` byte-identical (sha256 before and after each)
- P-2.6 check: `drive-review-run.mjs doctor` prints `review-tracker: initialize ok` and exits 0; with `VMAP_SERVER` pointing at a missing file it exits non-zero without printing that line
- P-2.7 check: the `review-run-lifecycle` manifest from `docs/verification-maps-first-feature.md` (helper digest substituted), run through `runFeature` with the fake docker, is classified `pass`; the `visible` step's receipt has `artifact_sha256` equal to the sha256 of the bundle's saved `evidence.json`; both `tracker-json` receipts are verified
- P-3.1 a deployment whose `source.heads["."]` differs from the requested revision → `{ok: false, failed: "revision"}` and no `drive` receipt exists for the execution
- P-3.2 a container of the second listed service (not the first) labelled `com.docker.compose.project=specwf-<other>` → `failed: "ownership"`
- P-3.3 healthy containers, but the `doctor` step's expected line absent → `failed: "readiness"`
- P-3.4 the approved recipe re-approved with other bytes after launch → `failed: "environment"`
- P-3.5 a helper whose worktree bytes differ from its manifest digest → `failed: "helpers"`
- P-3.6 every check passing → `{ok: true}` with one verified receipt per `doctor` step and claims `<feature>.<step>`, also with a recipe `secret_files` entry that the operator checkout ignores through an untracked `.gitignore` (so the recipe approves) while the worktree at the revision, which lacks that untracked file, does not ignore it: the copied secret exists in the worktree and Doctor passes, because both sides use the same absolute exclusions
- P-3.9 through `runFeature` with that same fixture, `hooks.beforeDoctor` finds the copied secret in the worktree and absent from `<stateDir>/orbstack/<execution_id>/<deployment_id>/source/`, and the run is classified `pass`
- P-3.7 through `runFeature` with `hooks.beforeDoctor`, the failures of P-3.1, P-3.2, P-3.3, P-3.4, P-3.5 and P-3.8 classify as `instance_mismatch`, `instance_mismatch`, `environment_blocked`, `environment_blocked`, `procedure_drift` and `instance_mismatch`, each record has `phases.drive.ran: false`, and the fake's `calls.jsonl` holds no `compose exec` of any `drive` step's argv for that execution; plus two more ownership cases through `hooks.beforeDoctor`, `deployment.json` copied under another execution's directory and its `project` rewritten to `specwf-<other>`, each → `instance_mismatch` with no drive call
- P-3.8 same `source.heads["."]` as requested, but a tracked file in the worktree changed after launch (the deployment's `source.digest` differs from a fresh snapshot digest) → `failed: "revision"`
- P-4.1 a passing run has a verified receipt for every `visible` step and for both the `before` and the `after` step of every `side_effect` effect, and the `before` receipt was finished before the first `drive` receipt
- P-4.2 each declared artifact is saved under the bundle dir, and its host sha256 equals the receipt's `artifact_sha256`
- P-4.3 an R2 where `drive` prints `created x` but writes no `.data/x.json` fails the `after` side-effect step, and the run is not `pass`
- P-4.4 a fixture whose side effect already exists before Drive (seeded `.data/x.json`) fails the `before` step, and the run is not `pass`
- P-4.5 no file under the bundle dir or the execution record contains the fixture's stdout marker line `RAW-OUTPUT-SENTINEL`, which the helper prints on every call but no step expects
- P-4.6 an evidence step that declares `artifact_path` for a file it creates itself is `blocked` (store.check finds no file to hash before the step), and the run is not `pass`
- P-5.1 a feature with no execution is `draft`, and `run --approve` after a failing run leaves `credit.json` absent with `credited: false`
- P-5.2 check: `run --approve --expect <sha8>` after a passing run writes credit `{feature_sha256, execution_id, revision, environment_sha256}` equal to the record's
- P-5.3 editing feature A's entry, its procedure doc, or one of its helpers makes A `draft` while feature B stays `credited` with a byte-identical `credit.json` entry
- P-5.4 check: `--approve --expect` with a prefix of an older hash writes nothing
- P-5.5 a run whose map file is edited between start and the credit step writes no credit (the hash is recomputed before `recordCredit`)
- P-5.6 `runFeature` with `approve` on a run whose every step passes but whose Cleanup leaves a volume (fake `leave: ["volume"]`) returns `credited: false`, and `credit.json` is absent or byte-identical
- P-5.7 check: the CLI faces of AC-5 (step 6's test): `run <repo> --feature <id> --approve --expect <sha8>` after a passing run exits 0 and writes credit equal to the record's; the P-5.6 run through the CLI exits 1 with no credit; `--approve --expect` with a stale prefix writes nothing; and a passing `run` without `--approve` exits 0, reports `credited: false`, leaves `credit.json` absent or byte-identical, and `status` still shows the feature `draft`
- P-5.8 `runFeature` without `approve` on a passing draft returns `credited: false` and writes no `credit.json`
- P-6.1 after a pass, a failed run, and a crash at each of doctor, drive and evidence followed by `cleanupExecution`, the fake registry holds no container, volume or network labelled with the execution's project, and `residual: []`
- P-6.2 in all those cases the seeded foreign `specwf-<other>` container and volume and the `postgres-dev` container remain in the registry, and `calls.jsonl` has zero `violation` entries
- P-6.3 every file under the execution's evidence dir and the execution record `executions/<id>.json` are byte-identical before and after cleanup (the in-run cleanup and every later `cleanupExecution`); cleanup's result is only in `executions/<id>.cleanup.json`, which passes `validateCleanup`
- P-6.4 a second and a third `cleanupExecution` on the same execution return the same `{removed, residual}` and issue no compose `down`
- P-6.5 a resource the fake leaves behind on `down` (control `leave: ["volume"]`) is reported in the cleanup record's `residual` with `ok: false`, and nothing tries to remove it (the CLI exit 1 for it is P-6.8)
- P-6.10 a `deployment.json` under the execution's directory rewritten to name a seeded foreign project is not touched: the cleanup record lists it in `residual` with reason `ownership`, `calls.jsonl` has no `exec` or `down` with that `-p`, and the foreign project's resources remain
- P-6.8 check: the CLI face of P-6.6 (step 6's test): `cleanup <repo> --execution <id>` on the interrupted-Launch fixture exits 0, writes the cleanup record with the deployment under `removed` and `residual: []`, and leaves the evidence and execution record byte-identical and the foreign resources present; and on the P-6.5 leave-volume fixture `cleanup <repo> --execution <id>` exits 1
- P-6.6 a Launch killed with SIGKILL after `deployment.json` exists (the test waits for the killed child's `exit` event before cleaning up, so its pid is no longer alive), with the record's `deployment` still null, is found by `cleanupExecution` through `store.list(execution_id)`: the project's resources are gone from the fake registry, the cleanup record lists that deployment id under `removed`, and `residual: []`
- P-6.9 with the worktree created under a symlinked temp directory and the record holding the unresolved (symlinked) path, the execution's worktree is removed and no longer listed by `git worktree list --porcelain` after cleanup
- P-6.7 the foreign stale worktree registration is still listed by `git worktree list --porcelain` (as `prunable`) after every cleanup, the execution's own worktree is no longer listed, and no `git worktree prune` was run (a git wrapper first on PATH logs every git invocation)
- P-7.1 changing `environment.json` bytes (and re-approving it) leaves `credit.json` byte-identical; a following `runFeature` of the credited feature without `approve` still executes, is classified `pass`, and its record has `environment_changed_since_credit: true` and the new `environment_sha256`; `credit.json` stays byte-identical
- P-7.5 check: the CLI face of P-7.1 (step 6's test): `status <repo>` reports `environment_changed_since_credit: true` for that feature, and `run` exits 0
- P-7.2 editing `manifest.json` leaves `<stateDir>/environments/<key>.json` byte-identical and `approvedRecipe()` returns the same `{approved: true, sha256}`
- P-7.3 every execution record's `map_sha256` equals the test's own `crypto` sha256 of the manifest file's bytes at run time, and its `feature_sha256` equals the test's own recomputation of the canonical feature hash (implemented in the test, not imported). After editing another feature in the same manifest, the next record's `map_sha256` changes while the exercised feature's `feature_sha256` is unchanged, and `environment_sha256` equals the receipt's
- P-7.4 a run against an unapproved recipe, and one whose recipe file is absent, each persist a finished record that passes `validateExecution` with `environment_sha256: null` and classification `environment_blocked`, start no deployment, and change no credit
- P-8.1 credited R1, R2 breaks the app's write (`commitBroken("product")`) → `product_defect`, and `control_execution_id` names a finished execution at R1 classified `pass` whose own `control_of` is the candidate
- P-8.2 credited R1, R2 renames the helper's `precondition` entry point (`commitBroken("procedure")`) → `procedure_drift` from the `precondition` step, with no control run
- P-8.3 genuine credit at R1 (written by `runFeature` with `approve`), then the manifest's `after` expected line edited wrongly with no new commit (the feature is now `draft`): `run` → `procedure_drift`, with exactly one control execution at R1 that ran the edited procedure, failed at the same step and has `control_execution_id: null`; counting only `calls.jsonl` entries after the credit run, successful `compose up` calls name exactly two distinct `-p` projects (candidate and control); `credit.json` is unchanged
- P-8.4 the fake docker's `up` failing → `environment_blocked` with `phases.doctor.ran: false`; `up` succeeding while `ps` reports the listed service `unhealthy` (the store's post-up health check, `server/orbstack.mjs:412-420`) → `environment_blocked`; and a credited R1 whose control cannot launch (the recipe's setup command is `test -f vmap-setup-ok`, and that file is committed in R2 only) while the candidate fails an action step → `environment_blocked`
- P-8.8 credited R1, then a helper changed and committed (new digest written into the manifest) together with a product break: the control fails Doctor's helper check and the candidate is `environment_blocked`, per spec D10 (known issue KI-1)
- P-8.5 a never-credited feature failing an action step → `unclassified` and no control execution
- P-8.6 check: `classify` over one synthetic record per row of the Context table, plus an all-pass record, returns that row's value
- P-8.7 a recipe `setup_cmds` entry that exits 1 → `environment_blocked` with the failed command as a launch step and no deployment started; a listed secret file missing from the checkout → `environment_blocked`
- P-9.1 the section names `--verification` and says the map is written "only on **Write it**", "Never `git add` it" (within the section), and "never inside a build"
- P-9.2 the section says credit comes only from `verify-map.mjs run <repo> --feature <id> --approve --expect <sha8>` and "A failed run credits nothing"
- P-9.3 after stripping HTML comments and fenced code blocks, the `--maintain` text has the branches `product_defect`, `procedure_drift`, `environment_blocked`, `instance_mismatch`, `unclassified or pass` in that order; the `product_defect` branch says to report the defect and "never edit the procedure" and contains none of `edit` (outside that phrase), `write`, `revise` or `Write it`; only the `procedure_drift` branch drafts a revision
- P-9.4 every assertion of P-25.1 and P-25.2 in `test/skill-text.test.mjs` still matches (the new test file re-runs those regexes on the edited file)
- P-9.5 the `## Input` section, before `## Flow`, says `--verification` runs only the Verification maps section and that an approved recipe does not stop it; every `verify-map.mjs` command line in the new section includes `<repo>` right after its subcommand
- P-10.1 check: `node plugins/spec-workflow/review-tracker/test/verification-map-boundary.mjs` from the repo root prints `boundary: 14 of 14 unchanged` and exits 0; with any one of the 14 files changed by one byte (tested on a copy) it prints `changed: <that path>` and exits 1
- P-10.2 the only definition of `recordCredit` and the only mention of `credit.json` in `plugins/spec-workflow/review-tracker/{server,bin}` are in `server/verification-map.mjs`
- P-10.3 check: `docs/verification-maps.md`'s manifest example passes `validateShape` and fails it after each of the 3 deletions; its execution and credit examples pass `validateExecution` / `validateCredit` (keys equal `EXECUTION_KEYS` / `CREDIT_KEYS`) and fail after each of the 4 type mutations; its `## Classifications` table equals the plan's Context rows held as test literals and its results equal `CLASSIFICATIONS`' keys; its cleanup example passes `validateCleanup`; its `## Credit` section has the credit sentence; it mentions every key in `TOP_KEYS`, `FEATURE_KEYS` and `STEP_KEYS`
- P-10.4 (by hand, see the note under the AC table) the final-head full suite, run as `env -u RT_ONLY -u RT_SHARDS zsh plugins/spec-workflow/review-tracker/test/run-all.sh`, exits 0 and prints a result line for every shard name in `run-all.sh`'s `SHARDS` array (the receipt lists the expected names read from the file and the names seen, and they are equal)

## Verification

- `node --test plugins/spec-workflow/review-tracker/test/environment.test.mjs plugins/spec-workflow/review-tracker/test/environment-check.test.mjs plugins/spec-workflow/review-tracker/test/environment-approval-update.test.mjs plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs plugins/spec-workflow/review-tracker/test/manual-receipt-procedure.test.mjs plugins/spec-workflow/review-tracker/test/skill-text.test.mjs` [regression_check] [existing]: the recipe, deployment, receipt and skill-text contracts are unchanged.

## Checks covered by the AC table

Not a Verification command: these test files are created by the build, so the command cannot be baselined on the base. The AC rows run every one of these files whole on every merge.

- `node --test plugins/spec-workflow/review-tracker/test/verification-map-check.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-doctor.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-evidence.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-cleanup.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-independence.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-classify.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-run.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-cli.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-helper.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-first-feature.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-skill-text.test.mjs plugins/spec-workflow/review-tracker/test/verification-map-contract.test.mjs` [regression_check] [new]: every new test file.

## Receipts (run once, by hand)

- **AC-2(b) and live AC-4 and AC-6.** Run after the build closes, in a checkout of the integration head that has an approved recipe. It needs OrbStack.
  1. The operator authors the map through `/spec-environment --verification --feature review-run-lifecycle`, starting from `docs/verification-maps-first-feature.md`.
  2. A fresh-context Haiku `Agent` gets only: the repo path, the feature id `review-run-lifecycle` and "verify it using its verification map".
  3. Keep its transcript, `verify-map.mjs describe`/`run` output, the execution record, the evidence bundle and `node plugins/spec-workflow/review-tracker/test/verification-map-live.mjs` output (Docker resources by the execution's label after cleanup) in `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s03/evidence/live/`.
  4. Pass: classification `pass`, both `tracker-json` side-effect receipts verified, `residual: []`, and an unrelated container started beforehand still running.
  5. At build creation this is declared as a `runtime.manual_checks` procedure or an operator-given `unprovable` reason, because it needs a map the build cannot write.
- **P-10.4, AC-10's full suite.** `env -u RT_ONLY -u RT_SHARDS zsh plugins/spec-workflow/review-tracker/test/run-all.sh` once on the final head, in the recipe's `tracker` container (it has zsh) or the host checkout. Compare the shard names printed with the `SHARDS` array of `run-all.sh` and record both lists. Note the known `tlc-check-long-tmp` 120 s margin and the machine-wide `/tmp/s01-ordinary-cache` reuse from the S01/S02 verification report: move any cache entry for the head aside first. Record as evidence: the exit status (0), this invocation's `RT_RUN_ID` (exported by `run-all.sh:89`; every per-shard result it reads was written under it), the expected shard names read from `SHARDS` and the names seen with `N passed, 0 failed`, and `git rev-parse HEAD`.
- **Host diff, AC-10.** `git diff --name-only 510b1c9d1192236dc29383ac121e2623e989f67b <integration head>` on the host, kept with the receipt. It lists none of the 14 files of step 9.

## Protected paths

- `plugins/spec-workflow/review-tracker/test/skill-text.test.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`
- `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker/docker`
- `plugins/spec-workflow/review-tracker/test/environment*.test.mjs`
- `plugins/spec-workflow/review-tracker/test/approved-deployment*.test.mjs`
- `plugins/spec-workflow/review-tracker/test/manual-receipt-procedure.test.mjs`
- `.claude/specs/s03-verification-maps.md`
- `.claude/specs/s03-verification-maps.plan.md`

## Review record

- Run: `r-83b0e6a5-3a6f-487c-97b9-95db55661ece` (`s03-verification-maps-plan`), mode `adversary`, gate rule `consensus`, confirmation scope `diff`, cycle cap 3, no `carry_from`.
- Lanes (2, under 3; flagged): `codex` verify (lens: AC trace + check strength), `gpt-6.2-sol`, effort medium; `claude-blind` discover (engineering-bug hunt), `claude-opus-5-5`, effort medium. No failover. No lens ran in-session (`coverage_not_independent`: none).
- Cycles: 3, all with the review strategy (no propose cycle).
  - Cycle 1 reviewed the whole plan.
  - Cycles 2 and 3 reviewed diffs (959beb50 → c39cbd8c → f11972bb).
  - Syntheses: `review-run/r-83b0e6a5-3a6f-487c-97b9-95db55661ece/review-synthesis-c1.md`, `-c2.md`, `-c3.md`.
- Gate: **OPEN** at cycle 3 on revision `da0b84183621a1056ad5554b0bda076814dddbe1af8c38e36ed5259c828ea9e0`.
  - 59 findings: 42 CRITICAL/MAJOR adopted, every one attested FIXED by a non-author lane; F-011 rejected (receipt `E-56f723897892c3b2a401aac087a18d6c`, contradicted); the rest MINOR/NOTE, adopted and fixed.
  - Every adopted finding is bound to a build pin (`runtime_obligation`), so the build must demonstrate it.
- Runtime evidence: one review deployment (inline `node:26-slim` recipe, since this clone has no approved recipe), stopped after its receipts. Plan-text findings cannot be observed in the review container, because the plan is outside the review baseline. They were adopted as future-behaviour obligations on pins.
- Late findings (outside the reviewed diff, fixed and attested FIXED): F-029, F-032, F-033, F-034, F-035, F-041, F-044, F-046, F-047, F-048 (all MAJOR).
- Unreviewed residue (the cap left no blind cycle; fixed and attested FIXED by codex only): F-042, F-043, F-045, F-049, F-050, F-051, F-053, F-054. The final revision's cycle-3 edits had no blind review.
- Escalated rejections: none.
- Known issues: `.claude/specs/s03-verification-maps.known-issues.md`, 1 entry (KI-1: a control that fails the helper-digest check after a committed helper change classifies the candidate `environment_blocked`, per spec D10).
- Proposed operator decision at build creation: P-10.4 (the full suite) gets an `unprovable` reason, with the strict host receipt as evidence (see the note under the AC table).
- Post-approval edit (2026-12-02, unreviewed, operator-approved at the build checkpoint): the first `## Verification` bullet (node --test over the 13 new verification-map-*.test.mjs files) moved unchanged to `## Checks covered by the AC table`. The build preflight could not baseline it, because on the base its files do not exist and it fails with file-not-found rather than a test failure. The AC-1 to AC-10 rows still run all 13 files.
