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
      gate-model.mjs                  plan-review gate decisions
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
      ready-time.mjs                  read-only ready-time summary of a tracker file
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

**Agent lane rule:** Subagents and Claude lanes must run only the explicit named test files their change touches (for example `node --test plugins/spec-workflow/review-tracker/test/workspace.test.mjs` or `zsh plugins/spec-workflow/review-tracker/test/run-all.sh workspace.test.mjs`). The `no-test-run` PreToolUse hook (`companions/_shared/no-test-run.mjs` behind `no-test-run.sh`) blocks bare `run-all.sh`, bare `node --test`, directories, globs, missing paths, substitutions, and listing more than half of a test directory (or more than `MAX_FILES`).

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
| `no-test-run-hook.test.mjs` | `no-test-run.mjs` / `no-test-run.sh` PreToolUse hook rules and exit codes |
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
| `plan-citation-docs.test.mjs` | The plan-citation rule in the skill, the tracker README and the `attest` description, the known-issues rows, version agreement, unchanged dependencies |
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
| `twin-isolation.test.mjs` | The lane's worktree, branch and receipts stay as they were, whatever ends a twin run |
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

For the Orca companion plugin:

```
node --test orca-plugin/test/*.test.mjs
```

No suite makes a paid model call or requires Docker. The tests that judge replays need the pinned `tla2tools-1.7.4.jar` (`TLA2TOOLS_JAR`, else the one in `~/.cache/tlc/`) and Java 11 or newer, and fail without them. Shared helpers live in `test/helpers/env.mjs`, `test/helpers/realign.mjs`, `test/helpers/plan-review.mjs`, `test/helpers/replay-guard.mjs` and `test/helpers/replay-connected.mjs`; `test/fixtures/fake-docker/` supplies the Docker shim and `test/fixtures/tlc/checkout/` is referenced by `skills/spec-guard/scripts/conformance/sandbox.mjs`.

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
