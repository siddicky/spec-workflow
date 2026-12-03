// Reproduction: a TypeSafe HTTP Score without its required type is rejected.
//
// Ported to the input contract. Assertions changed:
//   - the incomplete run's `d.fallback` was "error: malformed answers"  ->  "invalid answer". IC-4 / IC-8: a Score without
//     `type` is an IC-4 violation, the `invalid answer` fallback.
//   - the fetch stub in a NODE_OPTIONS preload is replaced by the local HTTP server of routing-fixtures (the test hook of PD-2);
//     the answers use the real legend of questions() (IC-4).
// Kept: the complete Score runs the `standard` tier; the incomplete one runs the fixed settings.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startHttpServer, useHttp, validAnswers, validRequest } from "./routing-fixtures.mjs";

test("a TypeSafe HTTP Score without its required type is rejected", async (t) => {
  resetRouting();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-repro-http-type-"));
  const server = await startHttpServer(dir);
  try {
    useHttp(server.baseUrl);
    const req = validRequest("executor");
    const fixed = req.fixed;
    const run = (answers) => {
      server.respond({ model: "local-test", usage: { input_tokens: 1, output_tokens: 1 }, answers });
      return decide(validRequest("executor"));
    };

    assert.equal(run(validAnswers()).ran.tier, "standard");
    const d = run(validAnswers({ complexity: { type: undefined } }));
    assert.equal(d.fallback, "invalid answer");
    assert.deepEqual(d.ran, { ...fixed, tier: null });
  } finally {
    server.stop();
    resetRouting();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  pinRan(t, "R:routing-repro-missing-http-score-type");
});
