// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes:
//  1. `decision.fallback` matched /malformed answers/. A Score whose `probabilities` is an array (not an object with the keys
//     "0".."4") violates IC-4, which is a fallback of exactly "invalid answer" (IC-4, IC-8).
// Unchanged: `ran` is the fixed settings. The HTTP answer is now a complete IC-4 answer set (validAnswers) with only
// complexity's probabilities replaced; the request is a validRequest.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pinRan } from "./routing-pins.mjs";
import { validAnswers, validRequest } from "./routing-fixtures.mjs";

test("an invalid probability map in a successful HTTP response causes a fallback", (t) => {
  const router = new URL("../server/router.mjs", import.meta.url).href;
  const answers = validAnswers({ complexity: { probabilities: [0.1, 0.1, 0.6, 0.1, 0.1] } });
  const fetchStub = `
    globalThis.fetch = async () => Response.json({
      model: "local-test", usage: { input_tokens: 1, output_tokens: 1 },
      answers: ${JSON.stringify(answers)},
    });
  `;
  const request = validRequest("executor", { fixed: { vendor: "codex", model: "fixed-model", effort: "high" } });
  const script = `
    import { decide } from ${JSON.stringify(router)};
    const decision = decide(${JSON.stringify(request)});
    process.stdout.write(JSON.stringify(decision));
  `;
  const env = {
    ...process.env, TYPESAFE_API_KEY: "synthetic-local-test",
    NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(fetchStub),
  };
  for (const key of ["REVIEW_TRACKER_JEV_FAKE", "SPEC_ROUTING", "NODE_TEST_CONTEXT"]) delete env[key];
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const decision = JSON.parse(result.stdout);
  assert.equal(decision.fallback, "invalid answer");
  assert.deepEqual(decision.ran, { vendor: "codex", model: "fixed-model", effort: "high", tier: null });
  pinRan(t, "R:routing-repro-malformed-http-probabilities");
});
