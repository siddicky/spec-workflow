# Findings about AIGov Core (for its owner)

Observed against AIGov Core commit `8acc6e8` (release build, `dev` environment, file ledger, shipped `policy.dev.json`).
Nothing in AIGov was changed. Each item can be reproduced with
`plugins/spec-workflow/review-tracker/test/aigov-real-service.mjs` unless it says otherwise. Whether 1 to 4 are defects or
intended design is for the owner to say.

1. **A later `risk_reviewed` with `decision=reject` does not change a VALID verdict.** For one run: passed evaluation,
   review `approve`, then review `reject`, approval, promotion. The promotion is accepted and the verdict is `VALID`.
   `projection.rs` (about line 494) derives `risk_review_decision` only from events whose decision is `approve`, so the
   `risk_review_rejected` branch in `compliance_summary.rs` (about line 40) looks unreachable. The promotion gate likewise
   accepts any earlier matching `approve`. Test: "a later reject of the same commit does not undo VALID".
2. **The promotion gate accepts a run whose latest evaluation failed.** After `passed=true` then `passed=false`,
   `POST model_promoted` answers 200; only the compliance summary says `INVALID`. A client that reads the POST alone would
   promote. Test: "accepts a promotion after pass-then-fail".
3. **There is no event for an automated approval.** With `require_approval: true`, promotion needs an event named
   `human_approved`, and the export lists it under `decision.human_approval`. A harness can only say in `approver` and
   `justification` that no human approved. A reader who goes by event type would be misled.
4. **A refused promotion leaves no trace in the ledger.** A run that only ever had a refused `model_promoted` answers
   `run_not_found`. An auditor cannot see from AIGov that a merge of an unevidenced commit was attempted. The adapter keeps
   the refusal in the tracker's state.
5. **Observation, not a defect:** every `VALID` verdict needs `ai_discovery_reported`. A client with no discovery scan must
   post one that declares no signals; the adapter does, and says in its payload that no scan ran.
