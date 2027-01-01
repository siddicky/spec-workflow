# Files

- [Build evidence and ship records](build-evidence.md) - How contracts and checks become revision-bound evidence in the build report, and how the tracker records a separate operator decision about opening a pull request.
- [Build waves and close gates](build-waves.md) - How Spec Ralph takes an approved plan through environment preflight, isolated worktree lanes, plan-adherence holds, and merged verification to a local branch and a revision-bound proof report.
- [Multi-repository builds](multi-repo-builds.md) - How workspace scope controls repo claims, check routing, and test-integrity holds across repositories. Covers recipe preflight, combined deployments, and integration branch handoff.
- [Plan authoring and review gates](plan-review.md) - How an approved specification becomes a build plan with explicit design, dependencies, pins, and checks, and how the tracker reviews and hands off that plan.
- [Pull request review and fix rounds](pr-review.md) - Review another author's PR at a pinned head and hand off a draft, or route findings on your own PR into a spec with a pinned branch, base commit, and failing tests.
- [Post-Build Property Guards](property-guards.md) - Check operator-selected known issues after a completed build, compare bounded models with real code, and publish revision-bound guard evidence.
- [Spec lifecycle and operator checkpoints](spec-lifecycle.md) - How spec-flow derives the next stage from persisted artifacts and tracker state, briefs the operator, and applies interactive or opt-in automatic checkpoints. Covers resumed runs, unattended build authorization, and optional post-build guards.
- [Verification maps and runtime coverage](verification-maps.md) - Turn approved plan claims into automatic checks, manual receipts, or operator-approved exceptions. Distinguish planning inputs and merged build proof from credit for a reusable feature procedure.
