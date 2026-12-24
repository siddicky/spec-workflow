---
type: testing guide
title: Tracker and Plugin Test Suite
description: Choose focused regressions for skill instructions, release packaging, lane holds, gates, and runtime proof. Distinguish offline fixture coverage from checks that need an installed CLI or live services.
tags: [testing, release-contracts, review-tracker, orca, performance]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-24T22:24:01.872Z
sources:
  - id: openwiki-source-8e7150eb410f39fb723ea62d
    resource: repo://.agents/plugins/marketplace.json
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-0d977756c896709c0badaae1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-workspace-review-hash.test.mjs
  - id: openwiki-source-605e254ad7fab76e8d564446
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs
  - id: openwiki-source-d111486d276b1b73648ba7ce
    resource: repo://plugins/spec-workflow/review-tracker/test/bench/explore-bench.mjs
  - id: openwiki-source-0ec6fb6a20489c7fc507e9a7
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs
  - id: openwiki-source-ea528ad27affa468ffcbf1ff
    resource: repo://plugins/spec-workflow/review-tracker/test/builds-on.test.mjs
  - id: openwiki-source-c7a86f8c6bbf9836d5abd95c
    resource: repo://plugins/spec-workflow/review-tracker/test/clean-controls.test.mjs
  - id: openwiki-source-d0f3cb286fb4dd0f0357707b
    resource: repo://plugins/spec-workflow/review-tracker/test/codex-plugin.test.mjs
  - id: openwiki-source-f4c3230a21a629cd99375291
    resource: repo://plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs
  - id: openwiki-source-27c5227e791aea95da0dc9d4
    resource: repo://plugins/spec-workflow/review-tracker/test/conformance-report.test.mjs
  - id: openwiki-source-348929899511cf1b9dd24937
    resource: repo://plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs
  - id: openwiki-source-2b73277f46a9c312a9428270
    resource: repo://plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs
  - id: openwiki-source-71911624eb5fa76ce81f9b92
    resource: repo://plugins/spec-workflow/review-tracker/test/create-run-workspace-runtime-repo.test.mjs
  - id: openwiki-source-e8a4a00c23133d182ee3d787
    resource: repo://plugins/spec-workflow/review-tracker/test/dec15-regressions.test.mjs
  - id: openwiki-source-a39c7d5805b9542a7e178e01
    resource: repo://plugins/spec-workflow/review-tracker/test/default-node.txt
  - id: openwiki-source-73b67a6e3c2afb3d5c13d2a9
    resource: repo://plugins/spec-workflow/review-tracker/test/deployment-snapshot-recipe-files.test.mjs
  - id: openwiki-source-66498998e7dd6b432c3ff82c
    resource: repo://plugins/spec-workflow/review-tracker/test/dispatch-filter.test.mjs
  - id: openwiki-source-9f5e78eea8f3cc60012380f9
    resource: repo://plugins/spec-workflow/review-tracker/test/dispatch.mjs
  - id: openwiki-source-10b3d280ad4105662b38982f
    resource: repo://plugins/spec-workflow/review-tracker/test/docs-research-contract.test.mjs
  - id: openwiki-source-9f1851ba66a05bb4dbd928d4
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-cleanup-failure.test.mjs
  - id: openwiki-source-039c240340145cf189e8d6ee
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-direct-stop-retry.test.mjs
  - id: openwiki-source-e36eca066bfa699c6ef6f886
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-stop-retry.test.mjs
  - id: openwiki-source-ce4d663f000b20039654a310
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-approval-exact-input.test.mjs
  - id: openwiki-source-07504d716f548409b0b993dd
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-approval-update.test.mjs
  - id: openwiki-source-cbb86eef78984002a0315209
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
  - id: openwiki-source-686b584176e27c42c6ccdde8
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-host-mounts-build.test.mjs
  - id: openwiki-source-84210b604dd07a1d963145fe
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-secret-env-file-symlink.test.mjs
  - id: openwiki-source-69e7c164ca116ce427fc07c4
    resource: repo://plugins/spec-workflow/review-tracker/test/environment.test.mjs
  - id: openwiki-source-97f151b3bf7c25d187ce48a7
    resource: repo://plugins/spec-workflow/review-tracker/test/evidence-docs.test.mjs
  - id: openwiki-source-3ee8cb5d97860ec4e808f57a
    resource: repo://plugins/spec-workflow/review-tracker/test/evidence-retry-reverted-dependency.test.mjs
  - id: openwiki-source-f80439c55e4a0d2699180a7b
    resource: repo://plugins/spec-workflow/review-tracker/test/executor-failed-iteration.test.mjs
  - id: openwiki-source-c7f2cdac4ef9e5dc22766b9e
    resource: repo://plugins/spec-workflow/review-tracker/test/experiment-export-pieces.test.mjs
  - id: openwiki-source-a03151b678f5b6dadc99332d
    resource: repo://plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs
  - id: openwiki-source-3634d5793e19f2531f595799
    resource: repo://plugins/spec-workflow/review-tracker/test/finding-replacement-receipts.test.mjs
  - id: openwiki-source-08ff2df1feefd2df4647ec64
    resource: repo://plugins/spec-workflow/review-tracker/test/flagged-check-folder-context.test.mjs
  - id: openwiki-source-98f59f458c0e95498106c89f
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-stage-rooted-output-pin.test.mjs
  - id: openwiki-source-eadd9c92e7eb19f6685e4b1f
    resource: repo://plugins/spec-workflow/review-tracker/test/guided-compare-exposure.test.mjs
  - id: openwiki-source-00e8d0d3b271a7cfdaff0b33
    resource: repo://plugins/spec-workflow/review-tracker/test/heavy-node.txt
  - id: openwiki-source-6bd76bf016bcabbcf9f79381
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/contract-fixture.mjs
  - id: openwiki-source-f32183ef284aef4d45032660
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/ordinary-cache.mjs
  - id: openwiki-source-66b9244445d6e7045eb0af7a
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs
  - id: openwiki-source-991416edd6ae75db0a75d0ea
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/realign.mjs
  - id: openwiki-source-ae630a431ea4b16761861879
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/repro-build.mjs
  - id: openwiki-source-50ac41f667583ca51d396b05
    resource: repo://plugins/spec-workflow/review-tracker/test/impl-seq.mjs
  - id: openwiki-source-456b18831a25ae38ec5538c7
    resource: repo://plugins/spec-workflow/review-tracker/test/ki20-ac2.test.mjs
  - id: openwiki-source-e896d4d70e023a124f48bf08
    resource: repo://plugins/spec-workflow/review-tracker/test/launcher.sh
  - id: openwiki-source-087f024e84715ebe4b47c86e
    resource: repo://plugins/spec-workflow/review-tracker/test/legacy-server.mjs
  - id: openwiki-source-18b49af841243baa5e94210c
    resource: repo://plugins/spec-workflow/review-tracker/test/masked-failure-titles.test.mjs
  - id: openwiki-source-7ea9c79f8e015f6c2e84b414
    resource: repo://plugins/spec-workflow/review-tracker/test/monotonic-impl-convergence.test.mjs
  - id: openwiki-source-dc9c72142bc28d2561905450
    resource: repo://plugins/spec-workflow/review-tracker/test/monotonic-impl-fixlock.test.mjs
  - id: openwiki-source-1861a7d7b874a9353e81c1e3
    resource: repo://plugins/spec-workflow/review-tracker/test/mutants-run.mjs
  - id: openwiki-source-8109aa153be36f59790ef623
    resource: repo://plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs
  - id: openwiki-source-64a4b52e82f83b45a147a5a1
    resource: repo://plugins/spec-workflow/review-tracker/test/node-tests.sh
  - id: openwiki-source-f800440e0f41f4ce2c35cf79
    resource: repo://plugins/spec-workflow/review-tracker/test/oracle-section-lines.test.mjs
  - id: openwiki-source-341715b3721bee3383b36db2
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack-snapshot-services.test.mjs
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-33c2a324a45c2423a3bfbf28
    resource: repo://plugins/spec-workflow/review-tracker/test/orchestration.mjs
  - id: openwiki-source-f9a9a37f016cf0c6c13b24eb
    resource: repo://plugins/spec-workflow/review-tracker/test/ordinary-suite.sh
  - id: openwiki-source-a748d529b08b83fc73a3676c
    resource: repo://plugins/spec-workflow/review-tracker/test/package-lock.json
  - id: openwiki-source-69948ecbaa6ac7116142dd12
    resource: repo://plugins/spec-workflow/review-tracker/test/package.json
  - id: openwiki-source-747d933d6f9c0f9f40f6b1cd
    resource: repo://plugins/spec-workflow/review-tracker/test/perf-impl-status.test.mjs
  - id: openwiki-source-b20ff8ca178c579701a98b3a
    resource: repo://plugins/spec-workflow/review-tracker/test/perf-lane-iter-check-inputs.test.mjs
  - id: openwiki-source-05d4f3d7a0c822c56df060b5
    resource: repo://plugins/spec-workflow/review-tracker/test/perf-vmap-feature-status.test.mjs
  - id: openwiki-source-bf3a45e7ac00ba10a9c09ad7
    resource: repo://plugins/spec-workflow/review-tracker/test/perf-vmap-status-executions.test.mjs
  - id: openwiki-source-4acf18a832cbe51321d8aac1
    resource: repo://plugins/spec-workflow/review-tracker/test/pinned-verdict-citation.test.mjs
  - id: openwiki-source-413f5baab18294cafd80e713
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs
  - id: openwiki-source-a25f760e1cf19ab6062e0d23
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-docs.test.mjs
  - id: openwiki-source-386a25964dd0a862a2a495a1
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-edge-notes.test.mjs
  - id: openwiki-source-ac1a3bacad6ffd49811950fc
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs
  - id: openwiki-source-21827d0fd8c9bf6153b336e6
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs
  - id: openwiki-source-5bff1f4a446780428253b987
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs
  - id: openwiki-source-3e57ba38bbb7b26e488fb47f
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-builds-on-approval-pin.test.mjs
  - id: openwiki-source-726ff348a061c998c99e61d3
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-text-attest.test.mjs
  - id: openwiki-source-2af751ec97abca133374c467
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs
  - id: openwiki-source-4461e440bc06bcb3f97c7309
    resource: repo://plugins/spec-workflow/review-tracker/test/preflight-checkout-copy.test.mjs
  - id: openwiki-source-81a122f98d8c038167e33c1a
    resource: repo://plugins/spec-workflow/review-tracker/test/preflight-deferral-probe.test.mjs
  - id: openwiki-source-d6b02701dfd216b49a020655
    resource: repo://plugins/spec-workflow/review-tracker/test/project-state-gate-deletion.test.mjs
  - id: openwiki-source-a013ab626b658be44cc0c0a2
    resource: repo://plugins/spec-workflow/review-tracker/test/proof-report.test.mjs
  - id: openwiki-source-271422573082af3789cea4ec
    resource: repo://plugins/spec-workflow/review-tracker/test/property-manual-verification-prose.test.mjs
  - id: openwiki-source-65acea8be692ee9cae7e02b2
    resource: repo://plugins/spec-workflow/review-tracker/test/property-pin-prose-scope.test.mjs
  - id: openwiki-source-7ba7409729c2f116d763a29c
    resource: repo://plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs
  - id: openwiki-source-6a14de18ad39e16e617b740f
    resource: repo://plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs
  - id: openwiki-source-7ed42e1d9ce646b6b1be4455
    resource: repo://plugins/spec-workflow/review-tracker/test/release.test.mjs
  - id: openwiki-source-6ac6b579ec2963027007b41d
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs
  - id: openwiki-source-09aa600086546941a265573d
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs
  - id: openwiki-source-fa43af1841cf58f93d3fc37b
    resource: repo://plugins/spec-workflow/review-tracker/test/review-clause-steps.test.mjs
  - id: openwiki-source-b14feb4ddb8012e4183556b3
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-attestation-stamps.test.mjs
  - id: openwiki-source-be5505f7f55089f718f24f4c
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-policy-creation.test.mjs
  - id: openwiki-source-1675f1256afa08d06fc4cf13
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-recovered-attestation-tier-floor.test.mjs
  - id: openwiki-source-1add377712001601cf06e9fd
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-replay-reasons.test.mjs
  - id: openwiki-source-93ec1b47c5ad38aaea4556f4
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-persist.zsh
  - id: openwiki-source-60e77c0d9d8d73203399d033
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-shard.zsh
  - id: openwiki-source-cb3055454b8d4dd00fe13ef6
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all-selftest.sh
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-c38288e5129ee5cd4be7a080
    resource: repo://plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs
  - id: openwiki-source-6a1304fed1a89be37e1e11ff
    resource: repo://plugins/spec-workflow/review-tracker/test/skill-text.test.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
  - id: openwiki-source-8f3b4a9e41433230cbe21e78
    resource: repo://plugins/spec-workflow/review-tracker/test/strict-test-checks.test.mjs
  - id: openwiki-source-ac4db145dc682f046f4d0b8c
    resource: repo://plugins/spec-workflow/review-tracker/test/study-bidirectional-witnesses.test.mjs
  - id: openwiki-source-b782868159ea72abae68e92a
    resource: repo://plugins/spec-workflow/review-tracker/test/study-exposure.test.mjs
  - id: openwiki-source-a2984c340c2857d20dbb9280
    resource: repo://plugins/spec-workflow/review-tracker/test/study-qualification.test.mjs
  - id: openwiki-source-ad4535b5b5550afcfb69349e
    resource: repo://plugins/spec-workflow/review-tracker/test/study-reviewer-funnel.test.mjs
  - id: openwiki-source-4ae95904e9053bead22ac861
    resource: repo://plugins/spec-workflow/review-tracker/test/study-sources-registry.test.mjs
  - id: openwiki-source-c58419af1d043063d90965d5
    resource: repo://plugins/spec-workflow/review-tracker/test/study-treatment-identity.test.mjs
  - id: openwiki-source-4090646be7d9c0a50b3633d5
    resource: repo://plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs
  - id: openwiki-source-408ad654b07714433fba8689
    resource: repo://plugins/spec-workflow/review-tracker/test/test-dispatch.sh
  - id: openwiki-source-bd28943f63536f1f6ffc42cf
    resource: repo://plugins/spec-workflow/review-tracker/test/test-gate-model.sh
  - id: openwiki-source-85295bb28acca81888cb0d8b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-impl-seq.sh
  - id: openwiki-source-9474c9489b3ec9d9accf978a
    resource: repo://plugins/spec-workflow/review-tracker/test/test-orchestration.sh
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-433eab39d8ea9e5e7212c384
    resource: repo://plugins/spec-workflow/review-tracker/test/test-runners.sh
  - id: openwiki-source-4432b2db8a55ee61297596e8
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workflow-preflight.sh
  - id: openwiki-source-183506df03d580fe097703fa
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-live.sh
  - id: openwiki-source-3549b28bc5f53ad701339dd8
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-property-preflight.test.mjs
  - id: openwiki-source-c5c65bf0fc2a321cfeaaa9b9
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs
  - id: openwiki-source-a2da21f2c743b1a3bf30354a
    resource: repo://plugins/spec-workflow/review-tracker/test/vitest-skipped-file-credit.test.mjs
  - id: openwiki-source-d540357698bc4fb1742df1a7
    resource: repo://plugins/spec-workflow/review-tracker/test/workflow-preflight.mjs
  - id: openwiki-source-42413c42bb921c514a2b73df
    resource: repo://plugins/spec-workflow/review-tracker/test/workspace-info-concurrent-status.test.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-24T22:24:01.872Z" }
---

# Tracker and Plugin Test Suite

Start with the boundary that changed. A parser or refusal test can prove a specific rule; it cannot prove that MCP exposes it correctly or that a runner executes it. Add a broader test when the change crosses one of those boundaries. The lifecycle decisions belong in the tracker and deterministic runners, not just in skill instructions. See the [tracker runtime](../architecture/tracker-runtime.md) for those ownership boundaries.

## Pick the smallest meaningful test

| If you changed… | Start here and check… |
|---|---|
| Plan parsing, path grounding, or edit scope | [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) checks the step's own repo at the base commit and files declared by direct or transitive dependencies. A missing `Builds on:` line warns; an invalid citation is a problem. A shared citation alone does not serialize routing. [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) checks the other half: a read-only citation, including a continuation, does not exempt edits to a protected file or check script. |
| Property-check scope | [`no-property-pins.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs) checks that new builds refuse property markers, `## Property files`, or runnable TLC checks and point to `spec-guard`; it also checks that an unstamped historical run with pins can resume. For false positives in prose use the `property-*-prose.test.mjs` regressions; for guard recording use [`spec-guard.test.mjs`](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs) with its fake checker. |
| Recipe validation, approval, creation, or preflight | Use the focused environment tests below to distinguish the drafted recipe, terminal approval, and build preflight. Call `create_impl_run` directly for a creation refusal (`creation-gate*.test.mjs`). For successful new-rules builds use the [realign helper](../../plugins/spec-workflow/review-tracker/test/helpers/realign.mjs): it provides temporary Git repos, plan and recipe writers, and a fake-Docker preflight that must return `ready: true` before creation. Empty environment rows do not make a refusal a pass. |
| Verification-map credit | [`verification-map-credit.test.mjs`](../../plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs) distinguishes passing execution from credit: a draft requires a passing run with explicit approval using the current feature hash prefix. Failures, incomplete cleanup, and mid-run map edits yield no credit; editing a feature, its procedure or a helper invalidates that feature without changing another feature's credit. See [Verification Maps](../workflows/verification-maps.md). |
| Deployment provenance or gate inheritance | [`approved-deployments.test.mjs`](../../plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs) covers rejecting alternative Compose sources when a recipe is approved, workspace recipe union, unhealthy-start cleanup, and close refusing missing or wrong recipe hashes. [`approved-deployment-gate-run.test.mjs`](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs) checks that a rules-2 gate uses the build's pinned recipe and that editing or reapproving different content causes the same refusal as the parent build, before Docker runs. |
| Report output or merge check accounting | [`proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) pins the opening `## Proof` table: plan order, receipt and revision from the **last** merge, workspace heads, `Not shown locally` reasons, and missing proof after an abort. [`repro-merge-strict.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs) checks that a reproduction sharing an acceptance check's command marks every matching row `require_ran` while preserving its criterion and carrying reproduction IDs. Exit zero with only a Node file-level TAP entry following `1..0` is not a pass; a real executed test is. Use [`test-repro-handoff.sh`](../../plugins/spec-workflow/review-tracker/test/test-repro-handoff.sh) for the broader finding-to-test handoff. |
| Legal transitions, ordering, or recovery | [`test-impl-seq.sh`](../../plugins/spec-workflow/review-tracker/test/test-impl-seq.sh) runs seeded build sequences in memory, then samples the same driver through a real server. It checks invariants after every call, preservation of authoritative state on refusal, and that issuing `impl_status.next[0]` can drive a run to `complete` or `wave_cap`. [`test-gate-model.sh`](../../plugins/spec-workflow/review-tracker/test/test-gate-model.sh) varies review arrival order and checks generated transitions against the expected hold state and `next_action`. For targeted fault injection and retries start with [`test-reliability.sh`](../../plugins/spec-workflow/review-tracker/test/test-reliability.sh). |
| Orchestration prompts, pause, or timing | [`test-orchestration.sh`](../../plugins/spec-workflow/review-tracker/test/test-orchestration.sh) locates [`orchestration.mjs`](../../plugins/spec-workflow/review-tracker/test/orchestration.mjs) via `RT_TD` or the wrapper's directory, runs it without forwarding arguments, and leaves the pass/fail summary to Node. It calls real handlers against legacy builds with hand-written worker output, not live lanes. It tests defect streaks across lanes, replan in status and prompts, optional `PRIOR` lines, ready-time accounting, assignment refusal while paused (recording still works), mechanical `next_actions` and their replan hold, the unattended flag, and older trackers without those fields. To select by name, pass a regex as the first argument to `node …/orchestration.mjs` itself and verify a positive pass count. |
| Runner execution, MCP, or startup | [`test-runners.sh`](../../plugins/spec-workflow/review-tracker/test/test-runners.sh) exercises the real lane and merge runners in real Git repos with a fake executor. For on-the-wire tool contracts use the shell suites: their [persistent harness](../../plugins/spec-workflow/review-tracker/test/rt-persist.zsh) sends JSON-RPC over stdio. By contrast, in-process tests set `REVIEW_TRACKER_NO_STDIO=1` before import and call `tools[name].run(args)` directly. Use the `launcher` or `state-dir` shard if the change is to startup or state location. |

For **unattended dispatch**, use `RT_ONLY=dispatch zsh plugins/spec-workflow/review-tracker/test/run-all.sh` or the `--integration` tier. Unlike the in-process orchestration fixture, [`dispatch.mjs`](../../plugins/spec-workflow/review-tracker/test/dispatch.mjs) starts the dispatcher as a subprocess and uses a real MCP stdio server, lane runner, and merge runner. It tests whether dispatch waits for or records an existing worker instead of launching a duplicate, and checks the lock, log, stop file, and exit codes. For decision handoff, compare `--no-decider` stopping at a gate or replan with a scripted decider resolving the decision and letting dispatch continue. Pauses and revoked authorization still stop dispatch; two sessions that leave the same decision pending pause the run. The builds use legacy rules and the executor, attester, and decider are fakes. If Claude is installed, only its `--help` is consulted for the flag contract; no model session runs.

For the underlying rules, see [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Recovery](../operations/recovery.md).

### Environment checks: draft, approval, and build readiness

- **Draft validation:** [`environment-check.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs) calls the `check-environment.mjs` entrypoint function in-process, capturing JSON and using fake Docker. Static mode accepts a valid unapproved recipe and runs Compose `config` on a snapshot, but neither runs recipe setup nor starts containers. The tests distinguish deploy-time model refusals, unresolved `${...}`, a HEAD that isn't the base tip, and workspace name collisions from warnings for tracked changes or an image-only listed service. They also check the workspace hash and recipe lookup from a linked worktree.
- **Trial:** The same file verifies that a wrong `--expect` or an invalid draft prevents setup. With the expected hash, the trial runs host setup and tool checks and starts and stops one simulated deployment, writing neither approval nor a preflight pass. It also reruns successful setup commands in the same worktree: lane retries can encounter files left by the first attempt. The fixture checks for a passing `setup_rerun` row and uses a plain `mkdir` as a negative control: the first run passes, the second fails with a repeatability diagnostic, and `--approve` records nothing. This checks that setup can run twice, not that both runs produce byte-identical output. A successful trial is not build readiness.
- **Trial approval:** `--trial --expect … --approve` records the trialled hash and excludes `.spec-ralph/`, but still writes no build preflight pass. The tests refuse failed setup, tool, or service checks, a tracked recipe, and edits during the trial. A workspace with a failing repo approves neither in the fixture; once both pass, both approvals appear.
- **Terminal approval and recipe loading:** [`environment.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment.test.mjs) checks byte-level hashes, non-terminal or wrong input, invalid recipes, Git exclusions, workspace path rebasing and union hashes, and absence of approval fields in MCP tool schemas. The narrower [`environment-approval-exact-input.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-approval-exact-input.test.mjs) and [`environment-approval-update.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-approval-update.test.mjs) rule out padded hash input and approval of bytes changed after the prompt. For path validation, use the closest targeted fixture; for example, [`environment-secret-env-file-symlink.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-secret-env-file-symlink.test.mjs) proves that a Compose `env_file` referring to a declared secret is refused even via a symlink.
- **Build preflight:** `env-preflight*.test.mjs` exercise the fake-Docker preflight items, the separate pass record, and cleanup or retry. [`env-preflight-direct-stop-retry.test.mjs`](../../plugins/spec-workflow/review-tracker/test/env-preflight-direct-stop-retry.test.mjs) imports a temporary copy of the server with stdio disabled and no `REVIEW_TRACKER_STATE_DIR` override. It sets `XDG_STATE_HOME` to a private directory so it exercises default state-directory resolution without touching user state. A failed Compose `down` marks the stop item failed and leaves `ready: false`, but returns `run_id` and `deployment_id`. After clearing the injected failure, the test passes those IDs to `stop_deployment`, reads back `stopped` through `get_deployment_status`, and checks that Docker saw exactly two `down` calls.

For **Verification readiness**, [`preflight-checkout-copy.test.mjs`](../../plugins/spec-workflow/review-tracker/test/preflight-checkout-copy.test.mjs) distinguishes an existing red check (`baseline-captured`) from a script present only as an untracked draft. The latter is `deferred` on its producing task and never executed in preflight, even though preflight can return `ready: true`. Use [`preflight-deferral-probe.test.mjs`](../../plugins/spec-workflow/review-tracker/test/preflight-deferral-probe.test.mjs) for explicit `after step` dependencies, executability probes on scripts that do exist at base, and refusal of unknown step references.

For **deployment snapshot contents**, [`deployment-snapshot-recipe-files.test.mjs`](../../plugins/spec-workflow/review-tracker/test/deployment-snapshot-recipe-files.test.mjs) runs commands inside the snapshot directory through a Docker shim. It checks that approved setup output can be used in the deployed tree without copying unrelated ignored files or leaking declared secrets into the snapshot, receipts, logs, or state. This tests the file boundary, not container behavior. For workspace review deployments, [`approved-deployment-workspace-review-hash.test.mjs`](../../plugins/spec-workflow/review-tracker/test/approved-deployment-workspace-review-hash.test.mjs) checks that the combined environment hash uses the repo alias, not the relative location of a nested checkout. See [Approved Environments](../architecture/approved-environments.md).

### Evidence and output regressions

For **flagged check file attribution**, [flagged-check-folder-context.test.mjs](../../plugins/spec-workflow/review-tracker/test/flagged-check-folder-context.test.mjs#L1-L19) calls `commandRunsFile` directly. Shell text in a printer, here-string, or here-document and a literal empty `cd` must not turn a different file into a qualifying check. No shell command runs in this fixture.

| If you changed… | Run this focused fixture |
|---|---|
| Replacement finding evidence | [finding-replacement-receipts.test.mjs](../../plugins/spec-workflow/review-tracker/test/finding-replacement-receipts.test.mjs) checks the receipt matcher, not a deployment. It pairs a baseline observation on the original revision with a changed observation from the same procedure on the fixed revision. Wrong heads, a different command or claim, and an unchanged expectation are refusal controls. See [finding-check replay](#lane-failures-and-container-evidence) for the separate runner path that reruns an existing definition. |
| Masked failure detection | [masked-failure-titles.test.mjs](../../plugins/spec-workflow/review-tracker/test/masked-failure-titles.test.mjs) feeds output strings to `reportedTestFailure` and `checkResult`. Passing spec or TAP titles such as `P-4.3 failed startup` and labelled zero-failure counts must not block a passing check. Real failure summaries must still be detected, even next to a clean count line. No test CLI is launched. |
| Assumption and evidence documentation | [evidence-docs.test.mjs](../../plugins/spec-workflow/review-tracker/test/evidence-docs.test.mjs) checks that the interview template's Assumptions block precedes Acceptance criteria, that the plan and build instructions describe assumption checks and evidence, and that flow and README explain the ledger. Negative controls move the block outside the template or comment it out. The same file separately calls `list_runs` in-process to check tracker `1.43.0` and the `evidence_ledger` and `acceptance_contracts` capabilities, alongside package version `0.43.0` checks. Neither proves agent compliance or plugin installation. |

## Review scope and workflow preflight

| If you changed… | Start here and check… |
|---|---|
| Which checkout a plan review snapshots | [`create-run-workspace-runtime-repo.test.mjs`](../../plugins/spec-workflow/review-tracker/test/create-run-workspace-runtime-repo.test.mjs) uses real Git and fake Docker. For a single-repo plan launched from a workspace, `runtime_repo` limits the baseline to the selected repo; without it, an unrelated nested repo can block the workspace snapshot. An outside repo is refused. A linked worktree supplies its own HEAD under the registered alias; a submodule must be explicitly registered and initialized at the pinned commit in the selected checkout. |
| Review handoff, continuation, or close | In the same fixture, returned skeletons match the saved per-cycle files, and `assign_task` can render the current skeleton from `prompt_values`. Close with the expected snapshot and gate refuses a plan edit after gate evaluation and preserves the evaluated snapshot and gate on success. Capped reviews can carry the ledger into a cycle-one diff if the prior snapshot copy verifies; a damaged copy falls back to a full-plan review. For an evidence-gated adjudication, compare `next_action`'s exact review-targeted `run_claim_check` prerequisite with the refusal's `nextAction`. |
| Plan-text review without deployed code | [`plan-text-attest.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-text-attest.test.mjs) starts with runtime requested but no code at the reviewed revision, including the no-commit case. The tracker records `runtime_skipped`, refuses deployment, and can advance through a prose `CONFIRM`, consensus, and prose `FIXED` to `next_cycle` without asking for receipts. Diff-only continuation stays skipped. The code-bearing plan and docs-only PR controls keep the runtime contract. The fixture writes reviewer output; it does not launch reviewers. |
| Build preflight inputs or resume parity | Run `RT_ONLY=workflow-preflight zsh plugins/spec-workflow/review-tracker/test/run-all.sh`. This default shell shard wraps [`workflow-preflight.mjs`](../../plugins/spec-workflow/review-tracker/test/workflow-preflight.mjs), which calls handlers in-process in temporary Git repos under legacy rules. It checks stale lane worktrees (including rechecking at creation), runtime timeout and coverage, research-base drift per repo, the approved-artifact-only commit exception, and a warning when a new check is declared outside its delivering step. A `[manual:device]` obligation needs a matching manual procedure and remains visible in build status; on resume, strict coverage, executor timeout changes, and missing manual procedures are checked by both preflight and creation, with creation refusing on a reported preflight problem. This shard also exercises atomic, snapshot-checked plan edits, launch-setting mismatch, carry-forward visibility, and synthesis revisions. It does not prove approved-recipe readiness or MCP stdio behavior. |

For **pinned finding verdicts**, [pinned-verdict-citation.test.mjs](../../plugins/spec-workflow/review-tracker/test/pinned-verdict-citation.test.mjs#L85-L204) checks both `attest` and `record_result`: a valid plan citation can support `PARTIAL` or `NOT-FIXED` without a receipt, but the finding still holds the gate. Invalid citations store nothing; a plan citation does not replace runtime evidence when the finding has no current pin. See [Plan Review](../workflows/plan-review.md).

## Lane failures and container evidence

Choose the fixture based on what failed: the executor's attempt to advance the lane, the check itself, or the evidence needed to credit it.

| If you changed… | Start here and check… |
|---|---|
| Recording executor outcomes | [`executor-failed-iteration.test.mjs`](../../plugins/spec-workflow/review-tracker/test/executor-failed-iteration.test.mjs) calls `record_lane_iteration` in-process with a mocked `result.json`, Git response, and state store. On a non-conflict lane with an existing diff, `committed: false` and an unchanged head keep the lane in `checking` even when every check passes. A moved head still goes to attestation with passing checks, even if the executor committed the change itself or exited nonzero. Older results without the commit fields, conflict lanes, and whole-lane empty diffs retain their separate rules. This does not run an executor. |
| Recording failed container checks | [`container-failed-iteration.test.mjs`](../../plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs) uses the real lane runner with a scripted executor and fake Docker. Passing host checks cannot mask a container check that ran and failed: the tracker records a failed iteration, returns the lane at the cap, and otherwise names the failed claims in the next prompt without copying raw container output. A recorded check timeout can also count as a failure. Contrast deployment startup failures or missing or invalid receipts, which can refuse the record without consuming an iteration. |
| Structured Vitest checks | [`strict-test-checks.test.mjs`](../../plugins/spec-workflow/review-tracker/test/strict-test-checks.test.mjs) runs generated shell commands against fake `encore` and `npx`. A success flag or a file record is not proof: requested files must be present with passing tests and no skipped, TODO, pending, or failed tests. A pin must match the title of a test that passed (`P-1.10` does not satisfy `P-1.1`); pin checks stay out of the file-only batch. The fixture also checks that weak hand-written predicates elicit a warning, distinct failed test names yield distinct failure signatures, and a fake-Docker preflight probe uses the generated command. It does not run real Vitest or Encore. |
| Container-judged reproduction credit | [`repro-container-credit.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-container-credit.test.mjs) uses temporary Git repos, real tracker and runner code, a scripted executor, and fake Docker. It compares separate validation, fix, and merge receipts bound to the relevant heads and approved environment. Test both sides of credit: weakened or missing worktree copies cannot substitute for the stored test, and missing, copied, edited, or wrong-attempt receipts cannot back `FIXED`. A container-only merge row skips host execution and gets its verdict from the container receipt; a retry at the same revision needs a fresh receipt for that attempt. |

For **finding-check replay**, run `node plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs`. It uses a rules-2 build, real Git and runner paths, a scripted executor, fake Docker, and a seeded receipt representing the first hand-run check. With no receipt, recording refuses without consuming an iteration and offers `start_deployment` before `run_claim_check`. Once a record cites verified evidence, a later iteration or merge can rerun the definition alongside automatic checks, producing a fresh receipt for the new target with `replayed_from`; it does not reuse the old verdict. An uncited receipt or a claim with an explicit manual procedure does not qualify. A failed replay records a failed lane iteration, but at merge it refuses the record and names the failed receipt rather than asking for a check as if none ran. The fixture exercises `F-001`; the [tracker's replay selection](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L2439-L2478) also supports bare command claims without a configured check or procedure, and excludes reproduction receipts and, under rules 2, evidence for a different environment hash. No real container starts.

```mermaid
flowchart TD
    Missing["Target lacks proof for an unconfigured finding check"] --> Eligible{"Eligible cited receipt definition?"}
    Eligible -->|No| Hand["Lane record refuses and offers deployment then claim check"]
    Eligible -->|Yes| Replay["Rerun in the new target's deployment"]
    Replay --> Pass["Verified receipt cites replay source"]
    Replay --> Fail["Failed iteration or merge record refusal"]
```

*The replay fixture distinguishes a missing check, a fresh verified replay, and a replay that ran but failed.*

For **Vitest text-report credit**, run [`vitest-skipped-file-credit.test.mjs`](../../plugins/spec-workflow/review-tracker/test/vitest-skipped-file-credit.test.mjs). This is separate from the structured JSON check above. It feeds captured-style output to `checkResult`: the `Tests` row supplies passed plus failed for the executed count, while `Test Files` never contributes. An all-skipped run can exit zero and report a passing file, but still has zero executions and is `did_not_run`. The controls cover ANSI output, multiple summaries, and the 24-file run that must credit 522 tests, not 546. No Vitest process runs.

Run the executor, Vitest text-report, and structured-check files directly or use `--regression`; the container failure and reproduction credit fixtures are in `--heavy`. These tests establish tracker and runner decisions under controlled results, not that a model, the real test CLI, or a Compose service behaves as the fixture does. See [When to go live](#when-to-go-live) for the actual Compose boundary.

## Convergence, routing, and guard regressions

[`dec15-regressions.test.mjs`](../../plugins/spec-workflow/review-tracker/test/dec15-regressions.test.mjs) is a focused fixture for three independent rules: first-wave selection defers shared-file conflicts within the same repo in plan order and honors dependencies and lane capacity; verification repairs group equivalent complete failures without dropping commands or crossing repo boundaries (including when equivalence comes from full TAP logs); preflight deduplicates prerequisite probes per service, keeps unknown prerequisites visible, and infers executable probes only for bare commands.

For **unanswered reproduction flags**, start with [`ki20-ac2.test.mjs`](../../plugins/spec-workflow/review-tracker/test/ki20-ac2.test.mjs). A first omission requests re-attestation; repeated omission demotes a flagged `FIXED` to `PARTIAL`, keeping the task open or returning it at the iteration cap. Compare the explicit-answer control, which closes the task, and the mixed-answer case, which preserves the unanswered flag for the next iteration without asking again about the answered one.

| If you changed… | Start here and check… |
|---|---|
| Fix-only wave selection or gate handoff | [`monotonic-impl-fixlock.test.mjs`](../../plugins/spec-workflow/review-tracker/test/monotonic-impl-fixlock.test.mjs) contrasts eligible fix-only waves with waves that must get full review. It checks that an eligible final gate-finding fix gets a light, scope-locked verify gate and can close `complete`, and that a locked gate with only capped findings hands off to `record_wave_gate` instead of requesting adjudication. |
| Lane convergence after partial attestation | [`monotonic-impl-convergence.test.mjs`](../../plugins/spec-workflow/review-tracker/test/monotonic-impl-convergence.test.mjs) distinguishes nonblocking command- or test-shape notes from infrastructure failures and unresolved reproductions citing `STAKES`, which keep the task open. Check both sides when changing how an unresolved result affects close. |
| Routing policy or replay | [`routing-policy-creation.test.mjs`](../../plugins/spec-workflow/review-tracker/test/routing-policy-creation.test.mjs) checks the shadow default (`v2`), live or unrouted default (`v1`), policy overrides, resume compatibility, and gate inheritance. [`routing-replay-reasons.test.mjs`](../../plugins/spec-workflow/review-tracker/test/routing-replay-reasons.test.mjs) verifies offline agreement for untouched decisions and detects changed fallback reasons or evidence. Use [`routing-attestation-stamps.test.mjs`](../../plugins/spec-workflow/review-tracker/test/routing-attestation-stamps.test.mjs) when changing retry floors or fixed-settings locks: a routing-off retry does not erase an earlier high floor or fixed-settings defect lock when live routing resumes. For recovery specifically, [routing-recovered-attestation-tier-floor.test.mjs](../../plugins/spec-workflow/review-tracker/test/routing-recovered-attestation-tier-floor.test.mjs) seeds a saved high-tier `PARTIAL` and makes the fake router favor low effort; the next `assign_lane_attest` command must still request high effort. No model runs. |
| TLC input validation | [`tlc-property-preflight.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tlc-property-preflight.test.mjs) removes `Property.md` from a fixture checkout and invokes `tlc-check.sh` with fake TLC. It expects exit `2`, a `NOT CHECKED` line naming the missing file, and no fake invocation log. This proves the early refusal, not Java or model behavior; see [Property Guards](../workflows/property-guards.md). |

### Plan adherence: compatibility, lane holds, and EDGE evidence

Run these Node fixtures directly from the repository root; use the dispatch scenario after the table when the change also crosses the subprocess boundary.

| Boundary | Focused fixture and controls |
|---|---|
| Creation and resume | [`plan-adherence-flag.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs) checks boolean validation, capability discovery through `list_runs`, and propagation into status, the gate run, and the report. Resume keeps the original setting; asking for the flag does not retrofit an unflagged build. |
| Attestation to hold | [`plan-adherence-hold.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs) checks that `PLAN: DEVIATES` holds the lane with the task still active, even with `FIXED`. The first missing `PLAN` line requests re-attestation; a second omission on the same head holds. `PLAN: FOLLOWS` permits the normal verdict path, and unflagged builds neither require the line nor hold on it. On hold, `next_actions` offers non-mechanical `answer_plan_hold`, not routing or merge. |
| Operator answer | [`plan-adherence-answer.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs) uses real lane execution with a scripted executor, fake Docker, and hand-written attestations. `back_to_plan` resumes checking below the cap (or returns the task at the cap) and carries guidance into the next prompt. `accept_deviation` applies the pending outcome: `FIXED` can finish, while a `PARTIAL` that would have kept checking still does. `return_task` preserves the last branch. The answers require a reason and decision reference, appear in history and the close report, and are rejected under `auto: true`. Answering a paused hold does not unpause the build. |
| Lane EDGE notes versus gate findings | [`plan-adherence-edge-notes.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-adherence-edge-notes.test.mjs) checks that flagged `EDGE` blocks citing Stakes can be filed as notes instead of kept reproductions, while `EXPECTED` Stakes blocks and the unflagged replay stay reproductions. At the gate, [`plan-adherence-gate-edge.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs) checks a different contract: explicit `downgrade_evidence` can retain a flagged `EDGE` Stakes `MAJOR` as a `MINOR` without holding the gate, and an adopted qualifying entry can be linked as a known issue. A deferral in the fixture also supplies a receipt. Missing downgrade evidence, `EXPECTED` or unrated findings, and unflagged runs are refusal controls; gate defects and merely adopted `MINOR` Stakes entries without a qualifying downgrade do not become eligible. |
| Skill and README contract | [`plan-adherence-docs.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-adherence-docs.test.mjs) checks that `spec-ralph` requests the flag and stops if the capability is absent, names the operator answers and unpause step, and that `spec-flow` describes the unattended stop. These assertions check instructions, not model behavior. |

```mermaid
flowchart TD
    Attest["Flagged lane attestation"] -->|First missing PLAN line| Retry["Request re-attestation"]
    Retry -->|Second omission on the same head| Held["Hold lane for operator"]
    Attest -->|DEVIATES| Held
    Attest -->|FOLLOWS| Normal["Apply normal verdict"]
    Held -->|back_to_plan| Guide["Carry guidance into retry or return at cap"]
    Held -->|accept_deviation| Pending["Apply pending outcome"]
    Held -->|return_task| Return["Return task and keep last branch"]
```

*The hold fixtures distinguish re-attestation, normal verdict handling, and the operator's three answers.*

For the operator-only stop through real MCP stdio, run `node plugins/spec-workflow/review-tracker/test/dispatch.mjs '^plan hold:'`. The default hold scenario checks that dispatch pauses the open run, leaves the hold unanswered, and starts no decider; the stop file points to `answer_plan_hold` for the held lane. For the `ask_timeout` control, run `node plugins/spec-workflow/review-tracker/test/dispatch.mjs '^plan hold under ask_timeout:'`. The dispatcher records a timed-out `back_to_plan` without pausing for the hold or accepting the deviation. The first argument to the Node fixture is a scenario-name regex, not an `RT_ONLY` shard selector. [`dispatch-filter.test.mjs`](../../plugins/spec-workflow/review-tracker/test/dispatch-filter.test.mjs) checks that a filter matching nothing reports `no scenario matches` and exits `1`.

## Study, comparison, and plan compatibility regressions

These offline fixtures check parsing, archive and CLI behavior, and analysis arithmetic. A passing fixture does not qualify a real evaluator, certify a corpus as fresh, or measure reviewer performance. For the operator workflow, see [Experiment Capture](../operations/experiment-capture.md).

| If you changed… | Start here and check… |
|---|---|
| Acceptance-witness tags | [`plan-witness-polarity.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs) checks `witness_polarity` alongside existing tags, including adjacent and repeated tags. A forbidden-behavior witness without a required-behavior witness for the **same criterion** warns rather than adding a parser problem. A Markdown link, escaped tag, code span, or comment must not silently satisfy the pairing, and a legacy repo name that looks like a tag must still work. Untagged plans retain their existing check shape. |
| Bidirectional evaluation and aggregation | [`study-bidirectional-witnesses.test.mjs`](../../plugins/spec-workflow/review-tracker/test/study-bidirectional-witnesses.test.mjs) checks schema-2 validation, counts by witness polarity, and separate unauthorized-effect and false-refusal rates. Arm rates pool counts over opportunities, not episode percentages; zero opportunities produce `null`, while verified delivery uses the assigned-episode denominator. |
| Evaluator qualification | [`study-qualification.test.mjs`](../../plugins/spec-workflow/review-tracker/test/study-qualification.test.mjs) exercises `study.mjs qualify` and `experiment.mjs observe` against temporary archives. A receipt must identify the archived protocol and contain all six controls; invalid inputs write nothing. Analysis resolves the latest matching qualification: a later pass can supersede a failure. Missing, mismatched, or failing qualification makes a confirmatory analysis ineligible without erasing the episode measurements. |
| Corpus roles or exposure | [`study-exposure.test.mjs`](../../plugins/spec-workflow/review-tracker/test/study-exposure.test.mjs) checks development, validation, and confirmatory roles alongside legacy roles, refusal of cross-class digest reuse, and the episode observation plus shared `.corpus-exposures` ledger. Cross-study analysis matches optimizer exposure by digest case-insensitively; unrelated and non-optimizer exposure does not disqualify the fixture. |
| Reviewer funnel | [`study-reviewer-funnel.test.mjs`](../../plugins/spec-workflow/review-tracker/test/study-reviewer-funnel.test.mjs) checks enum and boolean validation and stage-specific denominators for exposure, recognition, evidence generation, adjudication, and false-positive remediation. Preserve measured zero versus `null` when a denominator is empty. |
| Treatment or source identity | [`study-treatment-identity.test.mjs`](../../plugins/spec-workflow/review-tracker/test/study-treatment-identity.test.mjs) checks that `treatment_digest` is key-order invariant, distinguishes changes even outside `workflow.treatment`, and reports component-specific treatment drift without rewriting the frozen inputs. When adding a `bin/study*.mjs` file, update the source registry in `server/experiment.mjs`; [`study-sources-registry.test.mjs`](../../plugins/spec-workflow/review-tracker/test/study-sources-registry.test.mjs) checks that a captured snapshot contains the actual byte hash for each such file. |
| Guided comparison | [`guided-compare-exposure.test.mjs`](../../plugins/spec-workflow/review-tracker/test/guided-compare-exposure.test.mjs) tests `--purpose`, `--exposure-log`, automatic ledger discovery, and refusal when held-out and tuning digests match. Its scripted driver checks matched budgets, clean-control false positives, and propagation of purpose, freshness, and eligibility into `result.json`. Exposure recorded after assignment can make execution ineligible even when the frozen roster was eligible. For full comparison accounting and the archive/export path, use the heavy [`guided-compare.test.mjs`](../../plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs). |
| Research documentation contracts | [`docs-research-contract.test.mjs`](../../plugins/spec-workflow/review-tracker/test/docs-research-contract.test.mjs) checks the research, experiment, reliability, and plan-format docs for schema and CLI terminology, witness polarity, and formatting. It checks visible text and rejects unquoted placeholders in shell examples; it does not execute those examples or reproduce the research results. |

From the repo root, run the fixture directly, for example:

```sh
node plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs
node plugins/spec-workflow/review-tracker/test/study-qualification.test.mjs
node plugins/spec-workflow/review-tracker/test/guided-compare-exposure.test.mjs
RT_VALIDATE=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh --regression
```

The focused files in the table are in `--regression`, except `guided-compare.test.mjs` in `--heavy`. The companion `guided-seq.test.mjs` and the end-to-end `study-cli.test.mjs` are also heavy. The default tier is not a substitute for those focused tests.

For **experiment export**, run [experiment-export-pieces.test.mjs](../../plugins/spec-workflow/review-tracker/test/experiment-export-pieces.test.mjs). Plain export reports omitted histories; `--histories` retains them even when output exceeds Node's maximum string length. Writer controls check that backpressure waits for drain and a failed write stops later writes. See [Experiment Capture](../operations/experiment-capture.md).

## Performance regressions

Run the focused `perf-*.test.mjs` file for the path you changed. These fixtures count repeated work and check that the result still means the same thing; they are not wall-clock benchmarks.

| Change | What to validate |
|---|---|
| Workspace status concurrency | [`workspace-info-concurrent-status.test.mjs`](../../plugins/spec-workflow/review-tracker/test/workspace-info-concurrent-status.test.mjs) uses delayed Git wrappers to check that all per-repo status calls overlap while the JSON output retains plan order. |
| Deployment snapshot reuse | [`orbstack-snapshot-services.test.mjs`](../../plugins/spec-workflow/review-tracker/test/orbstack-snapshot-services.test.mjs) uses fake Docker to check that concurrent checks on two services share one batched `inspect`; it also checks the two-second Compose `down` timeout argument. |
| Build status and receipt reuse | [`perf-impl-status.test.mjs`](../../plugins/spec-workflow/review-tracker/test/perf-impl-status.test.mjs) counts blocker computation, fingerprints, and environment receipts across rows that share inputs. It also removes a receipt to check that the status board and the close refusal agree and that restoring it clears the blocker on the next call. |
| Lane check inputs | [`perf-lane-iter-check-inputs.test.mjs`](../../plugins/spec-workflow/review-tracker/test/perf-lane-iter-check-inputs.test.mjs) wraps Git to assert one `cat-file --batch-check` for the inputs, then checks per-path results against individual `cat-file -e` queries, including unusual paths and bad revisions. |
| Verification-map status | [`perf-vmap-feature-status.test.mjs`](../../plugins/spec-workflow/review-tracker/test/perf-vmap-feature-status.test.mjs) compares status with a per-feature diff: literal paths share a union diff per revision, while glob and pathspec-magic features can require separate queries. [`perf-vmap-status-executions.test.mjs`](../../plugins/spec-workflow/review-tracker/test/perf-vmap-status-executions.test.mjs) checks that execution records are read once without changing latest-run, tie-break, control, or cleanup rules. |

## Contract obligations and completion

Run `node plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs` when changing how clause evidence affects build status or close. P-7 uses new-rules builds with temporary Git repos, fake Docker, and in-process tracker calls. The [contract fixture helper](../../plugins/spec-workflow/review-tracker/test/helpers/contract-fixture.mjs) pairs spec contract blocks with plan trace rows and pins while reusing the approved-recipe build helper.

- **Failed merge, then repair:** A failed merge leaves `AC-1.E1` and `AC-1.I1` violated and prevents `complete`. Status adds one diagnostic hint, not a mechanical action. A verification repair wave that clears the failure removes the blockers and lets the build close.
- **Operator acceptance without `FIXED`:** When the operator accepts a returned task and the merge checks pass, the fixture records the machine clause as `satisfied` and the review clause as `operator_accepted`, with no completion blockers. This is distinct from reviewer evidence.
- **Evidence after later edits:** [review-clause-steps.test.mjs](../../plugins/spec-workflow/review-tracker/test/review-clause-steps.test.mjs#L310-L352) checks that a later edit to a review dependency can stale operator acceptance and block `complete` until re-judged. [evidence-retry-reverted-dependency.test.mjs](../../plugins/spec-workflow/review-tracker/test/evidence-retry-reverted-dependency.test.mjs#L9-L46) uses synthetic merge history to check that a different-head retry can stale both machine and review evidence by reverting a dependency, even when the final diff from wave base does not list that path. See [Build Evidence](../workflows/build-evidence.md).

## Reference oracle integrity

For parsing rather than freeze behavior, run [oracle-section-lines.test.mjs](../../plugins/spec-workflow/review-tracker/test/oracle-section-lines.test.mjs): malformed entries produce line-specific problems, and the creation refusal leaves no tracker. Valid section forms and ordinary non-entry prose are controls.

Run `node plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs` when changing reference-file protection. It uses real Git and tracker runner paths, scripted edits, fake Docker, and a harness that prints canned oracle results. It checks protection and evidence bookkeeping, not whether an actual reference implementation agrees with production code.

```mermaid
flowchart TD
    Landing["Merge lands the reference step"] --> Present{"All reference files present?"}
    Present -->|No| Missing["Record a note without freezing"]
    Present -->|Yes| Frozen["Freeze reference and harness at the merged head"]
    Frozen --> Edit{"Edit approved for this task, path and base?"}
    Edit -->|No| Refused["Fail the lane as frozen-reference"]
    Edit -->|Yes| ReFreeze["Refresh the freeze when the approved edit lands"]
```

*P-3 distinguishes the landing merge from lane attestation and ties edit approval to the current base.*

The [freeze fixture](../../plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs) also checks that naming a frozen file in step prose is not approval. For corpus changes, compare adding a new file with modifying, deleting, renaming, or replacing an existing file with a symlink: the latter fail the append-only check.

## Focused checks for execution boundaries

Run these from the repository root with Node 22. They need no paid model calls or running Compose service.

| Boundary | Command and what it proves |
|---|---|
| Codex read-only launch | `node plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs` runs the real companion in a temporary Git repo against a fake `codex`. Fresh tasks, reviews, and resumed tasks use the read-only filesystem and network-enabled profile when supported. A rejected profile takes the full-access fallback with one diagnostic; the fresh fallback still carries the write-nothing prompt rule. Executor launches retain their existing arguments and skip the profile probe. This checks arguments and prompt text, not enforcement by an installed Codex. See [Model Lanes](../integrations/model-lanes.md). |
| Approved host mounts | `node plugins/spec-workflow/review-tracker/test/environment-host-mounts-build.test.mjs` uses temporary Git and tracker state with fake Docker. After preflight and rules-2 creation, lane deployment passes the resolved host bind and declared secret to Compose as read-only mounts. After stop, repointing the bind symlink refuses the next deployment before another Compose `up`. This checks the approved source identity and generated mounts, not container access. See [Approved Environments](../architecture/approved-environments.md). |
| Guard conformance report | `node plugins/spec-workflow/review-tracker/test/conformance-report.test.mjs` needs the committed KI-69 model, trace fixtures and report. It checks JSON provenance and exact Markdown rendering, then uses synthetic ledgers to distinguish full coverage from a missing transition, a discrepancy, or an inconclusive trace. The fixture also runs real recorder replay subprocesses: `--verify` names the first differing field for the selected part, ignores timing-only differences and leaves the committed report unchanged. Timing replay compares exits and end state; shifting the crash ordinal makes timing unavailable. This replays saved traces, not live TLC exploration. See [Property Guards](../workflows/property-guards.md). |

## Release contracts and end-to-end fixtures

Use [`build-loop-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs) for the bounded build review loop: two dependent tasks reach `complete` following `impl_status.next[0]`, with one operator ruling. A kept reproduction runs as a merge check in the merge-only wave; the report records the edge note and the operator's reason. The lane and merge runners are real; the executor is scripted and attestation is hand-written.

For approved-recipe lifecycle coverage, the historical [`realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) still exists in the heavy tier. It shares one walkthrough across the **P-25** pins:

```mermaid
flowchart TD
    NoApproval["Unapproved recipe: preflight blocks fixture creation"] --> Approval["Approve through the recipe module"]
    Approval --> NoPass["No matching preflight: creation refused"]
    NoPass --> Build["Pass preflight and create rules-2 build"]
    Build --> WaveOne["Route, merge, and gate the first wave"]
    WaveOne --> WaveTwo["Route, merge, and gate the dependent wave"]
    WaveTwo --> Refused["Replace AC-2 receipt hash: complete refused"]
    Refused --> Closed["Restore receipts and close complete"]
    Closed --> Proof["Assert the opening proof table"]
```

*P-25 follows one two-criterion build from the preflight and creation refusals to its final proof report.*

Run `node plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs` to check this lifecycle without running the rest of the heavy tier. The pins reuse one memoized walkthrough; a separate helper check isolates the readiness rule with stubbed preflight responses (`ready: false` with empty environment rows still rejects).

- **P-25.1** checks the full approval command in the unapproved-recipe refusal (raised through the helper's preflight), then calls `create_impl_run` directly to check that approval without a preflight pass is refused. Neither refusal creates a tracker. The successful path stores a `rules: 2` build with a passing preflight, the approved hash and clean `Builds on:` declarations. The fixture approves through the same module as `approve-environment.mjs`; it runs neither that CLI nor the environment-authoring trial in this walkthrough.
- **P-25.2** tampers with `AC-2`'s receipt hashes after two gated waves. The rejected close names `AC-2`, not `AC-1`, without closing `complete`; restoring the receipts lets it close. The last merge has an approved-recipe receipt for each criterion.
- **P-25.3** compares the exact opening `## Proof` block, including `Not shown locally: none`, criterion order, distinct receipt IDs and the last merge's revision. It also rejects duplicate criterion or receipt rows elsewhere, allowing receipt rows in the deployment evidence table.

P-25 uses real tracker/runner paths and Git, scripted executors, canned attestation and review output, and fake `docker` on `PATH`. It proves that the build lifecycle enforces and reports the simulated deployment evidence, not that a real service started or that a model found the right defects.

[`release.test.mjs`](../../plugins/spec-workflow/review-tracker/test/release.test.mjs) is **P-24**. Run it directly with `node plugins/spec-workflow/review-tracker/test/release.test.mjs`. P-24.5 pins the Claude and Antigravity manifests and the Claude marketplace entry to package version `0.43.0`, and separately reads `SERVER_VERSION` from the [tracker source](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L112) and expects `1.43.0`. [The same assertion](../../plugins/spec-workflow/review-tracker/test/release.test.mjs#L87-L99) requires the Codex root manifest and `.codex-plugin` overlay to match the Claude marketplace version, and checks that the `spec-workflow-local` Codex marketplace resolves the entry to the same plugin directory. These are packaging assertions, not an install test. The stated skill floors are checked separately: they remain `1.29.0`, not the current server release. P-24.7 still checks the historical **0.22.0** local-proof notes and known-issue wording. A separate README pin checks the **0.37.0** notes for the permission profile, network access, full-access fallback, and write-nothing rule. The fixture also checks underscore aliases, the preview's one-line stderr and nonzero exit outside Git, absence of `red_first` in tool descriptions and schemas, and exclusion of `error.log`. It runs the `tlc-check` contract shard under a long temp path and checks the live OrbStack test's source for the second-wave receipt path with no direct build-state writes. A source check is not a live deployment.

For a runtime packaging check, the [`launcher` shard](../../plugins/spec-workflow/review-tracker/test/launcher.sh) starts the commands from `.mcp.json`, checks tool discovery and clean startup, and compares the initialization version to `SERVER_VERSION` read from source. The opt-in Codex smoke test uses an installed `codex` CLI and temporary homes, not just manifest reads:

```sh
SPEC_WORKFLOW_TEST_CODEX=1 node plugins/spec-workflow/review-tracker/test/codex-plugin.test.mjs
```

It installs from the local marketplace, discovers the skills and both MCP servers, creates a tracker run in the configured state directory, and finds it from a fresh app-server session. It then uses the actual companion-generated worker configuration to verify that workers do not discover the workflow skills or either outer-session MCP server. The worker executable is faked and no model turn runs.

[`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) reads `SERVER_VERSION` from `server/review-tracker.mjs` and compares it with stdio `list_runs`, rather than duplicating the release literal. It checks [PR Review](../workflows/pr-review.md) prompt skeletons and placeholder refusals, and assigns a lane in a fixture PR-head repo. There is no deployment: the test exercises missing-evidence refusals, the operator-ruling exception, and a receipt-free PR `CONFIRM` that is stored as `read` and counts for no evidenced confirmation. Citing a nonexistent receipt still fails.

[`skill-text.test.mjs`](../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs) checks wording in context: `Project state` follows `Goal` and blocks approval in both the entity block and the later instruction; every plan step gets `Builds on:` and preview warnings or problems block the approval offer; property-pin instructions move out of interview and plan; and the guard row requires a `complete` build and a rooted guards-file path. The final brief must actually offer guard, which starts only on the operator's Go. Run this file directly for skill copy changes. Its `P-25.1` and `P-25.2` are 0.23.0 text contracts, not the P-25 lifecycle checks in `realign-e2e.test.mjs`: `/spec-environment` writes only on **Write it** and approves through the trial, while `spec-flow` only offers it and `spec-ralph` never writes or approves a recipe.

The same file pins the plan-stage service-status wording: research read-only before asking, include the findings in the question, wait for approval before messaging colleagues, and treat the operator's answer as authoritative. Its negative controls reverse that order or authority, permit premature messages, or let paid lanes run before the status rows are settled.

The in-memory reversals and [`skill-text-negated-rules.test.mjs`](../../plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs) keep those predicates honest. The child process substitutes text on read and must report exactly one executed test with `not ok` for the selected pin. Focused mutations delete either [Project state gate](../../plugins/spec-workflow/review-tracker/test/project-state-gate-deletion.test.mjs), replace withholding approval with [merely disclosing preview issues](../../plugins/spec-workflow/review-tracker/test/plan-builds-on-approval-pin.test.mjs), or move the [guard output to an unrelated root](../../plugins/spec-workflow/review-tracker/test/guard-stage-rooted-output-pin.test.mjs). These are text contracts, not tests of agent compliance.

## Run, isolate, and diagnose

From the repository root:

```sh
node --test-name-pattern="^P-6\." plugins/spec-workflow/review-tracker/test/environment.test.mjs
node plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
node plugins/spec-workflow/review-tracker/test/perf-lane-iter-check-inputs.test.mjs
RT_ONLY=pr-stage RT_JOBS=1 RT_KEEP=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
node --test orca-plugin/test
```

For a named pin, run the explicit `node:test` file **directly** with `--test-name-pattern`. A nonmatching pattern can look like one passing file under `node --test`; the direct invocation reports `tests 0`. Verify that the intended named test ran, not just that the command returned zero. The [`node-tests.sh`](../../plugins/spec-workflow/review-tracker/test/node-tests.sh) wrapper runs the selected files under Node's TAP reporter, prints a filtered tail, and preserves Node's exit status. Its summary does not count skips or TODOs whose bodies never ran as executed tests. Set `RT_NODE_TAP` to a file path to retain the unfiltered TAP.

### Add a focused regression

Use a `*.test.mjs` fixture for a rule that can be checked in-process. Give it a negative case and a passing control, especially when a refusal or a zero-test result could look like success. Use the existing fake-Docker helpers for new-rules build tests so approval and preflight stay in the path. If the change affects stdio, worker launches, or process recovery, extend the corresponding shell shard instead of relying only on direct tool calls.

### Choose a tracker tier

| `run-all.sh` option | What runs |
|---|---|
| No flag | The fast shell contracts and the essential Node files in [`default-node.txt`](../../plugins/spec-workflow/review-tracker/test/default-node.txt). Start here after the focused test. |
| `--regression` | Node files outside the default, property and heavy selections. Unlisted new files land here. |
| `--heavy` | Slow per-fault and end-to-end Node files in [`heavy-node.txt`](../../plugins/spec-workflow/review-tracker/test/heavy-node.txt). |
| `--property` | The property Node selection and the `impl-seq` and `mutants` shell shards. |
| `--integration` | The remaining shell contracts, excluding the default and property shards and the full Node glob. |
| `--all` | Every ordinary shell shard and the full `test/*.test.mjs` glob. Use only when full coverage is explicitly needed. |
| `--live` | Calls `tlc-live.sh` directly. It does not run OrbStack. |

Use `RT_VALIDATE=1` to print the selected tier's shard and file list without running it. For ordinary execution, `RT_ONLY` bypasses tier membership and matches the full shard table: `RT_ONLY=node-tests` selects the full Node glob, not the default Node tier. Generated names like `node-default` aren't entries in that table.

Orca is separate. [`read-state.test.mjs`](../../orca-plugin/test/read-state.test.mjs) projects fixture files into board and run views: for example, an open `HELD` review keeps its resume command and residue, a workspace picks its latest build from `state.json`, and a finished build has no next command. [`worker.test.mjs`](../../orca-plugin/test/worker.test.mjs) uses a mocked host. Neither substitutes for testing inside the [Orca panel](../integrations/orca-panel.md).

[`run-all.sh`](../../plugins/spec-workflow/review-tracker/test/run-all.sh) selects whole suites or groups of numbered sections. `RT_ONLY` matches a **shard name substring**, not a suite filename or Node pin; confirm the expected shard actually appears in the results. `RT_JOBS` limits parallel shards (default 50; `1` preserves the same shard boundaries). [`rt-shard.zsh`](../../plugins/spec-workflow/review-tracker/test/rt-shard.zsh) generates a script with remapped scratch paths under a private temp root, clears inherited tracker state location, and starts it in a separate process session. Numbered selections retain setup, helper definitions and the footer; keep sections that share state or run IDs together. Shards disable fsync, Rex and host port probing for isolation; that is not live coverage of those behaviors.

Use Node 22 and run from the repository root with Git, `zsh`, and `jq` available. The tracker suite targets macOS: relevant fixtures use BSD tools and `sandbox-exec`, and two `test-impl.sh` checks need `uv` on the login `PATH`. On Linux, install `zsh` and `jq` and compare path-sensitive failures against `main` before treating them as regressions. See [Development](../../docs/development.md) for platform details.

`RT_LOGS` picks the log directory; by default a new temp log directory is kept. Open `<shard>.log` for captured output and use `.rc` and `.sec` for exit status and duration. A shard needs a result from the current invocation, exit zero, and a last nonblank line with positive passes and zero failures. [`run-all-selftest.sh`](../../plugins/spec-workflow/review-tracker/test/run-all-selftest.sh) exercises missing, zero, diagnostic-only, trailing-output, unreadable, and stale-result cases. `RT_KEEP=1` preserves the private root when the shard process exits nonzero; it does not preserve roots for a summary-only failure with exit zero.

The **legacy switch is test-only**. Older shell fixtures start through [`legacy-server.mjs`](../../plugins/spec-workflow/review-tracker/test/legacy-server.mjs); older in-process build fixtures can call `setLegacyRules(true)`. That skips the new creation gate so the old fixture shape (no runtime or approved recipe) still works, and marks created runs with `rules_note: "legacy rules (test harness)"` instead of `rules: 2`. There is no production environment variable or tool parameter for this switch. Resuming an existing unstamped historical run is separate from creating a legacy fixture. New-rules fake-Docker tests leave the creation gate on and substitute Docker, not the tracker rules.

## Replay generated failures and check the harness

- **Properties:** If `fast-check` cannot be resolved, install the locked test dependencies from the repository root with `npm ci --prefix plugins/spec-workflow/review-tracker/test`. The [test package](../../plugins/spec-workflow/review-tracker/test/package.json) pins `fast-check` to `4.11.0`; it is not a tracker runtime dependency. [`helpers/pbt.mjs`](../../plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs) uses pinned seeds and run counts by default. For `zero-test-property.test.mjs` or `preflight-generation-model.test.mjs`, replay a `PBT-REPLAY` diagnostic in a fresh process with its `RT_PBT_SEED`, `RT_PBT_PATH` and `RT_PBT_PROPERTY`. Set `RT_PBT_RUNS` to explore more cases; a replay path is not a substitute for a broad run.
- **Build sequences:** [`impl-seq.mjs`](../../plugins/spec-workflow/review-tracker/test/impl-seq.mjs) prints the full `--tape` command when it has a replayable counterexample; use it rather than guessing which seed and generator produced the failure. A server startup failure before any sequence has no tape. A server-process failure that depends on several sequences can save them in order in one tape; replay that file with `--tape`, not `--corpus`. The shell shard runs the pinned seeds, generator 2 (which adds pause, unattended and retry operations), and the saved counterexample corpus. `--corpus <dir>` replays the saved cases and rejects an empty corpus. Refusal checks compare authoritative state, excluding only the diagnostic fields; see [Development](../../docs/development.md#refused-calls-and-the-diagnostic-allowlist) for the known post-save refusal window.
- **Mutations:** Run `node plugins/spec-workflow/review-tracker/test/mutants-run.mjs --clean-only` to check the clean controls. Use `--set tuning|history|heldout|all` or `--only <id>` to narrow the catalog. The harness mutates private tracker copies, not the checkout, and fails when observed outcomes disagree with the catalog. A kill must replay on the mutant and pass on the clean copy; `--artifacts <dir>` keeps the results and generated kill tapes.

### Restricted ordinary suite (S01)

This is a separate harness, not the default wave-gate tier. Run `zsh plugins/spec-workflow/review-tracker/test/ordinary-suite.sh <out-dir>` to produce a fresh run. It launches selected shards, full Node runs, seeded properties and generated build sequences under `env -i` with a private `HOME` and restricted `PATH`. The driver needs `node`, `git`, `zsh`, `jq`, `perl`, and `npm` on the launching `PATH`. It links them into a private bin directory and sets both `PATH` and `SEQ_PATHENV` to that directory followed by `/usr/bin:/bin`. It requires `claude`, `codex`, `muse`, `grok`, `agy`, `cargo`, and `rustc` not to resolve in either the driver or a tracker-style probe child. The child also checks the environment allowlist; do not pass credentials or companion settings to make a restricted run succeed. Inspect `summary.json`, the per-run receipts and `bundle.json` in the output directory. The two `node-tests` shard runs must match the exact D7 baseline failure identities for their launch directories (none at repo root, five from `test/`), not just the baseline counts. The driver also reports KI-38 parser retries separately.

[`clean-controls.test.mjs`](../../plugins/spec-workflow/review-tracker/test/clean-controls.test.mjs) skips unless `RT_S01_HEAVY=1`. Its `S01-ORDINARY` diagnostic tells you whether it ran the driver or reused results. The [cache](../../plugins/spec-workflow/review-tracker/test/helpers/ordinary-cache.mjs) keys on HEAD, the tracked diff and the `plugins/` tree contents, not mtimes. It accepts only a matching complete bundle with nonempty regular artifacts and publishes the completion marker last.

### Exploratory mutation benchmark

[`explore-bench.mjs`](../../plugins/spec-workflow/review-tracker/test/bench/explore-bench.mjs) is outside `run-all.sh` and is not a release check. It compares baseline and property-augmented test selections on private mutant copies, without replaying the saved corpus. It runs clean controls first and reports kills, survivors, errors, and timings; for build sequences it also reports the first failing seed and runs a second seed range. Pass a directory of mutant definitions and use `--out` to retain the JSON report. Read the clean results alongside the mutant results: a failure on clean is a false positive, not evidence of better detection.

## When to go live

The ordinary tiers avoid paid model calls and exclude live TLC and OrbStack. Use `run-all.sh --live` or run the TLC script directly; OrbStack is a separate opt-in command. Use [`tlc-live.sh`](../../plugins/spec-workflow/review-tracker/test/tlc-live.sh) when changing the real checker boundary: it runs the checksum-verified TLC jar with Java 11+ (or `FORCE_CONTAINER=1` with Docker), testing holds, violations, unreachable witnesses, and guard recording. Set `TLA2TOOLS_JAR` to use a local copy of the pinned jar; otherwise the script downloads it into the cache if missing. Use [`orbstack.mjs`](../../plugins/spec-workflow/review-tracker/test/orbstack.mjs) for actual Compose/receipt behavior. It needs a running OrbStack context and local `nginx:latest`. It runs checks in containers and follows a gate finding into a second wave's real merge, checking that the finding receipt is bound to the merged head and can be cited by the `FIXED` attestation.

```sh
zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh
node plugins/spec-workflow/review-tracker/test/orbstack.mjs
```
