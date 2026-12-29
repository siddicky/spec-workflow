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
- Current result: blocked
- Reason: property changed; not approved: the description; bounds changed; not approved: QuotesIgnored "span_fence" -> "all" (approve with --approve-property bfd8fd9d5154ba85ae7398a71d8f49db002911d892adb8b200d40242a493e4f0)
- Disposition: none
- Evidence classes:
  - model checker: blocked
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
  - model and code: model not compared with the code
  - mutation: not run
- Date: 2026-12-28
- Binding:
  - build head f2e12a666387535520df29a34db5256f94356827
  - HEAD f2e12a666387535520df29a34db5256f94356827
  - model 6521f5a2444a4c7308acaa4320ec45c846532cc29f92b16e436072ad834c5a22
  - Normal.cfg daaa85262b83d2303af71234ea3a6931d407a4fc80e650177f29dae5e84ea56d
  - checker none pinned no tla2tools unknown
  - property 7bee0246e4df3b7683ae2cfdcc306555b53ae67523802a7f72c7c3bce194ae4e
- Negative controls:
  - (none)
- Evidence: build-close-fixes.guards.evidence/KI-2/20261229T021457Z-001
- Coverage:
  - repo synced f2e12a66 HEAD f2e12a66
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
<!-- guard:KI-2:end -->

