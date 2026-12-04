import test from "node:test";
import assert from "node:assert/strict";
import { read, setup } from "./routing-ac1011-flow.mjs";

test("an implementation run without decisions has three zero-count routing rows", async () => {
  const { build, plan, call } = await setup("empty-impl-summary");
  const b = await build("empty", plan({
    slug: "empty",
    steps: [{ files: "src/a.mjs", check: "test -f README.md" }],
  }), { routing: "live" });
  assert.deepEqual(read(b.run.state_file).routing.decisions, []);

  const row = {
    decisions: 0,
    fixed_arm: 0,
    rules_only: { quick: 0, standard: 0, high: 0, fixed: 0 },
    routed: { quick: 0, standard: 0, high: 0 },
    fallbacks: {},
    fixed: 0,
    escalations: 0,
    floors: 0,
    requests: 0,
    latency_median_ms: null,
    latency_max_ms: null,
  };
  const { summary } = call("impl_status", { run_id: b.run.run_id }).routing;
  assert.deepEqual(summary, { executor: row, attester: row, gate: row });
});
