// Reproduction: a Score whose probability map is null is a malformed answer, not a routable one.
//
// Ported to the input contract. Assertions changed:
//   - `d.fallback` was "error: malformed answers"  ->  "invalid answer". IC-4 / IC-8: any answer violation (here a null
//     `probabilities`) is the `invalid answer` fallback; the reasons are exactly the IC-8 list.
// Kept: routed and ran are the fixed settings. The mocked child output is a valid IC-8 child answer carrying the bad answers.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validAnswers, validRequest } from "./routing-fixtures.mjs";

test("a null Score probability map gives a malformed-answers fallback", (t) => {
  resetRouting();
  t.mock.method(childProcess, "spawnSync", () => ({
    status: 0,
    stdout: JSON.stringify({
      ok: true,
      answers: validAnswers({ complexity: { probabilities: null } }),
      model: "fake-routing",
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  }));
  syncBuiltinESMExports();
  try {
    const req = validRequest("executor");
    const fixed = req.fixed;
    const d = decide(req);
    assert.equal(d.fallback, "invalid answer");
    assert.deepEqual(d.routed, { ...fixed, tier: null });
    assert.deepEqual(d.ran, { ...fixed, tier: null });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-null-score-probabilities");
});
