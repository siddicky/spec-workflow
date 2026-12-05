# Routing calibration, 2026-12-05

**The labels are derived by rule, not operator labels.** Each item's label comes from its own iteration's attestation verdict and diffstat (PD-9: PARTIAL or NOT-FIXED = high; FIXED on the lane's first attested iteration with a tests/docs-only or at most 50-line diff = quick; any other FIXED = standard). Agreement with them measures how close the router is to that rule, not to an operator's judgement.

Question set `routing-v1`, policy `routing-policy-v1`, model `jev-1.13.0`, 31 fixture items, 0 requests, 31 answered from the cache, 60641 input / 2418 output tokens.

## Agreement

- tier_agreement: **19/31** (0.613): items whose routed tier equals the derived label, of the items that got a routed tier.
- quick_before_defect: **0**: items routed `quick` whose attestation was PARTIAL or NOT-FIXED.
- unrouted: 0 (none); they are outside the table below.

## Confusion (label by routed tier)

| label \ routed | quick | standard | high |
|---|---|---|---|
| quick | 0 | 0 | 3 |
| standard | 0 | 0 | 9 |
| high | 0 | 0 | 19 |

