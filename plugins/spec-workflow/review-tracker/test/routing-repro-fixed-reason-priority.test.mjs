// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. A valid non-empty `facts.fixed_reason` is decided first, whatever else is invalid (IC-1, "Order"):
// the state here is invalid (`cycle: 1n`), and the decision is still a `fixed` one with no fallback, `rules_only` null and
// the fixed settings in `ran`.
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a closing gate stays fixed when its state cannot be serialized", (t) => {
  resetRouting();
  const fixed = { vendor: "codex", model: "fixed-model", effort: "medium" };
  const decision = decide(validRequest("gate", {
    mode: "shadow",
    facts: { fixed_reason: "closing gate" },
    fixed,
    state: { cycle: 1n },
  }));
  assert.equal(decision.fixed, "closing gate");
  assert.equal(decision.fallback, undefined);
  assert.equal(decision.rules_only, null);
  assert.deepEqual(decision.ran, { ...fixed, tier: null });
  pinRan(t, "R:routing-repro-fixed-reason-priority");
});
