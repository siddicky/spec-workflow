# Spec and plan format

Both files live in `.claude/specs/` (for a multi-repo plan, the workspace's `.claude/specs/`). The skills write them; you approve them. This page is the reference for what each section means to the stages that read it.

## Spec: `<slug>.md`

Written by `/spec-interview`.

```markdown
# Export as JSON
> Status: APPROVED by user on 2026-11-14

## Goal
## Project state
- Work: existing (a change to the export command)
- What exists that the change must fit: `src/cli.ts` parses flags; records come from `src/store.ts`.
- Limits: the text export keeps its output byte for byte.
## Fact base
## Locked decisions
## Alternatives considered
## Unconfirmed assumptions
## Acceptance criteria
- AC-1: `export --json` writes one JSON object per record to stdout.
- AC-2: an unknown field name exits 2 with the field named on stderr.
## Stakes
- Never acceptable: a record dropped from the export without an error.
- Routine scale and workflow: up to 10,000 records, run by hand.
- Acceptable to ship and fix later: a slow export of a very large table.
## Non-goals
## Open items
## Ambiguity
## Challenge mode
```

- **Status line.** `> Status: DRAFT — unapproved` until you approve; `> Status: APPROVED by user on <YYYY-MM-DD>` after. `/spec-ralplan` refuses anything else.
- **Acceptance criteria.** Numbered `AC-n`. Each names an outcome a test can observe and that fails on today's code, or says why it cannot (an absence check, or a pure refactor).
- **Stakes.** Three lines: what must never go wrong (damage that blocks shipping however unlikely; "None beyond the defaults" means money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone), the routine scale and workflow, and what the user accepts shipping broken and fixing when production shows it. Reviews rate every finding against it.
- **Project state.** Three lines directly after the Goal: whether the work is new or existing, what exists that the change must fit (modules, interfaces, data, conventions, with `path:lines`), and the limits the change must respect. The interview counts it as a weight-3 entity, and the spec is not offered for approval while the section is empty. `/spec-ralplan` checks every step against it, and the plan review reports a step that ignores a stated limit.
- **Promises over retries and order.** An AC for a promise that depends on retries or the order of events (a "Never acceptable" item) is written over all those cases, with an AC for what must remain possible. The build ships with the examples it can test; the rest is checked after the build by the [guard stage](#the-guard-stage-spec-guard).
- **Ambiguity.** The interview's final score, the threshold, and whether the threshold came from `--threshold` or the default (10%).

## Plan: `<slug>.plan.md`

Written by `/spec-ralplan`. The build reads the sections below; others (Context, Critical files, Reused utilities) are for people and reviewers.

```markdown
# Export as JSON
> Status: APPROVED by user on 2026-11-14

## Stakes
- Never acceptable: a record dropped from the export without an error.
- Routine scale and workflow: up to 10,000 records, run by hand.
- Acceptable to ship and fix later: a slow export of a very large table.

## Steps
1. **Serializer.** Add `toJson` in `src/export/json.ts`; tests in `test/json.test.ts`.
   Depends on: none
   Builds on: `src/store.ts` (the record type)
   Files: `src/export/json.ts`, `test/json.test.ts`
2. **CLI flag.** Wire `--json` in `src/cli.ts`.
   Depends on: step 1
   Builds on: `src/cli.ts` (flag parsing), `src/export/json.ts` (step 1)
   Files: `src/cli.ts`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1, 2 | `npx vitest run test/cli-json.test.ts` |
| AC-2 | 2 | `npx vitest run test/cli-fields.test.ts` |

## Pins
- P-1.1 each record is one line of valid JSON
- P-2.1 an unknown field exits 2 and names the field on stderr

## Verification
- `npm test`

## Protected paths
- `test/fixtures/golden/**`
```

### Stakes

The spec's `## Stakes` section copied word for word, or `None stated: defaults apply` when the spec has none. The build does not parse it. It is there because gate reviewers see the plan, not the spec, and rate each finding's realism against it: damage in "Never acceptable" keeps its severity at any realism, and a finding that needs a coincidence the spec does not call routine ships as a known issue in `.claude/specs/<slug>.known-issues.md`.

### Research bases

Record each revision used for source research under `## Research bases` in a `Repo | Ref | Commit` table. Use `repo` for a single repository and the workspace aliases for a multi-repo plan. Use full commit SHAs. The build preflight compares these SHAs with the proposed build heads and lists changed files when it finds a mismatch. A commit that records only the approved plan and optionally its matching spec needs no source revalidation.

### Steps

Numbered top-level items. Each step becomes one build task.

| Line | Meaning |
|---|---|
| `Depends on: step 2, step 4` | The task starts only once those steps have merged. `none`, `n/a` and ranges (`steps 3-5`) parse. An unknown step or a cycle makes the build refuse the plan. |
| `Builds on: ...` | Every step has one: the backticked repo-relative paths of the existing code the step relies on (line ranges or symbols may follow in parentheses), or `Builds on: nothing (new)`. A cited path must be in the base commit's tree, or be in the `Files:` of a step this one depends on (directly or through others); a file that exists only in your working directory, or only in the `Files:` of an unrelated step, does not count, and the build refuses the plan naming the step and the path. A step with no `Builds on:` line is a warning. The paths are not files the step edits, so they never keep two steps out of one wave. In a multi-repo plan the path is checked in the step's own repo. The base commit is the tip of the recipe's `base_branch` (the checked-out commit when the repo has no recipe file); the preview prints which commit it checked. `/spec-ralplan` does not offer a plan for approval while the preview shows a `Builds on:` warning or problem. |
| `Files: ...` | Backticked paths the step creates or edits (bullet lines of paths below it count too). Two tasks that declare the same file never run in the same wave. |
| `Repo: <alias>` | Multi-repo plans only: the one repo this step changes. See [Multi-repo builds](multi-repo.md). |

A plan with no `Depends on` line at all, or a step that declares no file, is allowed with a warning: routing falls back to plan order and cannot keep overlapping steps apart.

### Splitting a large step

A step becomes one task, and a task has one acceptance decision. The attester judges the whole diff, so when one behaviour is wrong the whole task is rejected, and no coherent part can finish while another still needs repair. Split a step by behaviour that can be verified independently:

- **Separate acceptance decisions.** Give each behaviour its own step, its own AC check and its own pins. For a messaging inbox that could be client compatibility (the generated client matches its lock file and existing callers still type-check), the request lifecycle (sign-out and disabling make late responses harmless) and thread arrival and scroll behaviour. Each can be accepted, or sent back, without the others. Prefer one delivering step per AC: that check runs in the task's lane after every iteration, while an AC that several steps deliver is only a merge check, and runs once all of them have landed.
- **A single writer for shared state code.** One step lists the shared store or reducer in `Files:`, and the steps that use it `Depends on` that step.
- **One integrated scenario before accepting the feature.** The last step depends on the others and delivers an AC whose check runs one scenario across them (an end-to-end or browser test), so the feature is accepted on the combination as well as on the parts.

```markdown
1. **Client.** Regenerate the API client.        Depends on: none
2. **Inbox lifecycle.** Cancel work on sign-out.  Depends on: step 1
3. **Thread arrival and scroll.** Keep position.  Depends on: step 1
4. **Integrated scenario.** One browser run.      Depends on: step 2, step 3
```

**The lint.** `create_impl_run` and the plan preview warn `T-n carries N pins across AC-x ...` for a step that carries more than 8 pins, or 5 or more pins while its `Files:` span 3 or more areas. A step carries the pins of every AC it delivers. An area is the first path segment (`src`, `tests`, `docs`); under `apps`, `packages`, `services`, `libs`, `modules`, `projects`, `crates` and `plugins` it is the first two (`apps/web` and `apps/api` are two areas), and a file at the repo root belongs to no area. It is a warning: a plan that keeps the step still builds.

### AC trace table

Three columns: `| AC | Delivering step | Verified by |`. The check is the first backticked command in the last column whose program resolves on your login `PATH`.

- **One delivering step:** the check runs in that task's lane after every iteration, and again at every merge.
- **Several delivering steps:** the check is a merge check. It runs only once every delivering task has landed; before that it is expected to fail.

The check must fail if the AC's behaviour were missing. The plan preview warns about checks that cannot: a whole-suite runner with no selector, an existence-only `test -f`, a `grep` that already passes, or `true` / `echo`.

A `[new]` test check that names test files must name files its step creates, and that step's `Files:` line lists them. Runners such as vitest and `encore test` skip a path that does not exist and exit 0, so on the base the check would pass without testing anything. The preview warns when a `[new]` check names a file that is absent at base and that no step's `Files:` mentions, and a build fails such a check until the files exist.

### Pins

The behaviours the tests must cover, one per line:

- `- P-<ac>.<n> <behaviour>`: for example `P-3.1`, `P-3.2` for AC-3. An indented line continues the pin above it.
- `- AC-<n>: no test: <refactor | absence | docs> — <reason>`: an AC no test can pin.

A pin is a behaviour the wave gate checks the tests cover, not a test written first. The plan is parsed and linted for pins, the preview shows them, and the gate's verify lane gets the pins of every AC that has any as required coverage. A step that carries many pins draws the split warning described under [Splitting a large step](#splitting-a-large-step).

### The guard stage (`spec-guard`)

A plan no longer carries rules for a model checker. A build created by 1.26.0 or later refuses a plan with a `[property: model]` pin, a `## Property files` section, or a check that runs `tlc-check.sh`, and names `spec-guard`. Edge cases the build ships with are recorded in `<slug>.known-issues.md`; after a build closes `complete`, `/spec-guard <slug>` takes the entries the operator picks, states each as a rule with bounds and a broken configuration (a small TLA+ model under `<slug>.guards/<KI id>/`), and runs the checker through a recording script. The result goes to the guards file `<slug>.guards.md` beside the spec (the rule, the bounds, `pass` or `failed` with the counterexample trace) and to the entry's Status: `guarded <date>` or `guard failed <date>: <fix slug>`. The checker needs Java 11 or later, or Docker. A failure is offered as a fix spec `<slug>-ki-<n>`; the stage never gates a build and never changes code.

#### Property pins in runs created before 1.26.0

An open run created before 1.26.0 resumes under its old rules, including its property pins. The format below applies only to such plans.

A pin may state a rule that a model checker decides, instead of one behaviour an example test covers (see [Property pins in How it works](how-it-works.md#the-guard-stage)).

```markdown
## Pins
- P-3.1 [property: model] For one purchase, the provider records at most one successful charge across all attempts.
  Covers: `src/pay/adapter.ts`, `src/pay/retry.ts`
```

- **The marker** `[property: <kind>]` follows the pin id. `model` is the only kind; another kind is a lint warning and the pin is an ordinary pin.
- **`Covers:`** is an indented line below the pin: backticked repo-relative paths, globs allowed, naming the production files the model mirrors.
- **The AC's check** is the runner command, tagged `[static_assertion]`, and counts as evidence only when its log has the line `P-3.1: holds`.
- **`## Property files`** binds the files that define the rule, one bullet per file: the pin id, a backticked path, then `sha256:<hex>` (bound) or `unbound`. Bound files cannot change during the build; a missing, differing or symlinked one makes the row not accepted and pauses the run. Their source was `.claude/specs/<slug>.model/`.

### Test paths (optional)

Backticked globs that extend the built-in test-file matcher, for repos whose tests live somewhere unusual.

### Verification

For a manual runtime check, prefix the bullet with a unique marker such as `[manual:device]`. Supply the receipt procedure in `runtime.manual_checks["manual:device"]`. The tracker requires a receipt for that claim on the merged revision. Inline code in the procedure is descriptive.

Repo-wide commands (a full test suite, a type-check, a linter) that run at every merge. They are baselined before wave 1 and judged by delta, so a suite that already fails on the base only produces tasks for failures that are new.

### Protected paths (optional)

Backticked globs for files no lane may change unless its step names the path literally: golden fixtures, oracles, characterization data. An unnamed edit fails the iteration.

### Repos (multi-repo plans only)

```markdown
## Repos
- `api` — the backend
- `web` — the frontend
```

The aliases of the repos this plan changes. Its presence makes the plan a multi-repo plan; see [Multi-repo builds](multi-repo.md).

## The environment recipe

A build is proven locally, from one file per repo: `<repo>/.spec-ralph/environment.json`. `/spec-environment` creates it: it surveys the repo, shows you the recipe, writes it on your answer, runs it once and approves it after a full pass. You can also write it by hand. The tracker never writes it. It is the only source of a build's deployment: `runtime.recipe`, `runtime.compose_file` and `setup_cmds` in `create_impl_run` are refused.

```json
{
  "version": 1,
  "base_branch": "main",
  "setup_cmds": ["npm ci"],
  "compose": { "services": { "app": { "build": { "context": ".", "dockerfile_inline": "FROM node:22\nWORKDIR /app\nCOPY . .\nRUN npm ci" }, "command": ["npm", "start"] } } },
  "services": ["app"],
  "tools": [{ "name": "typecheck", "argv": ["npx", "tsc", "--noEmit"] }],
  "secret_files": [".env.test"]
}
```

| Field | Meaning |
|---|---|
| `version` | `1`. |
| `base_branch` | The branch whose tip the checkout must be when a build is created. |
| `setup_cmds` | Commands run in each worktree before anything else. |
| `compose` | An inline Compose model. A path to a Compose file is not accepted, and the model may not use `include` or an `extends` that names a file, so the approved hash covers the whole definition. |
| `services` | Names (at least one, all defined in `compose`) that must be running and healthy. |
| `tools` | `{name, argv}` commands run in a worktree after setup; each must exit 0. |
| `secret_files` | Repo-relative, git-ignored paths the harness copies from your checkout into every worktree it creates, before setup runs. Never into a snapshot, state, log or receipt. |

**Approval.** The recipe's SHA-256 is what is approved. A build is refused until the recipe is approved, in one of two ways. `/spec-environment` approves it after a full trial of that exact hash (`bin/check-environment.mjs --trial --approve`: setup commands and tools run on the host, one deployment starts and stops, and nothing is approved if any item fails). Or, for a recipe you wrote by hand, you run `node plugins/spec-workflow/review-tracker/bin/approve-environment.mjs <repo>` in a terminal: it prints what the recipe will run, and records the approval only when you type the first 8 characters of the hash. `bin/check-environment.mjs <repo>` alone runs the same file and deployment rules on a draft without running anything, so a mistake shows before the first approval. The refusal message gives the exact command; a build never approves a recipe, and the orchestrator prints the terminal command as `! <command>` and never runs it. An edit makes the recipe unapproved again, and a build created under one hash cannot start deployments under another. The approval record lives in the tracker's state directory, outside the repo.

**Before every build**, `preflight_impl_run` checks the approved recipe in a temporary worktree of the base commit (secret files, setup commands, tools, then a deployment with every listed service healthy) and records a pass. `create_impl_run` needs that pass; one pass allows one build.

**Claims that cannot be shown locally.** Every acceptance criterion, pin, Verification command and plan step with no acceptance criterion needs at least one of a `runtime.checks` entry, a `runtime.manual_checks` entry, or an `unprovable` reason the operator gave at creation. An ordinary claim may have both an automatic check and a manual procedure; a manual Verification item must have a manual procedure and cannot have an automatic check; a claim with an `unprovable` reason cannot also have a check or a manual procedure. The build is refused at creation while a claim has none of them. `complete` needs a receipt for each claim that has a check or a manual procedure; a claim with a reason needs none.

**The proof table.** A build's report opens with `## Proof`: the claims "not shown locally" with each reason (or `none`), then one row per acceptance criterion in plan order.

```markdown
## Proof
Not shown locally: none

| Criterion | Proof | Revision |
|---|---|---|
| AC-1 | E-0007 | 3f9c2ab |
| AC-2 | not shown locally: needs the real payment provider | n/a |
```

The Proof column is the receipt recorded on the last merge, `not shown locally: <reason>`, or `no proof recorded` for a run that closed without one. The Revision column is the integration head the receipt ran on (a workspace build names each repo's alias and head).

## Previewing a plan

```
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

It prints what the build will see, without starting one: tasks with their dependencies, `Builds on:` paths and pins (and which commit it checked them against), the wave-1 tasks, the pins the wave gate will check, unpinned ACs, and every warning. `/spec-flow` shows the same preview in its brief before a build.
