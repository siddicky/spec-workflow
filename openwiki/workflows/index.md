# Files

- [Build Evidence and Receipt Credit](build-evidence.md) - Which runtime receipts count toward acceptance, which can settle a finding at a wave gate, and which appear in a build report.
- [Gated Build Waves](build-waves.md) - How Spec Ralph takes an approved plan through environment preflight, isolated worktree lanes, plan-adherence holds, and merged verification to a local branch and a revision-bound proof report.
- [Multi-Repository Builds](multi-repo-builds.md) - How workspace scope controls repo claims, check routing, and test-integrity holds across repositories. Covers recipe preflight, combined deployments, and integration branch handoff.
- [Plan Review and Build Handoff](plan-review.md) - How an approved specification becomes a build plan with explicit design, dependencies, pins, and checks, and how the tracker reviews and hands off that plan.
- [Pull Request Review](pr-review.md) - Review someone else's pull request with read-only lanes pinned to the PR head. Follow optional local checks, independent cross-examination, and an operator-controlled draft handoff.
- [Post-Build Property Guards](property-guards.md) - Check operator-selected known issues after a completed build, compare bounded models with real code, and publish revision-bound guard evidence.
- [Spec Workflow Lifecycle](spec-lifecycle.md) - How spec-flow derives the next stage from persisted artifacts and tracker state, briefs the operator, and applies interactive or opt-in automatic checkpoints. Covers resumed runs, unattended build authorization, and optional post-build guards.
- [Verification Maps and Deployment Checks](verification-maps.md) - Map plan claims to automated checks, manual receipts, or operator-approved reasons they cannot be proved locally. Distinguish build proof on a merged revision from credit for a reusable feature procedure.
