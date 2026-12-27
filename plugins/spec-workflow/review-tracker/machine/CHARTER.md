# Tracker state machine: working charter

Goal: every state of a plan review or build is in an explicit transition table; the running tracker takes its status changes
from that table; the table is model-checked; every guard has conformance evidence; a simulator runs whole builds with injected faults.

## Properties (hold in every reachable state)
- **P1 progress**: from every reachable open state the gate can still open and the build can still close `complete`
  (possibly through recorded operator decisions). Closing HELD/aborted is legal but does NOT count as progress. A state from which only
  abort is left is a **stuck state**. A true budget end (wave cap reached) is a labelled terminal `wave_cap`, not stuck;
  anything else must have a recovery transition.
- **P1b hint truth**: every open state names (`impl_status.next`, `next_action`) at least one call that the tracker accepts as written.
- **P2 evidence**: no gate opens, no task becomes `done`/`skipped`, no receipt counts, unless the evidence its rule names is on record
  and belongs to the current head/iteration/attempt.
- **P3 closed is final**, apart from the documented reopen transition.

## Layout (all under review-tracker/)
- `machine/table.mjs`   entity lifecycles as data: `TRANSITIONS = [{ id, entity, event, from:[..], to, tools:[..], evidence:[evidenceId..] }]`,
  `STATES = {run,task,lane,wave_merge,wave_gate,repro,contract_change,...}`. Pure ESM, browser-safe (no node imports).
- `machine/machine.mjs` `fire(entity, obj, event, ctx)`: the ONLY writer of `.status` for these entities; refuses an unlisted edge;
  checks the edge's evidence predicates. Browser-safe.
- `machine/guards.mjs`  registry `GUARDS = { "tool.short-slug": { tool, class: "input|protocol|evidence|environment|operator", why } }`. Code refuses with
  `refuse("id", message, nextAction?)`, which throws ToolError with `.guard = id`. Existing messages stay byte-identical.
- `machine/model.mjs`   whole-build abstract model built FROM table.mjs: `initial(cfg)`, `enabled(state)`, `step(state, action)`, `props`. Pure, browser-safe.
- `machine/check.mjs`   explicit-state checker CLI (reachability, P1 by backward reachability, P2/P3), and `machine/tla/` generated TLA+ checked by TLC
  (`skills/spec-guard/scripts/tlc-check.sh`).
- `machine/abstract.mjs` concrete tracker state JSON -> model state; `machine/conform.mjs` replays model traces on the real tracker and checks each step.
- `sim/`                simulator: stand-in executor/attester/reviewer/container, fault injection, seeded drivers, coverage, CLI `sim/run.mjs`.
- tests: `test/machine-*.test.mjs`, `test/sim-*.test.mjs` (node:test, same style as the neighbours, fast by default: < 60 s in total).

## Rules for everybody
- Real behaviour is the reference: read the code, never guess. Any intended behaviour change needs a stated reason, a test, and a line in `machine/CHANGES.md`.
- A finding about impl.mjs/review-tracker.mjs made by someone who does not own the file goes to the lead in the final report: a minimal repro, file:line, proposed fix.
- NEVER open `/tmp/claude-0/s/846102438290/scratchpad/hidden` and never read PRs #48, #54, #85, #89, #91, #92 or issue #94: they are the hidden test source.
- Never weaken a test, guard or property to get green. Report numbers with the command that produced them.
- Work in your own worktree/branch, commit often, do not push, do not open PRs. No model names in commits, code or docs.
- The machine has 4 cores shared by several agents: keep test concurrency at 2, long sweeps at 1 process.
- Follow the style of the repo: compact ESM, no new dependencies.
