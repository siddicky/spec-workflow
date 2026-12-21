# Files

- [Acceptance Contracts, Evidence Ledger, and Reference Oracles](build-evidence.md) - How acceptance clauses become build obligations, how the tracker judges evidence at a revision, and what the completion report establishes.
- [Build Waves](build-waves.md) - How Spec Ralph takes an approved plan through environment preflight, isolated worktree lanes, plan-adherence holds, and merged verification to a local branch and a revision-bound proof report.
- [Multi-Repository Builds](multi-repo-builds.md) - How workspace scope controls repo claims, recipe approval and preflight, check routing, combined deployments, and the handoff of integration branches.
- [Plan Format and Review Gate](plan-review.md) - How an approved specification becomes a build plan with explicit design, dependencies, pins, and checks, and how the tracker reviews and hands off that plan.
- [Pull Request Review](pr-review.md) - Review someone else's pull request with read-only lanes pinned to the PR head. Follow optional local checks, independent cross-examination, and an operator-controlled draft handoff.
- [Post-Build Property Guards](property-guards.md) - How spec-guard checks operator-selected known issues with bounded TLA+ models, binds evidence to revisions, and withdraws credit when checks cannot be maintained.
- [Spec Lifecycle](spec-lifecycle.md) - How spec-flow derives the next stage from persisted artifacts and tracker state, briefs the operator, and applies interactive or opt-in automatic checkpoints. Covers resumed runs, unattended build authorization, and optional post-build guards.
- [Runtime Verification Maps](verification-maps.md) - Map plan claims to automated checks, manual receipts, or operator-approved reasons they cannot be proved locally. Distinguish build proof on a merged revision from credit for a reusable feature procedure.
