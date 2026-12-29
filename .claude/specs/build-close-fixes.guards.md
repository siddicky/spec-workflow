# Guards: build-close-fixes
Rules checked after the build closed complete, one section per known issue. Written by the guard stage; each re-run replaces its own section, found by the guard markers around it.

<!-- guard:KI-2:begin -->
## KI-2
- Entry: KI-2
- Property: An earlier test flag is never cleared unless a later review itself answered OK.
- Rule: NoClearWithoutOwnOk: NoClearWithoutOwnOk == Cleared => \E l \in Lanes : lane[l] = "landed" /\ own[l] = "OK"
- Bounds:
  - `CONSTANTS`
  - `MaxReviews = 2`
  - `QuotesIgnored = "all"`
- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness
- Current result: pass
- Disposition: none
- Evidence classes:
  - model checker: model checked
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
  - model and code: model not compared with the code
  - mutation: not run
- Date: 2026-12-28
- Binding:
  - build head e65b2721732e515513833117be0c3deac1ba37ca
  - HEAD e65b2721732e515513833117be0c3deac1ba37ca
  - model 6521f5a2444a4c7308acaa4320ec45c846532cc29f92b16e436072ad834c5a22
  - Normal.cfg daaa85262b83d2303af71234ea3a6931d407a4fc80e650177f29dae5e84ea56d
  - checker 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 pinned yes tla2tools 1.7.4
  - property 7bee0246e4df3b7683ae2cfdcc306555b53ae67523802a7f72c7c3bce194ae4e
- Negative controls:
  - NoClearWithoutOwnOk <- Broken.cfg (constant QuotesIgnored)
- Evidence: build-close-fixes.guards.evidence/KI-2/20261229T022216Z-001
- Coverage:
  - repo synced f2e12a66 HEAD e65b2721
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1909 attesterOwnRows current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1931 EARLIER_OK_RE current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1935 the parser rule that marks an OK line current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1950 earlierOksInText current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1968 readEarlierAnswers current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:3654 reviewOfLastIteration current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:3662 clearedByLaterReview current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:3671 openTestFlags current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9175 earlierFlagsToAsk current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9518 record_lane_attest reads the answers current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9672 record_lane_attest stores the answers current
- History:
  - 20261228T140252Z-001 failed
  - 20261229T021457Z-001 blocked
<!-- guard:KI-2:end -->

