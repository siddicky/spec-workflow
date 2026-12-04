// Ported to the Input contract. Assertions changed: none. The state now comes from validRequest (every IC-5 key present); the
// unlisted `diff_hunks` getter is added to it. The contract decides the unchanged assertions: a state key outside the allow-list
// of the point is ignored and never read (IC-5), so the request succeeds (no fallback) and the standard tier runs for scores (2, 2).
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

test("an unlisted state field is ignored before the routing request", (t) => {
  resetRouting();
  setFake({ complexity: 2, capability: 2 });
  let reads = 0;
  const request = validRequest("executor", { fixed: { vendor: "codex", model: "fixed-model", effort: "high" } });
  Object.defineProperty(request.state, "diff_hunks", {
    enumerable: true,
    get() { reads++; throw new Error("diff hunks are unavailable"); },
  });
  const decision = decide(request);
  assert.equal(reads, 0);
  assert.equal(decision.fallback, undefined);
  assert.equal(decision.ran.tier, "standard");
  resetRouting();
  pinRan(t, "R:routing-repro-unlisted-state-getter");
});
