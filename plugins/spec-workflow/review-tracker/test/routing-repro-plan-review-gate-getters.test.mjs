// Ported to the Input contract. Assertions changed:
//   - `d.fallback === "error: offline"` is now `d.fallback === "error"` with `d.error_detail === "offline"`: the reason is exactly
//     "error" and the child's detail moved to error_detail (IC-8).
//   - Unchanged: the gate-only getters (`landed_tasks`, `gate_scope`) are never read for plan_review (IC-5: not in its allow-list),
//     and exactly one request is made.
//   - The mocked stdout is a valid child output (`{"ok":false,"error":"error: offline"}`).
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

const fixed = { vendor: "codex", model: "fixed-model", effort: "medium" };

test("plan-review never reads gate-only fields", (t) => {
  resetRouting();
  const spawn = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0, stdout: '{"ok":false,"error":"error: offline"}',
  }));
  syncBuiltinESMExports();
  try {
    const reads = [];
    const request = validRequest("plan_review", { mode: "shadow", fixed });
    Object.defineProperty(request.state, "landed_tasks", { enumerable: true, get() { reads.push("landed_tasks"); throw Error("gate only"); } });
    Object.defineProperty(request.state, "gate_scope", { enumerable: true, get() { reads.push("gate_scope"); throw Error("gate only"); } });
    const d = decide(request);
    assert.deepEqual(reads, []);
    assert.equal(spawn.mock.callCount(), 1);
    assert.equal(d.fallback, "error");
    assert.equal(d.error_detail, "offline");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-plan-review-gate-getters");
});
