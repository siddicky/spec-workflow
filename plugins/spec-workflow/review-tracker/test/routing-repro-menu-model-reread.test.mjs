// Effort-only IC-3 menu single-read invariant: the menu is validated once (each entry's `effort` field read once),
// so the first read is the effort that runs ("high") while the configured model ("fixed-model") stays fixed.
import test from "node:test";
import assert from "node:assert/strict";
import { decide, defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

test("the first and only menu effort read is the effort selected", (t) => {
  resetRouting();
  setFake({ complexity: 2, capability: 2 });
  const menu = defaultMenu();
  let reads = 0;
  Object.defineProperty(menu.codex.find((e) => e.tier === "standard"), "effort", {
    enumerable: true,
    get() { return ++reads === 1 ? "high" : "low"; },
  });
  const decision = decide(validRequest("executor", {
    menu,
    fixed: { vendor: "codex", model: "fixed-model", effort: "medium" },
  }));
  assert.deepEqual(decision.ran, { vendor: "codex", model: "fixed-model", effort: "high", tier: "standard" });
  assert.equal(reads, 1);
  resetRouting();
  pinRan(t, "R:routing-repro-menu-model-reread");
});
