# Known issues: a confirmed failing test is never lost, and an agreed review rule runs

Limits of the plan for `.claude/specs/handover-fixes.md` that its review found and that ship as they are. Review run `r-fc729d37-9a65-46da-adfd-1af5ee467290`.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-008 | The operator agrees a review rule for a task that repairs a merge conflict. The runner skips every check before the first try of such a lane, because the code does not parse yet, so the agreed check is never seen to fail there. | The try's `result.json` has `review_baseline` under `skipped_before_executor`, and no earlier try has a `review_baseline`. | Refuse a review rule for a conflict repair until one of its tries was recorded. | open |
