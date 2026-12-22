---
name: spec-environment
description: "Creates or revises a repo's environment recipe (the repo's .spec-ralph/environment.json): surveys the repo, drafts an inline Compose recipe, shows it to the operator, writes it on their answer, checks it, runs it once on the host and in containers, and approves it after a full pass. It writes a file in the repo, runs the recipe's setup commands and tools on the host and starts containers, so it runs only on /spec-environment or when spec-flow starts it after the operator's go-ahead, never on the agent's own judgment and never from inside a build. Not for editing a recipe to make a build pass."
argument-hint: "<repo> | --workspace <root> [--plan <plan.md>] [--revise] [--auto | --no-auto] [--verification [--feature <id>] [--maintain]]"
---

# spec-environment

**On Codex**, read [Codex runtime conventions](../../references/codex-runtime.md) before following this procedure.

A spec-ralph build runs only from an approved `<repo>/.spec-ralph/environment.json` and from nothing else. This skill is the one place that file gets authored: once, outside any build, shown to the operator in full before it is written, run once before it is approved. Inside a build the recipe stays untouchable (spec-ralph: never derive, write, trim or edit a recipe to make a build pass).

Run only on the operator's ask (`/spec-environment ...`) or when spec-flow starts it after the operator's Go. Never start it from a build or a review.

## Input

`<repo>` (one repo) or `--workspace <root>` (the repos of a workspace; list them with `${CLAUDE_SKILL_DIR}/../spec-flow/scripts/workspace_info.mjs`). With `--plan <plan.md>` only the repos its `## Repos` changes. `--revise` drafts a new version of a recipe that is already approved; without it, an approved and valid recipe is reported and the skill stops.

The scripts: `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/check-environment.mjs` (below, `check`). It prints JSON.

**Auto mode (`--auto | --no-auto`).** Resolve effective auto mode from the CLI flag (`--auto` → `on`, `--no-auto` → `off`, which always overrides a saved `auto: true` in `settings.json` and keeps every confirmation interactive), else read `auto` from `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/spec-settings.mjs args --stage environment` (default `false`). When `auto` is `on`:
- Print the full drafted recipe/manifest table before writing, just as in interactive mode.
- Auto-confirm `base_branch` from the plan (or checked-out branch) and auto-classify standard off-the-shelf third-party backing images (`postgres`, `mysql`, `mariadb`, `redis`, `valkey`, `minio`, `localstack`, `mailpit`, `kafka`, `rabbitmq`, `nats`, `clickhouse`, `elasticsearch`, `opensearch`, `mongo`, `nginx`) as third-party while flagging/rebuilding any repo-code service from the snapshot. If a service's third-party vs repo-code role is genuinely ambiguous, stop and ask the operator.
- Auto-select **`Write it (Recommended)`** (logging `[auto] Selected recommended: Write it (.spec-ralph/environment.json)` or `[auto] Selected recommended: Write it (.spec-ralph/verification/)`), write the files, and run the mandatory container trial + approval (`check --trial --expect <sha8> --approve` or `verify-map.mjs run ... --approve --expect <sha8>`).
- **Hard safety stops remain identical:** stop immediately on any failed precondition (plan mode active, `docker --context orbstack info` failing, open build claim on the repo, or `environment.json` tracked by git), never run `approve-environment.mjs`, never `git add`, and stop to ask the operator if five trial repair rounds fail, if a repair would drop a service/tool/setup command or add a `secret_file`, before writing or approving any `host_mounts` entry (never auto-selected), or on `product_defect` / `environment_blocked` / `instance_mismatch` in `--verification --maintain`.

`--verification` runs only the section Verification maps (--verification) below: Flow steps 1-6 do not apply to it, and an approved recipe does not stop it, since it is that mode's precondition.

## Flow

1. **Preconditions.** Plan mode off; `docker --context orbstack info` works (the checks need it even when they start nothing). Run `check <repo>...` (a workspace: `--workspace <root>`) for the current state: the file's problems, its hash and whether it is approved.
   - **Stop when a build is open on the repo:** a claim in `<workspace>/.spec-ralph/state.json` `claims`, or an open `<repo>/.spec-ralph/tracker.json` (a single-repo build has no claim; read its status the way spec-flow does). Editing a recipe under a build breaks that build.
   - **List open review runs** (`state.json` `reviews`, `<repo>/review-run/tracker.json`) and warn: approving the first recipe of a repo makes it the only source of that repo's later deployments, and a deployment is refused while any of its repos has no approved recipe. With `--revise`, editing an approved recipe takes it away from those reviews until the new one is approved. With `--plan`, also name the workspace repos the plan does not change: approving the plan's repos makes the recipe the only source for the whole workspace.
2. **Survey, read-only.** Compose files and overlays, Dockerfiles, manifests and lockfiles, runtime pins, package scripts, CI config, README and INSTALL, `.env.example` and, with `--plan`, the plan's Verification commands and pins. List git-ignored env files by name only; never open one.
3. **Draft**, by these rules:
   - **Inline `compose` only.** Flatten overlays into one model. No `include`, no `extends` that names a file, no `compose_file`. None of the service keys a deployment refuses: `container_name`, `privileged`, `devices`, `network_mode`, `pid`, `ipc`, `cap_add`, `security_opt`, `develop`, `runtime` and the like. No external networks, volumes, secrets or configs. No fixed host port (published ports are rebound to loopback). No `build.additional_contexts`, `build.ssh` or `build.network: host`.
   - **No host environment.** Deployments run with no host environment, so every `${VAR}` becomes a throwaway literal test value. Real secrets never reach containers unless the operator opts in with `host_mounts.secrets` (below): `secret_files` are copied only for host commands, are left out of the snapshot and may not be named in the Compose model. A git-ignored `env_file` is not in the snapshot either.
   - **What the snapshot holds:** the tracked files of HEAD plus the non-ignored files `setup_cmds` create. Never ignored files (`node_modules`, build output) and never uncommitted edits. Binds are forced read-only; anything a container writes goes on a named volume or tmpfs.
   - **Host mounts are opt-in and never your idea.** Only when the operator asks for a file or directory the snapshot cannot hold, add `"host_mounts": {"binds": [{"source", "service", "target"}], "secrets": [{"file", "service", "target"}]}`. Every mount is read-only. A bind `source` is relative to the repo's main checkout or absolute (no `~`), must exist, and may not be inside or hold the repo, hold the home directory, or overlap the tracker's state or the container engine's directories. A secret `file` must also be in `secret_files`. The Compose model itself names neither: the tracker adds the mounts after checking it. Tell the operator what the choice means: every deployment of the recipe (trial, lanes, merge, gate, PR review) gets the mounts, so any lane can read them and the code in it, including a reviewed PR's, can send them over the network; the approval covers the declaration and where each path resolves, not the contents; redaction of a mounted secret is best-effort (the whole text and JSON string values of 8 or more characters).
   - **Every service that runs the repo's code builds from the snapshot or binds it**, never a host-built image tag. Dependencies install in the image build: `build: {context: ".", dockerfile_inline: "FROM ...\nCOPY . /app\nRUN ..."}` is accepted and covers a repo with no Dockerfile. `up --build --wait` shares one 600 s cap, 120 s of it for readiness.
   - `check` warns on each listed service with neither `build` nor a snapshot bind. Ask the operator to class each one (third-party, such as postgres, or the repo's own code) before the first trial (under `--auto`, standard third-party backing images listed above are auto-classified as third-party; stop and ask if ambiguous). The answer is not stored.
   - `tools` run on the host before the deployment starts, so a command that needs a running service is a build `runtime.checks` entry, not a tool.
   - A repo with no services of its own gets one container that runs its commands. In a workspace, service, network and volume names are unique across the repos, and no setup command may need another repo's worktree. Health checks are recommended, not required.
   - `base_branch` from the plan or the checked-out branch, confirmed with the operator (auto-confirmed from the plan / checked-out branch under `--auto`).
4. **Show, then write.** Present the whole recipe and a short table: every host command (`setup_cmds`, `tools`), each service and image, the secret files, each host mount with its resolved path (`realpath`) and what it exposes, and what was left out of the repo's own Compose setup and why. Ask with `AskUserQuestion`: **Write it (Recommended)** · **Change** · **Stop** (under `--auto`, log `[auto] Selected recommended: Write it (.spec-ralph/environment.json)` and proceed; with any `host_mounts` entry, ask even under `--auto`). Write `<repo>/.spec-ralph/environment.json` (the main checkout, never a linked worktree) only on **Write it**. Never `git add` it. If the path is tracked by git, say so and stop.
5. **Check, trial, repair: automatic.** **Write it** covers this whole step; there is no further Go. Run `check` (static), then `check --trial --expect <sha8>` with the hash it printed (a workspace: `--expect alias:sha8,alias:sha8`). On a failure, read only the tail of the one log the result names, fix the recipe, write it, and run both again; report each change in one line as it goes. Never copy log output into chat or a file: a setup command can print a secret. Stop and ask the operator only when: five rounds have failed; a fix would drop a service, tool or setup command, add a secret file, or add or change a host mount; or the repo's code cannot be built from the snapshot. The trial runs every passing setup command a second time in the same worktree (`setup_rerun` items), because a lane reruns setup there after a failed iteration: a `setup_rerun` failure means a command is not safe to repeat (`cp -n` exits 1 on macOS once its target exists). Name the command to the operator; when it calls the repo's own script or package task, that is the repo's to fix, so flag it and ask rather than rewrite it.
6. **Approve.** The last round runs as `check --trial --expect <sha8> --approve`. When every item of the trial passed, the script records the approval for exactly the hash it trialled (every repo of a workspace, or none). This is the only way this skill approves, and it never runs `approve-environment.mjs`. A recipe with `host_mounts` also needs `--allow-host-mounts`: pass it only after the operator agreed to these mounts and the warnings `check` prints for them. Then show the final recipe, what changed since **Write it**, the approved hash per repo and the open-review warning from step 1. Any later edit unapproves the recipe. A build still runs its own preflight (`preflight_impl_run`) before it starts.

## Rules

- A recipe is approved here only by a full trial pass of that exact hash. A failed trial approves nothing.
- Never edit a recipe that a build is using, and never approve one from inside a build.
- Never run the operator's terminal command `approve-environment.mjs` yourself; it stays the way to approve a hand-written recipe.
- Never read a git-ignored env file or a secret file. Name them in `secret_files` only when a host command needs them or the operator asks to mount one.

## Verification maps (--verification)

A verification map is the repo's written procedure for proving one feature works on a deployment: a manifest entry, `features/<id>.md` and any helper, under `<repo>/.spec-ralph/verification/`. This section authors and maintains it. The scripts below print JSON.

Run only on `/spec-environment --verification` or when spec-flow starts it after the operator's Go, never inside a build. The repo needs an approved recipe first. Without one, say so and stop.

### Author

1. **Survey, read-only.** Read the feature's code and its tests. Do not open a git-ignored env file or a secret file. Answer these from the repo and ask the operator only what the code cannot show:
   - **Surface:** what a user touches (a web page, a CLI, an API, a library). Map the primary one and name the others.
   - **Drive:** the repo's own harnesses first (Playwright or Cypress specs, PTY helpers, HTTP routes a test already calls), then a plain recipe for the surface: HTTP for a service, a PTY for a CLI, a browser for a web page.
   - **Observe:** what the deployment can show as evidence: response bodies, files written, rows, logs, exit codes.
   - **Isolate:** whether two deployments can run side by side. When they cannot, the procedure says so.
   A repo with no map yet gets entries for its top three to five user-facing features (from routes, commands, menus and docs). Prove one with step 4 before handing over; the rest stay uncredited until each runs.
2. **Draft** the manifest entry, `features/<id>.md` and any tracked helper with its sha256. The procedure meets these proof standards:
   - It drives the real user path, never an internal setter or a test-only endpoint.
   - It records the action and the state that results, and checks each side effect (a file, a row, a message) next to what a user sees.
   - It uses a mock only where production already isolates that external system. A dry-run or test mode is verified by observing what it skips, not trusted by its name.
   - A precondition the seed data lacks is a failure, written in the feature's `features/<id>.md`. The procedure is never weakened to pass.
3. **Show, then write.** Present the manifest entry, the procedure and each helper with its sha256. Ask with `AskUserQuestion`: **Write it** · **Change** · **Stop** (under `--auto`, select **Write it** as the recommended default, log `[auto] Selected recommended: Write it (.spec-ralph/verification/)`, and proceed). Write `.spec-ralph/verification/` only on **Write it**, and never `git add` it.
4. **Check, then run and credit.** Run `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs check <repo>`, then `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs run <repo> --feature <id> --approve --expect <sha8>`, with the feature hash prefix `check` printed. Credit comes only from a passing run. A failed run credits nothing.

### Maintain (`--maintain`)

With no `--feature`, `--maintain` covers the whole map: it runs every manifest feature once, in manifest order, and lists the user-facing routes, commands or screens changed since the map's last credit that no feature covers, each with its source path. A listed gap is offered for **Author**; it is never written here.

`--maintain` runs the feature first, with `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs run <repo> --feature <id>`, and reads its classification:

- `product_defect` → report the defect and **never edit the procedure**;
- `procedure_drift` → draft a revision, ask **Write it** · **Change** · **Stop** (auto-selecting **Write it** under `--auto`), re-run and re-credit;
- `environment_blocked` → point to `/spec-environment --revise`;
- `instance_mismatch` → report it and stop;
- `unclassified` or `pass` → report it and stop. Never edit the procedure.

### Rules for maps

- Never edit a map to make a run pass.
- Never read evidence files into chat beyond their names and hashes.
