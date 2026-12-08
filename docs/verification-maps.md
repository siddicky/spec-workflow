# Verification maps: the contract

A repo's approved environment recipe (`.spec-ralph/environment.json`) starts services and nothing more. A **verification map** is a second file, approved separately, that says how to drive one feature of the running application and what to observe. This page is the contract S05 consumes. The code is `plugins/spec-workflow/review-tracker/server/verification-map.mjs` (schema, hashes, records, credit), `verification-run.mjs` (the runner and `classify`), `verification-doctor.mjs`, `verification-evidence.mjs` and `verification-cleanup.mjs`. The operator's command is `plugins/spec-workflow/review-tracker/bin/verify-map.mjs` (`check`, `status`, `describe`, `run`, `cleanup`).

## Paths

| What | Where |
|---|---|
| Manifest | `<repo>/.spec-ralph/verification/manifest.json` (git-excluded like the recipe) |
| Procedure docs | `<repo>/.spec-ralph/verification/features/<file>.md` |
| Map state | `<stateDir>/verification-maps/<sha256 of the repo root>/` |
| Execution record | `<map state>/executions/<execution_id>.json` |
| Cleanup record | `<map state>/executions/<execution_id>.cleanup.json` |
| Credit record | `<map state>/credit.json` |
| Evidence bundle | `<map state>/evidence/<execution_id>/` (artifacts and `bundle.json`) |
| Receipts | `<stateDir>/orbstack/<execution_id>/E-*.json`, written by `store.check` |

## Manifest v1

The top level has `schema_version` (the number `1`) and `features` (a non-empty list). Unknown keys are refused at every level. The schema is single-repo: a workspace manifest is refused with "verification maps are single-repo in schema v1".

<!-- example: manifest -->
```json
{
  "schema_version": 1,
  "features": [
    {
      "id": "create-item",
      "title": "Create an item",
      "covers": ["the app creates an item and shows it"],
      "source_paths": ["app.mjs", "vmap/drive.mjs"],
      "procedure_doc": "features/create-item.md",
      "helpers": [
        { "path": "vmap/drive.mjs", "sha256": "1111111111111111111111111111111111111111111111111111111111111111" }
      ],
      "launch": { "services": ["app"] },
      "doctor": [
        {
          "name": "helper-ready",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "doctor"],
          "expected": "helper: ready",
          "observation": "the helper runs in the deployment"
        }
      ],
      "drive": [
        {
          "name": "precondition-ready",
          "kind": "precondition",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "precondition"],
          "expected": "helper: precondition ok",
          "observation": "the app is ready to create an item"
        },
        {
          "name": "create-item",
          "kind": "action",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "drive"],
          "expected": "created x",
          "observation": "the app reports the item as created"
        }
      ],
      "evidence": [
        {
          "name": "item-file-before",
          "kind": "side_effect",
          "phase": "before",
          "effect": "item-file",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "before"],
          "expected": "item file: absent",
          "observation": "the item file does not exist before the action"
        },
        {
          "name": "item-file-after",
          "kind": "side_effect",
          "phase": "after",
          "effect": "item-file",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "after"],
          "expected": "item file: present",
          "observation": "the item file exists after the action"
        },
        {
          "name": "item-visible",
          "kind": "visible",
          "phase": "after",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "visible"],
          "expected": "item visible: x",
          "observation": "the item is visible to the user",
          "artifact_path": ".data/x.json"
        }
      ],
      "cleanup": [
        {
          "name": "cleanup-note",
          "service": "app",
          "argv": ["node", "vmap/drive.mjs", "cleanup"],
          "expected": "helper: cleanup ok",
          "observation": "the helper cleans up after itself"
        }
      ]
    }
  ]
}
```

### Top-level keys

| Key | Validation |
|---|---|
| `schema_version` | the number `1` |
| `features` | non-empty list of features; feature ids are unique |

### Feature keys

Every key is required except `side_effects`.

| Key | Validation |
|---|---|
| `id` | matches `^[a-z0-9][a-z0-9-]{0,63}$` |
| `title` | non-empty string |
| `covers` | non-empty list of non-empty strings: what the feature claims to do |
| `source_paths` | non-empty list of repo-relative paths (no absolute form, `..` or backslash). A missing path is allowed (the feature is then `stale`); an existing one that resolves outside the repo is refused |
| `procedure_doc` | path relative to `.spec-ralph/verification`, inside it, naming an existing file |
| `helpers` | list (may be empty) of `{path, sha256}`: repo-relative path, tracked at `HEAD`, 64-hex digest equal to the file's bytes; paths are unique |
| `launch` | `{services: [name+]}`; every name is a service of the approved recipe |
| `doctor` | one step or more |
| `drive` | one step or more, each with `kind` |
| `evidence` | steps with `kind` and `phase`; at least one `visible` step, and a `side_effect` step or `side_effects.none` |
| `side_effects` | optional `{none: <reason>}`, a non-empty reason that the feature has no side effect |
| `cleanup` | list of steps (may be empty) |

A side effect id (`effect`) needs both a `before` and an `after` step.

### Step keys

A step is the same record as a `runtime.checks` entry (see below), plus the keys that place it in the procedure. Each section accepts its own subset.

| Key | Where | Validation |
|---|---|---|
| `name` | all | matches `^[a-z0-9][a-z0-9-]{0,63}$`; unique within the feature |
| `service` | all | a Compose service name, and listed in the feature's `launch.services` |
| `argv` | all | non-empty list of strings, no NUL character |
| `expected` | all | one non-empty line of at most 1000 characters |
| `observation` | all | non-empty string of at most 1000 characters |
| `timeout_sec` | all, optional | integer from 1 through 600 |
| `artifact_path` | all, optional | path inside the service, at most 1000 characters, no `..` |
| `level` | all, optional | `sql`, `unit` or `app` |
| `kind` | `drive`: `precondition` or `action`; `evidence`: `visible` or `side_effect` | required in those sections, refused in `doctor` and `cleanup` |
| `phase` | `evidence` | `before` or `after` |
| `effect` | `evidence` | matches the step-name pattern; required for `side_effect` steps |

The fields of a step other than `name` (and `kind`, `phase`, `effect`) are checked by the runtime's own `claimCheckProblem` with the claim id `<feature id>.<step name>` (at most 128 characters).

### A mapped step is a `runtime.checks` entry

A mapped step maps 1:1 to a `runtime.checks` entry of `create_impl_run`, and to the arguments of `run_claim_check`: the same fields `service`, `argv`, `expected`, `observation` and optional `timeout_sec`, `artifact_path` and `level`, with the same validation. The runner passes each step to `store.check` unchanged, with the claim id `<feature id>.<step name>`. Copying a step into `runtime.checks` (minus `name`, `kind`, `phase` and `effect`) gives the same check.

## Hashes

- **Feature hash.** SHA-256 over `JSON.stringify` of the feature entry with keys sorted recursively, then the bytes of its `procedure_doc`, then each helper's `path:sha256` (as the manifest declares it), in manifest order, with no separators. A change to any step, the procedure doc or a helper changes the hash.
- **Map hash.** The SHA-256 of the manifest file's bytes.

## Execution record

`executions/<execution_id>.json`, schema 1. It is written with `status: "running"` before Launch and rewritten after every phase. Its last write sets `status: "finished"`, `classification` and `finished_at`, before Cleanup starts; nothing writes it after that.

<!-- example: execution -->
```json
{
  "execution_id": "i-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "repo": "/work/app",
  "feature_id": "create-item",
  "feature_sha256": "2222222222222222222222222222222222222222222222222222222222222222",
  "map_sha256": "3333333333333333333333333333333333333333333333333333333333333333",
  "environment_sha256": "4444444444444444444444444444444444444444444444444444444444444444",
  "revision": "5555555555555555555555555555555555555555",
  "control_of": null,
  "status": "finished",
  "worktree": "/state/verification-worktrees/i-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "deployment": {
    "run_id": "i-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    "deployment_id": "66666666666666666666666666666666",
    "project": "specwf-66666666666666666666666666666666"
  },
  "phases": {
    "launch": {
      "ran": true,
      "ok": true,
      "steps": [
        { "name": "launch", "outcome": "verified" }
      ],
      "problems": []
    },
    "doctor": {
      "ran": true,
      "ok": true,
      "steps": [
        { "name": "helper-ready", "evidence_id": "E-77777777777777777777777777777777", "outcome": "verified" }
      ],
      "problems": []
    },
    "drive": {
      "ran": true,
      "ok": true,
      "steps": [
        { "name": "precondition-ready", "kind": "precondition", "evidence_id": "E-88888888888888888888888888888888", "outcome": "verified" },
        { "name": "create-item", "kind": "action", "evidence_id": "E-99999999999999999999999999999999", "outcome": "verified" }
      ],
      "problems": []
    },
    "evidence": {
      "ran": true,
      "ok": true,
      "steps": [
        { "name": "item-file-before", "kind": "side_effect", "phase": "before", "evidence_id": "E-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "outcome": "verified" },
        { "name": "item-file-after", "kind": "side_effect", "phase": "after", "evidence_id": "E-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "outcome": "verified" },
        { "name": "item-visible", "kind": "visible", "phase": "after", "evidence_id": "E-cccccccccccccccccccccccccccccccc", "outcome": "verified" }
      ],
      "problems": []
    }
  },
  "artifacts": [
    {
      "step": "item-visible",
      "artifact_path": ".data/x.json",
      "sha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "saved_as": "item-visible-x.json"
    }
  ],
  "classification": "pass",
  "control_execution_id": null,
  "environment_changed_since_credit": false,
  "started_at": "2026-01-01T10:00:00.000Z",
  "finished_at": "2026-01-01T10:02:30.000Z"
}
```

| Field | Meaning |
|---|---|
| `execution_id` | `i-<uuid>`, the execution's own id; also the run id its deployments and receipts are stored under |
| `repo` | the absolute repo root |
| `feature_id`, `feature_sha256`, `map_sha256` | the feature and the two hashes at the start of the run |
| `environment_sha256` | the approved recipe's hash, or `null` exactly when the recipe was missing, invalid or unapproved at start (then the record is a finished `environment_blocked` with no deployment) |
| `revision` | the commit the run's temporary detached worktree was made at |
| `control_of` | `null`, or the id of the candidate run this control run checks |
| `status` | `running` or `finished`. A `running` record has `classification`, `finished_at` and `control_execution_id` set to `null` |
| `worktree` | the absolute path of the execution's own worktree, written before `git worktree add` runs so cleanup knows it after a crash |
| `deployment` | `{run_id, deployment_id, project}`, or `null` before Launch |
| `phases` | `launch`, `doctor`, `drive` and `evidence`, each `{ran, ok, steps, problems}`; a step is `{name, kind?, phase?, evidence_id?, outcome, reason?}`. In a `running` record a phase may be `{ran: false}` |
| `artifacts` | `[{step, artifact_path, sha256, saved_as}]`: files copied into the evidence bundle |
| `classification` | a key of the classification table below; `null` while running |
| `control_execution_id` | the control run's id when one ran, else `null` |
| `environment_changed_since_credit` | boolean: the approved recipe differs from the one the feature was credited under |
| `started_at`, `finished_at` | ISO times (`finished_at` is `null` while running) |

A `pass` record has every phase `ran` and `ok`, every step `verified`, and a deployment. This is derived from the recorded results and never from a summary flag.

## Evidence bundle

`evidence/<execution_id>/` holds each artifact a step declared with `artifact_path`, copied out of the container and checked against the receipt's `artifact_sha256`, named `<step>-<basename>` (the `saved_as` field), and `bundle.json`: `{execution_id, receipts: [E-… ids], artifacts: [...]}`. A failed artifact stays in the bundle marked `status: "failed"` with its `problem`. Raw command output is never stored; only the selected assertion and outcome are, in the receipts.

## Receipts

Every step runs through the deployment store's `store.check`, the same call `run_claim_check` makes. Its receipts stay where it writes them, `<stateDir>/orbstack/<execution_id>/E-*.json`, and the execution record's `evidence_id` fields point at them. S05 reads them there; the map writes no copy.

## Classifications

`classify` in `server/verification-run.mjs` returns one of these for a finished run. `CLASSIFICATIONS` in `server/verification-map.mjs` maps each result to a one-line meaning.

| Condition | Result |
|---|---|
| Launch failed or no approved recipe | `environment_blocked` |
| Doctor ownership or revision check failed | `instance_mismatch` |
| Doctor environment-hash or readiness check failed | `environment_blocked` |
| Doctor helper-digest check failed, or a `precondition` Drive step failed | `procedure_drift` |
| An `action` or evidence step failed, and `credit.json` has no entry for this feature id | `unclassified` |
| Same failure, the feature id has a credit entry: the control run (the **current** procedure at the credited revision) passes | `product_defect` |
| Same, control's Launch or Doctor ownership, revision, environment or readiness check fails (spec D10) | `environment_blocked` |
| Same, control's Doctor helper-digest check fails | `unclassified` |
| Same, control fails elsewhere | `procedure_drift` |
| Every phase ok | `pass` |

The control uses the credited revision, whatever feature hash was credited. A wrongly edited procedure (new hash, so `draft`) is still told apart from a product change: the procedure fails on the revision that once passed, so it is `procedure_drift`. A feature id never credited has no known-good revision, so it is `unclassified`.

## Cleanup record

`executions/<execution_id>.cleanup.json`, schema 1. Cleanup writes only this file; each later cleanup call rewrites it with the same content when nothing is left to do. Cleanup failures never change the classification: they set `residual` and make the command exit 1.

<!-- example: cleanup -->
```json
{
  "execution_id": "i-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "ok": true,
  "steps": [
    { "name": "cleanup-note", "outcome": "verified" },
    { "name": "stop", "deployment_id": "66666666666666666666666666666666", "outcome": "stopped" }
  ],
  "removed": ["66666666666666666666666666666666"],
  "residual": [],
  "worktree_removed": true,
  "finished_at": "2026-01-01T10:03:10.000Z"
}
```

| Field | Meaning |
|---|---|
| `execution_id` | the execution cleaned up |
| `ok` | boolean: cleanup finished with nothing left over |
| `steps` | the cleanup steps and stop results, in order |
| `removed` | deployment ids stopped by this cleanup |
| `residual` | ids of resources still present (containers, volumes, networks, or a deployment that was not touched because it is not the execution's own); never removed by the tool |
| `worktree_removed` | boolean: the execution's own worktree is gone |
| `finished_at` | ISO time |

## Credit

`credit.json`, schema 1. Its only writer is `recordCredit` in `server/verification-map.mjs`.

<!-- example: credit -->
```json
{
  "schema_version": 1,
  "features": {
    "create-item": {
      "feature_sha256": "2222222222222222222222222222222222222222222222222222222222222222",
      "execution_id": "i-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      "revision": "5555555555555555555555555555555555555555",
      "environment_sha256": "4444444444444444444444444444444444444444444444444444444444444444",
      "credited_at": "2026-01-01T10:03:11.000Z"
    }
  }
}
```

A feature is credited only by `run --approve` after a run classified `pass` whose cleanup record has `ok: true` and an empty `residual`.

`recordCredit` also requires: a finished, non-control execution of the feature's exact current hash (`--expect` is a prefix of at least 8 hex characters of it), recorded results that are a pass, a valid map, and an environment hash. It refuses otherwise and writes nothing. A feature's status is `credited` when its entry matches the current hash and its `source_paths` are unchanged since the credited revision, `stale` when they changed, and `draft` otherwise.

## Authoring and use

`/spec-environment <repo> --verification` writes a map the way it writes a recipe: it surveys the repo first (surface, drive, observe, isolate), seeds three to five features for a repo without a map, holds every procedure to the proof standards (the real user path, the action and its resulting state, side effects checked, mocks only at an existing production boundary, a missing precondition written down as a failure) and credits a feature only by a passing run. `--maintain` with no `--feature` runs the whole map and lists changed user-facing flows no feature covers. In the pipeline, spec-flow lists a repo's credited features in the stage 3 brief, and spec-ralph's QA pass runs the credited features that cover a changed flow against the merged head (`run --rev`, never `--approve`), using the browser pass only for the flows no feature covers.

## Guarantees

- **Owned-only cleanup.** The execution record is the only source of what an execution owns: its worktree path and the deployments under its own run id. A deployment that does not live in the execution's directory or name its own `specwf-<id>` project is never touched and is reported `residual`. Cleanup never prunes, never removes another worktree, and never removes a container, volume or network (it only reports them).
- **Credit only by a passing run.** `recordCredit` is the only writer of `credit.json`, and it refuses anything but a finished, passing, cleaned-up run of the exact feature hash. Nothing else (a control run, a failed run, the CLI's `status`) credits a feature.
- **Independence from recipe approval.** The map and the environment recipe are approved separately. This code never reads or writes the recipe's approval record (`<stateDir>/environments/`). Editing the map does not change the recipe's approval, and approving the recipe does not credit any feature.

## What S03 does not do

- It adds no tracker tool, no `create_impl_run` change and no gate integration. S05 integrates maps with the tracker, and consumes this page to do so.
- It is single-repo: schema v1 refuses a workspace manifest. S05 lifts this.
- It changes no recipe schema, and no file of the tracker, environment or OrbStack runtime (`server/impl.mjs`, `server/review-tracker.mjs`, `server/environment.mjs`, `server/orbstack.mjs`, `server/env-preflight.mjs`). `test/verification-map-boundary.mjs` checks this at build time.
