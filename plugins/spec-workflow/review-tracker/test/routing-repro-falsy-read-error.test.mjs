// Ported to the Input contract. Assertions changed:
//   - `assert.match(decision.fallback, /fixed\.model/)` is now `assert.equal(decision.fallback, "invalid input")` plus
//     `invalid_field === "fixed.model"`: the field path is no longer in the reason; the reason is exactly "invalid input" and the
//     path is `invalid_field` (IC-2, IC-8). A getter throwing `undefined` is still an unreadable field, not a missing one.
//   - Unchanged: ran is the fixed settings with model null, and no request is made (the mocked spawnSync is never called).
//   - The mock's stdout is a valid child output (`{"ok":false,"error":"error: offline"}`); it is never used.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a getter throwing undefined cannot be treated as a missing fixed model", (t) => {
  resetRouting();
  const spawn = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0, stdout: '{"ok":false,"error":"error: offline"}',
  }));
  syncBuiltinESMExports();
  try {
    const request = validRequest("executor");
    request.fixed = { vendor: "codex", effort: "medium", tier: null, get model() { throw undefined; } };
    const decision = decide(request);
    assert.equal(decision.fallback, "invalid input");
    assert.equal(decision.invalid_field, "fixed.model");
    assert.deepEqual(decision.ran, { vendor: "codex", model: null, effort: "medium", tier: null });
    assert.equal(spawn.mock.callCount(), 0);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-falsy-read-error");
});
