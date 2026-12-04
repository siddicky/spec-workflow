// Ported to the Input contract. Assertions changed:
//   - `assert.match(decision.fallback, /^error/)` is now `assert.equal(decision.fallback, "invalid input")` with
//     `invalid_field === "facts"`: an unreadable facts object is invalid input (IC-1, IC-8), not an `error` reason.
//   - Unchanged: routed and ran equal the fixed settings. Added (same outcome): no request is made.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startLog, validRequest } from "./routing-fixtures.mjs";

test("a revoked facts object falls back to the fixed settings", (t) => {
  resetRouting();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-repro-revoked-facts-"));
  try {
    const log = startLog(dir);
    const fixed = { vendor: "codex", model: "fixed-model", effort: "medium" };
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    // set after validRequest: its override check would call Array.isArray on the revoked proxy, which throws
    const request = validRequest("executor", { fixed });
    request.facts = proxy;
    const decision = decide(request);
    assert.equal(decision.fallback, "invalid input");
    assert.equal(decision.invalid_field, "facts");
    assert.deepEqual(decision.routed, { ...fixed, tier: null });
    assert.deepEqual(decision.ran, { ...fixed, tier: null });
    assert.equal(log.count(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    resetRouting();
  }
  pinRan(t, "R:routing-repro-revoked-facts");
});
