// Ported from commit 4831050 to the input contract (model-routing plan step 2). A regression test only: an exotic object
// (a getter that throws) is outside IC-0, so it is kept as it was and not hardened further.
// Assertion changes: none. `fixed_reason` "fixed assignment" is valid and decided first (IC-1, "Order"), so the decision is a
// `fixed` one whose `ran` is the fixed settings; the unreadable extra key of `fixed` (not an IC-2 key, never read) does not
// change that. The request is built by validRequest and the exotic `fixed` object is put on it afterwards, because the
// helper's override merge would itself read the getter.
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("an unreadable extra field cannot make the router throw", (t) => {
  resetRouting();
  const request = validRequest("executor", { mode: "shadow", facts: { fixed_reason: "fixed assignment" } });
  request.fixed = {
    vendor: "claude",
    model: "fixed-model",
    effort: "xhigh",
    get operator_note() {
      throw new Error("operator note is unavailable");
    },
  };
  let decision;
  assert.doesNotThrow(() => {
    decision = decide(request);
  });
  assert.deepEqual(decision.ran, {
    vendor: "claude", model: "fixed-model", effort: "xhigh", tier: null,
  });
  pinRan(t, "R:routing-repro-emergency-throw");
});
