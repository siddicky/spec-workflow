// Ported to the Input contract. Assertions changed:
//   - `decision.rules_only.tier === "quick"` is now `deepEqual(decision.rules_only, {tier: "fixed", label: "invalid input", model, effort})`:
//     a menu outside IC-3 (here an effort the CLI does not accept) makes the decision `invalid input`, and the rules-only arm of an
//     invalid-input decision is the fixed settings labelled `invalid input` (IC-3, IC-8; PD-4).
//   - Added, as the contract's outcome for the same input: fallback is exactly "invalid input" (IC-8), invalid_field is
//     "routing_menu.codex.standard.effort" (IC-3), and no request was made (the request log stays empty).
//   - Unchanged: ran and routed equal the fixed settings, and a fallback is set.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide, defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, startLog, validRequest } from "./routing-fixtures.mjs";

test("a live route falls back when the selected menu effort is unsupported", (t) => {
  resetRouting();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-repro-menu-effort-"));
  try {
    const log = startLog(dir);
    setFake({ complexity: 2, capability: 2 });
    const menu = defaultMenu();
    menu.codex.find((e) => e.tier === "standard").effort = "ultra";
    const fixed = { vendor: "codex", model: "fixed-model", effort: "xhigh" };
    const decision = decide(validRequest("executor", { facts: { tests_docs_only: true }, menu, fixed, mode: "live" }));
    assert.deepEqual(decision.ran, { ...fixed, tier: null });
    assert.deepEqual(decision.routed, { ...fixed, tier: null });
    assert.ok(decision.fallback);
    assert.equal(decision.fallback, "invalid input");
    assert.equal(decision.invalid_field, "routing_menu.codex.standard.effort");
    assert.deepEqual(decision.rules_only, { tier: "fixed", label: "invalid input", model: "fixed-model", effort: "xhigh" });
    assert.equal(log.count(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    resetRouting();
  }
  pinRan(t, "R:routing-repro-decide-invalid-menu-effort");
});
