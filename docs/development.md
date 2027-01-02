# Development

## Repository layout

```
.claude-plugin/marketplace.json       the local marketplace (spec-workflow-local)
docs/                                 these pages
plugins/spec-workflow/
  .claude-plugin/plugin.json          plugin manifest and version
  .mcp.json                           starts the review-tracker server
  README.md                           release notes, version by version
  skills/
    spec-interview/SKILL.md
    spec-ralplan/SKILL.md             + reference.md (review-loop mechanics)
    spec-ralph/SKILL.md
    spec-flow/SKILL.md                + scripts/preview_plan.mjs, workspace_info.mjs
    spec-guard/SKILL.md               + property-checks.md, scripts/tlc-check.sh, scripts/guard-record.mjs
  review-tracker/
    server/                           the MCP server (Node ESM, no build step)
      review-tracker.mjs              entry point, plan-review tools, gate
      impl.mjs                        build tools: plan parsing, routing, lanes, merges, gates
      environment.mjs                 the environment recipe: load, validate, hash, approval record, union of Compose models
      env-preflight.mjs               the preflight's end-to-end check of an approved recipe
      workspace.mjs                   workspace discovery, state.json, file locks
      ports.mjs                       lane port registry
      lane-retry.mjs                  moves a lane off its worktree before a new try, and keeps the commits that this drops
      gate-model.mjs                  plan-review gate decisions
      run-records.mjs                 plugin version, and the copies of build records in the state folder
      ship-record.mjs                 what did not converge, owner questions, report sections of the ship decision (pure)
      failure-tables.mjs              the money line of a plan's Stakes and its failure tables (pure)
      effect-surface.mjs              what changed production code reaches, changed dependencies, a step's `Effects:` line
      reachability.mjs                import graph of a repo: the tests a change can reach, the files an entry imports
      orchestration.mjs               replan signal, next_actions, report sections (pure)
      ready-time.mjs                  ready-work timing arithmetic (pure)
      jev-integrity.mjs               optional TypeSafe test-edit flags
      test-paths.mjs                  the one test-file matcher
      calibration/                    test-edit flag calibration data and reports
    bin/                              deterministic runners
      approve-environment.mjs         the operator's command that approves a recipe
      lane-iter.mjs                   one execute-then-check iteration in a lane worktree
      wave-merge.mjs                  merge a wave and run its checks
      check-delta.mjs                 failure signatures, baseline delta
      contract-check.mjs              contracts, pin wrong answers and failure tables of a spec or plan
      migration-check.mjs             new migration numbers against other long-lived branches
      effect-surface.mjs              the effect surface of a range of commits, as a table or JSON
      reachable-tests.mjs             the test files that a change can reach through imports
      ready-time.mjs                  read-only ready-time summary of a tracker file
      cycle-health.mjs                read-only evidence for the health audit of a wave, and the prune calls
      dispatch.mjs                    the unattended dispatcher
      decider.mjs                     its decider command, prompt and session runner
    companions/                       one script per lane CLI: claude, codex, grok, muse
    hooks/no-push/pre-push            copied into each lane's <out-dir>/hooks and injected into its executor; blocks every push
    test/                             node:test subsystem suites and shared helpers
    KNOWN-ISSUES.md
```

The server's only dependency, `@typesafe-ai/sdk`, is vendored in `server/node_modules`; there is nothing to install.

## Running the tests

Run a single subsystem test file directly with Node's built-in test runner:

```
node --test plugins/spec-workflow/review-tracker/test/workspace.test.mjs
```

Or run the full `review-tracker` suite (all `*.test.mjs` files, zero external dependencies, no Docker/API calls):

```
node --test plugins/spec-workflow/review-tracker/test/*.test.mjs
```

`zsh plugins/spec-workflow/review-tracker/test/run-all.sh` is a thin wrapper around `node --test` that sets `SPEC_ROUTING=off`, unsets `TYPESAFE_API_KEY`, defaults to `--test-concurrency=8` (override with `RT_TEST_CONCURRENCY=<n>`), and forwards any named test files so a full suite run completes in ~14s (~7s for the 16 non-E2E files; 0.1–4.5s per single unit file).

**Agent lane rule:** Subagents and Claude lanes must run only the explicit named test files their change touches (for example `node --test plugins/spec-workflow/review-tracker/test/workspace.test.mjs` or `zsh plugins/spec-workflow/review-tracker/test/run-all.sh workspace.test.mjs`). The `no-test-run` PreToolUse hook (`companions/_shared/no-test-run.mjs` behind `no-test-run.sh`) blocks bare `run-all.sh`, bare `node --test`, directories, globs, missing paths, substitutions, and listing more than half of a test directory (or more than `MAX_FILES`). In a repo with more than `MAX_FILES` test files it also blocks `vitest`, `jest`, `pytest`, `phpunit` and `pest` without named test files or a test-name selector. `node plugins/spec-workflow/review-tracker/bin/reachable-tests.mjs --repo .` prints the test files that your change can reach.

| File | Covers |
|---|---|
| `schema-and-protocol.test.mjs` | Ajv strict schema compilation, MCP stdio JSON-RPC round-trip, `hold-policy`, `test-paths`, `ports`, `native-fs`, version alignment, no-push invariant |
| `workspace.test.mjs` | `.spec-workspace.json` discovery, aliases, locking, `liveClaims`, `workspace_info.mjs` CLI |
| `plan-parser.test.mjs` | `parsePlan`, `planRepos`, `Builds on:` grounding, `contract.mjs`, `obligations.mjs`, `preview_plan.mjs`, `edit-plan.mjs` |
| `review-lifecycle.test.mjs` | `create_run` (single/combo), structured reviews, consensus, adjudications, `runtime_skipped` vs `user_decision`, `gate-model.mjs`, `prompts.mjs` |
| `environment.test.mjs` | Recipe loading/approval/union Compose, symlinked secret refusal, `approve-environment.mjs`, `check-environment.mjs`, `import-environment.mjs` |
| `deployments-and-preflight.test.mjs` | Approved deployments with fake Docker, secret redaction, `env-preflight.mjs`, `runtime-proof-batch.mjs` |
| `build-creation.test.mjs` | `rules: 2` `create_impl_run` refusals, legacy property-pin refusal, pause/unpause, hold policy, resume semantics |
| `build-loop-e2e.test.mjs` | Single-repo end-to-end build (`lane-iter`, `wave-merge`, gate review, close, `## Proof` table) |
| `build-loop-workspace-e2e.test.mjs` | Multi-repo workspace routing, parallel lane iterations, and wave merge across distinct repos |
| `build-loop-container-fail-e2e.test.mjs` | Container check failure cannot be masked by a passing host check |
| `build-loop-plan-adherence-e2e.test.mjs` | `plan_adherence` hold, `auto: true` refusal, and `answer_plan_hold` resolution |
| `build-loop-governance-e2e.test.mjs` | Shared-file conflict serialization, uncommitted executor work, and `reset_lane` |
| `lane-fresh-tree.test.mjs` | A try after a killed runner or a foreign commit runs in a new worktree: late files, backup refs, the branch, the operator's checkout, the close list |
| `lane-relaunch.test.mjs` | A command that is launched again: the new worktree, the refusals, a finished result |
| `lane-ordinary-retry.test.mjs` | A try after a recorded one keeps its worktree, and a command of an older version still runs |
| `lane-superseded-launch.test.mjs` | The command of a superseded assignment is refused |
| `no-test-run-hook.test.mjs` | `no-test-run.mjs` / `no-test-run.sh` PreToolUse hook rules and exit codes |
| `no-test-run-multi-runner.test.mjs` | The same hook for `vitest`, `jest`, `pytest`, `phpunit` and `pest`: bare runs behind launchers, named files, selectors, small repos, the override |
| `no-test-run-launcher-boundary.test.mjs` | The hook counts no test files outside the worktree that a launcher's directory names |
| `no-test-run-nested-launcher-boundary.test.mjs` | The hook follows no link out of a nested checkout |
| `effect-surface.test.mjs` | `effect-surface.mjs`: imports and calls of each language on the changed lines, dependency and lockfile changes, what gives no effect, the command, undeclared effects |
| `build-effect-surface.test.mjs` | A build with `Effects:` lines: the parsed plan, undeclared dependencies and their approval, `FLAG E-n`, a scan that cannot run, the prompts, the report, a workspace build, the command of `/spec-pr-review` |
| `f031-effects-prose.test.mjs` | An `Effects:` line without a word in it stays step text and gives a warning |
| `reachability.test.mjs` | `reachability.mjs` and `reachable-tests.mjs`: import forms, changed exports, when every test is listed, imported files in a clause's dependency set |
| `edge-fakes-and-health.test.mjs` | The rule on fakes at the edges in prompts and planning docs, and the added test lines that `cycle-health.mjs` reports as real sleeps or live calls |
| `check-delta.test.mjs` | Zero-test/ANSI/Vitest/TAP checks, failure signatures, `repro-evidence.mjs`, `repro-container.mjs` |
| `orchestration-and-timing.test.mjs` | `orchestration.mjs`, `ready-time.mjs`, `decider.mjs`, `rex.mjs` |
| `routing-and-models.test.mjs` | `model-config.mjs`, `router-schema.mjs`, `router.mjs` (offline fake), `routing-derive.mjs`, `spec-settings.mjs` |
| `verification-map.test.mjs` | `verification-map.mjs`, `verification-run.mjs`, `verification-tier.mjs`, `verify-map.mjs` |
| `jev-integrity.test.mjs` | `jev.mjs` (fake client), `jev-integrity.mjs` diff/heuristic checks |
| `reference-oracle-and-evidence.test.mjs` | `reference-oracle.mjs`, `evidence-report.mjs`, `experiment.mjs`, `experiment-export.mjs` |
| `spec-guard.test.mjs` | `tlc-check.sh` preflight, `guard-record.mjs`, `guard-maintain.mjs`, conformance pure helpers |
| `study-cli.test.mjs` | `study-canonical.mjs`, `study-roster.mjs`, `study-candidate.mjs`, `study-packet.mjs`, `study-analyze.mjs` |
| `plan-citation-verdict.test.mjs` | FIXED, PARTIAL and NOT-FIXED from a plan line on a finding with no pin: `attest`, `record_result`, the gate, and how long a FIXED counts |
| `plan-citation-adoption.test.mjs` | `adjudicate` ADOPTED from a plan line on a finding whose every report is marked `coverage` |
| `plan-citation-prompt.test.mjs` | What the attest prompt and `next_action` ask for on a finding with no pin |
| `plan-citation-docs.test.mjs` | The plan-citation rule in the skill, the tracker README and the `attest` description, the known-issues rows, version agreement, the capability that the skills require, the open items in the release notes and known issues, no drift of the four guards on the tracker's code, unchanged dependencies |
| `oracle-headings.test.mjs` | A plan with a second "Reference oracles" heading is refused |
| `oracle-unread-lines.test.mjs` | Every oracle declaration that the section's reader does not get is reported; comments, fences and table rows are not |
| `oracle-unread-repro-template-prefix.test.mjs` | Unread declarations beside template attributes whose value holds `<!--`, and a field name split by a tag |
| `oracle-unread-repro-template-tags.test.mjs` | Unread declarations wrapped in tags with template attributes such as `@click` |
| `flagged-check-across-repos.test.mjs` | Test-edit flags in a multi-repo build: checks matched by the repo they run in, `$SPEC_RALPH_WS`, `../`, refusal of `complete` |
| `flagged-directory-option.test.mjs` | A flagged file reached through a directory option (`pnpm -C`, `make -C`) |
| `flagged-quoted-expansion.test.mjs` | A flagged file reached through a quoted path with a space and an expansion |
| `flagged-workspace-parent-option.test.mjs` | A flagged file reached through a directory option that leads through the workspace root's parent |
| `guard-instructions.test.mjs` | The rules and refused constructs in both guard texts, the report command in "Record it", every gate placeholder in the spec-ralph skill |
| `guard-runner-refusals.test.mjs` | `tlc-check.sh`: refused directives and model words, states left on the queue, the documented example |
| `guard-bounds-approval.test.mjs` | `guard-record.mjs`: changed constants are blocked until their token is given, older attempts as the baseline |
| `guard-conformance-current.test.mjs` | The committed KI-69 conformance report is bound to the recorder that ships |
| `guard-report.test.mjs` | `guard-report.mjs`: which attempts read as checked, the refusals, and that the rest of the report stays as it was |
| `guard-scenario.test.mjs` | `tlc-check.sh` after a violation: whether the scenario is reached, the time limit of that search, and the refusal that names every missing broken configuration |
| `guard-labels.test.mjs` | `guard-record.mjs`: the Status and Disposition of a pass and a failure, what confirms a failure, and the `--commit` form after a squash merge |
| `guard-rule-reads.test.mjs` | `rule-reads.mjs`: a changed definition that a rule or `Witness` reads needs approval, the warning on a switched-off rule, and the lines of `guard-changes.mjs` for it |
| `guard-report-binding.test.mjs` | `guard-report.mjs`: when a pass counts for a build, a renamed repo folder and the tracker's copy of the report |
| `guard-approval-words.test.mjs` | `guard-record.mjs`: `--go`, and a missing history with its new baseline |
| `guard-label-texts.test.mjs` | The guard texts on the Statuses, `--go`, the broken configurations of several rules and the evidence classes |
| `guard-history-hint-repro.test.mjs` | A squash-merged workspace member that holds the specs is offered `--commit <sha>` without an alias |
| `guard-changes-new-baseline-repro.test.mjs` | `guard-changes.mjs` lists nothing across an approved new baseline, also beside an empty attempt folder or with definitions that cannot be read |
| `guard-status-only-baseline-repro.test.mjs` | A new baseline that was blocked or interrupted does not lift the demand for a lost pass that only the Status shows |
| `guard-rule-baseline.test.mjs` | `guard-record.mjs`: a changed rule or description is blocked until its token is given, on every guard, also after a failed first attempt |
| `guard-changes.test.mjs` | `guard-changes.mjs`: which pairs of attempts are listed as changed without an approval, which attempts cannot be compared, and that nothing is written |
| `guard-changes-approval-scope.test.mjs` | An approval of older text does not cover a recorded full definition |
| `guard-changes-malformed.test.mjs` | A malformed attempt record is listed, and the attempts around it are compared |
| `guard-changes-null-record-fields.test.mjs` | The same for a pass whose record has null fields |
| `guard-changes-record-shape.test.mjs` | The same for records of a shape the recorder does not write |
| `replay-trace.test.mjs` | `replay-trace.mjs`: which logged runs the pinned checker accepts, refused lines, definitions in the view, models and configurations that cannot be compared |
| `replay-trace-next-semantics.test.mjs` | A condition beside a step in `Next` counts for taken and for refused lines |
| `replay-trace-invalid-config.test.mjs` | A malformed configuration gives no verdict |
| `replay-driver.test.mjs` | `replay-driver.mjs`: the driver's copy, folders and environment, the edit, the output it reads, and that the repo stays as it was however the driver ends |
| `replay-driver-absolute-argv.test.mjs` | An absolute path to a file of the driver means the copied file |
| `replay-verdict.test.mjs` | `replay-verdict.mjs`: when a replay agrees, disagrees or is not established, and both controls |
| `replay-results.test.mjs` | `replay-results.mjs`: what the stored results say together, what changed since a replay, and replays that did not finish |
| `guard-replay.test.mjs` | `guard-replay.mjs`: exit codes, refusals, the stored result, and changes during a replay |
| `guard-record-replay.test.mjs` | `guard-record.mjs` after a replay: blocked recordings, a pass that is taken back, the `model and code` line |
| `guard-report-replay.test.mjs` | `guard-report.mjs`: when a line says that the model agrees with the code |
| `guard-conformance-relative-imports.test.mjs` | A mutant of the recorder with a relative import that is not listed is refused, however the import is written |
| `connected-guards-current.test.mjs` | The guards KI-2, KI-14 and KI-20: no drift, the rule holds and is violated without its guard, rules and constants as last decided |
| `replay-ki20.test.mjs` | The replay of KI-20 on this tree and without its guard, and that each logged line is a real call of the tracker |
| `replay-ki14.test.mjs` | The same for KI-14 |
| `replay-ki14-first-prior.test.mjs` | A first PARTIAL of KI-14's driver logs the same `others` with and without a note |
| `replay-ki2.test.mjs` | The same as for KI-20, for KI-2, with links in both directions in the second cycle |
| `replay-instructions.test.mjs` | Both guard texts on the replay: the three rules, the formats, the commands and the texts of the `model and code` line |
| `replay-instructions-refresh-visible-evidence.test.mjs` | The procedure after a replay in `SKILL.md` names the command that writes the build's report |
| `replay-instructions-blocked-recovery.test.mjs` | Neither guard text tells the reader to change the model for every `blocked` recording |
| `evidence-labels.test.mjs` | The title and label of each "Evidence by class" section, the bounded-models section |
| `pin-wrong-answers.test.mjs` | `Wrong answer:` and `no twin:` lines in `parsePlan` and `pinLines`, `twin_problems` and the exit code of `contract-check.mjs`, old plans |
| `pin-twin-bare-pin-boundary.test.mjs` | A pin written on its own line needs its own declaration |
| `pin-twin-block-boundaries.test.mjs` | Markdown structure does not fill an empty declaration |
| `pin-twin-borrowed-value.test.mjs` | A second declaration or a table does not fill an empty one |
| `pin-twin-command-span.test.mjs` | `contract-check.mjs` judges the command written for the criterion, not an example beside it |
| `pin-twin-duplicate-id.test.mjs` | Each written pin needs its own line, also when an id is reused |
| `pin-twin-emphasis.test.mjs` | Emphasis and continuation lines together |
| `pin-twin-explicit-command.test.mjs` | A later runner example does not replace the written check |
| `pin-twin-inline-code-literals.test.mjs` | Inline code in a wrong answer keeps its literal text |
| `pin-twin-kind-tag.test.mjs` | A kind tag inside a test selector does not replace the declared one |
| `pin-twin-repeated-section.test.mjs` | Pins under repeated `## Pins` headings |
| `pin-twin-scoping.test.mjs` | A declaration belongs to its own pin only |
| `pin-twin-trivial-path.test.mjs` | An explicit path or a negated command is not replaced by a later example |
| `pin-twin-value-emphasis.test.mjs` | Markdown emphasis is removed from the value |
| `pin-twin-wrapped-code-padding.test.mjs` | Spaces inside inline code that wraps over two lines |
| `pin-twin-wrapped-duplicate.test.mjs` | A reused id whose behaviour wraps needs its own declaration |
| `pin-twin-wrapper-path-selection.test.mjs` | The written check decides when the cell also has paths and examples |
| `plan-review-wrong-answers.test.mjs` | The plan review's question about every pin's wrong answer, and which prompts do not have it |
| `cheat-list.test.mjs` | Each command of the list finds a planted case; the list in the attester's and the gate prompts |
| `twin-refusals.test.mjs` | `runTwins` and `lane-iter`: `refused` and `unchecked` twins, `twinRunner`, `readJUnit` |
| `twin-isolation.test.mjs` | The lane's worktree, branch and receipts stay as they were, whatever ends a twin run; twins of one check share its first run |
| `twin-iteration.test.mjs` | A build asks for twins and judges them: prompts, outcomes, reruns, iterations without a commit |
| `twin-compat.test.mjs` | Builds without wrong answers, builds open before the update, plans whose pins all say `no twin` |
| `twin-attest.test.mjs` | The attester's twins section, `TWIN` lines, and every route that must not close a task |
| `twin-reply-fences.test.mjs` | Quoted `TWIN` lines do not count as answers |
| `twin-report.test.mjs` | `## Must-fail twins` in the report, and the gate's line for a criterion several steps deliver |
| `twin-report-all-pins.test.mjs` | Pins of every `## Pins` section in the report and the gate |
| `twin-report-provenance.test.mjs` | Which lane's twin counts after a hand-over or a retried merge check |
| `twin-report-resumed-pins.test.mjs` | Pins that an older build did not store |
| `twin-junit-invalid-characters.test.mjs` | `readJUnit` refuses characters that XML forbids |
| `twin-junit-wellformed.test.mjs` | `readJUnit` refuses text that is not well-formed |
| `twin-node22-entry-attribution.test.mjs` | Which test file ran a test in a Node 22 report |
| `twin-wrapped-junit-routing.test.mjs` | `twinRunner` for package-runner commands and for commands that run no test |
| `failed-test-counts.test.mjs` | `classifyRun` and `checkResult` on the closing lines of pytest, PHPUnit, Jest and the other runners: a single failing test, runs without a test, mixed runs, Jest never credited |
| `reviewer-jest-bound-fixture.test.mjs` | A Jest hook that throws before the test's body is not a failing test |
| `reviewer-jest-oracle-suite.test.mjs` | Jest output about another file with the same name credits no test |
| `reviewer-jest-relative-root.test.mjs` | The same when Jest runs from a package folder and prints relative paths |
| `reviewer-no-body-credit.test.mjs` | pytest, PHPUnit and Jest output with an earlier run or a hook failure credits no test |
| `review-rule.test.mjs` | A build with an agreed review rule: the failing line before the first try, the passing line after every try, new lanes, reruns |
| `handover-refused.test.mjs` | `resolve_task` refuses a hand-over that would lose an open test: which receivers, the message, nothing written |
| `handover-allowed.test.mjs` | The hand-overs that stay allowed, and that the receiver's next try or the next merge runs the test |
| `handover-twin-refusal.test.mjs` | One refusal names the open tests and the must-fail twin that is owed |
| `handover-closings.test.mjs` | Rule 2 of `auto_policy` and the wave gate close no task that holds an open test; `complete` waits for a merge that ran a confirmed one |
| `handover-guards.test.mjs` | The guards KI-2, KI-14 and KI-20 after the refusal: KI-14's driver logs it, the coverage lists match the code, the rules are unchanged |
| `handover-instructions.test.mjs` | The guard texts, the spec-ralph skill and the release notes on hand-overs, the known-issues rows, version agreement |
| `handover-guide-conditions-repro.test.mjs` | The spec-ralph skill on lanes superseded by the same call, a twin under review, and an interrupted try with a usable result |
| `handover-instructions-conditions-regression.test.mjs` | The skill and the release notes on passes from a superseded lane and on a twin with no row on the reviewed head |
| `handover-jest-upgrade-repro.test.mjs` | The release notes on retiring an old Jest test before a finished try is recorded |
| `handover-jest-retirement-guidance.test.mjs` | The release notes on the fields `disposition_repro` needs and on the lane status it accepts |
| `mutation-rules.test.mjs` | `mutation-rules.mjs`: which changes the rules give per language, what is never changed (comments, strings, templates, regular expressions, a first bullet), the ids and the order |
| `mutation-script-lexing.test.mjs` | JavaScript and TypeScript: a `/` that divides and one that opens a regular expression, and where a line comment ends |
| `mutation-script-slash-boundaries.test.mjs` | The same behind an import or export without a semicolon, behind an object or function, and with `await` and `yield` as names |
| `mutation-type-bodies.test.mjs` | No change inside a TypeScript type or interface, and the code around it is still changed |
| `mutation-jsx-text.test.mjs` | The text of a JSX element does not hide the code inside its braces |
| `mutation-php-interpolation.test.mjs` | PHP code after a string with an interpolated value is still changed, and the string is not |
| `mutation-tla-lists.test.mjs` | TLA+: which condition of a list can be dropped when an item runs over several lines |
| `mutation-tla-idle.test.mjs` | TLA+: a definition that only leaves every variable unchanged gets no change, however it is written |
| `mutation-select.test.mjs` | `mutation-select.mjs`: only the step's own production lines, one change of each kind first, the limits of 20 changes and 10 minutes |
| `cycle-health.test.mjs` | `cycle-health.mjs`: the evidence of a cycle, the rows that `check` refuses, the reviewers' tests that go by the rule, the task that `prune` makes; a `skeleton_stage: "health"` run from start to close |
| `mutation-verdicts.test.mjs` | `mutation-run.mjs`: when a change is caught, survived, timed out, did not load or is unproven, and the time limits |
| `mutation-isolation.test.mjs` | The lane's worktree, branch, checks and twins stay as they were, whatever ends a run on changed code |
| `mutation-qa-folder.test.mjs` | Every run of a check on changed code gets an empty QA folder of its own |
| `mutation-iteration.test.mjs` | A build with changes: a survivor fails the iteration, the next prompt, the limit on time limits, claims without a commit, reruns, builds without the setting |
| `mutation-survivor-prompt-regression.test.mjs` | The next prompt lists every survivor, also on a new lane and beside a claimed one |
| `mutation-claims.test.mjs` | The attester's claims section, `CLAIM` lines, the limit of 20 percent, the model families, and every route that must not close a task |
| `mutation-claim-hidden-answer.test.mjs` | A `CLAIM` line that earlier Markdown hides confirms nothing |
| `mutation-claim-markdown-reason.test.mjs` | Markdown marks alone are no reason |
| `mutation-claim-missing-evidence.test.mjs` | An `EQUIVALENT` without an explanation confirms nothing |
| `run-records.test.mjs` | Plugin version on new runs, the private copies of build records, `record_path` in `list_runs` |
| `ship-record.test.mjs` | What did not converge, owner questions, `record_ship_decision`, builds of an earlier version |
| `failure-tables.test.mjs` | A money plan with a gap is refused with call and row; other plans as before |
| `failure-table-declaration-boundary.test.mjs` | A declaration names the whole pin id |
| `defect-lenses.test.mjs` | Which new runs get the fix question, the plan lenses and the rating line, and that older runs do not |
| `planning-examples.test.mjs` | The spec template, the docs examples and the Stakes lines are read by the checks |
| `planning-environment-verification.test.mjs` | Environment annotations are not scheduled as commands |
| `delivery-examples.test.mjs` | The fix round and known-issue examples; skills name only existing arguments and options |
| `migration-check.test.mjs` | A clash on any named branch is found, an unreadable input is never a pass |
| `mutation-claim-rendered-reason.test.mjs` | A reason that the rendered answer does not show confirms nothing |
| `mutation-claim-resumed-family.test.mjs` | An attester of the executor's family that was assigned before the update confirms nothing after a resume |
| `mutation-report.test.mjs` | `## Small wrong changes` in the report, `all caught`, `mutation: off`, builds without the setting, the capability |
| `mutation-judge.test.mjs` | `mutation-judge.mjs`: how a changed model is caught, not judged, timed out or left open, and that a failed checker is no catch |
| `mutation-judge-checker-errors.test.mjs` | A failure of the checker leaves the change open although its exit code and last lines look right |
| `mutation-judge-copy-isolation.test.mjs` | A linked model folder stays unchanged when the witness is checked |
| `mutation-judge-diagnostic-precedence.test.mjs` | A failure of the checker outweighs every ending and the time limit |
| `mutation-judge-replay-errors.test.mjs` | A log check with a failure of the checker gives no verdict |
| `model-compare.test.mjs` | `model-compare.mjs`: when two models are the same, are different or get no answer, and the self-check |
| `model-compare-dump-integrity.test.mjs` | A damaged list of states gives no answer |
| `guard-mutate.test.mjs` | `guard-mutate.mjs`: exit codes, refusals, one outcome per change, the second answer, isolation of the runs, the stored result |
| `guard-mutate-stdout.test.mjs` | The whole output is written before the command ends, also when its reader is slow |
| `guard-mutate-witness-config.test.mjs` | A helper of the witness stays out when a configuration has its name only as text |
| `guard-mutate-witness-layout.test.mjs` | Helpers that only the witness reads stay out in every layout |
| `guard-mutation-state.test.mjs` | `mutation-results.mjs`: `complete`, `open` and `not run` in the guards section and the build's report, and that no outcome or Status depends on them |
| `guard-mutation-record-drift-repro.test.mjs` | The section's `mutation` line notices an edit of the model during the recording |
| `mutation-review.test.mjs` | `--review`: the refusals before the call, one call per result, the stored words and answer, and which answer settles a change |
| `mutation-review-code-block-repro.test.mjs` | A verdict in an indented or fenced code block leaves the change open |
| `mutation-review-copy.test.mjs` | The cited line has to be copied with the same blanks, and an id without its last part names every change that begins with it |
| `mutation-review-evidence-repro.test.mjs` | Thin or contradictory evidence leaves the change open |
| `mutation-review-plain-answer.test.mjs` | An answer with a line that is no verdict, or with a comment in one, settles nothing |
| `mutation-review-non-evidence-repro.test.mjs` | A `HARMLESS` line needs a reason and a citation that is there |
| `mutation-review-profile-fallback-repro.test.mjs` | The reviewer cannot fall back to full access after the check before the call |
| `mutation-review-read-only-repro.test.mjs` | A failed check of the read-only profile starts no reviewer |
| `mutation-review-resume-state-repro.test.mjs` | A review leaves the repo's own last Codex task alone |
| `mutation-review-verdict-boundary-repro.test.mjs` | Only one clear verdict with evidence settles a change |
| `mutation-connected.test.mjs` | The stored results of KI-14 and KI-20: `complete` for this tree, a part judged again, and the comparison of logged lines with calls of the tracker |
| `mutation-claims-readme-repro.test.mjs` | The example of the claims file in the tracker README is valid JSON with a file, a change and a reason |
| `mutation-instructions.test.mjs` | The guard texts, the spec-ralph and spec-flow skills on small wrong changes, and the MIT notice beside the rules |
| `body-proof.test.mjs` | `body-proof.mjs` and `vitest-reporter.mjs` in the container's judgment: which Node, Vitest, pytest and PHPUnit runs prove that the test's body ran, and the way of the Vitest report from the flags to the receipt |
| `host-body-proof.test.mjs` | The same rules in a workspace build, at the first try, a later try and the merge: Jest is refused, a hook failure is rejected, a failing body is verified and credited after the repair |
| `prefixed-result-lines.test.mjs` | Closing lines of pytest and PHPUnit behind a prefix: any count that disagrees takes the credit away, and a prefixed line alone changes nothing |
| `all-prefixed-disagreement.test.mjs` | Closing lines that disagree count no test when every one of them has a prefix |
| `prefixed-skip-count-disagreement.test.mjs` | A different number of skipped tests is a disagreement too |
| `phpunit-setup-method-proof.test.mjs` | A failure in PHPUnit's `setUp` never proves the body, however the method is written |
| `phpunit-closure-brace-proof.test.mjs` | A PHPUnit cleanup that fails is no failing body, also when a string in it holds a brace or a semicolon |
| `pytest-line-only-proof.test.mjs` | pytest's `--tb=line` output proves no body |
| `vitest-deferred-cleanup-proof.test.mjs` | A Vitest cleanup that fails after the body does not verify the test |
| `vitest-expected-failure-body.test.mjs` | A Vitest test marked `fails` earns no credit |
| `vitest-hook-failure-origin.test.mjs` | A failure in a shared `aroundEach` or in the cleanup of a `beforeEach` is no failing body |
| `vitest-registrar-identity.test.mjs` | A failed test that a fixture's own `test` registers is not taken for one of Vitest's `test` |
| `same-path-tests.test.mjs` | Two different tests at one path: refused hand-overs and bundles, and a test that runs only with its own bytes or those of a recorded edit, at a try and at the merge |
| `same-path-late-review.test.mjs` | A running lane gets no credit for another reviewer's test that was stored at the path after its assignment |
| `same-path-proposed-handover.test.mjs` | Two tests with equal contents and different commands are handed over, and the receiver runs both |
| `printed-failure-counts.test.mjs` | `reportedTestFailure`: which printed lines are a script's own text and which are a runner's failure, with exit 0 |
| `application-count-ownership.test.mjs` | A field of a script's log does not borrow the number of the field beside it |
| `application-failure-headings.test.mjs` | Examples of a script's headings and messages with a failure count that leave a passing check accepted |
| `failed-heading-count-boundary.test.mjs` | `Failed:` at the start of a line needs a count of failures behind it |
| `failed-label-log-text.test.mjs` | `Failed: 1` behind a script's other metrics, or `Failed:` with its number on the next line, is no failed test |
| `failure-counts-only-prose.test.mjs` | A sentence such as `1 failed request was retried` is no summary |
| `failure-json-payload.test.mjs` | Counts quoted in a test title or in a log message inside JSON are no failed test |
| `failure-owner-single.test.mjs` | Each number has one label, and a warning count does not hide a failure |
| `qualified-failure-counts.test.mjs` | `mail.delivery.failed=1` is a script's own field |
| `zero-failure-field-ownership.test.mjs` | A failure field with an explicit zero is no failure |
| `doctest-failure-summary.test.mjs` | The failure summary of Python's doctest refuses a check with exit 0 |
| `labelled-summary-companions.test.mjs` | Other counters beside a failure count do not hide it |
| `phpunit-count-list-quotation.test.mjs` | PHPUnit's counts in a list are a failure, and quoted in a sentence they are not |
| `phpunit-shaped-labelled-counts.test.mjs` | The same for closing lines shaped like PHPUnit's with other labels |
| `pytest-subtest-summary.test.mjs` | pytest's subtest counts do not hide a failure |
| `wrapped-aligned-failure-summaries.test.mjs` | Failure summaries behind a task name or aligned in columns are seen |
| `log-wrapper-failure-counts.test.mjs` | The same behind the prefixes of `ts`, GNU Parallel and Nix |
| `relayed-failure-summaries.test.mjs` | The same for more wrappers: Stern, `logger`, Nx, Lerna, Turborepo, Bun |
| `nix-build-log-failure-counts.test.mjs` | Runner failures inside the JSON records of a Nix build log are seen |
| `relayed-nix-runner-summary.test.mjs` | The same when a wrapper's prefix stands before the runner's line |
| `structured-receipt-credit.test.mjs` | A check written as `{runner, files}` is credited by a receipt of the command that the tracker generates for it, and by no other; claims that name one command share its run and get a receipt each |
| `accepted-test-flags.test.mjs` | `accept_test_flags`: only the named flags are settled, the refusals, `open_flags` of an accepted task, the report, the clauses afterwards |
| `earlier-test-flags.test.mjs` | `EARLIER` lines: which later review is asked about an open flag, which answers count, and when an OK clears the flag |
| `unusable-push-address.test.mjs` | Which addresses are not watched, when they give a hold again, and every other unreadable address |
| `remote-restoration-last-reading.test.mjs` | The hold of the fetch address is not resolved as restored while a push address that was read last is gone |
| `remote-restoration-newly-readable.test.mjs` | Resolving the hold of the fetch address does not hide a push address that became readable |
| `defect-files.test.mjs` | `defect-files.mjs`: which scripts of a check are helper code, the `DEFECT-FILES:` line, the lines left out of the word count, the files of the reviewed commit, product files that the PLAN or ATTEST line names |
| `plan-hold-test-code.test.mjs` | Rule 5 of a plan hold on a build: when it closes the task, when rules 1 to 4 answer, the reviewer's prompt, the known-issue entry |
| `lifecycle-records.test.mjs` | The `test_lifecycle` setting, the stored check runs with duration, stage and files, the tests and lines of each try, the report's `## Tests and check time` |
| `extend-existing-test.test.mjs` | `[extends]` checks: the plan rules, what counts as an added case or a changed assertion, the executor's rule for existing tests with the switch on |
| `temporary-tests.test.mjs` | Reviewers' tests stored outside the commits: which are kept, what counts as a pass, stops, landing merges, `temporary-run.mjs` |
| `named-test-catches-change.test.mjs` | An existing test named as the answer to a small wrong change |
| `lifecycle-build.test.mjs` | A small build from start to close with the switch on, off, by default, and resumed from a state without the stored value |

For the Orca companion plugin:

```
node --test orca-plugin/test/*.test.mjs
```

No suite makes a paid model call or requires Docker. The tests that judge replays or changed models need the pinned `tla2tools-1.7.4.jar` (`TLA2TOOLS_JAR`, else the one in `~/.cache/tlc/`) and Java 11 or newer, and fail without them. Shared helpers live in `test/helpers/env.mjs`, `test/helpers/realign.mjs`, `test/helpers/plan-review.mjs`, `test/helpers/replay-guard.mjs`, `test/helpers/mutation-guard.mjs` and `test/helpers/replay-connected.mjs`; `test/fixtures/fake-docker/` supplies the Docker shim and `test/fixtures/tlc/checkout/` is referenced by `skills/spec-guard/scripts/conformance/sandbox.mjs`.

### Platform

The suites use Node 22+ built-in `node:test` and `node:assert/strict` with no test-only dependencies.

## Conventions

- **The lifecycle lives in code.** Routing, merging, gating and every refusal are decided by the server, so they are testable without a model. Keep it that way: a new rule belongs in `impl.mjs` or a runner, with a focused test in the matching subsystem file, not in skill prose alone.
- **No pushes, ever.** Never put `git push` or `gh` in `impl.mjs`, `lane-iter.mjs` or `wave-merge.mjs`; `schema-and-protocol.test.mjs` checks for it.
- **Skills and server move together.** A skill passes `min_server_version`, and the server refuses when it is older. Bump `SERVER_VERSION` in `server/review-tracker.mjs` when a skill starts depending on new server behaviour.
- **Release notes** go in `plugins/spec-workflow/README.md`, newest first. Known gaps go in `review-tracker/KNOWN-ISSUES.md`, each with the fix it needs.

## Test-edit flag calibration

```
node plugins/spec-workflow/review-tracker/server/jev-calibrate.mjs --qset test-integrity
```

This makes live TypeSafe calls and needs the key. See `server/calibration/README.md` for the fixture and how it was built.
