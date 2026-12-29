# Trace: a quoted OK inside an image description clears an earlier test flag
> Status: known issue KI-2 of build-close-fixes

## Observed result
A later review that gives no answer of its own, and only quotes `EARLIER <name>: OK — ...` as an example inside a Markdown image description, is stored as the answer OK. Once its lane has landed, the earlier test flag is cleared and the clause it held counts as satisfied. Found by a build reviewer (gate w3 F-008, T-6 N-1) and by the guard of 2026-12-28. Not seen in a real build.

## Ranked hypotheses
| Rank | Hypothesis | Confidence | Evidence strength | Why it leads |
|---|---|---|---|---|
| 1 | `earlierOksInCodeSpans` looks for code spans only among the direct children of each inline token. markdown-it keeps the content of an image description in the image token's own children, so a code span there is never seen. | high | reproduced | The kept test fails at HEAD, and the parser gives OK for an image and no answer for the same code span outside one. |
| 2 | The gap is wider than code spans: a quoted OK as plain text in an image description, or in a title, also counts, because only code spans are looked for. | high | reproduced | Same receipt. Same function, so one mechanism with rank 1. |

## Evidence by hypothesis
All at commit `0157830e` (the build's final code; later commits changed only `.claude/specs/`).

Rank 1, for:
- `plugins/spec-workflow/review-tracker/server/impl.mjs:1938`: `flatMap(({ children }) => children ?? [])` goes one level down, then keeps `code_inline`.
- `impl.mjs:1950`: an OK line is dropped only when it stands behind the verdict or its index is in that set.
- End to end, on the host: the reviewer's kept test (`.spec-ralph/dc4b37ce/repros/T-6/N-1.src`), run in a scratch copy of the commit, fails with `satisfied, satisfied` where `blocked, blocked` is expected. It covers the inline and the reference form of an image.
- In a container: receipt `E-82450b1724a036470f9454748d96da6f` (run `r-c041596f-bb2c-4ceb-ac6a-6b106d6127ec`).
- Guard KI-2: `.claude/specs/build-close-fixes.guards.md`, result failed.

Rank 1, against: none found.

Rank 2, for: what the real parser answers for a review whose only OK line stands in each place.

| Where the quoted line stands | Counts as OK |
|---|---|
| code span; code span in emphasis or in a link text; fence; blockquote; HTML comment | no |
| code span in an image description: inline or reference form, in a list item, in a nested image, in a link around or inside the image | yes |
| plain text in an image description | yes |
| title of an image, of a link or of a reference definition | yes |
| plain text in a link text, in emphasis or between quotation marks | yes |

The container receipt covers a code span, a code span in a link text, a fence, a code span in an inline and in a reference image, plain text in an image, and the titles of an image and of a link. The other rows were run on the host only.

## Rebuttal round
Counter-hypothesis: the quote counts because of its line form, not because of the image. Refuted: the same line in an ordinary code span gives no answer. The leader held.

## Most likely explanation
The search for quoted OK lines names one kind of quote (code spans) at one depth. Everything it does not name counts as the reviewer's own answer. Realism: EDGE (a reviewer has to quote the line, alone on its line, inside an image or a title, and give no answer). The damage is one that `build-close-fixes.md` lists under Stakes as never acceptable: a clause that nothing proved closes as satisfied.

## Critical unknowns
- Lane 1: None.
- Lane 2: which of the places in the table above should stop counting (probe: a question for the operator). Text between quotation marks or in emphasis cannot be told from an answer by the Markdown structure alone.
- Lane 3: None.

## Fix surface
One repo, about 2 files of code: `plugins/spec-workflow/review-tracker/server/impl.mjs` (`earlierOksInCodeSpans`, `readEarlierAnswers`) and `plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs`.

It also moves lines that the guard models cite: KI-2, KI-14 and KI-20 of `monotonic-gate-convergence` and KI-2 of `build-close-fixes`. If lines are added or removed, their line numbers have to be renewed, and `test/connected-guards-current.test.mjs` run. KI-2 of `build-close-fixes` has to be recorded again after the fix (`QuotesIgnored`).

## Known-issue link
KI-2 in `.claude/specs/build-close-fixes.known-issues.md`
