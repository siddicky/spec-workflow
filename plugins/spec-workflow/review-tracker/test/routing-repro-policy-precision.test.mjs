// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. `tierFromAnswers` takes IC-4-valid answers and `applyGuards` takes validated facts (IC-1, all ten keys),
// so the answers come from answersAt/validAnswers and the facts from validRequest("attester"); every expected value is as before
// (nothing is rounded: PD-1 compares raw values, and `applyGuards` is called with role "attester" as the decision does).
import test from "node:test";
import assert from "node:assert/strict";
import { applyGuards, tierFromAnswers } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { answersAt, validAnswers, validRequest } from "./routing-fixtures.mjs";

test("a score below the confidence floor falls back even at floating-point precision", (t) => {
  const answers = validAnswers({
    complexity: { score: 1, confidence: 0.34 - Number.EPSILON },
    capability_deserved: { score: 1, confidence: 0.9 },
    needs_deep_reasoning: { noul: 0.1 },
    touches_stakes: { noul: 0 },
  });
  assert.deepEqual(tierFromAnswers(answers), { fallback: "low confidence" });
  pinRan(t, "R:routing-repro-policy-precision");
});

test("a reasoning probability below the cutoff does not change the tier", (t) => {
  const result = tierFromAnswers(answersAt(1, 1, 0.6999, 0));
  assert.deepEqual(result, { demand: 0.25, tier: "quick" });
  pinRan(t, "R:routing-repro-policy-precision");
});

test("a stakes probability below the floor does not raise the tier", (t) => {
  const request = validRequest("attester");
  const result = applyGuards({
    tier: "quick",
    point: "attester",
    role: request.role,
    facts: request.facts,
    answers: answersAt(1, 1, 0.1, 0.2999),
  });
  assert.deepEqual(result, { tier: "quick", guards: [] });
  pinRan(t, "R:routing-repro-policy-precision");
});
