// Reproduction: a fallback from malformed facts still records a rules-only pick.
//
// Ported to the input contract. Assertions changed:
//   - `d.fallback` matched /facts\.streak/  ->  `d.fallback` is "invalid input" and `d.invalid_field` is "facts.streak".
//     IC-1 / IC-8: a wrong-type fact is `invalid input` naming the dotted field.
//   - `d.rules_only` was `{tier:"fixed", model, effort}`  ->  `{tier:"fixed", label:"invalid input", model, effort}`.
//     IC-8: an `invalid input` decision's rules-only arm is the fixed settings labelled `invalid input`.
// Kept: ran is the fixed settings.
import assert from "node:assert/strict";
import test from "node:test";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a fallback from malformed facts still records a rules-only pick", (t) => {
  resetRouting();
  const req = validRequest("executor", { facts: { protected: false, streak: "2", tests_docs_only: true } });
  const fixed = req.fixed;
  const d = decide(req);

  assert.equal(d.fallback, "invalid input");
  assert.equal(d.invalid_field, "facts.streak");
  assert.deepEqual(d.ran, { ...fixed, tier: null });
  assert.deepEqual(d.rules_only, {
    tier: "fixed", label: "invalid input", model: fixed.model, effort: fixed.effort,
  });
  pinRan(t, "R:routing-repro-fallback-rules-pick");
});
