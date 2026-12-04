// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. IC-3 says `executor_vendor` values are `claude`, `codex` or `run`, so an explicit null is outside
// the menu shape and `validateMenu` refuses it naming the entry. The menu is taken from validRequest.
import test from "node:test";
import assert from "node:assert/strict";
import { validateMenu } from "../server/router.mjs";
import { effortError } from "../server/prompts.mjs";
import { pinRan } from "./routing-pins.mjs";
import { validRequest } from "./routing-fixtures.mjs";

test("an explicitly null executor vendor is invalid", (t) => {
  const menu = validRequest("executor").menu;
  menu.executor_vendor.quick = null;
  const result = validateMenu(menu, { effortError });
  assert.equal(result.ok, false);
  assert.match(result.error, /executor_vendor\.quick/);
  pinRan(t, "R:routing-repro-null-vendor");
});
