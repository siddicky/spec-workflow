// Ported to the Input contract. Assertions changed: none in the assertions themselves. The menu is now the IC-3 shape (arrays of
// {tier, model, effort} entries), so the getter is defined on the codex standard entry found in the array. The contract decides
// the unchanged assertions: the menu is validated once (each field read once, IC-3), so the first read is the model that runs
// ("approved-model") and the entry is read exactly once.
import test from "node:test";
import assert from "node:assert/strict";
import { decide, defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

test("the first and only menu model read is the model selected", (t) => {
  resetRouting();
  setFake({ complexity: 2, capability: 2 });
  const menu = defaultMenu();
  let reads = 0;
  Object.defineProperty(menu.codex.find((e) => e.tier === "standard"), "model", {
    enumerable: true,
    get() { return ++reads === 1 ? "approved-model" : "different-model"; },
  });
  const decision = decide(validRequest("executor", {
    menu,
    fixed: { vendor: "codex", model: "fixed-model", effort: "medium" },
  }));
  assert.deepEqual(decision.ran, { vendor: "codex", model: "approved-model", effort: "medium", tier: "standard" });
  assert.equal(reads, 1);
  resetRouting();
  pinRan(t, "R:routing-repro-menu-model-reread");
});
