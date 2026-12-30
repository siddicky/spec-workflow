# Test lifecycle: research on keeping tests few, useful and cheap

Retrieved 2026-12-29. Every source cited below was downloaded and read as text (PDFs converted with `pdftotext`). Quotes are from those copies. Sources that would not open are listed at the end. No experiment was run on this repository; every "test it here" item is a proposal.

Strength labels: **controlled** (controlled experiment or benchmark with a comparison), **industrial** (deployment data from a company), **observational** (mined repositories), **interview**, **practitioner** (opinion or instructions, no measurement).

## What the workflow already does

Read from this worktree. Several proposals exist here in part, so the baseline is not "nothing".

- `TEST_DISCIPLINE` (`review-tracker/server/prompts.mjs`): commit only planned tests plus the fewest others; extend before adding; exploratory tests go in a temp folder and are deleted; no test-the-tests sweep; every check ends within 5 minutes (`CHECK_BUDGET_MIN`); report `Tests added`, `Tests removed`, `Check time`.
- Plan pins with expected values, one `Wrong answer:` per pin, must-fail twins.
- Small wrong changes (README, 1.46.0): changed production lines only, at most 20 judged, no new one after 10 minutes, a survivor fails the iteration unless claimed equivalent and confirmed.
- Base run of each check (`passed_on_base`), reviewer reproductions turned into checks, repo-wide Verification judged by delta against a baseline.
- One run for claims with the same service, argv and timeout (1.49.0); an evidence ledger that lets older-head evidence count under rules, otherwise `stale`.
- Cycle health (1.48.0, 1.49.0): `cycle-health.mjs collect` records code and test lines, check times and which tests caught which change, without running a test. One paid, advisory audit lane runs after every wave that landed something. Reviewers' tests are marked `GOES` by rule; the last catcher of a twin or small change is never removed, and `check` refuses to remove a whole group of catchers.
- `/spec-guard` for rules over orderings (model checker, outside the build).

## Approaches

### A1. Behaviour-level tests, not implementation-level

**Problem.** Tests that break on refactors or pass on broken behaviour.
**Sources.**
- PStack, `skills/principle-test-behavior-not-implementation/SKILL.md` (https://raw.githubusercontent.com/cursor/plugins/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md): "Keep a test that catches the first edit and survives the second. Rewrite or delete the rest." The first edit breaks behaviour, the second changes internals only.
- Matt Pocock, `docs/engineering/tdd.md` (https://raw.githubusercontent.com/mattpocock/skills/main/docs/engineering/tdd.md): (sections "The loop, and the seam it runs at" and "Common questions"): tests only at "pre-agreed" public seams; anti-patterns "Implementation-coupled", "Tautological", "Horizontal slicing"; "Mocks are for system boundaries only". The page reports that agents sometimes write the implementation first despite the skill.
- Nick Perkins, `SKILL.md`, "Maintenance Rules" (https://github.com/nickperkins/testing-skill): "If this test disappeared, would a real bug go undetected?" If no, do not write it. The repo had 4 stars on retrieval.
- Over-mocking, https://arxiv.org/abs/2602.00409 (matches the topic), Abstract: 1.2M commits, 2,168 repositories; "36% of commits made by coding agents add mocks to tests, compared with 26% by non-agents" (the HTML body says 28% in one place). It measures mock use, not defect detection.

**Strength.** Practitioner for the rules; observational for the mocking gap.
**Already here.** Pins state observable behaviour with expected values; twins apply PStack's first edit. Nothing checks the second edit (refactor survival).
**Complexity.** One or two prompt lines.
**Failure modes.** Agent ignores prose. "Public seam" is a judgment call.
**Test it here.** On 3 closed builds, classify each added test as behaviour or internals. Below about 10% internals, add nothing.

### A2. Temporary verification that is never committed

**Problem.** Agents commit the tests they used to explore or prove a step.
**Sources.**
- Chen et al., "Rethinking the Value of Agent-Generated Tests", https://arxiv.org/abs/2602.07900 (v3, RQ1 and RQ3). SWE-bench Verified, 500 issues, six models. "GPT-5.2 creates new test files in 2.4% of its attempts and solves 71.8% of the issues. Kimi K2 Thinking creates new test files in 97.6% of its attempts but solves 63.4%." Prompting two models to stop writing new test files cut input tokens by 49.0% and 32.9%, with resolution down 2.6 and 1.8 points; the authors say the intervals "still include potentially meaningful decreases" and do not establish equivalence.
- PStack, `docs/guide/06-verify-and-ship.md` (https://raw.githubusercontent.com/cursor/plugins/main/pstack/docs/guide/06-verify-and-ship.md, intro and "Create a project verification skill"): "'It compiles' is not evidence"; ask for an inspectable artifact (failing then passing test, video, trace, screenshot); commit one `verify-<app>` skill; turn repeated throwaway scripts into a small control CLI. My reading: this moves proof out of an ever growing test suite.
- OpenAI, Harness engineering (https://openai.com/index/harness-engineering/), "Increasing application legibility", "Enforcing architecture and taste", "Throughput changes the merge philosophy": the app boots per worktree and agents drive it through Chrome DevTools and query logs and metrics; "structural tests" enforce architecture; "Test flakes are often addressed with follow-up runs". One team's account, no test counts or run times.
- Meta JiTTests, https://arxiv.org/abs/2601.22832, Abstract and §1: tests generated to fail on a diff "cannot land"; 22,126 generated; 41 candidates reported to engineers, 8 confirmed, "4 of which would have led to serious failures".

**Strength.** Controlled but indirect (issue fixing, not permanent suites) for Chen; industrial for Meta; practitioner otherwise.
**Already here.** The temp-folder rule; reviewer reproductions are a form of catching test.
**Complexity.** None for the rule. A mechanical check (test files added that no pin or check names) is small.
**Failure modes.** Agent writes the probe inside the repo and it is committed; a useful regression test is thrown away; evidence cannot be replayed later.
**Test it here.** From `evidence.json` of closed builds, count added tests with no `plan_ids` and no sole catch. That is the size of the problem still left after the rule.

### A3. Admission filters for a new test

**Problem.** Deciding at creation time which generated tests deserve to stay.
**Sources.**
- TestGen-LLM, https://arxiv.org/abs/2402.09171 (Abstract, §1, §2): filters are builds, passes on all of five runs, adds coverage. "75% of TestGen-LLM's test cases built correctly, 57% passed reliably, and 25% increased coverage" on Instagram Reels and Stories. The body states these per test class with at least one such test, and a footnote says the per-test-case rate is "considerably lower". 73% of recommendations were accepted. One test that added coverage had no assertion and was rejected by the reviewing engineer.
- DSpot, https://github.com/STAMP-project/dspot: amplifies existing Java tests and keeps them by a selector such as PIT mutant score. Study https://arxiv.org/abs/1811.08330, Abstract: improved 26 of 40 test classes; "13/19 proposed test improvements were accepted". Candidates are ranked by newly killed mutants per modification, and each diff is minimized before the pull request. The repository was last pushed 2024-08-07.

**Strength.** Industrial (TestGen), controlled plus field acceptance (DSpot). Both only **add** tests to human suites. Neither supports removing tests.
**Already here.** Passing checks, base run, twins. There is no flake filter at admission in the parts read.
**Complexity.** Low: run a new test file N times (N=5 as TestGen) when it takes seconds. "Must catch something no other test catches" is higher and inherits B1's weakness.
**Failure modes.** Coverage without assertions; mutant-chasing tests; repeated runs cost time on slow checks.
**Test it here.** Run new test files of one closed build five times each. If nothing flakes, do not add the filter.

### B1. Mutation testing: incremental, suppressed, sampled

**Problem.** Knowing whether tests would notice a fault in the changed code.
**Sources.**
- Google, "Practical Mutation Testing at Scale" (https://research.google/pubs/practical-mutation-testing-at-scale-a-view-from-google/, full text https://arxiv.org/abs/2102.11378, Abstract, §1, §5): mutates only changed, covered lines during review, at most one mutant per line; median 7 mutants per changelist against 820 traditionally. Developers first judged 85% of mutants unproductive; suppression of "arid" nodes "improved the ratio of productive mutants from 15% to 89%". Mutants are shown to developers as test goals. I found no mention of using them to delete tests.
- Petrovic et al., "Does mutation testing improve testing practices?", https://arxiv.org/abs/2103.07189, RQ1 and RQ3: exposed developers write more tests; "for 1043 (70%) of the bugs" (of 1,502) mutation testing would have reported a fault-coupled mutant in the bug-introducing change.
- Just et al., FSE 2014 (https://homes.cs.washington.edu/~rjust/publ/mutants_real_faults_fse_2014.pdf), Abstract and §1: mutant detection correlates with real fault detection independently of coverage; a coupling effect exists for 73% of real faults; "17% of real faults are not coupled to mutants".

**Strength.** Industrial and controlled. Strongest body of evidence in this review, for mutation as a **signal on test strength**.
**Already here.** Implemented, on by default, incremental and capped. Suppression is weaker than Google's (equivalence claims by the executor, confirmed by another model).
**Complexity.** Done. Arid-line rules (logging, capacities, timeouts) would be a small addition.
**Failure modes.** Unproductive survivors drive brittle tests: Google says such tests can "have a negative impact". This pushes against the goal of fewer tests.
**Test it here.** Tally survivors and claims in closed builds: how many led to a test a human would keep? If few, add suppression rules before anything else.

### B2. Mutant subsumption

**Problem.** Many mutants are redundant, so raw counts overstate differences between suites.
**Sources.** Parsai and Demeyer, https://arxiv.org/abs/1809.02435, §3 "State of the art": "A truly subsumes mutant B if and only if all inputs that kill A also kill B"; they cite Papadakis et al. that redundant mutants are a threat by "artificially inflating the apparent ability of a test technique to detect faults". Shin et al., https://arxiv.org/abs/1601.06466: theory of minimal mutant sets; subsumption computed against a given test set is relative to that set.
**Strength.** Theoretical and tooling. No defect-detection outcome for a workflow like this.
**Already here.** Partly: "one change of each kind first".
**Complexity.** Needs a full kill matrix (every mutant against every test). The current report-based rows are not that.
**Failure modes.** Dynamic subsumption from a weak suite calls different faults redundant.
**Test it here.** Not worth it at 20 mutants per step.

### C1. Test-suite minimization and reduction

**Problem.** A suite already too large.
**Sources.**
- Shi et al., FSE 2014 (https://mir.cs.illinois.edu/gyori/pubs/fse14reduction.pdf), Abstract and Conclusions: statement-coverage reduction "can reduce test-suite size on average 62.9% but loses up to 20.5% in killed mutants"; reduction on killed mutants "achieves no loss in killed mutants" with 11.9 points larger suites. It also finds reduced suites "robust to software evolution", measured in mutants.
- Shi et al., ISSTA 2018 (https://mir.cs.illinois.edu/gyori/pubs/issta18.pdf), Abstract, §1, §5.1 Table 3, §8: 32 GitHub projects, 1,478 real failed CI builds. Failed-Build Detection Loss (FBDL) is the share of failed builds where the reduced suite misses some fault. Across four algorithms and four failure-to-fault mappings it runs from 21.3% to 52.2% for coverage-based reduction and from 10.5% to **36.2% for mutant-based reduction** (suites built to kill every mutant the original killed). Existing metrics "are not good predictors", mutation testing included.

**Strength.** Controlled, on real failures; Java. The top of each range is under the most pessimistic mapping.
**Already here.** Only the audit's prune step, with sole-catcher protection.
**Complexity.** Medium (coverage or kill matrix per test).
**Failure modes.** Silent loss of detection, found only when a bug ships. Mutant-preserving reduction keeps those mutants killed by construction and still missed real failures.
**Test it here.** Do not adopt as an automatic step.

### C2. Test impact analysis (regression test selection)

**Problem.** Rerunning tests a change cannot affect.
**Sources.**
- Ekstazi (https://users.ece.utexas.edu/~gligoric/papers/GligoricETAL15Ekstazi.pdf), Abstract: file-level dynamic dependencies, 615 revisions of 32 projects; end-to-end time down "32% on average, and 54% for longer-running test suites". For some short suites it is slower than running all.
- Legunsen et al., FSE 2016 (http://mir.cs.illinois.edu/marinov/publications/LegunsenETAL16StaticRTS.pdf), Abstract, §4: static selection against Ekstazi, 985 revisions of 22 projects; safety violations in 0.2% of revisions (class level) and 10.6% (method level). Non-determinism can make dynamic selection unsafe too.
- Meta: see C3.

**Strength.** Controlled. Good, with known unsafe cases (reflection, non-determinism, non-source inputs).
**Already here.** Each acceptance check names test files, which is manual selection. Full Verification runs at merge.
**Complexity.** Low if the runner has it (for example a "changed since" or "related" mode); high otherwise.
**Failure modes.** A missed dependency through config, fixtures, database or generated code.
**Test it here.** Time the checks first (`check_times`). Only if merge Verification dominates, run the runner's own related-tests mode beside the full run for one build and count misses.

### C3. Predictive test selection

**Problem.** Dependency-based selection picks too many tests in a very large monorepo.
**Sources.** Meta blog (https://engineering.fb.com/2018/11/21/developer-tools/predictive-test-selection/) and paper (https://arxiv.org/abs/1810.05286, Abstract and §I): gradient-boosted model trained on historical test outcomes; "over 95% of individual test failures and over 99.9% of faulty changes" still reported; "fewer than a third" of build-dependency selection; infrastructure cost halved. Needs aggressive retries to separate flaky from real failures, and regular retraining. Exhaustive testing still runs later.
**Strength.** Industrial, at one very large scale.
**Already here.** Nothing, and no comparable history.
**Complexity.** High.
**Failure modes.** Misses by design; poisoned by flakes; drifts.
**Test it here.** Do not.

### C4. Caching test results

**Problem.** The same check runs again on unchanged inputs.
**Sources.**
- Bazel command-line reference (https://bazel.build/reference/command-line-reference, `--cache_test_results`): under `auto`, a test reruns "if and only if" Bazel "detects changes in the test or its dependencies", it is marked `external`, multiple runs were requested, or it "previously failed".
- Bazel test encyclopedia (https://bazel.build/reference/test-encyclopedia, introduction): tests "ought to access only those resources on which they have a declared dependency. If tests are not properly hermetic then they do not give historically reproducible results."

**Strength.** Mature, documented mechanism. The page gives no measured saving.
**Already here.** Same-command sharing within one deployment; the evidence ledger.
**Complexity.** Low to medium: key on git tree hash, argv, cwd, recipe digest, image digests and service; store passes only.
**Failure modes.** Stateful services, network, time, secret files, ignored files left in a reused worktree (the merge worktree keeps them): a stale pass hides a real failure. A merged head normally differs from every lane head, so lane results rarely carry over; identical trees are the only safe case.
**Test it here.** From closed trackers, list check runs and compare `git rev-parse <sha>^{tree}` plus argv. Count exact duplicates and their log times. Build it only if the total is material.

### D1. Property-based and metamorphic testing

**Problem.** Many example tests for one rule; no exact expected value.
**Sources.**
- Goldstein et al., "Property-Based Testing in Practice" (https://andrewhead.info/assets/pdf/pbt-in-practice.pdf), Abstract, §1, §4: 30 interviews at Jane Street; used mainly for complex components; participants reported per-property budgets from "50 milliseconds" to "30 seconds" and a 1 minute per-library timeout many developers set; example tests remain common and there was "no universal preference".
- Segura et al., survey of metamorphic testing (https://personal.us.es/sergiosegura/files/papers/segura16-tse.pdf), Abstract and §1: 119 papers, 1998 to 2015; addresses the oracle problem; deriving good relations stays an open question.

**Strength.** Interview and literature survey. Neither shows that total test code or run time falls.
**Already here.** `/spec-guard` property checks, reference-oracle counterexamples.
**Complexity.** A library per language plus generators.
**Failure modes.** Weak properties that restate the code; slow generators; random failures that look like flakes without a fixed seed.
**Test it here.** Take one pin table with many cases, write one property, compare lines, time and twin detection.

### D2. Differential testing

**Problem.** No oracle, but two implementations exist.
**Source.** Yang et al., Csmith, PLDI 2011 (https://users.cs.utah.edu/~regehr/papers/pldi11-preprint.pdf), Abstract: random C programs compared across compilers; "more than 325" previously unknown bugs over three years.
**Strength.** Strong in that domain.
**Fit.** Useful for rewrites and refactors: old against new on recorded inputs, as temporary evidence with nothing committed. PStack's "replays a saved input" is the same idea.
**Complexity.** Low for a refactor step, otherwise not applicable.
**Failure modes.** Both versions share a bug; intended differences read as failures.
**Test it here.** Use it as the proof for the next refactor step instead of new tests.

### D3. Corpus minimization (coverage-guided)

**Problem.** A large pile of generated inputs.
**Sources.** libFuzzer (https://llvm.org/docs/LibFuzzer.html, "Corpus"): `-merge=1` minimizes a corpus "while still preserving the full coverage". AFL++ (https://raw.githubusercontent.com/AFLplusplus/AFLplusplus/stable/docs/fuzzing_in_depth.md): section on minimizing the corpus: `afl-cmin` removes inputs "that do not produce a new path/coverage in the target". Herrera et al., https://arxiv.org/abs/1905.13055, Abstract: over 34 CPU-years, "no one distillation technique finds all of the bugs" found across the campaigns.
**Strength.** Controlled.
**Fit.** Only for stored counterexample or fuzz corpora. The lesson for tests is that coverage-preserving reduction is not fault-preserving.
**Already here.** Stored reference-oracle counterexamples.
**Complexity.** Trivial where a fuzzer exists.
**Failure modes.** A removed input was the only one that reached a bug although it added no coverage.
**Test it here.** Not needed now.

### E1. Test smells in generated tests

**Problem.** Tests that are costly to read and change.
**Sources.**
- Ouedraogo et al., https://arxiv.org/abs/2410.10628 (v3), Abstract and RQ1, RQ2: LLM-generated Java tests "consistently manifest smells such as Assertion Roulette and Magic Number Test"; prompting "mainly redistributes smells rather than eliminating them". One detector reports Assertion Roulette from 20.94% to 54.77% depending on prompt. Many smells are shared with human tests.
- https://arxiv.org/abs/2407.19261, Results: LLMs as smell **detectors**; the best found 21 of 30 types on the first pass. It does not measure smells in generated tests.

**Strength.** Observational; Java; prompted generation, not agent loops.
**Fit.** Weak. Smells are not defect detection or run time. The workflow has no smell check; the audit lane looks for near-copies and tests about tests.
**Complexity.** Low with an existing detector, which the two named (TsDetect, JNose) are for Java only.
**Failure modes.** Lint rules that reward cosmetic rewrites. **Test it here.** Skip.

### E2. Maintainability of agent-written tests and code

**Problem.** Agent-written tests and code that others must keep changing.
**Sources.**
- https://arxiv.org/abs/2610.35297, Abstract (matches the topic; Java only; 114,134 merged pull requests, 391 repositories): agent-supported PRs "add tests more often (odds ratios 1.50-1.58) and modify (0.70-0.76) and delete (0.51-0.77) them less often"; no detected coverage difference; smell differences "borderline"; relationship with quality "remains uncertain".
- https://arxiv.org/abs/2603.13724, Abstract (matches; 5 pages): AI authored 16.4% of commits adding tests; longer tests, more assertions, comparable coverage. No fault-detection measure.
- https://arxiv.org/abs/2610.14768, Abstract: agents building on their own earlier changes solve later tasks 5.6 points less often; 14.0 points when all earlier tests must also pass. This is about code and accumulated failures, not test volume.

**Strength.** Observational and one controlled benchmark.
**Fit.** The first supports the premise: agents add and rarely remove. None shows that fewer tests, or pruning, improves maintenance.
**Already here.** `Tests added` and `Tests removed` lines, `lines.tests`, the audit lane.
**Complexity.** None to track.
**Failure modes.** Test line counts become the target and useful tests are squeezed out.
**Test it here.** Track test lines added and removed per build (`lines.tests`, `Tests removed`).

## What the evidence supports, ranked

Ordered by how much it helps the goal (less permanent test code and run time without losing detection), weighed against how strong the evidence is. This ordering is my judgment.

1. **Stop unneeded tests at creation; keep probes out of the repo.** Agents add more and remove less (2610.35297), and test writing did not track success on SWE-bench (2602.07900). The evidence is indirect but the change is nearly free and already in `TEST_DISCIPLINE`. **Enough to keep and enforce; not enough to claim no detection loss.** Next step is measuring compliance.
2. **Changed-line mutation with a small budget as the strength signal.** Google and Just et al. **Strong enough to build on.** Already built. Spend on suppression, not on more mutants.
3. **Reuse a pass only for identical, hermetic inputs.** Bazel's rule. **Strong enough to build on as a mechanism**; unknown value here until duplicates are counted.
4. **Run narrow, named tests in the lane and the full set once at merge.** Selection research (32% to 54% saved, rare misses) supports narrowing with a full backstop. **Strong enough.** Named test files already do it.
5. **Admission checks: passes repeatedly and fails on the wrong answer.** TestGen-LLM, DSpot, twins. **Strong enough for adding tests**; no support for removing them.
6. **Test behaviour through public interfaces; mock only boundaries.** **Not strong enough to build machinery on**; a prompt line is fine.
7. **Temporary differential or runtime evidence instead of new permanent tests** for refactors and UI. PStack, Csmith, JiTTests. **Plausible, unmeasured** for suite size.
8. **Property tests for rules that otherwise need long case tables.** **Not strong enough for this goal**; try on one case.

## What the evidence argues against

### Mutation-based test selection as a retention rule

- This has been tried near enough: reducing suites so they still kill every mutant missed faults in 10.5% to 36.2% of later failed builds (Shi 2018, Table 3). It did better than coverage-based reduction and is still a large loss. Java, whole-suite reduction with PIT, not agent code.
- In the other direction, Shi 2014 found mutant-based reduction keeps its mutant score as software evolves. That is measured in mutants, not real failures.
- 17% of real faults in Just et al. are coupled to no mutant.
- Here the sample is at most 20 changes on changed lines, of the latest step only. A test guarding unchanged code, an interaction between steps or an error path the sample skipped has no recorded catch and looks useless. Catches are read from reports; a file without one is a single row.
- Google uses mutants to ask for tests; I found no mention of deleting tests with them.
- `cycle-health` already holds sole catchers and refuses to drop a whole group. That is a safe **floor** ("never delete this"), not a licence to delete the rest.

**Simpler and likely as good:** keep pinned tests; delete only what has no pin, no check, no finding and no sole catch, with a human yes. That is close to current behaviour. Do not extend `GOES` to executor tests without a measurement.

### Three-class lifecycle (ephemeral, permanent, invariant)

- **None among the sources retrieved** defines or evaluates this three-way split (I ran no search for it specifically). The nearest is Meta's two-way split: "hardening" tests pass when generated and can land, "catching" tests fail by design and are discarded or acted on (2601.22832, §1). That supports two states.
- Two of the classes exist: the temp-folder rule and committed tests. Invariants have `## Contract obligations` and `/spec-guard`.
- A third class needs a label, a place to store it, promotion rules and an owner. The risk is that everything gets labelled permanent or invariant.

**Simpler:** two states. A test is committed only if a pin, a check or a finding asks for it; everything else is outside the repo.

### Predictive test selection

- Needs a large outcome history, flake retries and retraining; accepts misses by design; its gain is measured against build-dependency selection in a huge monorepo.
- A build here has neither the history nor the scale.

**Simpler:** test files named per check, the runner's related-tests mode, full run at merge.

### Time targets of 30 s / 2 min / 5 min / 15 min per stage

- **None among the sources retrieved** supports these as stage targets or links such a limit to detection (I ran no search for them specifically).
- The nearest primary source for tiers is the Bazel test encyclopedia, "Timeouts": limits of 60, 300, 900 and 3600 seconds by label, and "set your timeout as tight as you can without incurring any flakiness". These are kill limits per test target, not budgets for a stage.
- Nearest material: Jane Street developers' own budgets (50 ms to 30 s per property, 1 minute per library), and Perkins's "entire E2E suite should run in under 5 minutes", stated without evidence.
- A hard limit can be met by deleting or skipping tests, and container setup may dominate it.
- The workflow already has one soft 5 minute budget per check.

**Simpler:** record times from `check_times`, keep the one budget, and set further limits only from observed distributions (for example flag a check above its own recent median by a wide margin).

### An extra audit reviewer after every wave

- **None among the sources retrieved** shows that a per-wave test audit improves detection or cost (I ran no search for it specifically).
- One already exists: a paid advisory lane per wave with a free measurement step before it. Adding another duplicates it.
- OpenAI reports minimal blocking gates and background cleanup "on a regular cadence", which is periodic, not per change (practitioner).
- Auditing after the fact does not prevent the tests from being written and run, and pruning adds tasks and reruns.

**Simpler and likely as good:** always run `collect` (no model call); start a model audit only when a measured flag trips (test lines far above code lines, a check over budget, temporary file names), or once before close. Test by replaying closed builds: how many of the lane's accepted removals would a script's flags have found, and how many waves had none?

## How to test the whole idea cheaply

1. Run `cycle-health.mjs collect --all` on 3 to 5 closed build trackers (runs no test). Record test lines per code line, added tests with no plan id and no sole catch, check time per wave.
2. From the same trackers, count identical tree plus argv check runs and their time.
3. Before changing any keep or delete rule, hold out faults: take the bugs from gate findings and reviewer reproductions, apply the proposed rule to the suite of that build, and see whether each bug is still caught. This is the only proposed measure that does not reuse the mutants the rule was tuned on.
4. Change one thing per build and compare wall time, test lines and gate findings. A few builds cannot prove a small difference; say so in the plan.

## NOT RETRIEVED or mismatched

- Rothermel, Harrold, von Ronne, Hong, "Empirical studies of test-suite reduction" (https://doi.org/10.1002/stvr.256): HTTP 403. Not relied on.
- McKeeman, "Differential Testing for Software": https://www.hpl.hp.com/hpjournal/dtj/vol10num1/vol10num1art9.pdf failed with `SSL_ERROR_SYSCALL`; a course copy at cs.swarthmore.edu gave 404. Not relied on.
- Ammann, Delamaro, Offutt, "Establishing Theoretical Minimal Sets of Mutants": the two cs.gmu.edu paper URLs tried returned an HTML page instead of the PDF. Not relied on.
- https://arxiv.org/html/2610.35297: HTTP 404. The PDF was retrieved and used.
- Google research page: abstract only. The arXiv full text was used.
- Arxiv ids 2610.35297, 2603.13724 and 2602.00409 are all on the expected topic. No mismatch.
