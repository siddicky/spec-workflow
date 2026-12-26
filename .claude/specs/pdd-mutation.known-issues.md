# Known issues: small wrong changes that something must catch

Limits of the plan for `.claude/specs/pdd-mutation.md` that its review or its author found and that ship as they are. None of them can show a change as caught or a guard as complete by itself. Review run `r-b4a777aa-4e4e-4685-84d4-e6288b80baf2`.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-019 | A step has fewer than five judged changes, and one that survives is truly equivalent. One claim is already more than 20 percent, so it is always refused. | A lane is returned at its cap, and its entry says that the claims were refused, `1 of 4`. | Close the task by hand, or give the limit a floor of one claim by a change of the spec. | open |
| KI-2 | seen in the trial | The tracker accepts a second `assign_lane_attest` while one is in flight, and KI-20's model does not have that step. No scenario of the driver makes the call. | The change that drops `~assigned` stays open and goes to the reviewer. | Add the step to the model with a recheck of its rule, or let the tracker refuse the call. | dropped 2026-12-26: Spec B's landed model has the step, and its driver makes the call |
| KI-3 | plan F-033 | The process ends between writing the review file and the paid call. The result then counts as reviewed, although no call was made. | A `<id>.review.json` with `answer: null` and no Codex call at that time. | Run `guard-mutate.mjs` again, and ask for a new Go if something stays open. | open |
| KI-4 | seen in the recheck of 2026-12-26 | A step has a check of its own and also delivers part of a criterion that several steps share. The shared check runs only at the merge, so the lane's changes are judged without it. | A survivor on a line that the shared criterion's test would catch. | Add a test for that line to the step's own check. The iteration fails until then; nothing passes wrongly. | open |
