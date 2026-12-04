// Reproduction: a missing fixed executor effort prevents live routing.
//
// Ported to the input contract. Assertions changed:
//   - `d.fallback` matched /fixed\.effort/  ->  `d.fallback` is "invalid input" and `d.invalid_field` is "fixed.effort".
//     IC-2 / IC-8: a missing `effort` on a build point is `invalid input` naming the field (effort is null-able on review
//     points only).
//   - `d.ran` was `{...fixed, effort: null, tier: null}`: unchanged in value; IC-8 records the missing key as null.
// Kept: routed equals ran, and no answers.
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

test("a missing fixed executor effort prevents live routing", (t) => {
  resetRouting();
  setFake({ complexity: 2, capability: 2 });
  const req = validRequest("executor", { fixed: { effort: undefined } });
  const { effort, ...fixed } = req.fixed;
  assert.equal(effort, undefined);
  const d = decide(req);
  assert.deepEqual(d.ran, { ...fixed, effort: null, tier: null });
  assert.deepEqual(d.routed, d.ran);
  assert.equal(d.fallback, "invalid input");
  assert.equal(d.invalid_field, "fixed.effort");
  assert.equal(d.answers, null);
  resetRouting();
  pinRan(t, "R:routing-repro-missing-fixed-effort");
});
