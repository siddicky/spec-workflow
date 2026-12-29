# A quoted OK in an image, a link or a title does not clear an earlier test flag
> Status: APPROVED by user on 2026-12-28

## Goal
An earlier test flag is cleared only when a later review itself answered OK. Today a review that only quotes the line `EARLIER <name>: OK — ...` inside a Markdown image, a link text or a title clears it. Fixes KI-2 of build-close-fixes and the neighbouring cases that the trace found.

## Project state
- Work: existing; a fix in the review tracker, on top of the build of `build-close-fixes`, before that build is merged.
- What exists that the change must fit: `readEarlierAnswers` drops an OK line that stands behind the verdict or whose index `earlierOksInCodeSpans` returns (`plugins/spec-workflow/review-tracker/server/impl.mjs:1936-1957`); `attesterOwnRows` already leaves out code blocks, blockquotes, HTML and REPRO blocks (`impl.mjs:1909-1928`); the table of answers in `plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs:380-406` and the builds whose flag has to stay open (`:408-413`).
- Limits: the form of the line, the prompt that asks for it and the stored fields stay as they are. A PROBLEM counts in any form and place. No version change: 0.48.1 is not merged yet. Few tests, and never the full suite: a step runs only the test files it touches. The stored replay and mutation results of KI-14 and KI-20 of `monotonic-gate-convergence` compare the whole of `impl.mjs`, so any edit puts them out of date (see Open items).

## Fact base
- Codebase: the search for quoted OK lines keeps the `code_inline` tokens among the direct children of each inline token; markdown-it keeps the content of an image description in the image token's own children, and a title in an attribute (verified: impl.mjs:1938, and the runs below).
- Research (verified): at `0157830e` the reviewer's kept test (`.spec-ralph/dc4b37ce/repros/T-6/N-1.src`) fails: two clauses are `satisfied` that have to be `blocked`. The parser counts an OK in an image description (code span or plain text), in a link text (plain text) and in a title (receipt `E-82450b1724a036470f9454748d96da6f` and the host runs in the trace).
- Research (verified): in a scratch copy, a rule that counts an OK only where its line is in the text outside images and links gave no answer for all of these places; the kept test passed, and so did all 18 tests of `earlier-test-flags.test.mjs`.
- Research (verified): at HEAD and with that rule, an OK line between inline HTML tags (`<code>`, `<a>`, `<q>`) counts; inside an HTML attribute, or in an HTML block that starts its line, it does not.
- Research (unverified): None
- User: the fix goes in before the merge of `build-close-fixes`; the decisions below.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | An OK never counts inside a Markdown image description, a Markdown link text or the title of a Markdown image, link or reference definition, whether as plain text or in a code span | 1 | Closes every gap found that the Markdown structure can show |
| 2 | An OK in bold or italic text counts as the reviewer's own answer | 1 | Refusing it would ignore a real answer set in bold |
| 3 | An OK that does not count is no answer: the flag stays open, and the verdict on the later task does not change | verified: impl.mjs:1950-1956 | The behaviour of every other ignored OK |
| 4 | The fix goes into the same pull request as `build-close-fixes` | start of this flow | The wrong pass never reaches `main` |
| 5 | An OK in the running text also counts when it stands between quotation marks or between inline HTML tags such as `<code>`, `<a>` or `<q>` | approval | Quotation marks are not Markdown structure. Text such as `Promise<void>` also reads as an HTML tag, so a rule about tags could ignore real answers |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Count an OK only in normal text, outside images, links and titles | A few lines more; an OK inside a link that spans lines is ignored, which is too strict but no wrong pass | chosen | 1 |
| Also look for code spans inside image descriptions (KI-2 as written) | The smallest change; a quote as plain text in an image or in a title still clears a flag | rejected | 1 |
| Refuse an OK inside any markup, also emphasis | Strictest; ignores a real answer set in bold over several lines | rejected | 1 |
| Leave it as it is | No work and no repeat of R-3; a wrong pass that the Stakes call never acceptable stays | rejected | start of this flow |

## Unconfirmed assumptions
None

## Assumptions
None

## Acceptance criteria
AC-1 A review whose only OK line about an earlier flag stands inside an image description, a link text or a title does not clear that flag, and the build cannot close as `complete` on it. Fails today.
```contract
ac: AC-1
requires:
  R1: "a later review was asked about an earlier test flag, and its lane has landed"
  R2: "the review's only OK line for that flag stands inside a Markdown image description (inline or reference form, as plain text or in a code span), a Markdown link text, or the title of a Markdown image, link or reference definition"
ensures:
  E1: "the stored answer for that flag is null in each of these places"
  E2: "the flag stays open, the clause it holds is blocked, and closing the build as complete is refused"
```

AC-2 A review's own answer still counts. Regression check: it passes today and has to keep passing.
```contract
ac: AC-2
ensures:
  E1: "an OK line in normal text before the deciding ATTEST line is stored as OK, also when the reason of the OK contains a link or a code span"
  E2: "a review that quotes the OK line in an image and also answers OK in normal text is stored as OK"
  E3: "a PROBLEM line inside an image description or a link text is stored as PROBLEM"
  E4: "an OK line inside bold or italic text that spans lines is stored as OK"
```

AC-3 The three passages that state the rule say that an OK does not count inside code, an image, a link or a title: `plugins/spec-workflow/README.md:24`, `plugins/spec-workflow/review-tracker/README.md:156` and `plugins/spec-workflow/skills/spec-ralph/SKILL.md:184`. Fails today: all three name only code.
```contract
ac: AC-3
ensures:
  E1: "the passage about the EARLIER line in each of the three files names code, images, links and titles as places where an OK does not count"
```

## Stakes
- Never acceptable: a build closes as `complete` with a clause that nothing proved and the operator did not accept by name. Such a finding never ships as a known issue. An OK that decisions 2 and 5 count as the reviewer's own answer is not such a finding.
- Routine scale and workflow: a few builds a day; a later review is asked about an earlier flag only when its task changes the flagged file.
- Acceptable to ship and fix later: an OK that is refused too strictly, a wrong wording, and anything that needs a hand-made state, altered tool output or an unusual operator action.

## Non-goals
- The other known issues of `build-close-fixes`, also KI-4 (a stray backtick makes a real OK count as code).
- The text of the review prompt.
- Telling a quote from an answer when it stands in the running text, in emphasis, between quotation marks or between inline HTML tags.

## Trace findings
- Explanation: the search for quoted OK lines names one kind of quote, at one depth; whatever it does not name counts as an answer (`build-close-fixes-ki-2.trace.md`).
- Realism: EDGE. The damage is one of the Stakes, so it is fixed before the merge.
- Unknowns settled: which places stop counting (round 1 and the approval, decisions 1, 2 and 5).

## Open items
- After this build has closed and before the merge: whether to repeat R-3 of `build-close-fixes` (renew the line numbers in the guard models, run the replays and mutation runs of KI-14 and KI-20, at most one paid Codex review for KI-20). The operator decides after the build. Until it is done `mutation-connected.test.mjs` is expected to fail, and `handover-guards.test.mjs` too when lines have moved; that is no defect of a step. `connected-guards-current.test.mjs` fails too when lines have moved: one of its parts compares the line numbers stored in the three `Coverage.json` files of `monotonic-gate-convergence`. They are renewed by hand after the build and before the merge (`guard-maintain.mjs resync`, digits only), whatever is decided about R-3. (Corrected on 2026-12-28 with the operator's yes, after a trial of the fix.)
- At the same time: record guard KI-2 of `build-close-fixes` again on the fixed code. The model changes with the code, and its changed bounds need the operator's approval then.

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none. Inline HTML was added as an entity after round 1, because a probe showed that it counts; the approval settled it (decision 5).

## Challenge mode
Simplifier: the smallest version (only code spans in image descriptions) was offered in round 1 and rejected, because it leaves the same wrong pass open in plain text and titles.
