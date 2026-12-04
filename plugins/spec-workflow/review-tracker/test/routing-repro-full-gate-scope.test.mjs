// Reproduction: a full-gate state built without measured line or file counts can be routed.
//
// Ported to the input contract. Assertions changed:
//   - the builder input `gate_scope: {scope, why, sat_out}` is now the string "full", and
//     `d.state.gate_scope` deepEqual `{scope:"full", why, lines:null, files:null}` is now deepEqual "full".
//     IC-5 / IC-5a: `gate_scope` is exactly "light" or "full"; the state carries no `why`, `lines` or `files`.
//   - `buildReviewState(input)` is called as `buildReviewState(input, "gate")` (the state builders take the point).
// Kept: no fallback; the decision runs the `standard` tier.
import assert from "node:assert/strict";
import test from "node:test";
import { buildReviewState, decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

test("a full-gate scope with unmeasured line and file counts can be routed", (t) => {
  resetRouting();
  setFake({});

  const state = buildReviewState({
    point: "gate",
    role: "verify",
    cycle: 2,
    gate_scope: "full",
  }, "gate");
  const d = decide(validRequest("gate", { state, cycle: 2, facts: { protected: true } }));

  assert.equal(d.fallback, undefined);
  assert.deepEqual(d.state.gate_scope, "full");
  assert.equal(d.ran.tier, "standard");
  resetRouting();
  pinRan(t, "R:routing-repro-full-gate-scope");
});
