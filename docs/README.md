# spec-workflow documentation

- [Getting started](getting-started.md): install, requirements, a first run, where state lives, common problems.
- [How it works](how-it-works.md): the stages, lanes, plan review, build waves, how checks are kept honest, the tracker server, safety.
- [Spec and plan format](plan-format.md): every section of a spec and a plan, and what each stage does with it.
- [Multi-repo builds](multi-repo.md): workspaces, multi-repo plans, per-repo branches, cross-repo failure tracing.
- [Red-first tests](red-first.md): the experimental tests-first phase, the evidence so far, and the validation kit.
- [Reliability contracts](reliability.md): structured review reconciliation, check receipts, baselines and recovery.
- [Experiments](experiments.md): capture, matched assignment, blinded evaluation and opt-in policies.
- [Development](development.md): repository layout, running the tests, conventions.

Elsewhere in the repository:

- Release notes: [`plugins/spec-workflow/README.md`](../plugins/spec-workflow/README.md)
- Known gaps: [`KNOWN-ISSUES.md`](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md)
- Tracker server reference: [`review-tracker/README.md`](../plugins/spec-workflow/review-tracker/README.md)
- The skills themselves, which are the precise source for each stage: [`plugins/spec-workflow/skills/`](../plugins/spec-workflow/skills/)
