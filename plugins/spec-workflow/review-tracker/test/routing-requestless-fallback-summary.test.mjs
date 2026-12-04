import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./routing-ac1011-flow.mjs";

test("a missing-key fallback contributes no Jev request or latency", async () => {
  const { F, build, plan, call } = await setup("requestless-fallback");
  const b = await build("missing-key", plan({
    slug: "missing-key",
    steps: [{ files: "src/a.mjs", check: "test -f README.md" }],
  }), { routing: "live" });
  await F.route(b, ["T-1"]);
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  delete process.env.TYPESAFE_API_KEY;
  await F.assignIteration(b, "T-1");

  const [decision] = F.decisionsOf(b, "executor");
  assert.equal(decision.fallback, "missing key");

  const { executor } = call("impl_status", { run_id: b.run.run_id }).routing.summary;
  assert.deepEqual({
    decisions: executor.decisions,
    fallbacks: executor.fallbacks,
    requests: executor.requests,
    median: executor.latency_median_ms,
    max: executor.latency_max_ms,
  }, {
    decisions: 1,
    fallbacks: { "missing key": 1 },
    requests: 0,
    median: null,
    max: null,
  });
});
