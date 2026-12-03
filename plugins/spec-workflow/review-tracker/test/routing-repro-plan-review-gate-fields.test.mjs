// Ported to the Input contract. Assertions changed:
//   - `deepEqual(sent.state.landed_tasks, [])` is now `Object.hasOwn(sent.state, "landed_tasks") === false`, and
//     `sent.state.gate_scope === null` is now `Object.hasOwn(sent.state, "gate_scope") === false`: the plan_review state has no
//     `landed_tasks` and no `gate_scope` key at all (IC-5), so the request carries neither, whatever the caller passed.
//   - Added, the same rule stated whole: the keys of the state sent are exactly the plan_review allow-list of IC-5.
//   - Unchanged: sent.state.point is "plan_review". The caller's state still passes `landed_tasks` and a `gate_scope` object (an
//     unlisted key is ignored, IC-5). The mocked stdout is a valid child output (`{"ok":false,"error":"error: offline"}`).
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a plan-review request excludes landed gate tasks and gate scope", (t) => {
  resetRouting();
  let sent;
  t.mock.method(childProcess, "spawnSync", (_node, _args, options) => {
    sent = JSON.parse(options.input);
    return { status: 0, stdout: '{"ok":false,"error":"error: offline"}' };
  });
  syncBuiltinESMExports();
  try {
    decide(validRequest("plan_review", {
      mode: "shadow",
      fixed: { vendor: "codex", model: "fixed-model", effort: "medium" },
      state: {
        landed_tasks: [{ id: "T-1", title: "Gate task" }],
        gate_scope: { scope: "full", why: "Gate scope", lines: 120, files: 5 },
      },
    }));
    assert.equal(sent.state.point, "plan_review");
    assert.equal(Object.hasOwn(sent.state, "landed_tasks"), false);
    assert.equal(Object.hasOwn(sent.state, "gate_scope"), false);
    assert.deepEqual(Object.keys(sent.state), ["point", "role", "lens", "cycle", "diffstat", "open_findings", "awaiting_attestation", "stakes"]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-plan-review-gate-fields");
});
