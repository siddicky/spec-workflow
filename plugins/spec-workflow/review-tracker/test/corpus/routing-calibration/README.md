# Routing calibration snapshots

Four tracker snapshots, taken on 2026-12-05, of the two builds that ran live under `routing-policy-v1`:

| file | run |
|---|---|
| `osa-impl.json` | the osa-hash-mvp build (implement run), 56 + 3 decisions at the time of the snapshot |
| `osa-gate.json` | that build's gate run |
| `preflight-impl.json` | the preflight-lifecycle build |
| `preflight-gate.json` | that build's gate run |

95 decisions in all, 40 of them first-iteration (iteration 1 of an executor or attester, cycle 1 of a gate lane). Each file is a tracker reduced to its `routing` section by `node bin/routing.mjs snapshot <tracker.json>`: the decisions keep their answers, facts, trace, tiers and the digest of their state, and the `state` text (step and diff excerpts) is removed. The live trackers keep growing, so nothing reads them: `test/routing-derive.test.mjs` replays these files and derives the policy-v2 constants from them.

To take a new snapshot, run the same command on the trackers and change the counts in that test. A number in it that moves is the point of the test.

What the snapshot cannot say: all 95 decisions come from two compliance-heavy builds, and a decision made at a cheaper tier has no outcome here. Replay shows what a policy would have routed, not that the cheaper tier would have passed review.
