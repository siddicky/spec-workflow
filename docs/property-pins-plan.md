# Property pins: let a checked rule settle an acceptance criterion

## Why

The pipeline verifies by example. A pin describes one behaviour, and the wave gate's verify lane must name a test that would fail if that behaviour disappeared (`review-tracker/server/prompts.mjs:121`). For a promise such as "retrying a purchase can never charge it twice", the user cares about every allowed ordering, and no example test covers that.

The change: a pin may state a rule, a model checker decides whether the rule holds within stated bounds, and the reviewer's question becomes "is this the right rule, with the right bounds, mapped to the right code?"

Sources: the video "Proofs Are the Biggest Upgrade to Claude Code Yet", Cursor's `create-formal-verification-skill`, Bend 2's `LAWS.bend`.

Paths below are under `plugins/spec-workflow/` unless they start with `docs/`.

## What this retires, and what it does not

The gate asks one coverage question per pin today, so a rule pin does not remove a question per ordering. This release adds a checker, two companion ACs and review instructions, and keeps the attester and the wave gate. What it retires is narrower:

- **Once accepted, the rule is not re-judged.** Plan review accepts the rule and its bounds. The first gate after the delivering step lands accepts the model's mapping to the code. From then on the checker's outcome decides whether the rule holds.
- **Review reopens only on change.** A later gate looks at the property again when the wave touches the model or the production files the pin covers. The rule and bounds cannot change without a plan revision.

## The plan format change

One marker on a pin, a `Covers:` line, and a section that binds the files defining success:

```
## Pins
- P-3.1 [property: model] For one purchase, the provider records at most one successful charge across all attempts.
  Covers: `src/pay/adapter.ts`, `src/pay/retry.ts`

## Property files
- P-3.1 `formal/checkout/Rules.tla` sha256:<digest>
- P-3.1 `formal/checkout/Normal.cfg` sha256:<digest>
- P-3.1 `formal/checkout/Broken.cfg` sha256:<digest>
- P-3.1 `formal/checkout/tlc-check.sh` sha256:<digest>
- P-3.1 `formal/checkout/Checkout.tla` unbound
```

- `Rules.tla` holds the rule and the witness. `Normal.cfg` holds the bounds. `Broken.cfg` switches the guard off and changes nothing else.
- The model body (the actions) is listed as `unbound`. The lane keeps it true to the code, and listing it lets the gate see when a wave touched it.
- Only `model` is supported in this release. Another kind is a lint warning.
- Tag the runner command `[static_assertion]`. The classifier usually infers that for a script, but an explicit tag removes the inference.

A rule takes three ACs:

1. **The promise.** Its pin carries the marker. `Verified by` is the runner command.
2. **What must remain possible.** An ordinary AC, for example "an ordinary purchase completes".
3. **The seam.** An ordinary test that the code does what the model's guard assumes, for example "the adapter sends the same key on both attempts". Changing only the adapter must fail acceptance while the model stays green.

Write the rule where the damage is observed: "the provider records at most one charge", not a count of local success responses.

## What counts as evidence

The runner prints `P-3.1: holds` only when all three parts succeed:

1. **The rule holds** in the normal configuration, and the run explored at least one state.
2. **The witness is reached** in the normal configuration: a timeout, then a retry, then the late response processed. Without this, a model that accidentally disables retries passes everything.
3. **The broken configuration violates the named rule.** A deadlock, a parse error, a different violation or a clean pass does not count.

Anything else prints `P-3.1: VIOLATED` with the path, or `P-3.1: NOT CHECKED` with the reason.

The rule and the witness need separate runs. TLC stops at the first violation it finds: with both as invariants on a four-state probe it reported the witness after two states, exited 12 and never reached the rule's violation (TLC 2.19, tla2tools 1.7.4, Java 27). The runner derives the witness run from `Normal.cfg` itself, so both use the same bounds. There is no separate witness configuration for a lane to give different bounds.

The runner reads TLC's `Error: Invariant <name> is violated.` lines and never trusts the exit code or the summary line. With `-continue`, the same probe reported both violations, then printed "Model checking completed. No error has been found." and exited 0.

A property pin is credited at the gate only when all of these are true. Otherwise it is listed as not checked and stays open.

- The check's log on the gated head contains the exact line `P-3.1: holds`. On a runtime build, the receipt for claim `P-3.1` on that revision serves.
- The check row passed.
- Every bound file in the worktree matched its digest in the approved plan.

## What each stage does differently

| Stage | Change |
|---|---|
| spec-interview | For a "Never acceptable" promise that depends on retries or event order, write the AC as a promise over those cases, and ask what must remain possible. The user approves it in product language. |
| spec-ralplan | Draft the model, run the runner once before the review, and record the digests. Lanes judge the rule, the bounds, the witness and whether the broken configuration differs only in the guard. |
| spec-ralph, lane and attest | The harness compares the bound files with the plan, then runs the check. A failing check hands the executor the path. A step that needs the rule weakened pauses the run for the operator. |
| spec-ralph, wave gate | A credited pin whose model and covered files this wave did not touch gets no review. Otherwise the reviewer judges whether the model still describes the code. |

Other pins keep today's path. The realism rule is unchanged. The interview offers a property pin by default only for "Never acceptable" promises; the operator can ask for one on any AC.

## Constraints from the tracker

1. **Exit code alone cannot earn credit.** An untagged command that is not a test runner is inferred `static_assertion`, and exit 0 with an empty log is accepted, crediting the AC and no particular pin (`review-tracker/bin/check-delta.mjs:270`; confirmed by running `checkResult` on an empty log). Hence the per-pin outcome line.
2. **Every pin is a required runtime claim** (`review-tracker/server/orbstack.mjs:78-96`). The property pin needs `runtime.checks["P-3.1"]` expecting `P-3.1: holds`, run in a Compose service that has a JRE, or a `runtime.manual_checks` entry. Without one, preflight refuses the build (`review-tracker/server/impl.mjs:2064-2085`).
3. **A pin on an AC whose check runs no test raises a lint warning today** (`impl.mjs:676`). The parser has to know the marker.
4. **The delivering step is exempt from the tamper stop** for files its text names (`impl.mjs:766-781`), and it writes the model. So protected paths cannot stop it from changing what success means. The digests do.
5. **The executor sees the last 60 lines and 4,000 characters of a failing check** (`impl.mjs:198`). TLC prints its trace before its statistics, so the runner prints the path compactly and last.
6. **Checks time out at 600 seconds** (`review-tracker/bin/lane-iter.mjs:896`). Models stay small and bounded.
7. **TLC needs Java**, and a machine may have none. The runner uses a local `java` when present, otherwise a version-pinned container through Docker or OrbStack.

## Phase 1: one model pin, end to end

One release: tracker 1.25.0 with the skills that depend on it.

1. **Runner.** `skills/spec-ralplan/scripts/tlc-check.sh`, with the three-part evidence and the outcome lines above.
2. **Parse and bind.** `review-tracker/server/impl.mjs`:
   - `parsePins` (`:478-509`) reads the marker and the `Covers:` line and stores them on the pin (`:662-663`).
   - `parsePlan` reads `## Property files` into the pin's bound files. A property pin with none is a plan problem.
   - The lint at `:676` skips an AC whose pins are property pins.
3. **Place, then compare before running.** `review-tracker/bin/lane-iter.mjs` and `bin/wave-merge.mjs`:
   - `.claude/specs/<slug>.model/` may be untracked and so absent from a lane worktree. At the start of the delivering task's first iteration, the harness copies the bound files and the draft model body into the worktree, as it does reproduction files.
   - For a check whose AC has a property pin, hash the bound files in the worktree first. A missing or differing file makes the row not accepted, with the file named.
4. **Credit per pin.** `gateAcList` (`impl.mjs:4652-4668`) lists a property pin as credited or not checked on this head by the rule above, and says whether this wave touched its model or covered files. A deferred check is not checked.
5. **Prompts.**
   - Gate verify lens (`review-tracker/server/prompts.mjs:118-126`): no review for a credited, untouched pin. For a touched one, classify the change: no effect, the model no longer describes the code, the promise changed on purpose, or the promise may be broken. Name the seam test.
   - Plan verify lens (`prompts.mjs:82-107`): for a property row, judge the rule, where it is observed, the bounds, the witness and the broken configuration.
   - Attester prompt (`assign_lane_attest`, `impl.mjs:3940`): show the outcome line and ask whether the model's steps match the lane's code.
   - Executor prompt (`lanePrompt`, `impl.mjs:3185-3266`): the bound files are not the lane's to change. If the step cannot be done with them as approved, say so in the final message and stop.
6. **Skills.**
   - `skills/spec-interview/SKILL.md:54, 83-87`: the promise form, the "what must remain possible" question, the default trigger.
   - `skills/spec-ralplan/SKILL.md:10, 45, 51, 58`: the marker, the three ACs, drafting and running the model before `create_run`, the digests, and `.claude/specs/<slug>.model/` as a third thing the skill writes.
   - `skills/spec-ralph/SKILL.md:25, 131-132`: the runtime check entry, the gate rule, and a bound-file conflict as a pause and an operator question (always a pause on an unattended run).
   - `skills/spec-flow/SKILL.md`: briefs list each property pin with its bounds.
   - One method file, `skills/spec-ralplan/property-checks.md`: where to observe a rule, writing the witness, the broken configuration, the seam test, bounds and assumptions.
7. **Versions and docs.**
   - `review-tracker/server/review-tracker.mjs:109` to 1.25.0, then every `1.24.0` the skills, docs and tests carry (grep the repo for it).
   - The plugin version in `.claude-plugin/plugin.json` and in the repo-root `.claude-plugin/marketplace.json`, release notes in `README.md`.
   - `docs/plan-format.md` (Pins, the new section, and the Stakes section it already omits), `docs/how-it-works.md`.
   - Refresh `openwiki/` through its own process, not by hand.

The model is drafted and run at plan time because files that define success have to be seen working before they are digested. A counterexample found there revises the plan before any paid lane runs.

## Deferred

- The `generated` and `proof` kinds, until a real case shows what evidence each needs. `generated` (generated inputs against the real code) is the likely next one: it needs no Java and has no separate model to drift.
- Gate depth by what a rule covers instead of changed lines (`gateScope`, `impl.mjs:4603-4642`).
- A coverage record in the repo so a rule outlasts its spec.
- A property pin on the tracker's own gate (`review-tracker/server/gate-model.mjs`).
- Bend. It checks only code written in Bend.

## Pilot and acceptance

One ordering-sensitive AC in a real spec, chosen with the operator, through a normal `adversary` plan review and a normal build. Light mode excludes money, safety and irreversible work, which is where these promises live.

It is judged on two outcomes:

- **The production-only regression is caught.** Changing only the adapter to send a fresh key on retry fails acceptance while the model stays green.
- **The reviewer can name the coverage decision the checker now settles**, and a later wave that does not touch the model or the covered files asks nothing about it.

## Verification

- Classifier and credit, in `review-tracker/test/`:
  - one AC with two property pins where the log names only one: the other stays not checked;
  - a wave where the property's check is deferred: the pin stays not checked;
  - exit 0 with an empty log: no pin credited.
- Binding: a bound file edited, or missing, makes the row not accepted and names the file. A changed model body does not, but the gate list shows the pin as touched.
- Placement: the delivering task's first iteration finds the bound files and the draft body in its worktree.
- Parser: the marker, `Covers:`, `## Property files`, a property pin with no bound files, an unsupported kind, the suppressed `:676` warning (`test/pins-and-lanes.mjs`).
- Gate list: credited and untouched, credited and touched, not checked (`test-impl.sh`, `impl-seq.mjs`).
- Preflight: a fixture plan with a property pin and no `runtime.checks` entry for it is refused; with the entry it passes.
- Runner, captured TLC output: pass, rule violated with a trace, witness never reached, broken configuration clean, broken configuration failing by deadlock, by parse error and by a different invariant, zero states, and a `-continue` run that exits 0 with violations in its output.
- Runner, live: one tiny real model through the wrapper in a container. Kept outside `run-all`, as `test/orbstack.mjs` is, because it needs Java.
- Run `RT_ONLY=<section> zsh test/run-all.sh` while working, then the full `zsh test/run-all.sh` from `plugins/spec-workflow/review-tracker/`.
