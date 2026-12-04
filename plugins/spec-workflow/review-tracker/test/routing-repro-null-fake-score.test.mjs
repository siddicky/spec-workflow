// Ported to the Input contract. Assertions changed:
//   - `decision.fallback === "error: malformed answers"` is now `"invalid answer"`: an answer outside IC-4 (here a null Score) is the
//     reason "invalid answer", not an `error: ...` string (IC-4, IC-8).
//   - Added, as the contract's outcome for a malformed answer: `answers` is null and `answers_received` holds the raw answer as
//     received (the fake's complexity Score is null; the other three answers are the fake's defaults).
//   - Unchanged: routed and ran equal the fixed settings.
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("an explicitly null fake score falls back", (t) => {
  resetRouting();
  process.env.REVIEW_TRACKER_ROUTING_FAKE = '{"complexity":null}';
  const fixed = { vendor: "codex", model: "fixed-model", effort: "medium" };
  const decision = decide(validRequest("executor", { fixed }));
  assert.equal(decision.fallback, "invalid answer");
  assert.equal(decision.answers, null);
  assert.equal(decision.answers_received.complexity.score, null);
  assert.deepEqual(decision.routed, { ...fixed, tier: null });
  assert.deepEqual(decision.ran, { ...fixed, tier: null });
  resetRouting();
  pinRan(t, "R:routing-repro-null-fake-score");
});
