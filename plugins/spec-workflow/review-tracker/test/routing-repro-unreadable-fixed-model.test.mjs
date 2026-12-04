// Ported to the Input contract. Assertions changed:
//   - `assert.match(decision.fallback, /^error/)` is now `assert.equal(decision.fallback, "invalid input")` plus
//     `invalid_field === "fixed.model"`: an unreadable `fixed.model` is invalid input, not an `error` reason (IC-2, IC-8).
//   - `rules_only.tier === "quick"` is now `{tier: "fixed", label: "invalid input", model: null, effort: "medium"}`: the rules-only
//     arm of an invalid-input decision is the fixed settings (the unreadable field recorded as null) labelled `invalid input` (PD-4).
//   - Unchanged: ran is the fixed settings with model null, and no request is made (the mocked spawnSync is never called).
//   - The mock's stdout is a valid child output (IC-4-valid answers); it is never used because no request is made.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validAnswers, validRequest } from "./routing-fixtures.mjs";

test("a failure reading the fixed model falls back without requesting a route", (t) => {
  resetRouting();
  const request = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0,
    stdout: JSON.stringify({ ok: true, answers: validAnswers(), model: "fake-routing", usage: null }),
  }));
  syncBuiltinESMExports();
  try {
    const fixed = { vendor: "codex", effort: "medium", tier: null, get model() { throw new Error("fixed model could not be read"); } };
    const req = validRequest("executor", { facts: { tests_docs_only: true } });
    req.fixed = fixed;
    const decision = decide(req);
    assert.equal(decision.fallback, "invalid input");
    assert.equal(decision.invalid_field, "fixed.model");
    assert.deepEqual(decision.ran, { vendor: "codex", model: null, effort: "medium", tier: null });
    assert.deepEqual(decision.rules_only, { tier: "fixed", label: "invalid input", model: null, effort: "medium" });
    assert.equal(request.mock.callCount(), 0);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-unreadable-fixed-model");
});
