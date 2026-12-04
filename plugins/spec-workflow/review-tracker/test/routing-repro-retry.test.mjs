// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. The child's output format (IC-8) still reports a handled failure as {ok: false, error: "error: <message>"}
// and the child does not check answers (IC-4 is checked by router.mjs), so a persistent 429 still ends in an error naming the
// second attempt. Only the state sent is now a complete IC-5 executor state built by validRequest.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { questions } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { validRequest } from "./routing-fixtures.mjs";

test("a persistent 429 makes at most one retry", (t) => {
  const fetchStub = `
    let calls = 0;
    globalThis.fetch = async () => new Response(
      JSON.stringify({ message: "attempt-" + ++calls }),
      {
        status: 429,
        headers: { "content-type": "application/json", "retry-after-ms": "0" },
      },
    );
  `;
  const env = {
    ...process.env,
    TYPESAFE_API_KEY: "synthetic-local-test",
    NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(fetchStub),
  };
  delete env.REVIEW_TRACKER_JEV_FAKE;
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../server/router-request.mjs", import.meta.url))],
    {
      env,
      input: JSON.stringify({ state: validRequest("executor").state, questions: questions(), timeout_ms: 3500 }),
      encoding: "utf8",
      timeout: 4000,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok, false);
  assert.match(result.error, /\battempt-2\b/);
  pinRan(t, "R:routing-repro-retry");
});
