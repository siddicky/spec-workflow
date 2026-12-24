# Files

- [Acceptance Contracts, Evidence Ledger, and Reference Oracles](build-evidence.md) - How acceptance clauses become revision-bound build obligations and how to read the Proof table alongside the evidence ledger.
- [Build Waves and Implementation Gates](build-waves.md) - How Spec Ralph takes an approved plan through environment preflight, isolated worktree lanes, plan-adherence holds, and merged verification to a local branch and a revision-bound proof report.
- [Multi-Repository Builds](multi-repo-builds.md) - How workspace scope controls repo claims, recipe approval and preflight, check routing, combined deployments, and the handoff of integration branches.
- [Planning and Review Gates](plan-review.md) - How an approved specification becomes a build plan with explicit design, dependencies, pins, and checks, and how the tracker reviews and hands off that plan.
- [Pull Request Review](pr-review.md) - Review someone else's pull request with read-only lanes pinned to the PR head. Follow optional local checks, independent cross-examination, and an operator-controlled draft handoff.
- [Post-Build Property Guards and Model Conformance](property-guards.md) - How spec-guard records bounded TLA+ checks for operator-selected known issues, and what KI-69 trace replay establishes about the recorder.
- [Spec Lifecycle and Checkpoints](spec-lifecycle.md) - How spec-flow derives the next stage from persisted artifacts and tracker state, briefs the operator, and applies interactive or opt-in automatic checkpoints. Covers resumed runs, unattended build authorization, and optional post-build guards.
- [Verification Maps and Deployment Checks](verification-maps.md) - Map plan claims to automated checks, manual receipts, or operator-approved reasons they cannot be proved locally. Distinguish build proof on a merged revision from credit for a reusable feature procedure.
