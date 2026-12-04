// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. The old assertion `ok(decision.fallback)` is kept as it was; under IC-4 and IC-8 the out-of-range
// Score (score 5) is an `invalid answer`, which is a fallback, so routed and ran stay the fixed settings and the rules-only
// arm is still the "quick" pick of a docs-only change.
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

test("out-of-range inference answers fall back to the fixed settings", (t) => {
  resetRouting();
  setFake({ complexity: 5 });
  const fixed = { vendor: "claude", model: "fixed-model", effort: "xhigh" };
  const decision = decide(validRequest("executor", { facts: { tests_docs_only: true }, fixed }));
  assert.deepEqual(decision.routed, { ...fixed, tier: null });
  assert.deepEqual(decision.ran, { ...fixed, tier: null });
  assert.ok(decision.fallback);
  assert.equal(decision.rules_only.tier, "quick");
  resetRouting();
  pinRan(t, "R:routing-repro-malformed-live-answer");
});
