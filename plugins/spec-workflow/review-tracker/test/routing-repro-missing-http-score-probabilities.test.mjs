// Reproduction: an HTTP Score without its per-level probabilities falls back.
//
// Ported to the input contract. Assertions changed:
//   - `d.fallback` was "error: malformed answers"  ->  "invalid answer". IC-4 / IC-8: a Score without `probabilities` is an
//     IC-4 violation, which from any path (here HTTP, through the SDK in the child) is the `invalid answer` fallback.
//   - the fetch stub in a NODE_OPTIONS preload is replaced by the local HTTP server of routing-fixtures (the test hook of PD-2);
//     the answers use the real legend of questions() (IC-4: the legend must equal the level descriptions sent).
// Kept: routed and ran are the fixed settings.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startHttpServer, useHttp, validAnswers, validRequest } from "./routing-fixtures.mjs";

test("an HTTP Score without its per-level probabilities falls back", async (t) => {
  resetRouting();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-repro-http-probs-"));
  const server = await startHttpServer(dir);
  try {
    useHttp(server.baseUrl);
    server.respond({
      model: "local-test", usage: { input_tokens: 1, output_tokens: 1 },
      answers: validAnswers({ complexity: { probabilities: undefined } }),
    });
    const req = validRequest("executor");
    const fixed = req.fixed;
    const d = decide(req);
    assert.equal(d.fallback, "invalid answer");
    assert.deepEqual(d.routed, { ...fixed, tier: null });
    assert.deepEqual(d.ran, d.routed);
  } finally {
    server.stop();
    resetRouting();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  pinRan(t, "R:routing-repro-missing-http-score-probabilities");
});
