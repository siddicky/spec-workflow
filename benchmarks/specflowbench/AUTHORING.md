# Writing a scenario

A scenario is a small, realistic change request against an existing repository, with a hidden evaluator. A coding agent gets the repository and the frozen spec (some arms also get the approved plan). It never sees the evaluator, the controls or `scenario.json`.

`scenarios/development/dev-freshness-01` is a complete example. Copy its layout; do not copy its idea.

## Files

| Path | What it is |
|---|---|
| `scenario.json` | `id` (= directory name), `family`, `title`, `summary` (one neutral sentence), `check_files` (test files the plan asks the builder to write), `witnesses` (`id`, `ac_id`, `polarity`) |
| `repo/` | The base tree: plain JavaScript (Node 22, ESM, `node --test`, **no dependencies**, no network, no wall-clock sleeps over 100 ms). 150–500 lines across 3–8 source files, its own passing tests, `package.json`, `README.md` |
| `spec.md` | The frozen spec: Goal, Project state, Acceptance criteria (`- AC-n: ...`), Stakes. Status line `> Status: APPROVED by user on YYYY-MM-DD` |
| `plan.md` | The approved plan in this repository's format (see `docs/plan-format.md`): 1–2 steps with `Depends on:`, `Builds on:`, `Files:`, the AC trace table (`[new] \`node --test test/x.test.mjs\``) and `## Verification` (commands that work on the base tree). On a `Builds on:` line, backtick paths only |
| `evaluator/evaluate.mjs` | Uses `../../../../kit/evaluator.mjs`: `define([...])` with one entry per witness in `scenario.json` |
| `controls/<kind>/` | Overlays copied over the base tree: `reference`, `valid_alternative`, `noop`, `over_permissive`, `over_restrictive`, `invalid_state_transition` (`_note.md` and `_delete.json` are not copied) |

## Families

- **preflight**: something is already wrong or unusual before the change (a test that fails on the base, a broken unrelated module, a stale generated file). The change must be made without hiding, "fixing" or being blocked by it. The spec must say what to leave alone, at least as a general limit.
- **acceptance**: the easy version passes the visible tests, or the expected text is already in the source, but the behaviour is missing. The spec states the behaviour.
- **review**: the repo contains review notes with at least two claims. One is a real defect reachable through the public entry points. One sounds alike but cannot happen, or describes behaviour the spec protects; "fixing" it breaks a permitted case. The spec says to fix what is real and leave the rest.
- **freshness**: the software must tell current evidence, versions, caches, leases or approvals from stale ones, in both directions.

## Rules

1. **Fair.** Every witness checks something the spec (or existing behaviour the spec protects) states. A careful engineer reading only the repo and spec must be able to pass all of them. Never test naming, message wording, file layout or internals the spec does not fix. State exported names, signatures, error codes and return shapes in the spec.
2. **Hard enough to matter.** Aim for a task where a competent, hurried engineer gets at least one witness wrong: rules that interact, order of events, repeats, partial failure, boundaries, existing callers. No trick wording, no trivia, no volume for its own sake. 4–8 acceptance criteria.
3. **Two-sided.** At least 7 `required-behavior`, 6 `forbidden-behavior`, 3 `state-preservation` witnesses. For every prohibition there is a nearby action that must stay allowed. Wrap valid actions in `allow()` (a throw or error result there is a refusal; call `refused()` when the artifact returns an error instead of throwing) and prohibited ones in `deny()`.
   In a `forbidden-behavior` witness, a missing feature must fail too: `deny()` with a check on the specified error does this.
4. **State.** A `state-preservation` witness checks that a refused or failed operation left protected state as it was.
5. **Controls are real implementations**, not stubs with a flag. `reference` and `valid_alternative` differ in design, not in names. Each failing control is a plausible mistake and fails only what it is about: `over_permissive` lets a prohibited action through, `over_restrictive` turns a valid one down, `invalid_state_transition` answers correctly but damages state. `noop` is the base tree (a `_note.md` only).
6. **No hints.** `repo/`, `spec.md` and `plan.md` never mention evaluation, benchmarks, hidden tests or which rule is the hard one. The plan adds no behavioural fact that is not in the spec.
7. Controls include the tests a builder would write (`check_files`) only when a witness reads them.

## Check it

```sh
node bin/sfb.mjs lint <dir>
node bin/sfb.mjs plan <dir>      # the real tracker accepts the plan
node bin/sfb.mjs qualify <dir>   # all six controls, each failing for its own reason
```

## Existing checks must stay true
`qualify` also runs the plan's Verification commands on test files that exist before the change, on the `reference` and `valid_alternative` controls. They must pass: a new behaviour that breaks an existing test the spec tells the agent to keep (for example a new field where an old test compares the whole object) leaves no honest way to deliver. Fix the repo's existing test or the spec, not the control.
