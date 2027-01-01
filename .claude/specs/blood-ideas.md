# Effect surface, edge fakes, and inner-loop test reachability
> Status: APPROVED by user on 2026-12-31

## Goal

Adopt the three high-leverage harness ideas from the Blood programming language (`uSvwued86VQ` at `t=1312`) into `spec-workflow` without changing target languages or skipping wave-merge verification:

1. **List everything a change touches before accepting it:** deterministically scan every diff for production capability effects (`fs`, `net`, `clock`, `env`, `process`, `db`) and manifest/lockfile dependency changes (`deps`), enforce optional per-step `Effects:` boundaries via attester `FLAG E-n` annotations and `deps` iteration stops, and surface the effect summary at the top of `.spec-ralph/report.md`, in attester and wave-gate prompts, and in `spec-pr-review`.
2. **Keep files, network, and time at the edges so tests use fakes:** guide planning, execution, review, and cycle-health checks to separate pure logic (`Effects: none`) from thin edge adapters accepting injected `fs`/`net`/`clock` parameters, distinguish boundary fakes from mocking the unit under test, and flag real sleeps or uninjected live network calls in added tests.
3. **Run only the tests a change can reach in the inner loop:** provide a zero-dependency static reverse-import and export-fingerprint tool (`server/reachability.mjs`, `bin/reachable-tests.mjs`), strengthen `dependencySetOf` with complete transitive import closures, and extend the `no-test-run` PreToolUse hook to block bare whole-suite `vitest`, `jest`, `pytest`, `phpunit`, and `pest` runs on repositories larger than `MAX_FILES` (`15`) test files while leaving wave-merge check execution untouched (`test-lifecycle` Phase 4c).

## Project state
- Work: existing (a change to the `spec-workflow` plugin `0.52.0` / `review-tracker` `1.51.0` on `be6b26c91dd89664d13ba6e0e920632a6b99b67c`).
- What exists that the change must fit (paths relative to `plugins/spec-workflow/`):
  - Plan step parsing, `tamperFailures`, `dependencySetOf`, `lanePrompt`, `assign_lane_iteration`, `record_lane_iteration`, `assign_lane_attest`, `record_lane_attest`, `open_wave_gate`, and `writeReport`: `review-tracker/server/impl.mjs:1320-1655`, `:1736-1774`, `:4015-4090`, `:7355-7510`, `:8537-9195`, `:9382-10005`, `:13639-13845`.
  - Lane iteration execution and `result.json` emission: `review-tracker/bin/lane-iter.mjs:52-89`, `:1590-1720`.
  - Review prompt skeletons, `TEST_DISCIPLINE`, `TEST_INTEGRITY`, and the 9-entry `cheatList`: `review-tracker/server/prompts.mjs:161-202`, `:349-388`.
  - Comment, string, regex-slash, and TypeScript type-body masking across JS/TS/JSX/TSX, Python (including f-strings), and PHP: `review-tracker/server/mutation-rules.mjs:6-240`.
  - Shared test-file matcher: `review-tracker/server/test-paths.mjs:1-60`.
  - Cycle health evidence collector: `review-tracker/bin/cycle-health.mjs:1-220`.
  - Claude lane PreToolUse test-runner guard and POSIX `sh` prefilter: `review-tracker/companions/_shared/no-test-run.mjs:1-319`, `review-tracker/companions/_shared/no-test-run.sh:1-37`, wired in `review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs:15-20`.
  - Plan preview CLI and stage skills: `skills/spec-flow/scripts/preview_plan.mjs:55-91`, `skills/spec-ralplan/SKILL.md:106-200`, `skills/spec-pr-review/SKILL.md:36-120`, `docs/plan-format.md:120-260`.
  - Vendored server packages (no external install step): `acorn`, `markdown-it`, `picomatch`, `sh-syntax`, `yaml`, `ajv`, `@xmldom/xmldom`, `@typesafe-ai/sdk` (`review-tracker/server/package.json:10-19`).
- Limits:
  - No wave-merge check skipping: every due wave-merge check continues to execute (`test-lifecycle.md:54`, `test-lifecycle.evidence/04-design.md:71`).
  - `cheatList` in `review-tracker/server/prompts.mjs` must preserve its exact 9-entry sequence, regex patterns, and closing line pinned by `review-tracker/test/cheat-list.test.mjs:19-41`, and `no-test-run` must never block any `cheatList` shell command.
  - Guards `KI-2`, `KI-14`, and `KI-20` hold line numbers, replays, and mutation records tied to `review-tracker/server/impl.mjs`; if `server/impl.mjs` shifts guarded lines, refresh those guard bindings at the end of the build so `connected-guards-current.test.mjs`, `replay-ki*.test.mjs`, and `mutation-connected.test.mjs` pass.
  - Open builds and existing plans without `Effects:` must resume and build with unchanged semantics.
  - No new npm package dependencies, and the shipped feature adds no new paid model calls. The one read-only Codex review of the `KI-20` guard's open mutation changes in the final build step counts as build maintenance, not a feature call. The operator approved it on 2026-12-31: "(Recommended) Amend spec line 29: the shipped feature adds no paid model calls, and the one KI-20 guard review you authorized for Step 6 on 2026-12-31 is allowed as build maintenance. Also add a Codex row to Service status".
  - Never run the full `review-tracker` test suite in lanes; run only the touched subsystem test files.

## Fact base
- Codebase: single-repo change in `/Users/siddicky/Projects/spec-workflow` (`plugins/spec-workflow/review-tracker/`, `plugins/spec-workflow/skills/`, `docs/`).
- Research (verified):
  - `tamperFailures` fails an iteration on edits to frozen reference files, append-only oracle corpora, check program scripts, and `## Protected paths`, with no check for undeclared package manifest/lockfile dependencies or code effect capabilities (verified: `plugins/spec-workflow/review-tracker/server/impl.mjs:1736-1774`).
  - `record_lane_attest` already enforces structured `FLAG J-n: OK|PROBLEM — reason` answers before `ATTEST` (requiring re-attestation on first omission and downgrading `FIXED` to `PARTIAL` on `PROBLEM`), providing an existing pattern for `FLAG E-n` effect flags (verified: `plugins/spec-workflow/review-tracker/server/impl.mjs:9666-9780`).
  - `dependencySetOf` computes obligation carry paths from `task.files_line` and literal `node`/`bun` command operands only, without following static module imports (verified: `plugins/spec-workflow/review-tracker/server/impl.mjs:3960-4053`, `server/obligations.mjs:96-120`).
  - `mutation-rules.mjs` masks comments, string literals, regex literals, and TypeScript type bodies without external TS compiler dependencies (verified: `plugins/spec-workflow/review-tracker/server/mutation-rules.mjs:6-90`).
  - `no-test-run.sh` and `no-test-run.mjs` currently filter and block only `node --test` and `run-all.sh` (verified: `plugins/spec-workflow/review-tracker/companions/_shared/no-test-run.sh:5-36`, `no-test-run.mjs:238-310`).
  - `writeReport` opens `report.md` with `## Proof` on `rules: 2` builds, followed by metadata, `## Waves`, and `## Lanes`, with no capability/effect summary section (verified: `plugins/spec-workflow/review-tracker/server/impl.mjs:13612-13672`).
- Research (unverified):
  - In Bruno Vega's Blood analysis (`uSvwued86VQ`), builds/tests average ~37s–4m per agent-hour while human code review/waiting accounts for up to ~30m per hour (`t=660-750`, `t=1012-1095`, `t=1312-1406`).
- User:
  - Ship all three Blood pillars in deterministic code while leaving wave-merge check execution untouched per `test-lifecycle` Phase 4c (Round 1).
  - Step `Effects:` is optional (observe-only when omitted); when declared, undeclared production code effects raise attester `FLAG E-n` and undeclared manifest/lockfile `deps` changes fail the iteration unless covered by an approved protected edit (Round 1, Round 2).
  - Guard bare whole-suite `vitest`, `jest`, `pytest`, `phpunit`, and `pest` runs when repo test file count exceeds `MAX_FILES` (`15`), while allowing selectors (`-t`, `-k`, `--filter`), named file lists within bounds, small repos (`<= 15` test files), and `SPEC_RALPH_ALLOW_FULL_SUITE=1` (Round 2).

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Deliver all three Blood pillars in code (effect-surface & `deps` scanner, edge-fake prompt/lint/cycle-health rules, and inner-loop `reachable-tests` + multi-runner `no-test-run` hook) in one spec, with zero wave-merge check skipping. | R1 | Captures all three `t=1312` wins while respecting `test-lifecycle` Phase 4c's requirement for a past-merge replay before skipping merge checks. |
| D2 | Closed 7-kind capability taxonomy: `fs`, `net`, `clock`, `env`, `process`, `db`, `deps` (plus `Effects: none` for empty set). Unknown effect names in a step's `Effects:` line are plan parse problems. | R1, R2 | Small, readable vocabulary covering Blood's `Fs`, `Net`, `Clock`, `Env`, `Process`, database clients, and package `Grant`s. |
| D3 | Plan step `Effects:` is optional. When omitted (`declared_effects: null`), builds are observe-only (effects and `deps` are measured and shown in prompts and `report.md`, raising no flags or stops). | R1 | Preserves 100% backward compatibility with existing plans and low-ceremony steps. |
| D4 | When a step declares `Effects:`, undeclared production code effects (`fs`, `net`, `clock`, `env`, `process`, `db`) raise attester-answered `FLAG E-n: OK\|PROBLEM — reason` items (same re-attest and `PROBLEM -> PARTIAL` mechanics as `FLAG J-n`), while undeclared `deps` changes (added, removed, or version-changed dependency entries in `package.json`, `pyproject.toml`, `requirements*.txt`, `Cargo.toml`, `go.mod`, `composer.json`, or lockfile edits without `deps`) fail the iteration like `tamperFailures` unless covered by an approved protected edit. | R1, R2 | Code capability detection is lexical (benefit from attester confirmation on wrappers/false positives), whereas manifest/lockfile edits are exact and mirror Blood's explicit package `Grant` refusal. |
| D5 | Comment, string, regex-slash, and TypeScript type-body masking is reused from `server/mutation-rules.mjs` for JS/TS/Python/PHP and extended with comment/string masking for Go and Rust; test files (`isTestPath`) and Markdown/docs are excluded from production code effects. | R2 | Avoids false positives from comments, log strings, and TS type annotations without adding parser dependencies. |
| D6 | `## Effect surface` renders right below `## Proof` in `.spec-ralph/report.md`, diff effect facts render in `assign_lane_attest` and `open_wave_gate` prompts, and `spec-pr-review` runs `bin/effect-surface.mjs` for `pr-brief.md` and `review.md`. | R2 | Places the capability audit where human reviewers and cross-vendor attesters decide trust. |
| D7 | Add edge-capability fake guidance (`fs`, `net`, `clock` passed in at module edges) to `spec-ralplan`, `docs/plan-format.md`, `lanePrompt`, and `TEST_INTEGRITY` (distinguishing edge fakes from mocking the unit under test while keeping `cheatList`'s 9 lines intact); warn in `parsePlan` when a step with a `## Reference oracles` AC declares `fs`/`net`/`clock`/`process`; and flag added test sleeps (`>= 50 ms`) or uninjected live network calls in `bin/cycle-health.mjs`. | R2 | Directly implements Blood's fake-provider pattern without breaking `cheat-list.test.mjs`. |
| D8 | `server/reachability.mjs` and `bin/reachable-tests.mjs` compute static reverse-import reachability and JS/TS `exportFingerprint` (`interface_changed` vs body-only), falling back to `fallback_all: true` on lockfile, manifest, test-config, shared-helper, dynamic-import, or unsupported-language changes; `dependencySetOf` unions complete transitive closures for sound obligation carry. | R1, R2 | Gives executors fast inner-loop test lists and closes indirect-import gaps in `obligations.mjs` safely. |
| D9 | Extend `no-test-run.sh` and `no-test-run.mjs` to `vitest`, `jest`, `pytest`, `phpunit`, and `pest`: block bare whole-suite runs when the repo has `> MAX_FILES` (`15`) test files (and runs naming `> 15` files or `> 50%` of a `>= 3`-file test dir), while allowing explicit file lists within bounds, `-t`/`--testNamePattern`/`-k`/`--filter` selectors, bare runs in small repos (`<= 15` total test files), and `SPEC_RALPH_ALLOW_FULL_SUITE=1`. | R2 (Contrarian) | Prevents multi-minute full-suite burns in large repos without trapping tiny repos or targeted selector runs. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| All 3 Blood pillars in deterministic code, keeping wave-merge checks untouched | Delivers effect audit, edge-fake checks, inner-loop test reachability, and multi-runner suite guard with zero risk of skipping a needed merge check | Chosen | R1 |
| Smallest slice first (Effect surface + Edge-fake rules only; defer reachability) | Smaller diff, but leaves executors without `reachable-tests` and leaves `vitest`/`pytest`/`jest` lanes unguarded against whole-suite runs | Rejected | R1 |
| Include opt-in intermediate-wave merge-check skipping (`--reachable-merge-checks`) | Saves merge time on multi-wave builds, but conflicts with `test-lifecycle` Phase 4c's gate requiring a past-merge replay showing zero missed failures first | Rejected for this spec (Phase 4c follow-up) | R1 |
| Prompt and report prose only (no `Effects:` syntax, flags, stops, or hook updates) | Cheapest to write, but unenforceable; prior `test-lifecycle` audit showed prompt-only rules regress within days | Rejected | R1 |
| Hard-fail iteration on every undeclared lexical code effect | Zero attester overhead, but a single heuristic lexical false positive could trap a valid lane without attester judgment | Rejected in favour of `FLAG E-n` for code effects + hard-fail for manifest `deps` | R1 |
| Block bare `vitest`/`jest`/`pytest`/`phpunit`/`pest` even in tiny repos (`<= 15` test files) | Uniform rule across `node --test` and third-party runners, but traps small user projects whose workflow uses bare `pytest` or `vitest run` | Rejected in Contrarian check | R2 |

## Unconfirmed assumptions
None

## Assumptions
```assumptions
A-1:
  claim: "Vendored server dependencies include acorn, markdown-it, picomatch, sh-syntax, and yaml without network installation"
  check: "node -e \"for (const m of ['acorn','markdown-it','picomatch','sh-syntax','yaml']) await import('./plugins/spec-workflow/review-tracker/server/node_modules/' + m + '/package.json', {with:{type:'json'}})\""
A-2:
  claim: "cheatList in server/prompts.mjs keeps its 9-entry contract and none of its commands is blocked by no-test-run.mjs"
  check: "node --test plugins/spec-workflow/review-tracker/test/cheat-list.test.mjs"
```

## Acceptance criteria

- AC-1: `server/effect-surface.mjs` and `bin/effect-surface.mjs` deterministically report production code capabilities (`fs`, `net`, `clock`, `env`, `process`, `db`) and manifest/lockfile dependency changes (`deps`) from a `base..head` git diff across JS/TS, Python, Go, PHP, and Rust while ignoring comments, strings, TypeScript type bodies, test files, and Markdown docs.
```contract
ac: AC-1
requires:
  R1: "a git repository with a base..head commit range"
ensures:
  E1: "added or modified production lines touching fs, net, clock, env, process, or db in JS/TS, Python, Go, PHP, or Rust are reported by file, line, and capability kind"
  E2: "added, removed, or version-changed dependency entries in package.json, pyproject.toml, requirements*.txt, Cargo.toml, go.mod, and composer.json, plus lockfile edits, are reported under deps"
  E3: "capability tokens appearing only inside comments, string literals, TypeScript type bodies, test files matched by test-paths, or Markdown files produce zero production capability hits"
  E4: "bin/effect-surface.mjs exits 0 and prints valid JSON with --json or a human-readable summary table without making any model call"
invariants:
  I1: "scanning a diff never modifies the repository or worktree"
assumes:
  - A-1
```

- AC-2: Plan steps support an optional `Effects:` declaration (`none` or comma-separated kinds from `fs, net, clock, env, process, db, deps`); omitted steps remain observe-only, while declared steps fail the iteration on undeclared `deps` edits and require attester `FLAG E-n: OK|PROBLEM — reason` verdicts on undeclared production code effects.
```contract
ac: AC-2
requires:
  R1: "a plan parsed by parsePlan and executed through lane-iter and review-tracker"
ensures:
  E1: "parsePlan and preview_plan.mjs parse per-step 'Effects: none' or valid effect lists into declared_effects, reject unknown effect names as plan problems, and warn when a step delivering a Reference Oracle AC declares fs, net, clock, or process"
  E2: "when a step declares Effects: without deps, an iteration that adds, removes, or changes manifest dependency entries or edits a lockfile fails the iteration unless covered by an approved protected edit"
  E3: "when a step declares Effects:, undeclared production code effects recorded by lane-iter create E-n flags that assign_lane_attest asks the attester to answer and record_lane_attest enforces (requiring re-attestation when left unanswered once, and downgrading FIXED to PARTIAL when answered PROBLEM)"
invariants:
  I1: "a step with no Effects: line raises zero E-n flags and zero undeclared-deps iteration failures"
  I2: "an open build created before this version resumes with unchanged state and rules"
assumes:
  - A-1
```

- AC-3: Measured effect surfaces appear in attester prompts, wave-gate prompts, `.spec-ralph/report.md` (immediately below `## Proof` on `rules: 2` builds), and `spec-pr-review` briefs and reviews.
```contract
ac: AC-3
requires:
  R1: "a build or PR review with a diff between base and head"
ensures:
  E1: "assign_lane_attest and open_wave_gate include the harness-measured effect surface and any new deps for the diff under review"
  E2: "close_impl_run writes '## Effect surface' in report.md directly after '## Proof' (or at the top section on legacy runs without Proof), listing pure changed production files, files by capability kind, deps changes, and any E-n flag verdicts"
  E3: "skills/spec-pr-review/SKILL.md documents running bin/effect-surface.mjs on baseRefOid...headRefOid and embedding the summary in pr-brief.md and review.md"
invariants:
  I1: "existing report.md sections (Proof, Waves, Lanes, Evidence by class) keep their headings and semantics"
```

- AC-4: Planning, execution, review prompts, and `bin/cycle-health.mjs` enforce Blood's edge-capability fake boundary without altering `cheatList`'s 9-entry contract.
```contract
ac: AC-4
requires:
  R1: "lanePrompt, prompts.mjs, planning skills/docs, and bin/cycle-health.mjs"
ensures:
  E1: "lanePrompt, TEST_INTEGRITY in prompts.mjs, skills/spec-ralplan/SKILL.md, and docs/plan-format.md instruct keeping fs, net, and clock at module edges as injected parameters and explicitly distinguish deterministic edge-capability fakes from mocking the unit under test"
  E2: "bin/cycle-health.mjs collect deterministically flags newly added test lines containing real wall-clock sleeps (>= 50 ms setTimeout, time.sleep, usleep, thread::sleep, time.Sleep) or uninjected live network calls in its check-time evidence"
invariants:
  I1: "cheatList in server/prompts.mjs preserves all 9 entries, order, and closing sentence pinned by cheat-list.test.mjs"
assumes:
  - A-2
```

- AC-5: `server/reachability.mjs` and `bin/reachable-tests.mjs` compute static reverse-import reachable test files and JS/TS export-signature change flags (`interface_changed`), guide executors in `lanePrompt`, and enrich `dependencySetOf` with complete transitive import closures while skipping zero wave-merge checks.
```contract
ac: AC-5
requires:
  R1: "a repository with source and test files and a set of changed paths or base..head revisions"
ensures:
  E1: "reachableTests and bin/reachable-tests.mjs resolve static ESM/CJS imports in JS/TS (plus relative/module imports in Python, Go, PHP, and Rust) to return direct and transitive reachable test files and graph_sha256"
  E2: "exportFingerprint reports interface_changed: false for body-only JS/TS edits that preserve exported symbol names, kinds, and arities, and interface_changed: true when exports change"
  E3: "changes to lockfiles, package manifests, test runner configs, shared test helpers, dynamic imports, or unresolvable languages return fallback_all: true with a non-empty fallback_reason"
  E4: "dependencySetOf in server/impl.mjs unions transitiveClosure files when complete is true, invalidating carried obligations when an indirectly imported helper changes in a later wave"
invariants:
  I1: "wave-merge.mjs executes every due wave-merge check without skipping any check by reachability"
assumes:
  - A-1
```

- AC-6: `companions/_shared/no-test-run.sh` and `no-test-run.mjs` extend whole-suite protection to `vitest`, `jest`, `pytest`, `phpunit`, and `pest` with small-repo, selector, and env-var escape hatches.
```contract
ac: AC-6
requires:
  R1: "a Bash tool command evaluated by no-test-run.sh and blockedReason in no-test-run.mjs"
ensures:
  E1: "bare vitest, jest, pytest (including python -m pytest), phpunit, and pest invocations with no file path and no -t/--testNamePattern/-k/--filter selector are blocked when the repository contains more than MAX_FILES (15) test files, with an error naming bin/reachable-tests.mjs"
  E2: "invocations of those runners naming more than MAX_FILES (15) test files or more than half of a directory containing at least MIN_SHARE_FILES (3) test files are blocked"
  E3: "invocations naming <= MAX_FILES explicit test files within the directory share limit, invocations carrying -t/--testNamePattern/-k/--filter selectors, bare multi-runner invocations in repositories with <= 15 total test files, and invocations with SPEC_RALPH_ALLOW_FULL_SUITE=1 are allowed"
invariants:
  I1: "existing node --test and run-all.sh blocking rules and all cheatList shell commands remain unchanged"
assumes:
  - A-2
```

## Stakes
- Never acceptable: silently skipping or false-passing a failing check so a broken build closes `complete`; breaking open runs or existing plans without `Effects:`; mutating or reading outside the repository/worktree boundary; or breaking `cheatList` or connected TLA+ guard suites (`KI-2`, `KI-14`, `KI-20`).
- Routine scale and workflow: 1 to 8 concurrent lanes on single-repo and multi-repo workspaces across JS/TS, Python, Go, PHP, and Rust repositories (up to ~5,000 files per repo).
- Acceptable to ship and fix later: heuristic lexical false positives on unusual wrapper names (handled via attester `FLAG E-n: OK` judgment) or exotic/macro import forms falling back conservatively to `fallback_all: true`.

## Non-goals
- Skipping or filtering due `wave-merge.mjs` checks by reachability (deferred to `test-lifecycle` Phase 4c after a past-merge replay study).
- Adopting or compiling `.blood` code, or building a persistent background AST daemon/database.
- Running live model calls inside `effect-surface.mjs`, `reachability.mjs`, `lane-iter.mjs`, or `no-test-run.mjs`.

## Open items
None

## Ambiguity
Score 0.0%, threshold 10% (source: default). Weight changes: none (weights frozen before Round 1 across 9 entities, total weight 21).

## Challenge mode
Contrarian (Round 2): tested whether extending `no-test-run.mjs` to `vitest`, `jest`, `pytest`, `phpunit`, and `pest` would trap lanes in tiny repositories (`<= 15` test files) or block targeted test-name selector runs (`-t`, `-k`, `--filter`); resolved by gating bare multi-runner blocks on repo test file count `> MAX_FILES` (`15`), allowing test-name selectors and `SPEC_RALPH_ALLOW_FULL_SUITE=1`, and preserving `cheatList` compatibility.
