# Census definition

Frozen 2026-12-28, before any full month was tabulated. Later changes are listed at the end with their date and reason.

**Source.** GH Archive hour files (`https://data.gharchive.org/YYYY-MM-DD-H.json.gz`). Nothing else is read.

**Merged pull request.** A `PullRequestEvent` whose action is `closed` with `pull_request.merged` true, or whose action is `merged` (the form used after GitHub trimmed event payloads in October 2025). A `closed` event without a `merged` field says nothing about merging and is not counted either way. Merge time is `merged_at`, or the event's `created_at` where that field is absent. One pull request (`repo.id`, number) counts once, at its first merge event.

**Approval.** A `PullRequestReviewEvent` with `review.state` = `approved` and `review.submitted_at` at or before the merge time. The approved commit is `review.commit_id`. Reviews that are edited later (`updated`) keep their original commit and time and are not new approvals.

**Population.** Merged pull requests with at least one approval visible in the archive within the window. The window is a calendar month: approval and merge must both fall in it. A pull request approved in one month and merged in the next is outside the monthly figure.

**Last approval.** The approval with the latest `submitted_at`; ties go to the higher review id.

**Merged commit.** `pull_request.head.sha` in the merge event: the tip of the pull request's branch when it was merged. The commit the merge itself creates is never compared, so squash and rebase merging do not count as a change.

**Stale.** The last approval's commit differs from the merged commit.

**Already stale when given.** Stale, and at the review event the branch tip (`pull_request.head.sha` in the review event) already differed from the approved commit.

**Cause of a stale merge.** Decided from `PushEvent`s to the head repository and branch between the last approval and the merge. First match wins:

| Label | Rule |
|---|---|
| `untraced` | No push seen in that interval, or push events carry no commit list (October 2025 on) |
| `base_merge` | Every commit new to the repository in those pushes is a merge commit whose message starts `Merge branch '` or `Merge remote-tracking branch '` |
| `rebase_same_commits` | Every new non-merge commit has the same author name and message as one pushed to that branch earlier |
| `new_commits` | Anything else |

`rebase_same_commits` does not prove the content is unchanged; only a comparison of the diffs can. Splitting `new_commits` into tests, source and build configuration needs the diffs too, which the archive does not hold.

**Coding-agent pull request.** The author is a known agent account (`Copilot`, `devin-ai-integration[bot]`, `google-labs-jules[bot]`, `openai-codex[bot]`, `cursor[bot]`, `claude[bot]`), or the head branch starts with `copilot/`, `codex/`, `cursor/`, `claude/`, `devin/` or `jules/`, or (before October 2025) the body carries the agent's own link or signature. This finds declared agents only.

**Other bots.** Authors of type `Bot`, or whose login ends in `[bot]`, that are not coding agents. Reported apart from people.

**Interval.** 95% percentile bootstrap over repositories, 2,000 resamples.

**Coverage check.** GH Archive does not hold every event. A missing later approval makes a fresh merge look stale. Coverage of review events is estimated each month as the share of review comments whose parent review (`pull_request_review_id`) also appears as a review event in the month.

## Changes

- 2026-12-28, before any full month was tabulated from it: a second source, the OpenDigger mirror (`https://gharchive.open-digger.net`, same file names and shape, from 6 September 2026). For one hour in September 2026 it holds about fifteen times the pull request events GH Archive has. From September 2026 on, rates come from the mirror. Where the two overlap, the mirror is the reference that measures GH Archive's loss. Earlier years have GH Archive only and are reported as a sample of public activity.
- 2026-12-28, version 2 of the causes, after the blind second labeller's report and before the months were tabulated together. (a) A stale merge whose pushes show no commit new to the repository (a commit list cut at 20, or a reset) is `untraced`; version 1 did not say. (b) New label `pushed_before_approval`: already stale when given, and no push between approval and merge. The stale flag itself did not change. Agreement with the blind labels is reported on version 1.
- Known errors that stay: a rebase whose first push only created the branch counts as `new_commits`; a base merge with a hand-written message, or into a fork, counts as `new_commits`; new commits that reuse an earlier message count as `rebase_same_commits`. Approvals later dismissed still count as approvals.
- 2026-12-28: the correction for lost events is the unbiased estimator in `label.py` (`corrected`). It assumes each review event is lost independently.
- 2026-12-28, checks of this pipeline. Against the blind second labeller (500 cases, half stale, from 1 to 7 March 2021 and 8 to 13 September 2025): same approved commit, merged commit and stale flag in 500 of 500, same cause in 240 of 250 stale cases (9 of the 10 differences are base merges this pipeline calls `new_commits`). Both read the same archive, so agreement shows the definition is applied alike, not that the archive is complete. Against 96 planted cases: all 84 in scope recovered with the right flag, none of the 12 others counted, cause right in 64 of 66. Rerun with `agree.py`.
- 2026-12-28, check of the correction (`thin.py`, 20 random draws, 1 to 5 September 2025, true value 15.13%): with 60% of approvals kept the raw share is 16.36% and the corrected one 15.14%; with 35% kept, 17.22% and 15.28%, but a single draw then varies by 1.4 points. An earlier version of this test picked events by a hash that happened to favour stale merges, and wrongly showed a remaining error of 0.45 points. Real loss comes in bursts, which this test does not cover.
- 2026-12-28, the two sources compared over the same hours, 2 to 8 November 2026 (`overlap.py`, `overlap-2026-11-02_08.json`). GH Archive holds 1.4% of the approvals and 1.5% of the merges the mirror holds. The mirror holds 82% of the approvals and 79% of the merges GH Archive holds, so it is incomplete too; that fits its own estimated coverage of 79%. For GH Archive the coverage estimate says 7.5%, five times too high: losses come in bursts, and a comment and its review are often lost together. The estimate is therefore an upper figure where losses are heavy. Of 97 merges both label, 9 disagree on the stale flag, 7 of them stale only in GH Archive, the direction loss predicts.
- 2026-12-28, rule set before any month after September 2025 was tabulated: a month enters the comparison over time only if its estimated review-event coverage is at least 75%. Months below that are listed with their coverage and no rate. November 2025, February 2026 and June 2026 are expected to fail and are downloaded last.
