# Behaviour changes

Each line: what changed, why, and the test that failed before it.

## Plan review (server/review-tracker.mjs, server/gate-model.mjs)

- `next_action` with the gate OPEN and the plan edited since it was gated names `gate_status` on the current file, not a `close_run` that is refused. `test/machine-review-hints.test.mjs` "gate OPEN but the plan was edited".
- `reconcile_review` on a `monotonic_gate` run accepts a finding that is both `stakes` and `test_hardening` onto a stakes entry of its own at MINOR/NOTE. The refusal prescribed exactly that `ledger_add` and then refused it again; no protection is dropped, the entry stays a stakes entry. Same file, "monotonic run: a stakes finding".
- `next_action` names a new decision for an attack lane's must-fix dismissed as STALE on a combo run. It used to name another cycle, or a HELD close at the cap, and neither could open the gate. Same file, "combo run".
