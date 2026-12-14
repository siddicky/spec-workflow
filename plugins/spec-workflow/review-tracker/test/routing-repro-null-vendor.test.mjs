// Effort-only IC-3 menu contract: `executor_vendor` is refused outright (`is not allowed here`),
// and null / non-object `models` or null vendor tier lists are refused naming the entry.
import test from "node:test";
import assert from "node:assert/strict";
import { validateMenu } from "../server/router.mjs";
import { effortError } from "../server/prompts.mjs";
import { pinRan } from "./routing-pins.mjs";
import { validRequest } from "./routing-fixtures.mjs";

test("executor_vendor and null/non-object menu entries are refused", (t) => {
  const withExecutorVendor = {
    ...validRequest("executor").menu,
    executor_vendor: { quick: null, standard: "run", high: "run" },
  };
  const evResult = validateMenu(withExecutorVendor, { effortError });
  assert.equal(evResult.ok, false);
  assert.match(evResult.error, /routing_menu\.executor_vendor: is not allowed here/);

  const withNullModels = { ...validRequest("executor").menu, models: null };
  const nullModelsResult = validateMenu(withNullModels, { effortError });
  assert.equal(nullModelsResult.ok, false);
  assert.match(nullModelsResult.error, /routing_menu\.models: must not be null/);

  const withNonObjModels = { ...validRequest("executor").menu, models: "bad" };
  const nonObjModelsResult = validateMenu(withNonObjModels, { effortError });
  assert.equal(nonObjModelsResult.ok, false);
  assert.match(nonObjModelsResult.error, /routing_menu\.models:.*must be an object/);

  const withNullVendor = { ...validRequest("executor").menu, codex: null };
  const nullVendorResult = validateMenu(withNullVendor, { effortError });
  assert.equal(nullVendorResult.ok, false);
  assert.match(nullVendorResult.error, /routing_menu\.codex: must not be null/);

  pinRan(t, "R:routing-repro-null-vendor");
});
