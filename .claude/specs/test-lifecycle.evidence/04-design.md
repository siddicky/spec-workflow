# Test lifecycle: causes, alternatives and design for phases 0 to 6

Companion of `../test-lifecycle.md`. Facts come from `01-architecture.md`, `02-research.md` and `03-suite-audit.md` in this folder and from the operator's audit of one other build (`stack_united/notes/dj-test-audit-2026-12-29.md`, called "Dj" below). The spec decides; this file explains.

`01` and `03` were written on `b8d4f686`. The branch is now on `8a5a94c8` (0.50.1, same content as `2d202c85`). What changed between them: must-fail twins of one check share their first run on unchanged code, so `01` section 6 row 9 and reuse candidate "twin control for pins 1..P" are done, and candidate 1 in `03` section 5 is smaller by the shared runs. `server/impl.mjs` and `bin/lane-iter.mjs` are the same in both commits.

## 1. Root causes

| # | Cause | Evidence | Confidence |
|---|---|---|---|
| 1 | **Generation, not leftovers.** Lanes write tests faster than anyone prunes. | This suite: 875 files cut to 21 on 2026-12-24, 202 on 12-28. Builds: 2.4 to 10.8 test lines per code line. Dj: 252 of 306 named cases came from each lane's first try. | High |
| 2 | **The prompt makes adding safer than extending.** "Never edit an existing test this step does not name" stands beside "extend or replace one that covers the same behaviour". | `server/impl.mjs:7311`, `server/prompts.mjs:163` | High that it is there; share of the bloat unknown |
| 3 | **Existing coverage discharges almost nothing.** A `[new]` check on an existing file is a plan defect; mutation runs only the step's own checks. | `server/impl.mjs:8887-8895`, `bin/mutation-run.mjs:38-41`, `server/impl.mjs:8516` | High |
| 4 | **Reviewers' tests are born permanent.** Always a new file, committed, run at every later merge. | `server/impl.mjs:2133`, `bin/lane-iter.mjs:1593-1616`, `server/impl.mjs:9897` | High |
| 5 | **Merges repeat everything landed so far.** | `server/impl.mjs:9926-9933`; 11.6 of 19.0 h in 8 builds | High |
| 6 | **Twins and small wrong changes repeat the check many times.** | 302 of 363 check minutes in build-close-fixes; about 197 minutes over 26 tries in Dj, whose whole suite takes 46 s once | High for these two builds |
| 7 | **Nobody sees the cost.** Host check rows carry no duration, the run no test counts. | `bin/lane-iter.mjs:301`; `01` section 9 | High |

None of the eight builds ran under the 0.49.0 to 0.50.1 rules, so how much of cause 1 and 2 those rules already removed is not known.

## 2. Alternatives

| | A. Prompt and reviewer rules | B. Two states, enforced | C. Mutation decides what stays | D. Test selection and reuse | E. All of them |
|---|---|---|---|---|---|
| Defect detection | As today | As today if required tests are protected | Loses: 10.5 to 36.2% of later failed builds missed (Java, whole suites) | Reuse on identical input: as today. Selection: rare misses | As C |
| Maintenance burden | Falls if agents obey | Falls, by rule | Falls most | Unchanged | Falls most |
| Added execution cost | None | One listing per try | A full test-by-change matrix | Saves time | Highest |
| Complexity | Lowest | Medium | High | Reuse low, selection high | Highest |
| Ways to game it | Ignore the prose | A plausible but empty reason | Write tests that chase changes | Few for reuse | All |
| Old builds | Safe | Needs a run setting | Needs a run setting | Needs a run setting | Same |
| Research value | Low | High: every decision is recorded | High | Medium | High, hard to attribute |
| Net saving | Unknown, probably small | Test code; some time | Negative at 20 changes per step | 1.6 h (retries after a pass) plus 0.7 h (same files, other commit) of 19.0 h at most | Unclear |

**Choice: B, with the prompt fixes of A.** Nothing of D is built now. Reuse when the same merge is retried was planned until the third review cycle; the operator left it out on 2026-12-29: 3 of 15 measured builds had such retries, a third of the repeated runs were Verification commands that would still have run, and it was the only part that could reuse a stale result. It waits in phase 4 with reuse across commits (0.7 h of 19.0). C stays as a floor: a test that alone catches a recorded change is never proposed for removal. E is rejected because its extra parts are the ones with evidence against them.

## 3. Lifecycle

```mermaid
flowchart TD
  P[Plan pin] --> M{Plan mark}
  M -->|none| K[Test committed, kept]
  M -->|covered by an existing test| X[Existing test must reject the wrong answer]
  M -->|once, with a reason| T[Temporary test]
  X -->|it does| K2[No new test, and its own result is looked up at every merge]
  X -->|it does not| K
  R[Reviewer's failing test] --> T
  L[Test a lane adds on its own] --> J{Names what no kept test covers, attester agrees}
  J -->|yes| K
  J -->|no| D[Removed in the turn, or shown to the operator]
  T --> S[Bytes, command, commit and result stored in the run folder]
  S --> V[Passes on the lane head and at the merge that lands it]
  V --> E[Not in any commit; can be run again from the record]
```

## 4. Data

- **Run:** one switch fixed at creation. A run without it behaves as before.
- **Pin:** two optional marks, "once" with a reason and "covered by" with a file and test. A criterion's check can also say that it extends an existing file. Two parsers read pins (`server/impl.mjs:1012-1071`, `server/contract.mjs:561`), and both must know them. A tracker without them silently joins such a line to the pin text or the wrong answer (`01` section 7), so a plan that uses a mark needs a minimum server version.
- **Lane try:** tests added and removed, test and code lines, the lane's reasons, the attester's answers.
- **Check row:** duration, content identity of the files, and why it ran.
- **Temporary test:** extends the stored reproduction record (bytes, digest, command, commit, results).

Test identity comes from the runner's report (JUnit, Node). Without one, the file is the unit for listing what a lane added, but no pin is proven: such a pin follows the 0.50.1 rules and is listed as not shown by name (operator's decision, 2026-12-29).

## 5. Later phases (design only; no numbers before the baselines exist)

| Phase | Content | Enter only when |
|---|---|---|
| 3. Automated retention | Use recorded catches to propose merges of overlapping tests. Never to delete. | Two builds with the new records show overlapping kept tests that a person would merge |
| 4. Execution | a) reuse of host passes in a retry of the same merge and across commits with identical files, and of container receipts (reopens D7); b) grouping merge checks; c) choosing merge checks by what a change can reach, with a full run at the last merge | a) the recorded times of both are material; b) merges still dominate; c) a replay of past merges against the selection shows no missed failure |
| 5. This repo's own suite | The candidates in `03` section 5, smallest risk first: 5 verified duplicates, release-note pins, `pin-twin-*` and runner-summary tables, then the git cost per call | The first build has closed, so new files no longer replace the removed ones. Each removal shows another test failing for the same fault |
| 6. Over time | Test lines, check time and escaped defects across builds and later tasks | Two builds with complete records |

Targets for phase 1 and 2 are set after two real builds. The stage targets in the brief (30 s to 15 min) are recorded as observations, not limits: nothing found supports them, and a limit can be met by dropping tests.

## 6. How to measure

- Compare builds by counts first: tests added, removed, kept with a reason, test lines per code line, checks per merge, repeated runs. Counts do not depend on machine load.
- Time: medians with load recorded. The same file ranged from 33 to 151 s on this machine, so a single wall-clock number proves nothing.
- Net benefit = check minutes and lane tries saved, minus added listing time, attester questions and removal tasks. All of these are recorded.
- Safety: known catches of closed builds stay caught; no required test on a removal list.

## 7. Risks

| Risk | How it would show | Answer |
|---|---|---|
| A temporary test hides a regression that a later wave causes | A defect that a stored temporary test catches when it is run again | The record can be run again; the fixing lane may keep a test when it names what nothing else covers |
| "Once" is used to escape a lasting test | The plan's list of once marks grows | Only the approved plan can set it; the list is shown at approval |
| "Covered by" names a weak test | The wrong answer is not rejected | The pin then needs a test as usual |
| Empty reasons pass the attester | The health audit finds kept tests that nothing asks for | Rejected phrases in the attester's brief; the report counts reasons accepted |
| Too few tests | More gate findings or escaped defects per build | Recorded per build; the switch turns the rules off |
| The new rules add more tests than they save | Test lines of this build itself | The build's own test budget is in the spec |
| Records change how a build behaves | A build with recording differs from one without | Recording never decides anything; an export is only made for enrolled runs |
| Guard replays go stale when `impl.mjs` changes | The guard drift check fails | One refresh step at the end of the build |

## 8. Questions from the brief (section 16), with what three review cycles found

| # | Question | Answer after the review |
|---|---|---|
| 1 | Do temporary tests open a way to ship regressions? | Yes, one, accepted by the operator: after the landing merge nothing guards that exact case unless a kept test covers it. A pin never rests on a reviewer's test. The ways that let a temporary test count without running are closed (skipped test, green sibling, wrong commit). |
| 2 | Does deciding what to keep cost more than it saves? | Not known. It adds no model call of its own, only questions in the attester's prompt. Receipt R-3 measures it. |
| 3 | Does anything reward tests that only chase small wrong changes? | Less than today: an existing test can answer a change. The pressure itself stays, because an open change still holds the step. |
| 4 | Is existing coverage ever accepted without proof? | Not for a pin with a wrong answer: the named test has to reject it, again after its file changed, and pass by name at the latest merge. For a pin with `no twin:` the attester's word is the only evidence. A pin whose check does not name its tests is treated as in 0.50.1, and the report says so. |
| 5 | Can a check be skipped although something it depends on changed? | No. Every check that is due runs. |
| 6 | Do the reviewer rules lead to too few tests? | Not for pins, checks and sole catchers, which are held whatever the reviewer says. For other tests it can happen; decisions and later gate findings are recorded. |
| 7 | Can a stale result be reused? | No pass is reused beyond what 0.50.1 shares inside one merge. |
| 8 | Is any part more complex than its benefit? | Reuse in a retry was; it is left out. Next in line is the rule for a changed test file (step 9). It closes a real gap: without it a loosened test keeps its proof. |
| 9 | Can recording for research change a normal build? | No reader of the records decides anything (P-1.4), and a build that is not enrolled writes no experiment record (P-12.2). |
| 10 | Would a simpler design do as well? | Prompt rules alone would not hold: the suite grew back in four days. The simplest part to drop, reuse in a retry, is dropped. |

## 9. Research records

Extend the existing experiment archive (`docs/experiments.md`). From this build: repository, commit, criteria, model, effort, plugin version, tests added, kept, dropped and why, temporary tests, line counts, durations by stage, repeats, catches, and the existing usage records. Not recorded: "maintenance in later tasks" and "failures after a refactor", which need several builds and belong to phase 6. Paper 1's registered design is not touched.

## 10. Rollout

Ship behind the run switch, on for new builds. Open builds keep the old behaviour. Turning it off for a run restores the 0.50.1 rules; reverting the release needs no data migration because every new field is optional.
