# Files

- [Build Waves, Attestation, and Merge Proof](build-waves.md) - How Spec Ralph takes an approved plan through environment preflight, worktree lanes, independent attestation, and merged verification to a local branch and a revision-bound proof report.
- [Workspace and Multi-Repository Builds](multi-repo-builds.md) - How workspace scope controls repo claims, recipe approval and preflight, check routing, combined deployments, and the handoff of integration branches.
- [Plan Format and Review Cycle](plan-review.md) - How the tracker parses plans into tasks and proof obligations, and how the review ledger, fix evidence, and confirmation rules determine whether a plan is ready for operator approval.
- [Pull Request Review](pr-review.md) - Review someone else's pull request with read-only lanes pinned to the PR head. Follow optional local checks, independent cross-examination, and an operator-controlled draft handoff.
- [Post-Build Property Guards](property-guards.md) - How spec-guard checks operator-selected known issues with bounded TLA+ models, binds evidence to revisions, and withdraws credit when checks cannot be maintained.
- [Spec Lifecycle and Operator Checkpoints](spec-lifecycle.md) - How spec-flow derives the next stage from persisted artifacts and tracker state, briefs the operator, and applies interactive or opt-in automatic checkpoints. Covers resumed runs, unattended build authorization, and optional post-build guards.
- [Verification Maps and Claim Evidence](verification-maps.md) - Distinguish hash-bound feature credit from build proof. Define claim checks, qualify them at the base revision, and trace the receipts used at merge and closure.
