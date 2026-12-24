# Known issues: stage 5 tracker fixes

Shipped with the plan for `.claude/specs/rattle-s5-tracker-fixes.md`. Each row is a finding the plan review rated EDGE and chose to ship rather than fix. Review run `r-a3d94744-3160-4856-804b-a5d7b626683c`.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-002 | A review clause has one step that landed and one that the operator waived, and a merge between the two changed a dependency of the clause. The clause is stale as soon as it is waived. This is stricter than the spec's "a later merge" and fails closed. | An obligation is `stale` and the wave in its `invalidated_by` is earlier than the waiver. | Route a re-judge task for the AC, or start the carry rule at the ruling instead of the landing merge. | open |
| KI-2 | plan F-010 | A later review cycle removes the pin that a finding is bound to. The design checks the pin against the gated plan, but no test covers it. | A PARTIAL or NOT-FIXED recorded on a plan citation alone, for a pin that is no longer in the plan. | Add that fixture, and check the pin against the gated plan. | open |
| KI-3 | plan F-016 | A retry of a wave's verification ends on a head that no longer holds a lane its first attempt merged, and a re-judge task runs in a later wave. The re-judge counts as later than work its code does not hold. | `wave.verification_attempts` lists the lane as merged, the wave's final merge does not, and the clause reads `satisfied`. | Compare with the wave's final merge only. | open |
