Source head `cc7cd95200`, seed 20261228; 34 commit pairs planned (merge 14, ahead5 7, ahead2 6, ahead10 5, ahead1 2); 138 of 195 test files sampled so far.

| stratum | checks | pairs | files | accepted (valid) | false accepts | 95% upper bound, per check | files with an accept (95% bound per file) | test time skipped | net saving incl. tracing and checks |
|---|---|---|---|---|---|---|---|---|---|
| all | 353 | 34 | 137 | 185 | 0 | 1.6% | 66 (4.4%) | 20.2% | -102.6% |
| sample A: files drawn from HEAD | 220 | 16 | 22 | 136 | 0 | 2.2% | 19 (14.6%) | 20.6% | -92.3% |
| sample B: older pairs, files drawn per pair | 133 | 18 | 115 | 49 | 0 | 5.9% | 47 (6.2%) | 19.7% | -116.5% |
| plugin subtree changed between A and D | 274 | 29 | 131 | 114 | 0 | 2.6% | 57 (5.1%) | 14.3% | -123.5% |
| plugin subtree identical | 79 | 5 | 30 | 71 | 0 | 4.1% | 27 (10.5%) | 42.6% | -24.5% |
| merge pairs (branch head -> merge commit) | 197 | 14 | 22 | 136 | 0 | 2.2% | 19 (14.6%) | 22.4% | -84.2% |
| first-parent pairs (1,2,5,10 ahead) | 156 | 20 | 134 | 49 | 0 | 5.9% | 47 (6.2%) | 17.8% | -123.2% |
| test file mentions time (static match) | 45 | 20 | 10 | 28 | 0 | 10.1% | 7 (34.8%) | 11.6% | -80.8% |
| test file does not mention time | 308 | 34 | 127 | 157 | 0 | 1.9% | 59 (5.0%) | 22.6% | -108.8% |
| recorded run passed | 283 | 34 | 110 | 153 | 0 | 1.9% | 57 (5.1%) | 22.7% | -118.6% |
| recorded run failed | 70 | 30 | 28 | 32 | 0 | 8.9% | 9 (28.3%) | 17.1% | -83.0% |

- Mismatches: 0, of which 0 look flaky on repetition.
- Without the lockfile pin (7 extra accepts, each re-run): 0 mismatches.
- Pairs where no test file existed at both ends are absent from the table. 497 (pair, file) combinations skipped for that reason; 0 harness errors; 11 skipped after a file timed out twice (twin-iteration.test.mjs).
- Tracing overhead, 156 back-to-back runs: median ratio 1.71, total-time ratio 2.71, max 27.50. Traced and untraced outcome differed in 5.
- Check time: median 38 ms.
- Files never reusable (at any recorded commit): 21 of 138 had at least one refused receipt.
  - unknown: 16 receipts, 5 files
  - reads git state: 15 receipts, 8 files
  - writes into the checkout: 7 receipts, 6 files
  - run timed out or was killed: 4 receipts, 2 files
  - uses the external network: 1 receipts, 1 files
  - twin-iteration.test.mjs: run timed out or was killed
  - mutation-review-profile-fallback-repro.test.mjs: reads git state
  - handover-guards.test.mjs: unknown: syscall sendfile
  - environment-import-unrelated-secret-stat.test.mjs: writes into the checkout: .secret-stat-pvX5EG
  - build-loop-accept.test.mjs: unknown: unparsed: 4833  newfstatat(AT_FDCWD<<sandbox>/tmp/rt-accept-1LZvoy/b10/repo>, "/tmp
  - verification-map-ps-service-filter.test.mjs: writes into the checkout: .vmap-ps-service-GTo28A
  - zero-test-property.test.mjs: uses the external network
  - verification-map-missing-source-valid.test.mjs: reads git state
  - environment-import-nested-shared-exclude.test.mjs: writes into the checkout: rt-nested-exclude-a4C9DY
  - guard-record-replay-locked.test.mjs: writes into the checkout: .guard-replay-locked-fiHvXh
  - verification-merge-refused-signatures.test.mjs: writes into the checkout: .rt-merge-refused-4mA2pd
  - study-cli.test.mjs: reads git state
  - guard-record-overlapping-markers.test.mjs: writes into the checkout: .guard-overlapping-markers-K00RjU
  - guided-compare-scoring.test.mjs: reads git state
  - verification-live-script.test.mjs: unknown: syscall sendfile
  - guided-compare.test.mjs: reads git state
  - verification-quoted-assignment.test.mjs: reads git state
  - verification-map-source-path-file-errors.test.mjs: reads git state
  - mutants-child-mode.test.mjs: unknown: syscall sendfile
  - verification-escaped-prose-ticks.test.mjs: reads git state
  - guard-record-model-snapshot-blocked-cleanup.test.mjs: unknown: syscall sendfile
- Files with a failing recorded run inside the sandbox: 29 (mutation-review.test.mjs, twin-iteration.test.mjs, replay-verdict.test.mjs, guard-replay.test.mjs, handover-guards.test.mjs, mutation-verdicts.test.mjs, oracle-headings.test.mjs, guard-record-model-snapshot-publication-order.test.mjs, preflight-policy.test.mjs, build-loop-accept.test.mjs, approved-deployment-saved-duplicate-alias.test.mjs, build-loop-e2e.test.mjs, lane-mcp.test.mjs, approved-deployment-workspace-union.test.mjs, s08-oracles.test.mjs, approved-deployment-existing-workspace.test.mjs, proof-report.test.mjs, verification-live-script.test.mjs, monotonic-review-tracker.test.mjs, verification-deferred-lifecycle.test.mjs, reattest-carried-finding-receipt.test.mjs, study-pin-expected-failure.test.mjs, reach-field.test.mjs, visual-terra-routing.test.mjs, builds-on.test.mjs, reach-disagreement.test.mjs, impl-seq-server-exit-replay.test.mjs, tlc-check-long-tmp.test.mjs, auto-specflow.test.mjs).

Why invalid (first difference):

- repo: 74
- not reusable: 44
- repo+pinned: 29
- pinned+repo: 10
- pinned: 7
- repo+listing+pinned: 2
- repo+listing: 1
- listing+repo: 1

Most frequent first differing path:

- `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`: 48
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: 22
- `plugins/spec-workflow/review-tracker/server/package-lock.json`: 17
- `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`: 9
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`: 4
- `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`: 4
- `plugins/spec-workflow/skills/spec-guard/scripts/replay-trace.mjs`: 3
- `plugins/spec-workflow/skills/spec-guard/scripts/mutation-judge.mjs`: 3
