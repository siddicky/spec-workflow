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
- **Property pin.** An AC for a promise that depends on retries or the order of events (a "Never acceptable" item) ends `Property pin: yes` when the user takes the offer. The interview writes it as a promise over all those cases and adds an AC for what must remain possible.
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

### Stakes

The spec's `## Stakes` section copied word for word, or `None stated: defaults apply` when the spec has none. The build does not parse it. It is there because gate reviewers see the plan, not the spec, and rate each finding's realism against it: damage in "Never acceptable" keeps its severity at any realism, and a finding that needs a coincidence the spec does not call routine ships as a known issue in `.claude/specs/<slug>.known-issues.md`.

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

#### Property pins

A pin may state a rule that a model checker decides, instead of one behaviour an example test covers. Use it for a promise over retries or the order of events (see [Property pins in How it works](how-it-works.md#property-pins)).

```markdown
## Pins
- P-3.1 [property: model] For one purchase, the provider records at most one successful charge across all attempts.
  Covers: `src/pay/adapter.ts`, `src/pay/retry.ts`
```

- **The marker** `[property: <kind>]` follows the pin id. `model` is the only kind this release supports; another kind is a lint warning and the pin is an ordinary pin.
- **`Covers:`** is an indented line below the pin: backticked repo-relative paths, globs allowed, naming the production files the model mirrors. It is stored on the pin and is not part of its text. The gate uses it to tell whether a wave touched what the model describes, so a property pin without one draws a lint warning.
- **The AC's check** is the runner command, tagged `[static_assertion]`: `` | AC-3 | 2 | `formal/checkout/tlc-check.sh P-3.1` [static_assertion] | ``. It counts as evidence only when its log has the line `P-3.1: holds`.
- **Three ACs per rule.** The promise (its pin carries the marker), what must remain possible (an ordinary AC: "an ordinary purchase completes") and the seam (an ordinary test that the code does what the model's guard assumes, for example "the adapter sends the same key on both attempts"). The plan adds the seam; the spec does not state it.
- **Lint.** The warning for pins on an AC whose check runs no test is skipped when all of the AC's pins are property pins. The other AC rows keep their ordinary tests and pins.

### Property files

Binds the files that define what the rule means. Only a plan with a property pin has it.

```markdown
## Property files
- P-3.1 `formal/checkout/Rules.tla` sha256:<64 hex digits>
- P-3.1 `formal/checkout/Normal.cfg` sha256:<64 hex digits>
- P-3.1 `formal/checkout/Broken.cfg` sha256:<64 hex digits>
- P-3.1 `formal/checkout/tlc-check.sh` sha256:<64 hex digits>
- P-3.1 `formal/checkout/Checkout.tla` unbound
```

One bullet per file: the pin id, a backticked path relative to the repo the AC's check runs in, then `sha256:<hex>` (bound) or `unbound`.

- **Bound** files (the rule, the bounds, the broken configuration and the runner script) cannot change during the build. Before a check whose AC has property pins runs, the harness hashes each bound file in the check's working directory. A missing, differing or symlinked file makes the row not accepted and names the file, and the check does not run. The tracker also pauses the run, at a lane iteration or a merge, until the operator decides: restore the files or revise the plan.
- **Unbound** files (the model body) are not hashed. The lane keeps the body true to the code, and listing it lets the gate see when a wave touched it.
- A property pin with no bound file (none listed, or all `unbound`) is a plan problem, and `create_impl_run` refuses the plan. Files listed for a pin without the marker are ignored, with a lint warning.
- The runner script is a bound file, so a check command such as `formal/checkout/tlc-check.sh P-3.1` resolves at create time even though the file is not in the repo yet.
- **Where the files come from.** The plan's author drafts them in `.claude/specs/<slug>.model/`, beside the plan, mirroring repo-relative paths (`formal/checkout/Rules.tla` is `.claude/specs/<slug>.model/formal/checkout/Rules.tla`). A multi-repo plan may put a repo's files under `<alias>/` there. Build preflight takes a listed file from the repo only when it is committed at HEAD; otherwise it must be a regular file (not a symlink) in the model directory. It refuses a listed file (bound or unbound) with no such source, and a bound file whose digest differs from the plan. On the first iteration of each lane of the delivering task, the harness copies every listed file the lane's worktree lacks; it never overwrites, and a later iteration places nothing, so a bound file deleted later stays missing and is named. In a multi-repo plan the delivering task is the first delivering step in the repo the AC's check runs in.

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
