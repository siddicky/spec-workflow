// Reproduction: a mistyped protected-path fact must not let an attester run below `high`.
//
// Ported to the input contract. Assertions changed:
//   - `d.fallback` matched /protected/ and the request count was 0  ->  there is no fallback and exactly one request was made.
//     IC-1: a `protected` fact that is not exactly `false` counts as `true` and is not an error, so the attester is routed.
//   - `d.ran` equalled the fixed settings  ->  `d.ran` is the codex `high` menu entry (the protected-path floor lifts the
//     (0, 0) answers from quick to high; guard PD-10). Fails toward safety instead of falling back.
// Kept: `d.routed` equals `d.ran`. The mocked child output is a valid IC-8 / IC-4 child answer.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide, defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { answersAt, resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a mistyped protected-path fact fails closed before inference", (t) => {
  resetRouting();
  const spawn = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0,
    stdout: JSON.stringify({ ok: true, answers: answersAt(0, 0), model: "fake-routing", usage: { input_tokens: 1, output_tokens: 1 } }),
  }));
  syncBuiltinESMExports();
  try {
    const req = validRequest("attester", { facts: { protected: "true", tests_docs_only: true } });
    const high = defaultMenu().codex.find((e) => e.tier === "high");
    const d = decide(req);
    assert.deepEqual(d.ran, { vendor: "codex", model: req.fixed.model, effort: high.effort, tier: "high" });
    assert.deepEqual(d.routed, d.ran);
    assert.equal(d.fallback, undefined);
    assert.equal(spawn.mock.callCount(), 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-mistyped-protected-fact");
});
