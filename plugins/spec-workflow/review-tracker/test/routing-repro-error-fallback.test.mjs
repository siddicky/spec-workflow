// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes:
//  1. `decision.fallback` matched /^error/ (a state that cannot be serialized was an error at the request). The state's
//     `step_text: 1n` is not a string, so IC-5a refuses it before any request: the fallback is exactly "invalid input" and
//     `invalid_field` is "state.step_text" (IC-5a "any other value of a required field ... -> invalid input naming the field";
//     IC-8 "fallback is exactly one of ...").
//  2. `decision.rules_only?.tier` was "quick". An `invalid input` decision's rules-only arm is the fixed settings labelled
//     "invalid input": {tier: "fixed", label: "invalid input", model, effort} (IC-8).
// Unchanged: fixed_choice, routed and ran all keep the fixed settings with tier null.
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startLog, validRequest } from "./routing-fixtures.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("a state serialization failure preserves fixed settings and the rules-only pick", (t) => {
  resetRouting();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repro-error-fallback-"));
  try {
    const log = startLog(dir);
    const fixed = { vendor: "claude", model: "fixed-model", effort: "xhigh" };
    const decision = decide(validRequest("executor", {
      fixed,
      facts: { tests_docs_only: true },
      state: { step_text: 1n },
    }));
    assert.equal(decision.fallback, "invalid input");
    assert.equal(decision.invalid_field, "state.step_text");
    assert.equal(log.count(), 0);
    for (const choice of [decision.fixed_choice, decision.routed, decision.ran]) {
      assert.deepEqual(choice, { ...fixed, tier: null });
    }
    assert.deepEqual(decision.rules_only, { tier: "fixed", label: "invalid input", model: "fixed-model", effort: "xhigh" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  pinRan(t, "R:routing-repro-error-fallback");
});
