# Hostile review of the draft (as a CCS reviewer)

Verdict on the current text: reject. It is a measurement of two months plus a protocol.
Ordered by strength. Numbers are in the paper (from `gen.py`), not repeated here.

| # | Objection | Answered so far | Still open |
|---|---|---|---|
| 1 | The main security claim has no result. | 16 hidden pilot tasks are written, pass lint, qualify and plan, and are stored encrypted. | No paid episode has run; the one build used a scripted patch and review. Registration, pilot, full study, the other 64 tasks. |
| 2 | "Stale" means a different commit id, not different content or risk. | Stated in the paper. Causes now separate base merges and rebases. | No content was compared. Sample stale merges, fetch both commits, classify what changed. |
| 3 | Prevalence rests on a lossy source; no trend, no ground-truth precision; the same-month window drops long-lived pull requests. | Two complete months. The paper says why they are not a trend (coverage, lost pushes, approval visibility, payload text, agents). Planted repositories check the rules. | 15 months, the source overlap, REST validation, joining across months. |
| 4 | The free settings may already solve this. | Documented behaviour compared. | Nothing tested; settings of sampled repositories unknown; platform arm is emulated. |
| 5 | The mechanism is thin: comparing commit ids is what dismiss-stale does; base movement is not checked; in the one build the orchestrator refused without the gate. | Limits stated. | State and measure the difference from dismiss-stale; bind the base or require up-to-date. |
| 6 | The threat model assumes away the attacker; the gate believes the harness. | Stated, including the accepted false receipt. | A signing runner and a base-branch check now exist as an option and refuse six attacks in unit tests; the key is readable by the same user. Still open: a separate user or machine, state out of agents' reach, an arm that uses it. |
| 7 | External validity of the experiment: scripted late events, small agent-written tasks, one model, assumed effect size. | Limits stated. | Second reviewer model, late-event mix from census causes, real-history tasks, difficulty and base rate from the pilot. |
| 8 | No independent check: authors build both systems and AI agents wrote pipeline, second labeller, planted truth and text. | A blind second labeller and planted repositories agree closely with the pipeline, computed from the files. | Both labellers are AI agents reading the same archive; causes compared on the earlier label set. No human labels, outside rerun or separate machine for the tasks. |
| 9 | The loss correction is ad hoc or rests on independent loss. | Replaced by a stated estimator, unbiased in numerator and denominator under independent loss; random thinning of one September 2025 window recovers the pre-thinning share. | Real loss is bursty and the test does not cover it. Coverage is estimated from reviews with comments. Lost pushes and cause labels are not corrected; no interval on corrected shares. Calibrate against the overlap and a REST sample; bound dependent loss. |
| 10 | The receipts section dilutes the paper. | Moved to a short appendix, marked partial, negative net time saving. | Finish the run or drop it with the TGR arm. It now includes a false accept on a test that looks flaky; examine it. |

## What the work is, in order

1. Get a spending cap, register with task digests, run development episodes, the pilot, then the full study. Report every assigned episode.
2. Compare contents of a sample of stale merges (needs leave to read public pull requests).
3. Finish the planned months, join across month boundaries, compare the two sources, validate against the REST API.
4. Test the "open" settings cells on repositories we own; split rates by setting; measure cost.
5. State and measure the difference from dismiss-stale. If TG does not beat H, rewrite as a measurement paper about H.
6. Harden receipts and state against an adversarial author.
7. Get a human to label a sample blind, and an outside rerun.

## Smaller points to fix

- The title promises gating results. Change it if the experiment is not run.
- Agent detection is declared-only, changes method in October 2025, and branch prefixes give false matches in 2021.
- Per-agent rows are dominated by one repository in places; consider dropping them.
- The month figure was removed; bring one back when there are enough months to be read without suggesting a trend from two points.
- Ethics review is not yet obtained.
- Anonymity: the described behaviour of the gate service may let a reviewer find it.
- Determinism of `label.py`: tie-breaks are now fully ordered; confirm by a repeat run before numbers are frozen.
