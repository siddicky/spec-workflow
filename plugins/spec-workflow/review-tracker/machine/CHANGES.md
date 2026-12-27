# Behaviour changes

Each line: what changed, why, and the test that failed before it.

## Plan review (server/review-tracker.mjs, server/gate-model.mjs)

- `next_action` with the gate OPEN and the plan edited since it was gated names `gate_status` on the current file, not a `close_run` that is refused. `test/machine-review-hints.test.mjs` "gate OPEN but the plan was edited".
- `reconcile_review` on a `monotonic_gate` run accepts a finding that is both `stakes` and `test_hardening` onto a stakes entry of its own at MINOR/NOTE. The refusal prescribed exactly that `ledger_add` and then refused it again; no protection is dropped, the entry stays a stakes entry. Same file, "monotonic run: a stakes finding".
- `next_action` names a new decision for an attack lane's must-fix dismissed as STALE on a combo run. It used to name another cycle, or a HELD close at the cap, and neither could open the gate. Same file, "combo run".
- On a runtime run, a "fix it" step of `next_action` carries `record` (the `gate_status` call for the edited plan) and `needs`. The `then` adjudication was refused as written: a pin is read off the gated plan, and an edited plan has none until it is recorded. "runtime run: the fix step".
- A cycle that switches to the propose strategy no longer counts a failed-over discover lane as the reviewer it keeps. It used to sit out every live discover lane, so a roster without a verify lane had no voting review and stayed HELD. "propose cycle: a failed-over discover lane".
- `attest` with `force` replaces the lane's last verdict of the cycle. A third verdict used to retire the first one again, so the second still counted against the finding. "attest twice with force".
## Builds (server/impl.mjs)

- `record_wave_merge` records a container check that ran on the merged head and failed as a failing merge check (`kind: "container"`, `merge.container_failures`): the two verification retries, then a "Fix failing container check" task whose lane proves the claim again. It used to refuse the record on every call, so abort was the only way on. A claim that is merely unproven refuses as before. `test/machine-merge-container.test.mjs`.
- `reset_lane` and `close_impl_run` aborted read the run again after their workers died. If the lane moved, its iteration finished or the run was closed meanwhile they refuse with the next call; they used to overwrite it (a recorded result lost, a completed close turned into an abort). An abort also stops a lane that started during the wait. `test/machine-suspects.test.mjs`, as for the next three.
- `resolve_task` accepted refuses a lane that already landed or was superseded and names `route_wave`: it closed a task the gate had reopened while nothing landed.
- `record_wave_merge` refuses while the lane of a branch a repair carried in is at work or held, naming `reset_lane` / `answer_plan_hold`: it retired the lane without reading its status. It and `record_lane_iteration` also refuse a run closed while they waited.
- `record_lane_iteration` ignores a verified / rejected outcome for a reproduction that was not proposed (it was not handed to the runner) and records an event.
- On a runtime run with the plan edited since it was gated, `next_action` names `gate_status` before any adjudication or attestation. The attest task it named was refused every time its result was recorded, and named again. "runtime run: a plan edited since".
- `next_action` names the step that settles a decided finding whose evidence no longer stands on a runtime run (its pin left the plan, its receipt is of another source, a lane rejected the fix of a MINOR). It used to go on to another cycle or a HELD close, and neither cleared the hold. "runtime run: a MINOR finding".
- `open_wave_gate` and `record_wave_gate` refuse while the wave's verification retry is due and name `retry_wave_verification`. A gate opened then judged a head whose failed checks were about to run again, and its reviewers blocked the retry `impl_status` kept naming. For a run already there `impl_status` names the gate run's pending lanes first. `test/machine-gate-evidence.test.mjs`, as for the next six.
- `record_wave_gate` refuses a verdict about another head than the wave's merge left, and an OPEN without a review once there is something to review again. `open_wave_gate` then opens a new cycle; it used to refuse for good when the gate run had been advanced directly.
- `open_wave_gate` opens a gate run again that was closed on its own while its build is open. Every later wave used to be refused, so abort was the only way on.
- `retry_wave_verification` refuses a wave that passed with current receipts: it dropped a good merge and gate.
- Verifying a passed merge again because its head or environment moved no longer spends the two failure retries. With both spent `impl_status` could only name `close_impl_run` aborted.
- `assign_wave_merge` refuses while the merge worker of an earlier assignment is alive (two workers in one worktree) and names it.
- Every edge of the table now checks its evidence when it is taken: `fire()` and `create()` read it from the state and the facts the call passes, and a missing fact refuses before anything is saved. The guards still answer first; an internal error here means a guard let something through. `test/machine-evidence.test.mjs` takes each piece away from each edge.
- `impl_status` names `assign_wave_merge` when a lane of the unrecorded merge assignment is no longer done (its task was resolved meanwhile), and the gate run's `next_action` while a reviewer of an earlier cycle is out or a returned finding is not reconciled. It used to name `record_wave_merge` and `open_wave_gate`, which refuse there. Both refusals carry the same next call. `test/machine-gate-evidence.test.mjs`.
