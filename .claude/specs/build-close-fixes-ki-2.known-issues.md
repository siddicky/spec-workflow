# Known issues: a quoted OK in an image, a link or a title does not clear an earlier test flag

Limits of the plan for `.claude/specs/build-close-fixes-ki-2.md` that its review found and that ship as they are. Review run `r-8e7e68ce-2846-4d14-a3d3-5ab85dcc7ea2`. None of them lets a build close wrongly.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-006 | The build words one of the three passages differently and puts the asked words in an HTML comment on the same line. AC-3's check reads the raw line and passes. | AC-3 passed, and the rendered passage does not name images, links and titles. | Correct the passage. To close the gap, check the passages in the output of `visibleLines`. | open |
| KI-2 | plan F-010 | A reviewer writes the answer directly below a table with two or more columns, and its reason starts in the second cell: `EARLIER T-1/L-1/J-1: OK — \| restored`. No cell alone has the form of an OK line, so the OK is ignored. Too strict. | The stored answer is `null` although the review has the OK line. | Settle the flag with `accept_test_flags`. To remove it, check the whole line of the row when the answer starts in its first cell. | open |
| KI-3 | plan F-011, F-012 | A later change of the code adds up the line numbers wrongly (first line of the block plus lines before the OK). No test has an own OK on a later line of a later paragraph, so none would notice. | A real OK on the second line of a later paragraph is stored as `null`. | Add a row to `READINGS`: a paragraph, an empty line, then two lines of which the second is the OK, stored as OK. | open |
