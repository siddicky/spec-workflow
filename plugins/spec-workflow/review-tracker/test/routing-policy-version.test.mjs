// Routing policies are versions: a run keeps the one it was created under, a decision records it, replay finds it again. Editing
// the constants of v1 would change what live runs decide and what stored decisions replay as, so v2 is a second set beside it.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ROUTING_POLICIES, ROUTING_POLICY, ROUTING_POLICY_V1, ROUTING_POLICY_V2, applyGuards, decide, policyFor, policyVersionFor, replayDecision, replayDifferences, rulesOnlyTier, tierFromAnswers,
} from "../server/router.mjs";
import { answersAt, resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

const V1 = "routing-policy-v1";
const V2 = "routing-policy-v2";

test("v1 keeps the constants it shipped with, and a name no version has is no policy", () => {
  assert.deepEqual({ ...ROUTING_POLICY_V1 }, { version: V1, w_complexity: 0.55, w_capability: 0.45, nudge: 0.1, nudge_at: 0.7, cut_standard: 0.3, cut_high: 0.65, confidence_floor: 0.34, stakes_floor: 0.3, timeout_ms: 3500 });
  assert.equal(ROUTING_POLICY, ROUTING_POLICY_V1, "what an unnamed run or decision means");
  assert.equal(policyFor(V1), ROUTING_POLICY_V1);
  assert.equal(policyFor(V2), ROUTING_POLICY_V2);
  assert.deepEqual(Object.keys(ROUTING_POLICIES), [V1, V2]);
  for (const bad of ["routing-policy-v3", "", null, undefined, 2, {}, "constructor", "__proto__"]) assert.equal(policyFor(bad), null, String(bad));
  assert.ok(Object.isFrozen(ROUTING_POLICY_V1) && Object.isFrozen(ROUTING_POLICY_V2));
});

test("a new run takes v2 only while it is shadowed, and v1 for anything else unless it names a version", () => {
  assert.equal(policyVersionFor({ mode: "shadow" }), V2);
  for (const mode of ["live", "off", undefined]) assert.equal(policyVersionFor({ mode }), V1, String(mode));
  assert.equal(policyVersionFor({ mode: "live", requested: V2 }), V2);
  assert.equal(policyVersionFor({ mode: "shadow", requested: V1 }), V1);
});

// demand 0.75 (complexity 3, capability 3, no nudge): above v1's cut_high 0.65, below v2's 0.9
test("the same answers make a different tier under each version", () => {
  const answers = answersAt(3, 3);
  assert.equal(tierFromAnswers(answers, ROUTING_POLICY_V1).tier, "high");
  assert.equal(tierFromAnswers(answers, ROUTING_POLICY_V2).tier, "standard");
  assert.equal(tierFromAnswers(answers).tier, "high", "no policy given: v1");
});

const guard = (kind, stakes, extra = {}) => applyGuards({ tier: "quick", point: kind, role: kind, facts: { protected: false, streak: 0, iteration: 1, ...extra }, answers: answersAt(0, 0, 0.1, stakes), policy: extra.policy ?? ROUTING_POLICY_V2 });
test("v2: a stakes-only floor is standard for an attester and high from the second threshold; an executor's has its own threshold", () => {
  assert.equal(guard("attester", 0.1).tier, "quick");
  assert.equal(guard("attester", 0.3).tier, "standard");
  assert.equal(guard("attester", 0.69).tier, "standard");
  assert.equal(guard("attester", 0.7).tier, "high");
  assert.equal(guard("executor", 0.3).tier, "quick");
  assert.equal(guard("executor", 0.69).tier, "quick");
  assert.equal(guard("executor", 0.7).tier, "standard");
  assert.match(guard("attester", 0.5).guards[0].why, /touches_stakes 0\.5 >= 0\.3 \(high from 0\.7\)/);
});

test("v2: a protected path alone still floors an attester at high and an executor at standard, with any stakes", () => {
  assert.equal(applyGuards({ tier: "quick", point: "attester", role: "attester", facts: { protected: true }, answers: answersAt(0, 0, 0.1, 0), policy: ROUTING_POLICY_V2 }).tier, "high");
  assert.equal(applyGuards({ tier: "quick", point: "executor", role: "executor", facts: { protected: true, iteration: 1 }, answers: answersAt(0, 0, 0.1, 0), policy: ROUTING_POLICY_V2 }).tier, "standard");
  // a protected path and middling stakes: the higher floor wins, the reason names both
  const both = applyGuards({ tier: "quick", point: "attester", role: "attester", facts: { protected: true }, answers: answersAt(0, 0, 0.1, 0.5), policy: ROUTING_POLICY_V2 });
  assert.equal(both.tier, "high");
  assert.match(both.guards[0].why, /^protected path and touches_stakes 0\.5/);
});

test("v1: the stakes floor is shared and an attester's goes straight to high, as before", () => {
  assert.equal(guard("attester", 0.3, { policy: ROUTING_POLICY_V1 }).tier, "high");
  assert.equal(guard("executor", 0.3, { policy: ROUTING_POLICY_V1 }).tier, "standard");
  assert.equal(guard("executor", 0.29, { policy: ROUTING_POLICY_V1 }).tier, "quick");
  assert.equal(guard("attester", 0.3, { policy: ROUTING_POLICY_V1 }).guards[0].why, "touches_stakes 0.3 >= 0.3");
});

test("the monotonic and escalation guards are the same in both versions (D9, D10)", () => {
  for (const policy of [ROUTING_POLICY_V1, ROUTING_POLICY_V2]) {
    assert.equal(applyGuards({ tier: "quick", point: "attester", role: "attester", facts: { min_tier: "high", protected: false }, answers: answersAt(0, 0, 0.1, 0), policy }).tier, "high");
    assert.equal(applyGuards({ tier: "quick", point: "executor", role: "executor", facts: { iteration: 3, protected: false }, answers: answersAt(0, 0, 0.1, 0), policy }).tier, "high");
  }
});

// a live executor decision under a saved routing that names (or does not name) a policy
const made = (savedRouting, cfg = { complexity: 3, capability: 3 }, overrides = {}) => {
  resetRouting();
  setFake(cfg);
  const d = decide(validRequest("executor", { mode: savedRouting, ...overrides }));
  resetRouting();
  return d;
};

test("a decision uses the policy its run saved and records that version", () => {
  const unnamed = made("live");
  assert.equal(unnamed.policy_version, V1);
  assert.equal(unnamed.trace.tier, "high");
  const v1 = made({ mode: "live", policy_version: V1 });
  assert.equal(v1.policy_version, V1);
  assert.equal(v1.routed.tier, "high");
  const v2 = made({ mode: "live", policy_version: V2 });
  assert.equal(v2.policy_version, V2);
  assert.equal(v2.trace.tier, "standard");
  assert.equal(v2.routed.tier, "standard");
  assert.equal(v2.ran.tier, "standard", "live: the worker runs what was routed");
  // a name no version has is never read as a policy: the run falls back to v1, and the decision says so
  const unknown = made({ mode: "live", policy_version: "routing-policy-v9" });
  assert.equal(unknown.policy_version, V1);
  assert.equal(unknown.routed.tier, "high");
});

test("in shadow a v2 decision records the routed tier and runs the fixed settings", () => {
  const d = made({ mode: "shadow", policy_version: V2 });
  assert.equal(d.policy_version, V2);
  assert.equal(d.routed.tier, "standard");
  assert.deepEqual(d.ran, d.fixed_choice);
});

test("a fallback decision records the policy of its run too", () => {
  const d = made({ mode: "live", policy_version: V2 }, { throw: true });
  assert.equal(d.fallback, "error");
  assert.equal(d.policy_version, V2);
});

test("the rules-only arm does not depend on the policy", () => {
  const a = made({ mode: "live", policy_version: V1 });
  const b = made({ mode: "live", policy_version: V2 });
  assert.deepEqual(a.rules_only, b.rules_only);
  for (const policy of [ROUTING_POLICY_V1, ROUTING_POLICY_V2]) assert.equal(rulesOnlyTier({ tests_docs_only: true, protected: false }, { point: "executor", role: "executor", policy }), "quick");
});

const ctx = (point = "executor") => ({ menu: validRequest(point).menu, ceiling: null });
test("a stored decision replays under the version it names, whatever the default is", () => {
  const d1 = made({ mode: "live", policy_version: V1 });
  const d2 = made({ mode: "live", policy_version: V2 });
  assert.deepEqual(replayDifferences(d1, replayDecision(d1, null, ctx())), []);
  assert.deepEqual(replayDifferences(d2, replayDecision(d2, null, ctx())), [], "v2 replays as v2 with no policy given");
  assert.deepEqual(replayDifferences(d2, replayDecision(d2, undefined, ctx())), []);
  // counterfactuals: the other version moves the tier, and the difference shows
  assert.ok(replayDifferences(d2, replayDecision(d2, ROUTING_POLICY_V1, ctx())).includes("routed"));
  assert.ok(replayDifferences(d1, replayDecision(d1, ROUTING_POLICY_V2, ctx())).includes("routed"));
  // a decision that names no version is a v1 one (every decision stored before versions were executable)
  const old = { ...d1 };
  delete old.policy_version;
  assert.deepEqual(replayDifferences(old, replayDecision(old, null, ctx())), []);
  // one that names a version nobody has replays as v1: it differs when v1 would have routed differently
  const alien = { ...d2, policy_version: "routing-policy-v9" };
  assert.ok(replayDifferences(alien, replayDecision(alien, null, ctx())).includes("routed"));
});

test("a request failure is judged by the timeout of the policy it was recorded under, not by a counterfactual's", () => {
  const timeout = made({ mode: "live", policy_version: V2 }, { complexity: 0, capability: 0, delay_ms: 10000 });
  assert.equal(timeout.fallback, "timeout");
  assert.deepEqual(replayDifferences(timeout, replayDecision(timeout, { ...ROUTING_POLICY_V2, timeout_ms: 1000 }, ctx())), []);
  assert.deepEqual(replayDifferences(timeout, replayDecision(timeout, null, ctx())), []);
});
