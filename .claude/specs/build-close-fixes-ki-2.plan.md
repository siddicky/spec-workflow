# Plan: A quoted OK in an image, a link or a title does not clear an earlier test flag
> Status: APPROVED by user on 2026-12-28

Spec: `.claude/specs/build-close-fixes-ki-2.md` (APPROVED by user on 2026-12-28). Trace: `.claude/specs/build-close-fixes-ki-2.trace.md`.

## Context

When a later task changes a test file with an open flag, its reviewer answers with a line `EARLIER T-1/L-1/J-1: OK — <why>`. `readEarlierAnswers` (`plugins/spec-workflow/review-tracker/server/impl.mjs:1944-1959`) reads these lines. It drops an OK line that stands behind the verdict, or whose index is in the set that `earlierOksInCodeSpans` (`:1936-1940`) returns. That function names one kind of quote, a code span, at one depth: the direct children of each inline token. Whatever it does not name counts as the reviewer's own answer. So a quoted OK in an image description, in a link text or in a title clears the flag, and a clause that nothing proved counts as satisfied.

Design choices:
- **The question is turned round.** Instead of a list of places where an OK is a quote, the code asks where an OK is an answer: its line starts in normal text. Normal text is what the parser reads among the direct children of an inline token, outside every link. Everything else (code span, image, link text, title, reference definition) is not an answer, without being named one by one. Emphasis has no token of its own round its text, so an OK in bold or italic text counts (decision 2).
- **The parsed text is not changed any more.** markdown-it gives inline tokens no position, so today each OK line gets its index written into a copy of the text. Every such mark changes what the parser sees. In `![Example <OK line> end][]` with the definition `[Example <OK line> end]: shot.png` the marked text and its definition no longer match, the parser sees no image, and the quoted OK counts. A mark in Unicode spaces keeps the two alike, but a review can write the same spaces, also as entities such as `&#x2001;`, and a mark makes the text longer: a label of 999 characters goes over the parser's limit and its definition is lost. So the parser itself says where an OK line starts: a rule of its own puts an empty token there and takes no text.

Tried on 2026-12-28 on a scratch copy of the research base: with this change all cases of the pins below gave the expected answer. On 1.77 million random texts of Markdown pieces the set of OK lines was the one that a walk through the tokens of the unchanged parser gives. Without the change the new cases for images, links and titles fail.

What stays as it is:
- An OK line counts only as a whole line in the asked form. `<b>EARLIER T-1/L-1/J-1: OK — x</b>` on one line is not in that form and does not count today either. Decision 5 of the spec is about tags on the lines before and after.
- The prompt, the form of the line, the stored fields, and the rule that a PROBLEM counts in any form and place.
- The version: 0.48.1 is not merged yet.

The guards that name lines of `server/impl.mjs`: the edit moves lines and changes the file, so three test files are red after step 1, and that is no defect of a step. `connected-guards-current.test.mjs` fails until receipt R-2 has renewed the line numbers in three `Coverage.json` files. `handover-guards.test.mjs` and `mutation-connected.test.mjs` fail until R-3 of `build-close-fixes` is repeated, which the operator decides after the build (the spec's Open items). No step touches a file under `.claude/specs/`; the operator chose on 2026-12-28 to renew the numbers by hand after the build.

## Load-bearing assumptions
- `readEarlierAnswers` has one caller, `record_lane_attest` (`server/impl.mjs:9494`), and `earlierOksInCodeSpans` has one, `readEarlierAnswers`. To falsify: `grep -n "readEarlierAnswers\|earlierOksInCodeSpans" plugins/spec-workflow/review-tracker/server/impl.mjs`.
- In markdown-it 14.3.3, vendored under `server/node_modules`, an inline rule that returns false after it pushed a token does not change how the text is read (`lib/parser_inline.mjs`, `tokenize`), the rules run at the start of every line of a block, and the text of a block starts at the first line of its `map`. The cases of P-1.1, P-1.3 and P-2.1 fail if one of these is wrong.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/failure-fixes-close` (local branch; this clone has no remote) | `c932bb3cbba4b3b102d84576035b56d95c8dfc07` |

## Service status
None: no step depends on a service. The tests use a fake `docker`, and no check of this plan runs the model checker.

## Stakes
- Never acceptable: a build closes as `complete` with a clause that nothing proved and the operator did not accept by name. Such a finding never ships as a known issue. An OK that decisions 2 and 5 count as the reviewer's own answer is not such a finding.
- Routine scale and workflow: a few builds a day; a later review is asked about an earlier flag only when its task changes the flagged file.
- Acceptable to ship and fix later: an OK that is refused too strictly, a wrong wording, and anything that needs a hand-made state, altered tool output or an unusual operator action.

## Steps

A step runs only the test files it names, never the whole suite.

### Step 1. An OK counts only in normal text
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/quoted-earlier-ok.test.mjs`, `plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (MD and MD_INLINE_UNESCAPED :209-212, the row of a table's cells in markdownOf :242-247, attesterOwnRows :1909-1928, LINE_MARK_RE and earlierOksInCodeSpans :1933-1940, readEarlierAnswers :1941-1959, record_lane_attest :9443-9494), `plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs` (READINGS :372-406, how they are read :485-490, the test that compares them :528-533), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/env.mjs`

- `earlierOksInCodeSpans` becomes `earlierOksInText`. It returns the indexes of the OK lines that start in normal text: among the direct children of an inline token, while no `link_open` is unclosed. It never looks into the children of an image token.
- `readEarlierAnswers` keeps an OK line only when it stands before the line that decides the verdict and its index is in that set. Everything else in it stays.
- `LINE_MARK_RE` and the copy with marks go away. A third MarkdownIt instance with the options of `MD` (`{ html: true }`) gets one inline rule, before the rule `text`. When it is not called in silent mode, only white space stands before the position on its line, and the whole line, trimmed, has the form of an OK line (`EARLIER_OK_RE`), it pushes an empty token with the number of lines that stand before this line in its block. It always returns false, so the other rules read the text as without it.
- The index of an OK line is the first line of the block (`map[0]`) plus that number. The inline token of a table cell has no `map`; it lies on the line of its row, as in `markdownOf`. The text is split into lines as `attesterOwnRows` splits it, so both count the same lines.
- The comments above both functions say the new rule, and why the text is parsed unchanged.
- The description of the tool `record_lane_attest` (`impl.mjs:9444`) states the rule too. There "decides the verdict and outside code" becomes "decides the verdict and outside code, images, links and titles". The new test file asserts these words in the description.
- The new test file makes one small contracted build of its own with the fake docker and the helpers in `test/helpers/`: T-1 drops an assertion from `test/a.test.mjs`, its review answers `FLAG J-1: PROBLEM`, the operator accepts it and it merges; T-2 changes the same file without restoring the assertion. The cases of P-1.1 and P-1.3 are read one after the other on that build, with the state file put back after each, as the test at `earlier-test-flags.test.mjs:485-490` does it. The last answer is the one of P-1.2 and is merged.
- The cases of AC-2 become rows of the table `READINGS` in `earlier-test-flags.test.mjs`. The title of the test that reads the table says "in normal text" where it says "outside code". The ids `P-3.x` in that file's titles belong to the plan of `build-close-fixes`; new titles name `ki-2` beside their pin.

Acceptance condition: a review whose only OK line is quoted leaves the flag open, and a review's own OK still clears it.
Falsifying example: the OK line stands in `![Example ... end][]` whose description is its own reference, and the flag is cleared.

### Step 2. The three passages name the places
Depends on: none
Files: `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`
Builds on: `plugins/spec-workflow/README.md` (:24), `plugins/spec-workflow/review-tracker/README.md` (:156), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (:184)

- In each of the three passages, "decides the verdict and outside code" becomes "decides the verdict and outside code, images, links and titles". Nothing else in them changes. Step 1 changes the same words in the description of the tool.

Acceptance condition: an operator who reads one of the three passages learns that an OK in an image, a link or a title does not count.
Falsifying example: the skill, which the orchestrator reads, still names only code.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by step 1 only.

## Reused utilities
- `markdownOf`, `attesterOwnRows`, `EARLIER_OK_RE`.
- The test helpers `env.mjs` and `realign.mjs`.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/quoted-earlier-ok.test.mjs` |
| AC-2 | 1 | [regression_check] [existing] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs` |
| AC-3 | 2 | [static_assertion] [new] `grep -E "^- [*][*]A later repair can clear an earlier flag[.][*][*].* An OK counts only before the ATTEST line that decides the verdict and outside code, images, links and titles[.]" plugins/spec-workflow/README.md && grep -E "^  - An .EARLIER <full name>: OK .* before the ATTEST line that decides the verdict and outside code, images, links and titles[.]" plugins/spec-workflow/review-tracker/README.md && grep -E "^   - [*][*]Flags[.][*][*].* An OK counts only before the ATTEST line that decides the verdict and outside code, images, links and titles[.]" plugins/spec-workflow/skills/spec-ralph/SKILL.md && ! grep -F "decides the verdict and outside code." plugins/spec-workflow/README.md plugins/spec-workflow/review-tracker/README.md plugins/spec-workflow/skills/spec-ralph/SKILL.md` |

## Pins

In the pins `<OK>` is the whole line `EARLIER T-1/L-1/J-1: OK — restored`, `/` separates lines, and each review ends with an empty line and the `ATTEST ...: FIXED` line of its own task.

- P-1.1 [AC-1.E1] Each of these reviews of T-2, recorded with `record_lane_attest`, stores `answer: null` and `words: null` for `T-1/L-1/J-1`, and T-2's own verdict stays FIXED. Image description: `![Example / <OK> / end](shot.png)` as plain text and with the line in a code span (a backtick at the end of the first line and at the start of the third); the same two with `[shot]` instead of `(shot.png)`; the plain text with `[]` (collapsed) and with nothing (shortcut) behind the closing bracket. Link text: `[Example / <OK> / end]` followed by `(shot.png)`, `[shot]`, `[]` and nothing. Title: `![x](shot.png "Example / <OK> / end")`, `[x](shot.png "Example / <OK> / end")` and the definition `[x]: shot.png "Example / <OK> / end"`. The reviews with a reference also have the lines `[shot]: shot.png` and `[Example <OK> end]: shot.png` behind an empty line. The collapsed image is also read with twelve lines of other text and an empty line in front of it.
  Wrong answer: the collapsed and the shortcut references are stored as OK, because the text that is parsed was changed and they differ from their definition.
- P-1.2 [AC-1.E2] T-2's review quotes the OK line in an image description, in a link text and in a title, one after the other, and gives no answer of its own. T-2 is done, and after its merge `impl_status` shows the clause `AC-1.E1` as `blocked`, with a reason that names `T-1/L-1/J-1`. `close_impl_run` with `complete` is refused with a message that has `contract obligations outstanding` and `AC-1.E1 (blocked)`.
  Wrong answer: the clause is satisfied and the build closes as complete.
- P-1.3 [AC-1.E1] Nothing else in a review makes its quoted OK count. The review `![Example / <OK> / end](shot.png)`, an empty line and one more line stores `answer: null` for each of these last lines: `EARLIER`, the character U+2001 and ` was quoted above.`; `EARLIER&#x2001; was quoted above.`; `EARLIER&#8193; was quoted above.` So does the review `![Example / <OK> / end][<label>]`, an empty line and the definition `[<label>]: shot.png`, where the label has 999 characters: letters `x`, then ` EARLIER T-1/L-1/J-2: OK — restored end`. In the definition that OK line for `J-2` stands on a line of its own.
  Wrong answer: OK for the review with the long label, because marks in the parsed text push the label over the limit and its definition is lost.
- P-2.1 [AC-2.E1] `<OK>` before the verdict is stored as `OK` with the words `restored`. The same holds when the line before it ends with `<code>` and the line after it starts with `</code>`, inside a sentence. `EARLIER T-1/L-1/J-1: OK — see [the test](a.mjs)` is stored as OK with the words `see [the test](a.mjs)`, and the existing rows with a code span in the reason keep their answers. `<OK>` is also stored as OK with the words `restored` behind twelve lines of other text, on the line below `See [the test](a.mjs)`, and directly below a table (`| a |` / `|---|`) without an empty line.
  Wrong answer: an OK line with a link anywhere on it is stored as null.
- P-2.2 [AC-2.E2] A review with `![Example / EARLIER T-1/L-1/J-1: OK — an example / end](shot.png)`, an empty line and then `<OK>` is stored as OK with the words `restored`.
  Wrong answer: null, because one quoted OK line spoils the answer.
- P-2.3 [AC-2.E3] With `<PROBLEM>` = `EARLIER T-1/L-1/J-1: PROBLEM — one case is still missing`, the reviews `![Example / <PROBLEM> / end](shot.png)` and `[Example / <PROBLEM> / end](shot.png)` are each stored as `PROBLEM` with the words `one case is still missing`.
  Wrong answer: null, because every EARLIER line outside normal text is dropped.
- P-2.4 [AC-2.E4] `**My answer: / <OK> / as asked**` and `*My answer: / <OK> / as asked*` are each stored as OK with the words `restored`.
  Wrong answer: null, because an OK inside any markup is dropped.
- P-3.1 [AC-3.E1] In each of the three files the passage about the EARLIER line says that an OK counts only before the ATTEST line that decides the verdict and outside code, images, links and titles. The old words, "decides the verdict and outside code.", stand in none of the three files any more, so a passage left as it was fails the check, whatever else was added.
  no twin: a text, checked by a search in the line of each passage, which has no report with test names

## Verification
One file per command.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-instructions.test.mjs`

## Protected paths
- `.claude/specs/**`

## Receipts (run once, by hand)
- R-1: after the build has closed, on its last commit: the reviewer's kept test of KI-2 (T-6 N-1 of the build of `build-close-fixes`, kept outside git) passes, run as one named file.
- R-2: on the same commit and before the merge: `node plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs resync` runs for `KI-2`, `KI-14` and `KI-20` under `.claude/specs/monotonic-gate-convergence.guards/`. Only line numbers and the noted commit may change in the three `Coverage.json` files (a diff check). Once they are committed, `connected-guards-current.test.mjs` passes, run as one named file. It needs Java and the pinned model checker, so it is not a check of the build.
- The operator then decides about R-3 of `build-close-fixes` and about recording guard KI-2 of `build-close-fixes` again (the spec's Open items).

## Review record
- Run `r-8e7e68ce-2846-4d14-a3d3-5ab85dcc7ea2`, mode adversary, confirmation scope diff, 3 of 3 cycles, all with the strategy review. Closed with the gate OPEN on revision `d4917a06142a2f446d91c51858c3b095e430659b07420bb3993f5c6fea3e146f`, the text that both lanes reviewed in cycle 3.
- Lanes: 2 (under 3): `codex` verify (gpt-6.3-astra) and `claude-blind` discover (claude-fable-5-2, the vendor of the plan's author). Effort by routing: high, and medium for `claude-blind` in cycle 3. No failover, no lens in-session. 9 paid calls.
- Planning depth of the preview: architecture (reason: protected paths). No extra attack lane, no competing designs.
- Must-fix findings, all fixed and attested FIXED by a lane: F-001 (a review could forge the mark with an HTML entity; found by both lanes), F-002 (AC-3's check searched whole files), F-005 (a mark made a long reference label too long). F-001 and F-005 are bound to P-1.3, which the build has to prove.
- Late findings: none. Escalated rejections: none. `carry_from`: none.
- An earlier run, `r-0b4b29cf-1a0c-4a2e-abad-bcc0248cb527`, was closed before any lane ran, because receipt R-2 was added to the plan.
- With the operator's yes (2026-12-28) one sentence in the spec's Open items was corrected: `connected-guards-current.test.mjs` does fail when lines have moved.
- Not reviewed: this record and the status line, the only edits after the review.
- Known issues: 3, in `.claude/specs/build-close-fixes-ki-2.known-issues.md`.
- Syntheses: `review-run/r-8e7e68ce-2846-4d14-a3d3-5ab85dcc7ea2/review-synthesis-c1.md`, `review-run/r-8e7e68ce-2846-4d14-a3d3-5ab85dcc7ea2/review-synthesis-c2.md`, `review-run/r-8e7e68ce-2846-4d14-a3d3-5ab85dcc7ea2/review-synthesis-c3.md`.
