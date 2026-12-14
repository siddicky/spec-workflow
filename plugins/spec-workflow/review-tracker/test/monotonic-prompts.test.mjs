import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const { reviewSkeleton } = await import("../server/prompts.mjs");

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

// sha256 of reviewSkeleton(call) at 878480f, the last commit before reachability rules.
const LEGACY_878480F = {
  '{"stage":"ralplan","role":"verify"}': "1e5fc817c62a6b36ed752d2a5e7fe0ab5dc82b8e8057dd2440552b63e7295a4f",
  '{"stage":"ralplan","role":"verify","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "dde2e2777a56322c943e91f4815dc34a70d9597c54fcd0ba499ef7a1a41c6d83",
  '{"stage":"ralplan","role":"discover"}': "35188c2ce6bc44944a4cb1f40c51433fe72b66c757fd6df04094a1e8ecba874d",
  '{"stage":"ralplan","role":"discover","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "6137bff9b3ddd8b5924a1ff1f3dcd7f6c21fc4676baa38c1b2dba75d8ccd3e24",
  '{"stage":"ralplan","role":"attack"}': "a3f2f44de3a96aacb523c1338f8137e61dc13df992027ded4fe64a612e1851d1",
  '{"stage":"ralplan","role":"attack","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "2894383b14cdaded227e3e599da7f68d839dc3c223933442b7bc895a81d1b568",
  '{"stage":"gate","role":"verify"}': "ee6315a458473b495fe8a8ff5059b354d4b7fa9046d657d086522d43b1d86f77",
  '{"stage":"gate","role":"verify","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "13b2a422f57e373712f3f3ece3158063a86b4bb8a4c9d7810b9d883bb43c7379",
  '{"stage":"gate","role":"discover"}': "2c1402566a0d0bd266f8c54e1cd487367902f60e14ce8dc4d47c9c59a9480ae5",
  '{"stage":"gate","role":"discover","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "1edebb8f3c731d258d111bb9b12d0bae00069dc505468cbc3b4f90ae2352be9f",
  '{"stage":"gate","role":"attack"}': "a8f2477a56b42a035b4f0e137e45c48eebaa85550bedb934e0a9c20d0e3a1110",
  '{"stage":"gate","role":"attack","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "ebfcf99dba261cbe22288291b7b6304f012054b663314b4f2f6b7a0dfd7dd213",
  '{"stage":"pr","role":"verify"}': "4c2403bf1717ef5d439fb92578a1fe8a974ecf3bf6cc577d3edbe3f0220c0c19",
  '{"stage":"pr","role":"verify","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "41a3ce23db3f1835fc54478c5ca599baf17299632cfcc035aa9d9ab7f0b06d06",
  '{"stage":"pr","role":"discover"}': "8b1b51f0e7bda923f2fbe1fcc31dd6d75b71f074a78a8ec65ee4f097740fc175",
  '{"stage":"pr","role":"discover","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "93a8942aa655719ea24187888e8d7bd5be5504276b99d9e3a956d47332d34576",
  '{"stage":"pr","role":"attack"}': "94a38ee2844ad0dcae19d088971558f6b01d6e175fea068fac229bc83fe59a56",
  '{"stage":"pr","role":"attack","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "1156203e81e6afdb3716956c5e3e3bfc46846147aff143a52d12eb252496b180",
  '{"stage":"gate","role":"verify","workspace":true,"lane":"codex"}': "de2fa677b1c52dc669be1581bb45596913dd38c30c607a6ae56fe2e2d351d520",
  '{"stage":"ralplan","role":"discover","planDiffCmd":"diff -u a b","lane":"claude-blind"}': "9863e52c6b139e4885afd46dbacfc7ff0afbc8a6fac8c343e954e79be062bc2a",
  '{"role":"verify"}': "1e5fc817c62a6b36ed752d2a5e7fe0ab5dc82b8e8057dd2440552b63e7295a4f",
};

// sha256 of reviewSkeleton({ ...call, reachability: true }) at f22dab9, before monotonic_gate.
const REACHABILITY_F22DAB9 = {
  '{"stage":"ralplan","role":"verify"}': "d861cd61d7ff84821f70e632a24eeacec8d092af52a79b397c0dc9fb156b60d2",
  '{"stage":"ralplan","role":"verify","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "719188def49dc154c58eb60c3aa18bf9549f4f61bd455debd9a173911d49434d",
  '{"stage":"ralplan","role":"discover"}': "2e8d694b04fcdd138890e0b90a8a7cdec333f294cc42dca136e4081cea7132d2",
  '{"stage":"ralplan","role":"discover","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "72b797b30961452e487aeac633c9449fed0b558c4f5c5a429fea909c29178f81",
  '{"stage":"ralplan","role":"attack"}': "f637971b6d384c3ccd8ac262e9368147d3e8b6d44dcb839c8bddcbf25e9a3ae3",
  '{"stage":"ralplan","role":"attack","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "f293c976a1dd560b116724dede9a37f4798ab968294c29fc90f62fea4a0101c3",
  '{"stage":"gate","role":"verify"}': "87ec141a3e9e4c5b69f041b215c043b67c846ae53d904539e50e9433fafb4c01",
  '{"stage":"gate","role":"verify","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "d7c8cd9dd59341c7175435f8cadc19100c7c08d77f5641cdb3f6731344dd6583",
  '{"stage":"gate","role":"discover"}': "e8eb9a2a7e1187b34e33c5f153e00c3d44ba06ed2c5c615e2a062d06ea1ffb83",
  '{"stage":"gate","role":"discover","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "3bd0547f7f2a5692fbcb0d2d21a45a364cc6ad130bcbb69ece6164321d21cdb6",
  '{"stage":"gate","role":"attack"}': "606f2429d858aa42674f9747f588dff97b5b12b950c9070d1af3cbe65c7d06ca",
  '{"stage":"gate","role":"attack","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "822c9ae0b851d0118b51e10acdd41c2d0076efa5ea549a8fe13fe2050e50e89e",
  '{"stage":"pr","role":"verify"}': "67baf2472a7b0e9ce3522f1075b070582e0a2369e69614cc4d2b7a09f38e4ef0",
  '{"stage":"pr","role":"verify","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "1c9b39828214a64d6133e1e5df8faeb27977cf31d8359c19c8b9a89e97e71be3",
  '{"stage":"pr","role":"discover"}': "b99ac199a56830261bdf738e461d9602976dcfa82059cd192b5611f05d72eacf",
  '{"stage":"pr","role":"discover","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "0a4ff475a7dc38eebb568b31a77dd50755d3b0f57bf3815833b20411740360e0",
  '{"stage":"pr","role":"attack"}': "3b2f2117de74dc3338984173469e721a007ce9e2c2dd213f7f0768831b4d0243",
  '{"stage":"pr","role":"attack","lens":"routine path","lane":"grok-1","servers":["github","sentry"]}': "d9245bc3c59d267f05c27e4c020c0b8a2a289510491e3bcdf12dc2bff4448f9a",
  '{"stage":"gate","role":"verify","workspace":true,"lane":"codex"}': "4b9ca458ecaf776972c2c7f74a87e861ee97ffd21b7b91edeb9cae0491e3ef11",
  '{"stage":"ralplan","role":"discover","planDiffCmd":"diff -u a b","lane":"claude-blind"}': "f53a2c281a0dc7635b4f1657ae8fcb223a48ad74295ee0b7df5381df3087abc8",
  '{"role":"verify"}': "d861cd61d7ff84821f70e632a24eeacec8d092af52a79b397c0dc9fb156b60d2",
};

const STAGES = ["ralplan", "gate", "pr"];
const ROLES = ["verify", "discover", "attack"];
const FIX_ONLY_HEADING = "## Scope of this cycle: fix-only verification (scope lock)";
const FIX_ONLY_STANCE = "## Your stance: verify fixes and fix-diff regressions (fix-only wave)";
const IN_DIFF_TAG = 'diff_scope: "IN-DIFF"';
const OUTSIDE_DIFF_TAG = 'diff_scope: "OUTSIDE-DIFF"';

test("P-1.2 with monotonicGate and fixOnly false or omitted every skeleton is byte-identical to the legacy one", () => {
  for (const [key, digest] of Object.entries(LEGACY_878480F)) {
    const call = JSON.parse(key);
    assert.equal(sha(reviewSkeleton(call)), digest, `omitted flags: ${key}`);
    assert.equal(sha(reviewSkeleton({ ...call, reachability: false, monotonicGate: false, fixOnly: false })), digest, `explicit false: ${key}`);
  }
  for (const [key, digest] of Object.entries(REACHABILITY_F22DAB9)) {
    const call = JSON.parse(key);
    assert.equal(sha(reviewSkeleton({ ...call, reachability: true })), digest, `reachability, omitted flags: ${key}`);
    assert.equal(sha(reviewSkeleton({ ...call, reachability: true, monotonicGate: false, fixOnly: false })), digest, `reachability, explicit false: ${key}`);
  }
});

test("P-1.2 monotonicGate adds the test_hardening rule to every stage and role, capped at MINOR with no reachability", () => {
  for (const stage of STAGES)
    for (const role of ROLES)
      for (const reachability of [false, true]) {
        const legacy = reviewSkeleton({ stage, role, reachability });
        const text = reviewSkeleton({ stage, role, reachability, monotonicGate: true });
        assert.ok(!legacy.includes("test_hardening"), `${stage}/${role}: legacy has no test_hardening`);
        const rule = text.split("\n").filter((line) => line.includes("test_hardening")).join("\n");
        for (const token of ["test_hardening: true", "MINOR", "reachability", "gate_defect", "MAJOR"]) assert.ok(rule.includes(token), `${stage}/${role}: ${token}`);
        assert.ok(!text.includes(FIX_ONLY_HEADING), `${stage}/${role}: no fix-only scope without fixOnly`);
      }
});

test("P-5.1 FIX_ONLY_SCOPE and the fix-only verify body appear on a gate verify skeleton with fixOnly", () => {
  for (const monotonicGate of [false, true])
    for (const workspace of [false, true]) {
      const text = reviewSkeleton({ stage: "gate", role: "verify", fixOnly: true, monotonicGate, workspace });
      assert.ok(text.includes(FIX_ONLY_HEADING));
      assert.ok(text.includes(FIX_ONLY_STANCE));
      const start = text.indexOf(FIX_ONLY_HEADING);
      const section = text.slice(start, text.indexOf("\n\n", start));
      for (const token of ["diff_scope", "IN-DIFF", "OUTSIDE-DIFF", "coverage: true", "gate_defect: true", '"stakes"', "CRITICAL", "MAJOR"])
        assert.ok(section.includes(token), `scope section names ${token}`);
      assert.ok(text.includes("Read every changed test file in the diff."), "keeps TEST_INTEGRITY");
      assert.ok(!text.includes("For EVERY row of the AC trace table"), "omits CHECK_STRENGTH_TABLE");
      assert.ok(!text.includes("## Your stance: verify the merged result against the plan"), "replaces the full verify body");
      assert.ok(text.includes("## Fix ledger\n{{LEDGER}}"));
      assert.equal(text.includes("test_hardening: true"), monotonicGate);
    }
});

const renderedLines = (text) => text.split("\n");
const FIX_ONLY_DIRECTIVES = [
  '- Tag every MAJOR finding, other than one with gate_defect: true or scope_kind: "stakes", with diff_scope: "IN-DIFF" (in a changed hunk of the fix diff, or a defect the fix caused) or diff_scope: "OUTSIDE-DIFF" (in code the fix diff does not touch).',
  '- Do not submit a new MAJOR finding with coverage: true or with diff_scope: "OUTSIDE-DIFF". Report such a concern as MINOR or NOTE; it ships as a known issue.',
  '- These remain valid blockers: CRITICAL findings, findings with scope_kind: "stakes", gate defects (gate_defect: true), and IN-DIFF production regressions.',
];

test("P-5.1 the fix-only scope renders the MAJOR prohibition, the blocker exceptions and the diff_scope tag as directives", () => {
  for (const monotonicGate of [false, true])
    for (const workspace of [false, true])
      for (const reachability of [false, true]) {
        const lines = renderedLines(reviewSkeleton({ stage: "gate", role: "verify", fixOnly: true, monotonicGate, workspace, reachability }));
        const start = lines.indexOf(FIX_ONLY_HEADING);
        assert.ok(start >= 0, "scope heading rendered");
        const section = lines.slice(start, lines.indexOf("", start));
        for (const directive of FIX_ONLY_DIRECTIVES) assert.ok(section.includes(directive), `scope section directs: ${directive}`);
        assert.ok(!lines.some((line) => /^- Submit .*MAJOR/.test(line)), "no line invites a new MAJOR");
      }
});

const TEST_HARDENING_DIRECTIVE = "- Test hardening: a critique whose only claim is that a hypothetical wrong implementation could still pass a test that already passes and is not vacuous (it runs, and it asserts the behaviour), with no defect in what the shipped production code does and no gate defect, is marked test_hardening: true. It is capped at MINOR (MINOR or NOTE, never CRITICAL or MAJOR): it does not hold the gate and ships as a known issue. It needs no reachability and never carries gate_defect: true.";

test("P-2.1 monotonicGate renders the test_hardening severity ceiling, reachability exemption and gate_defect incompatibility as one directive", () => {
  for (const stage of STAGES)
    for (const role of ROLES)
      for (const reachability of [false, true])
        for (const fixOnly of [false, true]) {
          const lines = renderedLines(reviewSkeleton({ stage, role, reachability, monotonicGate: true, fixOnly }));
          const rules = lines.filter((line) => line.startsWith("- Test hardening:"));
          assert.deepEqual(rules, [TEST_HARDENING_DIRECTIVE], `${stage}/${role} reachability=${reachability} fixOnly=${fixOnly}`);
        }
});

test("P-5.1 fixOnly leaves discover, attack and non-gate skeletons unchanged", () => {
  for (const stage of STAGES)
    for (const role of ROLES) {
      if (stage === "gate" && role === "verify") continue;
      for (const monotonicGate of [false, true])
        for (const reachability of [false, true]) {
          const locked = reviewSkeleton({ stage, role, fixOnly: true, monotonicGate, reachability });
          const unlocked = reviewSkeleton({ stage, role, fixOnly: false, monotonicGate, reachability });
          assert.equal(locked, unlocked, `${stage}/${role}`);
          assert.ok(!locked.includes(FIX_ONLY_HEADING), `${stage}/${role}`);
          assert.ok(!locked.includes(FIX_ONLY_STANCE), `${stage}/${role}`);
          assert.ok(!locked.includes(IN_DIFF_TAG) && !locked.includes(OUTSIDE_DIFF_TAG), `${stage}/${role}`);
        }
    }
});
