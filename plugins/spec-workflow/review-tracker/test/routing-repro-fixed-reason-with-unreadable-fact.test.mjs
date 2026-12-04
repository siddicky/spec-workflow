// Ported to the Input contract. Assertions changed: none beyond the request now being complete (every other field comes from
// validRequest, so nothing but the unreadable fact is invalid). The assertions (fixed decision, no fallback, rules_only null, ran =
// fixed settings) are unchanged and are what the contract decides: a valid non-empty facts.fixed_reason gives a `fixed` decision
// whatever else is invalid, and an unreadable `facts.protected` is only a fact that counts as true (IC-1; PD-4 precedence rule 2).
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a readable fixed reason survives an unrelated unreadable fact", (t) => {
  resetRouting();
  const fixed = { vendor: "codex", model: "fixed-model", effort: "medium" };
  // validRequest merges plain-object overrides by spreading them, which would run the getter: build the facts object here.
  const facts = { ...validRequest("gate").facts, fixed_reason: "closing gate" };
  Object.defineProperty(facts, "protected", { enumerable: true, get() { throw new Error("could not read protected paths"); } });
  const request = validRequest("gate", { fixed });
  request.facts = facts;
  const decision = decide(request);
  assert.equal(decision.fixed, "closing gate");
  assert.equal(decision.fallback, undefined);
  assert.equal(decision.rules_only, null);
  assert.deepEqual(decision.ran, { ...fixed, tier: null });
  resetRouting();
  pinRan(t, "R:routing-repro-fixed-reason-with-unreadable-fact");
});
