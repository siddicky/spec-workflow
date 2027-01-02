# Spec and plan format

Both files live in `.claude/specs/` (for a multi-repo plan, the workspace's `.claude/specs/`). The skills write them; you approve them. This page is the reference for what each section means to the stages that read it.

## Spec: `<slug>.md`

Written by `/spec-interview`.

````markdown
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
## Assumptions
```assumptions
A-1:
  claim: "the store can be read without a lock"
```
## Environment
- Variables: `STORE_URL` in local, staging and production, already set; no new one.
- Grants and permissions: read access to the store, which the text export already has.
- Secrets that may be empty: `STORE_TOKEN`, empty in local; the store is then opened without sign-in.
- Migration numbers: none added. `db/migrations/`: `main` uses 0001-0040, 0042; `release` uses 0001-0039.
## Acceptance criteria
- AC-1: `export --json` writes one JSON object per record to stdout.
```contract
ac: AC-1
requires:
  R1: store is readable
ensures:
  E1: stdout contains one JSON object per record
invariants:
  I1: text export output is unchanged
assumes:
  - A-1
```
- AC-2: an unknown field name exits 2 with the field named on stderr.
```contract
ac: AC-2
ensures:
  E1: unknown field exits 2 and names the field on stderr
```
## Stakes
- Never acceptable: a record dropped from the export without an error.
- Routine scale and workflow: up to 10,000 records, run by hand.
- Acceptable to ship and fix later: a slow export of a very large table.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator
## Non-goals
## Open items
## Ambiguity
## Challenge mode
````

- **Status line.** `> Status: DRAFT — unapproved` until you approve; `> Status: APPROVED by user on <YYYY-MM-DD>` after. `/spec-ralplan` refuses anything else.
- **Acceptance criteria.** Numbered `AC-n`. Each names an outcome a test can observe and that fails on today's code, or says why it cannot (an absence check, or a pure refactor), followed by a fenced ```` ```contract ```` YAML block (`ac`, `requires` (`R<n>`), `ensures` (`E<n>`), `invariants` (`I<n>`), `assumes` (`A-<n>`), and optional `verify: {E1: review}`). Every `ensures` and `invariants` clause becomes a verification obligation tracked by the build.
- **Stakes.** Five lines: what must never go wrong (damage that blocks shipping however unlikely; "None beyond the defaults" means money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone), the routine scale and workflow, what the user accepts shipping broken and fixing when production shows it, `Moves money or ownership: yes` or `no`, and `Owner of money, compliance and trust and safety:` a name or role (the operator unless they name another). Reviews rate every finding against it. When the `Moves money or ownership:` line is missing and the text of the spec's `## Stakes` names money or ownership, the planner asks the operator.
- **Project state.** Three lines directly after the Goal: whether the work is new or existing, what exists that the change must fit (modules, interfaces, data, conventions, with `path:lines`), and the limits the change must respect. The interview counts it as a weight-3 entity, and the spec is not offered for approval while the section is empty. `/spec-ralplan` checks every step against it, and the plan review reports a step that ignores a stated limit.
- **Environment.** Variables per environment, grants and permissions, secrets that may be empty and what the code then does, and the migration numbers in use on the default branch and on other long-lived branches. Names of secrets only, never values. A spec that needs none of them has the line `None: <reason>`. The interview looks these up before it asks, and `/spec-ralplan` turns each row the build depends on into a step, a check or an open item.
- **Promises over retries and order.** An AC for a promise that depends on retries or the order of events (a "Never acceptable" item) is written over all those cases, with an AC for what must remain possible. The build ships with the examples it can test; the rest is checked after the build by the [guard stage](#the-guard-stage-spec-guard).
- **Ambiguity.** The interview's final score, the threshold, and whether the threshold came from `--threshold` or the default (10%).

## Plan: `<slug>.plan.md`

Written by `/spec-ralplan`. The build reads the sections below; others (Context, Critical files, Reused utilities) are for people and reviewers.

```markdown
# Export as JSON
> Status: APPROVED by user on 2026-11-14

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a record dropped from the export without an error.
- Routine scale and workflow: up to 10,000 records, run by hand.
- Acceptable to ship and fix later: a slow export of a very large table.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator

## Steps
1. **Serializer.** Add `toJson` in `src/export/json.ts`; tests in `test/json.test.ts`.
   Depends on: none
   Builds on: `src/store.ts` (the record type)
   Files: `src/export/json.ts`, `test/json.test.ts`
   Empty `STORE_TOKEN`: this step's test opens the store without sign-in.
2. **CLI flag.** Wire `--json` in `src/cli.ts`.
   Depends on: step 1
   Builds on: `src/cli.ts` (flag parsing), `src/export/json.ts` (step 1)
   Files: `src/cli.ts`
   Open item: `STORE_URL` and the read grant; run the JSON export once on staging.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1, 2 | `npx vitest run test/cli-json.test.ts` |
| AC-2 | 2 | `npx vitest run test/cli-fields.test.ts` |

## Pins
- P-1.1 [AC-1.E1, AC-1.I1] each record is one line of valid JSON and text export is unchanged
  Wrong answer: one JSON array that holds all records
- P-2.1 [AC-2.E1] an unknown field exits 2 and names the field on stderr
  Wrong answer: exits 2 and prints only `invalid input`

## Verification
- `npm test`
## Protected paths
- `test/fixtures/golden/**`
```

### Service status

One row per service or integration outside the changed code that a step, pin or check calls, reads or writes (a search backend, a queue, a CDN, a third-party API, another team's service), or the line `None: no step depends on a service.`

```markdown
## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| search index | retired, calls kept | "Search moved to the database in March; leave the calls." (2026-12-08) | config `search.backend=db` (prod, read-only: `SELECT ...`); #412 merged 2026-03-02; stand-up notes 2026-02-27 | step 2, P-3.1, AC-3 check |
| mail provider | not known | "Not sure, ask ops." (2026-12-08). Ops asked 2026-12-08; verified by the plan owner before step 4 starts; either way the send is queued and retried | no production access to the provider console | step 4 |
```

The status is one of `in service`, `retired, calls kept`, `retired, calls removed`, `not known`. `/spec-ralplan` fills a row before the plan builds on the service: it researches first (code and configuration, read-only production, meeting notes, chat, tickets, pull requests in this repo and the organization's others), asks the operator with what it found, and records the answer in the operator's words with the date. The operator's answer decides, also against the research. A `not known` row says who verifies the status, when, and the behaviour in either state; it blocks only a step that would differ between the two.

The build does not parse the section. Plan reviewers check it: a step that depends on a service with no row, or a row with no operator answer, is a must-fix. A retired service never drops an acceptance criterion: the plan shows with a check that the promised behaviour still holds, or the criterion goes back to the operator as a spec change.

### Stakes

The spec's `## Stakes` section copied word for word, or `None stated: defaults apply` when the spec has none. When the `Moves money or ownership:` line is missing and the text of the spec's `## Stakes` names money or ownership, the planner asks the operator and writes the answer as that line, the one addition. The build does not parse the section; `contract-check.mjs` reads that line. It is there because gate reviewers see the plan, not the spec, and rate each finding's realism against it: damage in "Never acceptable" keeps its severity at any realism, and a finding that needs a coincidence the spec does not call routine ships as a known issue in `.claude/specs/<slug>.known-issues.md`.

### Failure tables

A plan whose Stakes say `Moves money or ownership: yes` has, under `## Failure tables`, one `###` table per outbound call with the cases `lost`, `late`, `repeated` and `after a switch` (an answer that arrives after a switch or a change of authority). A possible row has its expected result and a pin from `## Pins`; an impossible one has the reason. A plan without outbound calls has the line `None: <reason>` there instead. `contract-check.mjs` refuses a gap (`failure_table_problems`). The parts of such a plan that belong together:

```markdown
## Stakes
- Never acceptable: a card charged twice for one order.
- Moves money or ownership: yes
- Owner of money, compliance and trust and safety: the finance lead

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `npx vitest run test/charge.test.ts` |

## Failure tables
### Charge the card
| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | the retry returns the first charge | P-1.1 |
| late | yes | the late answer changes nothing | P-1.2 |
| repeated | yes | one charge | P-1.3 |
| after a switch | no | - | the provider cannot change during a charge |

## Pins
- P-1.1 [AC-1.E1] a retry after a lost answer returns the first charge's id
  Wrong answer: returns a new charge id
- P-1.2 [AC-1.E1] an answer that arrives after the retry leaves the order unchanged
  Wrong answer: the order is marked paid a second time
- P-1.3 [AC-1.E1] the same request sent twice makes one charge
  Wrong answer: two charges
```

The rows cover only what they test. `/spec-ralplan` files one known issue per table for the other orderings, and marks it for the owner:

```markdown
| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan failure table: Charge the card | [owner: money] two retries and a late answer overlap in an order no row covers | two charges for one order | refund the second charge and add the case as a row | open |
```

### Research bases

Record each revision used for source research under `## Research bases` in a `Repo | Ref | Commit` table. Use `repo` for a single repository and the workspace aliases for a multi-repo plan. Use full commit SHAs. The build preflight compares these SHAs with the proposed build heads and lists changed files when it finds a mismatch. A commit that records only the approved plan and optionally its matching spec needs no source revalidation.

### Steps

Numbered top-level items. Each step becomes one build task.

| Line | Meaning |
|---|---|
| `Depends on: step 2, step 4` | The task starts only once those steps have merged. `none`, `n/a` and ranges (`steps 3-5`) parse. An unknown step or a cycle makes the build refuse the plan. |
| `Builds on: ...` | Every step has one: the backticked repo-relative paths of the existing code the step relies on (line ranges or symbols may follow in parentheses), or `Builds on: nothing (new)`. A cited path must be in the base commit's tree, or be in the `Files:` of a step this one depends on (directly or through others); a file that exists only in your working directory, or only in the `Files:` of an unrelated step, does not count, and the build refuses the plan naming the step and the path. A step with no `Builds on:` line is a warning. The paths are not files the step edits, so they never keep two steps out of one wave. In a multi-repo plan the path is checked in the step's own repo. The base commit is the tip of the recipe's `base_branch` (the checked-out commit when the repo has no recipe file); the preview prints which commit it checked. `/spec-ralplan` does not offer a plan for approval while the preview shows a `Builds on:` warning or problem. |
| `Files: ...` | Backticked paths the step creates or edits (bullet lines of paths below it count too). Two tasks that declare the same file never run in the same wave. |
| `Effects: ...` | Optional. What the step's production code may newly reach: `none`, or a subset of `fs, net, clock, env, process, db, deps`. See [Effects](#effects-optional). |
| `Repo: <alias>` | Multi-repo plans only: the one repo this step changes. See [Multi-repo builds](multi-repo.md). |

`Product files:` is optional. A plan needs it when the repo's own product is a program that runs tests and a check runs tests through it. Under `hold_policy` `always_back` and `auto_policy` the build accepts a plan deviation when the task would close without the deviation, the reviewer's `DEFECT-FILES:` line is a usable file list, every file on it is test or helper code, and nothing the tracker measured speaks against the close (rule 5 under "Hold policy" in the [tracker README](../plugins/spec-workflow/review-tracker/README.md)). The build takes a script that a check runs its tests through for a helper unless the plan names it here.

- Start a line inside a step with `Product files:`, followed by backticked paths relative to the repo root. Lines of only backticked paths below it count too. In a multi-repo plan the paths belong to the step's `Repo:`.
- A file named by its own path is product code even under a test glob. Write it as git lists it, without an inner `./` or a doubled `/`.
- A folder entry covers only files that are not tests.

A plan with no `Depends on` line at all, or a step that declares no file, is allowed with a warning: routing falls back to plan order and cannot keep overlapping steps apart.

### Effects (optional)

A step may declare what its production code newly reaches, on one `Effects:` line:

| Name | Covers |
|---|---|
| `none` | Nothing below: the step is pure. Stands alone. |
| `fs` | Files and folders |
| `net` | Network calls |
| `clock` | Wall-clock time, timers and sleeps |
| `env` | Environment variables |
| `process` | Child processes |
| `db` | Databases |
| `deps` | Dependencies in a manifest, and every lockfile edit |

Every lockfile edit counts as `deps`, a version bump included. A release-bump step that declares `Effects:` therefore lists `deps`, even when it adds no dependency.

A step without the line declares nothing, which is not the same as `Effects: none`.

### Splitting a large step

State the step's `Acceptance condition:` and `Falsifying example:`. For a failure-handling step, add the `Failure invariant:` and a `Failure sweep:` with a backticked command. The sweep must account for every operation where a failure can violate the invariant and include a successful control.

A step becomes one task, and a task has one acceptance decision. The attester judges the whole diff, so when one behaviour is wrong the whole task is rejected, and no coherent part can finish while another still needs repair. Split a step by behaviour that can be verified independently:

- **Separate acceptance decisions.** Give each behaviour its own step, its own AC check and its own pins. For a messaging inbox that could be client compatibility (the generated client matches its lock file and existing callers still type-check), the request lifecycle (sign-out and disabling make late responses harmless) and thread arrival and scroll behaviour. Each can be accepted, or sent back, without the others. Prefer one delivering step per AC: that check runs in the task's lane after every iteration, while an AC that several steps deliver is only a merge check, and runs once all of them have landed.
- **Functional core, edge shell.** Put a computation or rule in a core step with `Effects: none`, and the adapters that touch the world in a shell step that depends on it (for example `Effects: fs, clock`). The adapter boundary passes `fs`, `net` and `clock` into the core as injected parameters. Unit tests of the core pass deterministic in-memory fakes for those edge capabilities (`Clock`, `Fs`, `HttpClient`), and an edge or integration check covers the real wiring. Mocking or stubbing the unit under test itself is not such a fake and stays a defect. The steps behind a `## Reference oracles` bullet stay pure, with `Effects: none`.
- **A single writer for shared state code.** One step lists the shared store or reducer in `Files:`, and the steps that use it `Depends on` that step.
- **One integrated scenario before accepting the feature.** The last step depends on the others and delivers an AC whose check runs one scenario across them (an end-to-end or browser test), so the feature is accepted on the combination as well as on the parts.

```markdown
1. **Client.** Regenerate the API client.        Depends on: none
2. **Inbox lifecycle.** Cancel work on sign-out.  Depends on: step 1
3. **Thread arrival and scroll.** Keep position.  Depends on: step 1
4. **Integrated scenario.** One browser run.      Depends on: step 2, step 3
```

### A fix round

Review findings on your own pull request are fixed in rounds, one spec and plan per round (spec-flow, "Fix round"). A light plan has one step per finding. On the standard path a finding may have several steps, for example one per repo, that all name its criterion; the finding keeps its one criterion and its one failing test. Each finding has one `Verification profile: bug-fix`, in the step whose change makes its test pass, so no `## Verification profile` section stands for the whole plan. That step also tells the builder to start from the finding's failing test, kept in a folder beside the spec. A light round with two findings:

```markdown
# Review round 1: JSON export
> Status: APPROVED by user on 2026-11-20

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a record dropped from the export without an error.
- Routine scale and workflow: up to 10,000 records, run by hand.
- Acceptable to ship and fix later: a slow export of a very large table.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator

## Steps
1. **Empty store.** An export of an empty store writes nothing. Start from `<checkout>/.claude/specs/export-review-1.tests/json-empty.test.ts`.
   Depends on: none
   Builds on: `src/export/json.ts` (`toJson`)
   Files: `src/export/json.ts`, `test/json-empty.test.ts`
   Acceptance condition: the finding's test passes, and before the fix it failed with the line the spec records.
   Falsifying example: an empty store still writes one blank line.
   Verification profile: bug-fix
   - failing-before: AC-1
   - passing-after: AC-1
2. **Repeated field name.** A field named twice is written once. Start from `<checkout>/.claude/specs/export-review-1.tests/cli-repeated.test.ts`.
   Depends on: none
   Builds on: `src/cli.ts` (flag parsing)
   Files: `src/cli.ts`, `test/cli-repeated.test.ts`
   Acceptance condition: the finding's test passes, and before the fix it failed with the line the spec records.
   Falsifying example: `--fields id,id` still writes `id` twice.
   Verification profile: bug-fix
   - failing-before: AC-2
   - passing-after: AC-2

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `npx vitest run test/json-empty.test.ts` |
| AC-2 | 2 | [behavioral_test] [new] `npx vitest run test/cli-repeated.test.ts` |

## Pins
- P-1.1 [AC-1.E1] an export of an empty store writes no byte to stdout
  Wrong answer: writes one blank line
- P-2.1 [AC-2.E1] `--fields id,id` writes each record with one `id`
  Wrong answer: writes `id` twice

## Verification
- `npm test`
```

### AC trace table

Three columns: `| AC | Delivering step | Verified by |`. The check is the first backticked command in the last column whose program resolves on your login `PATH`.

- **One delivering step:** the check runs in that task's lane after every iteration, and again at every merge.
- **Several delivering steps:** the check is a merge check. It runs only once every delivering task has landed; before that it is expected to fail. Such a criterion has one row that names all its steps (`1, 2`), never one row per step.

The check must fail if the AC's behaviour were missing. The plan preview warns about checks that cannot: a whole-suite runner with no selector, an existence-only `test -f`, a `grep` that already passes, or `true` / `echo`.

A `[new]` test check that names test files must name files its step creates, and that step's `Files:` line lists them. Runners such as vitest and `encore test` skip a path that does not exist and exit 0, so on the base the check would pass without testing anything. The preview warns when a `[new]` check names a file that is absent at base and that no step's `Files:` mentions, and a build fails such a check until the files exist.

Tag a check `[extends]`, beside or in place of `[new]`, when its step adds cases to a test file that exists:

```markdown
| AC-2 | 2 | [behavioral_test] [extends] `npx vitest run src/price.test.ts` |
```

- The command names the test file to extend by its path from the folder the command runs in (`cd app && ...` is followed), and that file is on the base. Otherwise the plan is refused. A folder, a glob or a package script names no file. Neither does the value of an option, a redirection or a word of another command in the same line (`echo <file> && ...`). An option the harness does not know is read as taking the next word as its value, so write the file before such an option.
- The check may pass on the base. That is no plan defect, and the lane is told to add its cases to that file.
- The lane's check counts only when the lane's own diff of that file adds a test case, a new row in a table of cases included, or adds or changes an assertion. A comment, a blank line, a new layout, text inside a string or a test marked as skipped is no such change.
- The wrong answers of the pins run against the check as for any criterion. They show whether the added case checks the behaviour.

`[new]` keeps its meaning for a file that exists: a pass on the base is a `passed_on_base` plan defect.

A `Verified by` cell may also carry optional bidirectional witness polarity tags `[required-behavior]`, `[forbidden-behavior]`, and `[state-preservation]` alongside `[behavioral_test]` / `[regression_check]` / `[static_assertion]` and `[new]` / `[existing]` (outside backticks and markdown links). `parsePlan` stores `witness_polarity` on `acs[].check` (a single string for one unique tag, or an ordered array of unique tags when multiple appear), and omits `witness_polarity` completely on untagged cells so untagged plans keep identical parse output. When an AC carries `[forbidden-behavior]` without a paired `[required-behavior]` tag on the same AC ID (either in the same cell or across another row for that AC ID), `parsePlan` emits a non-blocking lint warning in `warnings` naming the AC and the risk of an over-restrictive implementation, leaving `problems` empty.

### Pins

The behaviours the tests must cover, one per line:

- `- P-<ac>.<n> [AC-<ac>.<clause>, ...] <behaviour>`: for example `- P-3.1 [AC-3.E1] ...`, `- P-3.2 [AC-3.I1] ...` for AC-3. The leading bracket cites the spec contract clauses the pin discharges (a pin of any AC may cite a clause; every `ensures` and `invariants` clause needs at least one citing retained pin). An indented line continues the pin above it.
- `Wrong answer: <what a wrong implementation gives for the same case>` or `no twin: <reason>`: exactly one such line, indented, under every pin (below).
- `- AC-<n>: no test: <refactor | absence | docs> — <reason>`: an uncontracted AC no test can pin (a contracted AC cannot take a `no test:` line because every `ensures` and `invariants` clause requires a citing pin).

A pin is a behaviour the wave gate checks the tests cover, not a test written first. The plan is parsed and linted for pins, the preview shows them, and the gate's verify lane gets the pins of every AC that has any as required coverage.

#### Wrong answers

```markdown
- P-3.1 [AC-3.E1] a retry within 5 minutes returns the first charge's id
  Wrong answer: returns a new charge id
- P-3.2 [AC-3.I1] the `--legacy` flag is gone from the help text
  no twin: an absence, so no wrong answer can be run
```

A wrong answer is what a plausible wrong implementation would give for the same case. The build uses it to test the test: the lane hands over a small file of edits that make its finished code give that answer (a must-fail twin), and the harness applies each file alone to a copy of the committed code. The criterion's check must then fail, by an assertion in a test that passes without the edits. A crash or a syntax error does not count.

- **The plan is refused without them.** `contract-check.mjs` exits 1 and lists the pin under `twin_problems` when it has neither line, an empty one, two of them, or one that cannot be read. An older approved plan without these lines still builds, and its report says `no wrong answer in the plan`.
- **The check needs a report with test names.** A pin with a wrong answer needs a check that is a Node test run, or one command that runs Vitest, `encore test`, PHPUnit, Pest, `php artisan test` or pytest directly. For the runners other than Node, one `cd <dir> &&` and environment assignments may stand before the command, and a pipe, `||`, `;` or `--` may not stand in it. The pins of any other check (`go test`, a `[static_assertion]`, a reference oracle) need `no twin: <reason>`.
- **Call the runner directly.** An npm, pnpm, yarn, bun, make or just script counts as a Node test run. `contract-check.mjs` cannot see what the script starts, so it accepts one that runs another runner, and its twins stay unchecked: every iteration then fails on `twin <pin>`.
- **One test file per check on an old Node 22.** Before Node 22.12 the report does not say which of several test files ran a test, so a check that names more than one leaves its twins unchecked.
- **Several delivering steps.** The pins of such a criterion get no twin run, because no single lane holds all of its code; its check may be of any kind. The gate's list shows the wrong answer and asks for the test that would reject it.
- **No prompt placeholder.** A gate prompt that shows a wrong answer with a prompt placeholder in it (capitals in double braces) is refused. Write the placeholder in words.

### The guard stage (`spec-guard`)

A plan no longer carries rules for a model checker. A build created by 1.26.0 or later refuses a plan with a `[property: model]` pin, a `## Property files` section, or a check that runs `tlc-check.sh`, and names `spec-guard`. Edge cases the build ships with are recorded in `<slug>.known-issues.md`; after a build closes `complete`, `/spec-guard <slug>` takes the entries the operator picks, states each as a rule with bounds and a broken configuration (a small TLA+ model under `<slug>.guards/<KI id>/`), and runs the checker through a recording script. The result goes to the guards file `<slug>.guards.md` beside the spec (the rule, the bounds, `pass` or `failed` with the counterexample trace) and to the entry's Status: `guarded <date>`, `guarded (model only) <date>` (the rule was checked in a model that was not compared with the code), `guard failed <date>: <fix slug>` (a confirmed failure) or `guard failed (model only) <date>: <fix slug>` (a failure that only the model shows); [the guard skill](../plugins/spec-workflow/skills/spec-guard/SKILL.md) has the other Statuses. The checker needs Java 11 or later, or Docker. Of the two failure Statuses only the confirmed one is offered as a fix spec, `<slug>-ki-<n>` unless another name was given; the stage never gates a build and never changes code.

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

Repo-wide commands (a full test suite, a type-check, a linter) that run at every merge. The check is the first backticked command of the bullet whose program can be found, else its first backticked command; a bullet with no backticks is skipped. Each such bullet becomes one obligation the build tracks from preflight to completion, and `complete` needs every obligation verified, or waived by an operator reason whose host check passed.

**Red on the base.** The preflight runs each command's `runtime.checks` entry in a deployment of the base commit. One that passes is `ready`. One that fails with recognized failures (compiler diagnostics, failed tests, lint errors) is `baseline-captured`: its failure signatures are stored as the baseline, and every merge judges it by delta on the host and in the container, so a suite that already fails on the base only produces tasks for failures that are new. Any other result is `blocked`: killed, timed out, exit 126 or 127, no test ran, a non-zero exit with no recognized failure (a connection refused, say), or output showing the check needs git. A command with no `runtime.checks` entry is `ready` when a manual procedure or an operator reason covers it, and otherwise `blocked` with `no container check configured for this command`.

**Producer inference.** A command can name a script a step of this plan creates. When a path the command names is absent from the base and exactly one step lists it in its `Files:` line, that step is its producer and the obligation is `deferred` on it: preflight does not run it, and it waits for that step to land. Only the words of the command's first simple command count, and a command that starts with `cd` names nothing. Its program word names a path when it contains a `/` and is not absolute or `~`-prefixed (`./scripts/x/check.sh`). An operand names a path only when it exactly equals a path some step's `Files:` declares, so `bash scripts/x/check.sh` defers on the step that creates the script only because that step lists it in `Files:`; without the declaration the operand names nothing, so preflight runs the command at the base, where the script is absent, and the obligation is `blocked`. Paths are compared after normalizing (`././scripts/x/check.sh` is `scripts/x/check.sh`). Globs and quoted, escaped or `$`-expanded words never name a path. A path setup provides, one git ignores or one under `node_modules/` or `vendor/bin/` (`node_modules/.bin/eslint`), is named but never missing, so it never defers or blocks. A missing path declared by two steps is a plan problem; a missing program path no step declares makes the obligation `blocked` with `no declared producer for <path>`.

**The `after step N` suffix.** Write the suffix `after step N[, step M]` after the backticked command to make it wait for those steps even when everything it names already exists: `` - `bash scripts/existing.sh` after step 1, step 3 ``. The suffix adds to any inferred producer, and an unknown step number is a plan problem (`Verification bullet names unknown step 9`). Preflight probes a suffixed command whose files exist and that has a `runtime.checks` entry only to see that it can run at all: an execution error, a run in which no test ran or output showing it needs git makes it `blocked`, while a pass or a recognized failure keeps it `deferred`. A deferred command with no `runtime.checks` entry is not probed.

**Deferred checks are absolute.** A deferred check joins the wave merge that lands its last producer, and from then on runs at that merge and every later one judged absolutely: it must pass, with no baseline and never by delta, because there was nothing at the base to compare it with.

**A check waiting on a service a later step adds.** A suffixed check whose script exists but which waits on a service a later step adds cannot be probed at the base, so cover it at creation with a manual check instead of a `runtime.checks` entry, or with an operator reason; probed, it would get a connection refusal and report `blocked` (review F-084, known issue KI-4 of the preflight-lifecycle build).

**Changed files without git.** A check must not depend on repository history: a container has no `.git`, and output such as `not a git repository` there is reported `blocked`. Every place a Verification command runs (preflight, lane and merge checks on the host, and the deployment's containers) sets `SPEC_RALPH_CHANGED_FILES` to a file listing the paths the checked revision changed relative to the base, one per line (empty at preflight); read it instead of running `git diff`. In a workspace a check tagged with a repo gets that repo's list, with paths relative to its root; an untagged check, run in the workspace root, gets every repo's paths prefixed with that repo's directory; and a container service gets the list of the repo that owns it.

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
| `host_mounts` | Optional and off unless written. `{"binds": [{"source", "service", "target"}], "secrets": [{"file", "service", "target"}]}`: read-only mounts into the named service of every deployment (trial, lanes, merge, gate, PR review). See below. |

**Host mounts.** The only way a recipe reaches past the snapshot. The Compose model still may not name a path outside the repo or a secret file; the tracker adds each mount after checking the model, always read-only. A bind `source` is relative to the repo's main checkout or absolute (no `~`), must exist, and may not be inside or hold the repo, hold your home directory, or overlap the tracker's state or the container engine's directories. A secret `file` must also be listed in `secret_files`, so it stays git-ignored and out of every snapshot; it is bound from your checkout, and one over 4 MiB is refused. Everything running in a deployment, lanes included, can read a mount and can send it over the network; a PR review runs the PR author's code. The approval covers the declaration and records where each path resolved, so a re-pointed symlink needs a new approval, but the contents are not hashed. Output and logs mask a mounted secret file's whole text and, when it is JSON, every string value of 8 or more characters; a value the program transforms is not masked. `check-environment.mjs` and `approve-environment.mjs` print each resolved path with that warning, `check-environment.mjs --approve` also needs `--allow-host-mounts`, and `import-environment.mjs` does not import such a recipe.

**Approval.** The recipe's SHA-256 is what is approved. A build is refused until the recipe is approved, in one of two ways. `/spec-environment` approves it after a full trial of that exact hash (`bin/check-environment.mjs --trial --approve`: setup commands and tools run on the host, one deployment starts and stops, and nothing is approved if any item fails). Or, for a recipe you wrote by hand, you run `node plugins/spec-workflow/review-tracker/bin/approve-environment.mjs <repo>` in a terminal: it prints what the recipe will run, and records the approval only when you type the first 8 characters of the hash. `bin/check-environment.mjs <repo>` alone runs the same file and deployment rules on a draft without running anything, so a mistake shows before the first approval. The refusal message gives the exact command; a build never approves a recipe, and the orchestrator prints the terminal command as `! <command>` and never runs it. An edit makes the recipe unapproved again, and a build created under one hash cannot start deployments under another. The approval record lives in the tracker's state directory, outside the repo.

**Before every build**, `preflight_impl_run` checks the approved recipe in a temporary worktree of the base commit (secret files, setup commands, tools, then a deployment with every listed service healthy) and records a pass. It also probes each Verification command at the base and reports its disposition (`ready`, `baseline-captured`, `deferred` or `blocked`, see [Verification](#verification)); only a `blocked` one fails the preflight. Probing is the default; skipping it takes `preflight_verification: false` with a `preflight_bypass_reason` in the operator's words, and the report records `Preflight verification: bypassed: <reason>`. `create_impl_run` needs that pass, under the same policy; one pass allows one build.

**Claims that cannot be shown locally.** Every acceptance criterion, pin, Verification command and plan step with no check of its own (no criterion maps to it, or only a criterion several steps deliver does; its claim is the task id, T-n) needs at least one of a `runtime.checks` entry, a `runtime.manual_checks` entry, or an `unprovable` reason the operator gave at creation. An ordinary claim may have both an automatic check and a manual procedure; a manual Verification item must have a manual procedure and cannot have an automatic check; a claim with an `unprovable` reason cannot also have a check or a manual procedure. The build is refused at creation while a claim has none of them. `complete` needs a receipt for each claim that has a check or a manual procedure; a claim with a reason needs none.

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
