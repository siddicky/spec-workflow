# Behaviour changes

Each line: what changed, why, and the test that failed before it.

## Plan review (server/review-tracker.mjs, server/gate-model.mjs)

- `next_action` with the gate OPEN and the plan edited since it was gated names `gate_status` on the current file, not a `close_run` that is refused. `test/machine-review-hints.test.mjs` "gate OPEN but the plan was edited".
- `reconcile_review` on a `monotonic_gate` run accepts a finding that is both `stakes` and `test_hardening` onto a stakes entry of its own at MINOR/NOTE. The refusal prescribed exactly that `ledger_add` and then refused it again; no protection is dropped, the entry stays a stakes entry. Same file, "monotonic run: a stakes finding".
- `next_action` names a new decision for an attack lane's must-fix dismissed as STALE on a combo run. It used to name another cycle, or a HELD close at the cap, and neither could open the gate. Same file, "combo run".
- On a runtime run, a "fix it" step of `next_action` carries `record` (the `gate_status` call for the edited plan) and `needs`. The `then` adjudication was refused as written: a pin is read off the gated plan, and an edited plan has none until it is recorded. "runtime run: the fix step".
- A cycle that switches to the propose strategy no longer counts a failed-over discover lane as the reviewer it keeps. It used to sit out every live discover lane, so a roster without a verify lane had no voting review and stayed HELD. "propose cycle: a failed-over discover lane".
- `attest` with `force` replaces the lane's last verdict of the cycle. A third verdict used to retire the first one again, so the second still counted against the finding. "attest twice with force".
- On a runtime run with the plan edited since it was gated, `next_action` names `gate_status` before any adjudication or attestation. The attest task it named was refused every time its result was recorded, and named again. "runtime run: a plan edited since".
- `next_action` names the step that settles a decided finding whose evidence no longer stands on a runtime run (its pin left the plan, its receipt is of another source, a lane rejected the fix of a MINOR). It used to go on to another cycle or a HELD close, and neither cleared the hold. "runtime run: a MINOR finding".
- Campaign mode (`cycle_scope=variant`): a defect is in scope of the variant under review when any live report of it was made on that variant, not only when its first entry was. A CRITICAL reported as `duplicate_of`, or linked into, an older variant's finding used to leave the gate OPEN with nobody having decided it. Each re-report now carries `variant_id`; one from an older ledger counts for its finding's variant, as before. `test/machine-review-gate.test.mjs` "campaign: a CRITICAL reported".
- The rule that a CRITICAL's fix is attested on the gated revision goes by the cycle the fix was recorded in (`fix_log[].recorded`), not by the caller's `cycle_fixed`. A fix recorded in cycle 2 as `cycle_fixed: 1` used to open a gate that `cycle_fixed: 2` holds. A fix event without `recorded` (an older ledger) is judged by its cycle, as before. Same file, "a CRITICAL fix recorded in cycle 2".
