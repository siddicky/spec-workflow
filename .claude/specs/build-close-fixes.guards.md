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
  - `QuotesIgnored = "span_fence"`
- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness
- Current result: failed
- Disposition: product defect; next: fix spec build-close-fixes-ki-2 through /spec-flow
- Evidence classes:
  - model checker: violated
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
  - model and code: model not compared with the code
  - mutation: not run
- Date: 2026-12-28
- Binding:
  - build head 3ef722993dc2f9cb53c0901dc8dc593bf14e5038
  - HEAD d1ecabf481c1fb89e923fae43f7ef6a94b12094d
  - model 2affac7a4045a1cbd1ccdd77b61389be6656a3392eefb0ea8b47712cc348f6d7
  - Normal.cfg 405fd8deb429749b986f93b1fa0bcb57bc563851f29bcd4a128f82fe8a22a9e2
  - checker 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 pinned yes tla2tools 1.7.4
  - property 2fc8306815d91e5bca76bf4875e7660a20db06257f1afac657c6c97a53728352
- Negative controls:
  - (none)
- Evidence: build-close-fixes.guards.evidence/KI-2/20261228T140252Z-001
- Coverage:
  - repo synced 3ef72299 HEAD d1ecabf4
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1931 EARLIER_OK_RE current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1936 earlierOksInCodeSpans current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:1944 readEarlierAnswers current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:3630 reviewOfLastIteration current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:3638 clearedByLaterReview current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:3647 openTestFlags current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9151 earlierFlagsToAsk current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9494 record_lane_attest reads the answers current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9648 record_lane_attest stores the answers current
- Review: 3 steps: 3 Real bug (basis judgment), 0 Unverified, 0 Model artifact
  - 1 Ask plugins/spec-workflow/review-tracker/server/impl.mjs:9158 Real bug: A later lane changes the flagged file, so its review is asked about the open flag.
  - 2 Review plugins/spec-workflow/review-tracker/server/impl.mjs:1938 Real bug: The review gives no answer of its own and quotes an OK line in a code span over several lines inside an image description. Only the code spans outside image descriptions are looked at, so the quoted line is stored as the answer OK. The real parser gave the same answer for such a review on 2026-12-28.
  - 3 Land plugins/spec-workflow/review-tracker/server/impl.mjs:3645 Real bug: The lane lands, the stored OK is the newest answer, and the flag is cleared: it holds no clause any more.
  - Not modeled: the operator's accept_test_flags, a lane that landed only through a conflict lane (KI-5), a stray backtick (KI-4), an OK line behind the ATTEST line, a flag that the task's own review answered.
  - Bounds: one flag, up to two later reviews of one lane or of two, any answer, a quote in a code span, a fence, an image description or nowhere, one or two waves.
- Trace:

```
State 1: [Init] quote = <<"none", "none">> /\ own = <<"NONE", "NONE">> /\ stored = <<"NONE", "NONE">> /\ asked = 0 /\ waves = 0 /\ lane = <<"idle", "idle">> ...
State 2: [Ask] asked = 1 /\ lane = <<"asked", "idle">>
State 3: [Review] quote = <<"image", "none">> /\ stored = <<"OK", "NONE">> /\ lane = <<"reviewed", "idle">>
State 4: [Land] waves = 1 /\ lane = <<"landed", "idle">> /\ wave = <<1, 0>>
```
- History: none
<!-- guard:KI-2:end -->

