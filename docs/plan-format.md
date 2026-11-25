# Spec and plan format

Both files live in `.claude/specs/` (for a multi-repo plan, the workspace's `.claude/specs/`). The skills write them; you approve them. This page is the reference for what each section means to the stages that read it.

## Spec: `<slug>.md`

Written by `/spec-interview`.

```markdown
# Export as JSON
> Status: APPROVED by user on 2026-11-14

## Goal
## Fact base
## Locked decisions
## Alternatives considered
## Unconfirmed assumptions
## Acceptance criteria
- AC-1: `export --json` writes one JSON object per record to stdout.
- AC-2: an unknown field name exits 2 with the field named on stderr.
## Non-goals
## Open items
## Ambiguity
## Challenge mode
```

- **Status line.** `> Status: DRAFT — unapproved` until you approve; `> Status: APPROVED by user on <YYYY-MM-DD>` after. `/spec-ralplan` refuses anything else.
- **Acceptance criteria.** Numbered `AC-n`. Each names an outcome a test can observe and that fails on today's code, or says why it cannot (an absence check, or a pure refactor).
- **Ambiguity.** The interview's final score, the threshold, and whether the threshold came from `--threshold` or the default (10%).

## Plan: `<slug>.plan.md`

Written by `/spec-ralplan`. The build reads the sections below; others (Context, Critical files, Reused utilities) are for people and reviewers.

```markdown
# Export as JSON
> Status: APPROVED by user on 2026-11-14

## Steps
1. **Serializer.** Add `toJson` in `src/export/json.ts`; tests in `test/json.test.ts`.
   Depends on: none
   Files: `src/export/json.ts`, `test/json.test.ts`
2. **CLI flag.** Wire `--json` in `src/cli.ts`.
   Depends on: step 1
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

### Research bases

Record each revision used for source research under `## Research bases` in a `Repo | Ref | Commit` table. Use `repo` for a single repository and the workspace aliases for a multi-repo plan. Use full commit SHAs. The build preflight compares these SHAs with the proposed build heads and lists changed files when it finds a mismatch. A commit that records only the approved plan and optionally its matching spec needs no source revalidation.

### Steps

Numbered top-level items. Each step becomes one build task.

| Line | Meaning |
|---|---|
| `Depends on: step 2, step 4` | The task starts only once those steps have merged. `none`, `n/a` and ranges (`steps 3-5`) parse. An unknown step or a cycle makes the build refuse the plan. |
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

## Previewing a plan

```
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

It prints what the build will see, without starting one: tasks with their dependencies and pins, the wave-1 tasks, the pins the wave gate will check, unpinned ACs, and every warning. `/spec-flow` shows the same preview in its brief before a build.
