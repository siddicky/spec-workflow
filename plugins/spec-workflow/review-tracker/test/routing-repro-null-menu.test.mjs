// Reproduction: an explicit null menu must fail closed before any inference request.
//
// Ported to the input contract. Assertions changed:
//   - `d.fallback` matched /routing_menu/  ->  `d.fallback` is "invalid input" and `d.invalid_field` is "routing_menu".
//     IC-3 / IC-8: a null menu is `invalid input` naming the field, and never means the default menu.
//   - `d.rules_only.tier` was "quick"  ->  `d.rules_only` is `{tier:"fixed", label:"invalid input", model, effort}`.
//     IC-8: an `invalid input` decision's rules-only arm is the fixed settings labelled `invalid input`.
// Kept: no request is made; routed and ran are the fixed settings.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("an explicit null menu fails closed before inference", (t) => {
  resetRouting();
  const spawn = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0, stdout: '{"ok":false,"error":"error: unexpected request"}',
  }));
  syncBuiltinESMExports();
  try {
    const req = validRequest("executor", { menu: null, facts: { tests_docs_only: true } });
    const fixed = req.fixed;
    const d = decide(req);
    assert.equal(spawn.mock.callCount(), 0);
    assert.equal(d.fallback, "invalid input");
    assert.equal(d.invalid_field, "routing_menu");
    assert.deepEqual(d.routed, { ...fixed, tier: null });
    assert.deepEqual(d.ran, { ...fixed, tier: null });
    assert.deepEqual(d.rules_only, { tier: "fixed", label: "invalid input", model: fixed.model, effort: fixed.effort });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-null-menu");
});
