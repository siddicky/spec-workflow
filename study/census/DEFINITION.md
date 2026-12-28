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
