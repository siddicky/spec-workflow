# One property of the plan-review gate, proved in Lean 4

A fixed-scope spike. The property: the gate is never OPEN while a live CRITICAL/MAJOR defect is unadjudicated or its fix is
unconfirmed, for any sequence of events and any number of findings.

**Result: true, up to four exemptions the code makes on purpose.** The proof found it false in campaign mode
(`cycle_scope=variant`); the gate was changed and the model and the proof follow it. See "What the proof turned up".

## The rule the code implements

For each CRITICAL/MAJOR report in the ledger (own finding, `duplicate_of`, merged or carried), an OPEN gate under the consensus rule means one of:

1. **Dismissed**: an ADJUDICATED-INVALID or STALE came *after* the report, on that finding or on one it had *already* been merged into.
2. **Confirmed**: *after* the report, an `adjudicate ADOPTED cycle_fixed=...` in the same defect; after that a FIXED attestation by a lane
   that proposed no fix for the defect (or the operator's `accept_fix`); and a returned review by a voting lane pointed at a revision
   declared after the fix. The review (only the review) is waived when
   - the run has `convergence_check=false` (wave gates),
   - the report is a MAJOR tagged outside the diff, in a diff-scoped run ("late finding"),
   - it is the last cycle the cap allows in a diff-scoped run, and the defect is new in that cycle ("not blind-reviewed").
3. **Capped**: a MAJOR on a `monotonic_gate` run whose defect is capped (`capOf`: fix-locked cycle, test-hardening only, or settled). A CRITICAL is never capped.
4. **Out of scope**: campaign mode, and neither the defect's live root nor this report belongs to the variant under review.

Adoption is per defect: a report merged into an adopted finding counts as adopted, but it still needs a fix later than itself.
Under `gate_rule=verdict` the gate only checks that must-fixes are adjudicated; the theorem assumes `consensus`.

## What is proved

No `sorry`; axioms are Lean's own `propext`, `Classical.choice`, `Quot.sound` (printed by the build). No Mathlib.

- `Model.lean`: the gate, transcribed from `gate-model.mjs` and `computeGate`. `Events.lean`: what each tool call does to the ledger, plus a log of
  the events with their stamps.
- `gate_never_open_on_open_must_fix` (`Theorem.lean`): the rule above, for every list of events. It speaks about events in the log and their
  order, not about the ledger's flags, so a report lost on the way to the gate would break it.
- `critical_confirmed`: the short form. Consensus, one artifact, confirmation on, not the last cycle: every CRITICAL report was dismissed after it,
  or fixed after it, attested after the fix and reviewed after the fix.
- `log_sublist`, `log_stamps_increase`, `report_logged`: the log is the input in order, and no `ledger_add` is missing from it.
- `Examples.lean`: the gate does open on a confirmed CRITICAL (the theorem is not vacuous), and holds in the two cases below.

The model leaves out most of the tools' refusals, so it allows more sequences than the tools do.

## What is only tested

That the Lean functions are the JavaScript ones. `compare.mjs` runs both and compares the gate, every reason, and for each defect its severity, cap,
state, fix, re-reports, attestation, resolved/late/confirmed/new.

| run | compared | OPEN | differences |
|---|---|---|---|
| `node compare.mjs states 60000 2` (random ledgers, also ones no tool can reach) | 60,000 | 18,044 | 0 |
| `node compare.mjs tools 400 11` (random calls to the real tools, compared after each accepted call) | 7,834 | 1,154 | 0 |
| `node mutate.mjs 6000 200` (one rule broken in a copy of the server) | 27 mutations | | all 27 caught, 2 controls clean |

Not covered by either: combo attack lanes, runtime evidence and `reconcile_review` (in the model they are one flag that can only hold the gate);
lane failover to a backup; ledgers written before event stamps existed (`stampLegacyOrder`); `reconcile_review` adding a `gate_defect` or `coverage` tag
to a finding. The two writes a build makes to its gate run (fix lock, settling caps) are repeated by the test, not made through `impl.mjs`.
The proof trusts stamps as events: a caller that records a fix it did not make is outside it.

## What the proof turned up

Both are fixed; `node repro.mjs` shows the real tools holding the gate now, and `test/machine-review-gate.test.mjs` keeps it so.

1. **Campaign mode: the property was false.** `create_run cycle_scope=variant`; `register_variant v1`; `ledger_add` F-001; `register_variant v2`;
   lanes return; `ledger_add CRITICAL duplicate_of=F-001`. The gate was OPEN with the CRITICAL unadjudicated: a defect was scoped by its root's
   variant, and the re-report sat on a root of v1. A defect is now in scope when its root or any live report of it belongs to the variant.
2. **Outside the property: `cycle_fixed` was taken on trust.** The check that a CRITICAL is attested on the gated revision applied only when
   `cycle_fixed` was the current cycle, so a fix recorded in cycle 2 as `cycle_fixed=1` skipped it. It goes by the cycle the fix was recorded in now.

## Rerun

```sh
# toolchain (724 MB download, not committed); or let elan read lean-toolchain
curl -sSLo lean.zip https://github.com/leanprover/lean4/releases/download/v4.24.0/lean-4.24.0-linux.zip && unzip -q lean.zip
export PATH=$PWD/lean-4.24.0-linux/bin:$PATH
cd machine/lean
LEAN_NUM_THREADS=2 lake build          # checks the proofs, prints the axioms, builds .lake/build/bin/gate (about 1.5 minutes)
node compare.mjs states 20000 1        # about 30 s
node compare.mjs tools 200 1           # about 30 s
node mutate.mjs 6000 200               # about 8 minutes
node repro.mjs
```

## Is extending this worth it?

For this gate, yes, keep it: it is one pure function with a real ordering argument (merges, re-reports, carried ledgers), the proof covers unbounded
ledgers, and writing the exact statement is what exposed the campaign-mode hole. For the whole tracker, no. The model and the proof are about
1,800 lines of Lean for about 400 lines of JavaScript, and the proof says nothing about the code by itself: each change to the gate must be made
twice, and only the comparison notices if it was not. Most of `impl.mjs` is git, processes and files, where the difficulty is in what the model
would leave out. An explicit transition table checked by enumeration gives most of that value for far less work. If one more thing is worth
proving, it is another small pure rule with an order in it, such as when a receipt still belongs to the current head. The comparison harness is
useful without the proof: it is an independent second implementation of the gate that caught every rule we broke.
