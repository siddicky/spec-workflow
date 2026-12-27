# Behaviour changes

Each line: what changed, why, and the test that failed before it.

## Builds (server/impl.mjs)

- `record_wave_merge` records a container check that ran on the merged head and failed as a failing merge check (`kind: "container"`, `merge.container_failures`): the two verification retries, then a "Fix failing container check" task whose lane proves the claim again. It used to refuse the record on every call, so abort was the only way on. A claim that is merely unproven refuses as before. `test/machine-merge-container.test.mjs`.
- `reset_lane` and `close_impl_run` aborted read the run again after their workers died. If the lane moved, its iteration finished or the run was closed meanwhile they refuse with the next call; they used to overwrite it (a recorded result lost, a completed close turned into an abort). An abort also stops a lane that started during the wait. `test/machine-suspects.test.mjs`, as for the next three.
- `resolve_task` accepted refuses a lane that already landed or was superseded and names `route_wave`: it closed a task the gate had reopened while nothing landed.
- `record_wave_merge` refuses while the lane of a branch a repair carried in is at work or held, naming `reset_lane` / `answer_plan_hold`: it retired the lane without reading its status. It and `record_lane_iteration` also refuse a run closed while they waited.
- `record_lane_iteration` ignores a verified / rejected outcome for a reproduction that was not proposed (it was not handed to the runner) and records an event.
