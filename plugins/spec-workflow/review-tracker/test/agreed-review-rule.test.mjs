import assert from "node:assert/strict";
import test from "node:test";
import { agreedBaselineFailed } from "../bin/lane-iter.mjs";
import { parseDiscoveries } from "../server/orchestration.mjs";

test("the agreed baseline must fail with the exact observed outcome", () => {
  const failed = { exit: 1, acceptance_valid: true };
  assert.equal(agreedBaselineFailed(failed, "value is stale\n", "value is stale"), true);
  assert.equal(agreedBaselineFailed({ ...failed, exit: 0 }, "value is stale", "value is stale"), false);
  assert.equal(agreedBaselineFailed({ ...failed, exit: 127 }, "value is stale", "value is stale"), false);
  assert.equal(agreedBaselineFailed({ ...failed, acceptance_valid: false }, "value is stale", "value is stale"), false);
  assert.equal(agreedBaselineFailed(failed, "value was stale", "value is stale"), false);
});

test("an independent discovery can accompany a FIXED verdict", () => {
  const output = [
    "DISCOVERY: concurrent writer | report lag | fixture B",
    "DISCOVERY: incomplete",
    "ATTEST T-1: FIXED — agreed check passes",
  ].join("\n");
  assert.deepEqual(parseDiscoveries(output), [
    { trigger: "concurrent writer", consequence: "report lag", evidence: "fixture B" },
  ]);
});
