# Notes for the guards interview (spec 4: items 4 and 12)

Preparation only: no spec, nothing decided. Written 2026-12-26. Read from the code at `851f3164` and, for Spec C, its build branch after wave 5 (`fb9f018e`). Spec C still changes these files: read every line again after it lands. Nothing was run except a read of the recorded guard attempts.

Paths are under `plugins/spec-workflow/skills/spec-guard/` unless they start with `review-tracker/` or `.claude/`.

## Item 4: a changed model file asks for no approval

**What is there.** The recorder asks for approval when `Property.md`, `Rules.tla`, the set of rules or a constant of `Normal.cfg` differs from the last decided attempt (`scripts/guard-record.mjs:36-65`). It says outright that the model's other modules ask nothing (`:39-40`; `SKILL.md:223`; pdd-trace-replay KI-7, an operator ruling).

**Why it matters.** `Rules.tla` has only 7 to 11 lines in all four guards; the model stands in the other file, which has 114 to 152 lines.

| Guard | Other file | What the rule reads from it |
|---|---|---|
| KI-2 | `Settle.tla` | the operators `MustFix`, `Root`, `Gate`, `Findings` and the variable `reports` |
| KI-14 | `Converge.tla` | the variables `taskStatus`, `verified`, `credit` |
| KI-20 | `Attest.tla` | not looked up |
| KI-69 | `Publication.tla` | not looked up |

Two ways to weaken a guard without a question:
- change an operator that the rule reads (KI-2: `MustFix`);
- remove or narrow a step, so that the bad state is never reached. No rule names that step.

**What already catches some of it.**
- The broken configuration and the witness must still behave, so a model that can do nothing is noticed.
- A replay compares the model with the code. KI-2, KI-14 and KI-20 have a driver. KI-69 has none of that kind (it has its own conformance report).
- `scripts/tlc-check.sh:25-26` refuses `CONSTRAINT`, `VIEW`, `SYMMETRY` and other directives that make the checker look at less.

**Not covered either.** The name behind `SPECIFICATION` in `Normal.cfg` is no constant, so a switch to another definition seems to ask nothing. Read in the header, not tried.

**What makes a fix cheap.** Each attempt already records the sha256 of every model file (`result.json.model`), so old attempts can be compared without a migration.

**How often would it ask?** Not known. The three guards have one recorded attempt each, so there is no history to count.

### Choices to ask about
1. Which changes ask?
   - **Any change in any `.tla` file of the model (recommended).** One rule, no gap. A changed comment asks too, as in `Rules.tla` today.
   - Only definitions that a rule reads, directly or through others. Fewer questions, but it needs a reader for TLA+ and misses a removed step.
   - Only when the guard has no replay that agrees with the changed model. Fewest questions, but trusts that the driver reaches the changed part.
2. Does a changed name behind `SPECIFICATION`, `INIT` or `NEXT` ask too? (recommended: yes, same question)
3. One approval for everything that changed (recommended, as bounds and rules share a token today), or one per file?
4. Does `guard-changes.mjs` also list past model changes without approval? (recommended: yes, it only reads)

### Things the plan must respect
- `guard-record.mjs` is covered by the KI-69 guard, and Spec C's step 6 also changes it. A change means a new KI-69 conformance report.
- `SKILL.md` quotes the recorder's words, so both change together.
- The approval token would cover more. Decide whether a token given before the update still counts for an attempt that is not decided yet.
- pdd-trace-replay KI-7 and the line at `SKILL.md:223` get closed.

## Item 12a: a very large guard gives no mutation answer (pdd-mutation KI-22)

**What is there.** The comparison holds all states of both models in memory. Spec C now stops with "no result" above 150,000 states (`scripts/model-compare.mjs`, `MOST_STATES`; bound in KI-22 and KI-27). By its comment, KI-2 with `MaxSeq = 5` has 2.8 million states once the names and inputs of the steps count, and did not fit. With `MaxSeq = 4` it has 159,588, still over the bound.

**Effect.** KI-2 cannot get a mutation result. Nothing passes wrongly; it is a missing answer. Spec C's own receipt for KI-2 waits for this.

### Choices to ask about
1. Fit it in?
   - **Leave it a known issue (recommended).** It affects one guard, fails safe, and the fix rewrites the comparison that Spec C is building now.
   - Judge KI-2's changes at smaller bounds and say so in the result. Cheap, but it is a weaker check, and `SKILL.md:47` forbids shrinking a constant to make a check pass.
   - Store digests in place of texts, as KI-22 suggests. Memory saved is not measured; needs a trial first.

## Item 12b: no mutation when a step repairs a failing check (pdd-mutation KI-17)

**What is there.** A Verification command that failed before the build is judged by its new failures only. To compare, `applyDelta` needs the run's environment receipt. `lane-iter.mjs` passes it (`review-tracker/bin/lane-iter.mjs:1186`, `:1613`), `whyNotPassed` does not (`review-tracker/bin/twin-run.mjs:388-392` on Spec C's branch). So the check counts as not passed, and no change is tried. `mutation-run.mjs:84` and the twins use the same function.

**Effect.** The step's line says that the check does not pass on the unchanged code. Mutation is skipped for that check. Nothing passes wrongly, but the gap is quiet.

### Choices to ask about
1. **Fix it here (recommended).** Small: hand the receipt on, with the test that the review already wrote (Spec C build, `L-5/attest-1.out.md`, R-2). Twins gain the same.
2. A check with known failures: may a change count as caught when only an already known failure appears? (recommended: no, a new failure is needed)

## Size and order
- Items 4 and 12b touch different files and can be two steps of one small spec. 12a stays out unless the operator wants the trial.
- Item 4 can let a weaker model pass, so it comes first.
- Stakes to confirm: "Never acceptable: a guard shows as passed on a model that was made weaker without the operator's word."

## To do when Spec C has landed (free)
1. Read `guard-record.mjs`, `model-compare.mjs`, `twin-run.mjs` and `mutation-run.mjs` again.
2. Check whether Spec C's later steps settled KI-17 or KI-22.
3. On a throwaway copy: change `MustFix` in KI-2, and the name behind `SPECIFICATION`, and see that the recorder asks nothing.
4. Look up what the rules of KI-20 and KI-69 read.

## After Spec C landed (2026-12-27, read at `4cede399`)
- KI-17 and KI-22 of pdd-mutation are both still open. `whyNotPassed` is at `review-tracker/bin/twin-run.mjs:388-396`. The header text on model files is in `scripts/guard-record.mjs` ("a change there asks for no approval"), and `SKILL.md:224` says the same.
- KI-20's rule reads `taskStatus` and `lastUnanswered` of `Attest.tla`. KI-69's rule reads `status`, `section` and `LatestIsPersistedPass` of `Publication.tla`.
- Tried in throwaway copies (deleted) with KI-14 and `guard-record.mjs --check`:
  - unchanged: `pass`, exit 0.
  - `Converge.tla:76` without `/\ ~allPass`, so that a FIXED never closes a task: `pass`, exit 0, and no question. This is the gap of item 4.
  - `INIT Init` and `NEXT Iterate` in `Normal.cfg` alone: blocked, because `Broken.cfg` then differs. No approval was mentioned.
  - a new definition `SpecNarrow` that forbids the bad step, named in both configurations: no approval was asked. It was blocked only because the broken configuration no longer broke the rule.
- KI-20's recording waits for the operator's approval of a changed bound (Spec C's close report). Item 4 would then also ask about the changed `Attest.tla`.
