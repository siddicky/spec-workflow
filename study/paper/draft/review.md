# Hostile review of the draft (as a CCS reviewer)

Verdict on the current text: reject. It is a measurement of one month plus a protocol.
Ordered by strength. "Work answers it?" means more work can remove the objection, not that the result will be favourable.

| # | Objection | Work answers it? |
|---|---|---|
| 1 | The main security claim has no result. No paid episode has run; the one build used a scripted patch and a scripted review. | Yes |
| 2 | "Stale" means a different commit id, not different content or risk. Base merges and clean rebases may be harmless. The headline number cannot be read as a security exposure. | Yes, mostly |
| 3 | Prevalence rests on one month of a lossy source with unknown inclusion. There is no trend and no ground-truth precision. The same-month window drops long-lived pull requests. | Yes, mostly |
| 4 | The free settings may already solve this. The comparison is read from documentation, the platform arm is emulated, and the census does not know which repositories had which settings. | Yes |
| 5 | The mechanism is thin. "One run per commit" is comparing commit ids, which dismiss-stale does. The gate does not check base movement, so it is weaker than up-to-date plus dismiss-stale in that case. In the one build the orchestrator refused without it. | Partly |
| 6 | The threat model assumes away the attacker. The gate believes the harness: a receipt that names B for tests run on A is accepted. Orchestrator state is writable by a same-user process. A later rejection does not undo a valid verdict. | Yes |
| 7 | The experiment's external validity is weak: scripted late events, small agent-written tasks, one model as author and reviewer, stale rates set by the corpus. The 15 to 5 effect assumed for power is unsupported. | Partly |
| 8 | No independent check of anything. The authors build both systems; AI agents wrote the pipeline, the "blind" second labeller, the planted truth, the harness and the text; task sealing is procedural on one shared machine. | Partly |
| 9 | Correction for lost events is ad hoc: first order, assumes independent loss of reviews only, coverage estimated from reviews that have comments, lost pushes leave a third of causes untraced. The self-test only tests the loss model the formula assumes, and even there the formula removes only about 70% of the inflation. | Partly |
| 10 | The receipts section dilutes the paper: known technique, a few test files of the authors' own project, negative net saving, unfinished run. | Yes (cut it, or finish it) |

## What the work is

1. **Results.** Get a spending cap. Freeze the registration with task digests. Run the development episodes that fix the call cost, then the 16-task pilot, recompute power, then the full study in both budget units. Report every assigned episode. Minimum for submission: the full dollar registration.
2. **Content, not ids.** For a random sample of stale merges (a few hundred, stratified by cause), fetch both commits over the REST API. Compare patch identity and trees. Classify: no change to the diff, only base content, tests or docs, source, CI or build files. Report the share with a source or CI change. This needs leave to read public pull requests and, for scale, a token.
3. **Prevalence.** Finish the planned months. Join pull requests across month boundaries. Run the source-overlap comparison. Validate a sample against the REST API and report precision and recall of the stale flag per month.
4. **Settings.** Test each "open" cell on repositories we own. Read public rulesets for sampled repositories and split rates by setting. Replay a subset of episodes on the real platform to check the emulation. Count repeated reviews and CI runs per stale merge prevented.
5. **Mechanism.** State the difference from dismiss-stale precisely (test evidence bound to the commit, independent record, administrators, unprotected branches) and measure each. Add a base-commit binding to the gate, or say plainly that it needs up-to-date as a companion. Pre-register what counts as "explaining" a loss against H. If TG does not beat H, rewrite as a measurement paper about H.
6. **Attacker.** Produce receipts in an isolated runner that checks out the commit itself and signs commit and tree. Move orchestrator state out of agents' reach and test it. Add an arm or an attack suite where the author tries to get a stale or forged record accepted. Ask the gate's developers about reject handling.
7. **Validity.** Add a second model family as reviewer. Draw late-event frequencies from the census causes. Add tasks derived from real pull request histories. Report sensitivity of power to the base rate after the pilot.
8. **Independence.** A human labels a sample without seeing either pipeline. Seal tasks on a machine or account the builders cannot read, and publish digests. Invite an outside rerun.
9. **Loss model.** Calibrate against the overlap months and the REST sample instead of the formula alone. Give bounds under worst-case dependence.
10. **Receipts.** Default: move to an appendix or drop it with the TGR arm unless the finished run shows a positive net saving on at least one external project.

## Smaller points to fix

- The title promises gating results. Change it if the experiment is not run.
- Month-by-month figure has one point; do not submit it like that.
- Agent detection is declared-only, and its method changes in October 2025.
- Agent shares for single agents are dominated by one repository in places; consider dropping the per-agent rows.
- Ethics review is not yet obtained.
- Anonymity: the gate service is public. The described behaviour may let a reviewer find it. Decide how much to say.
- `label.py` gave a slightly different full-month share on a rerun (ties in de-duplication are the likely cause). Make it deterministic before the numbers are frozen.
