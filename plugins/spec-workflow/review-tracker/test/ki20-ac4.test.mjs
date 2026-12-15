import { test } from "node:test";
import assert from "node:assert/strict";
import { setupIntegrityFlag } from "./helpers/ki20-fixture.mjs";

test("P-4.1 flagged run closes task done when first FIXED attestation answers J-1 OK", async (t) => {
  const h = await setupIntegrityFlag(t, { params: { lane_iter_cap: 3 } });
  const ok = await h.attest("FLAG J-1: OK — fixture\n", "FIXED");
  assert.deepEqual(ok.at.flags, ["J-1 likely_weakened tests/existing.test.mjs"]);
  assert.equal(ok.result.stance, "FIXED");
  assert.equal(ok.result.task_status, "done");
  assert.equal(ok.result.lane_status, "done");
  assert.equal(Object.hasOwn(ok.result, "needs_reattest"), false);
  assert.equal(Object.hasOwn(ok.result, "contradiction"), false);
  assert.equal(h.task().status, "done");
});

test("P-4.2 flagged run closes task done when re-attestation answers J-1 OK with FIXED", async (t) => {
  const h = await setupIntegrityFlag(t, { params: { lane_iter_cap: 3 } });
  const miss1 = await h.attest("", "FIXED");
  assert.equal(miss1.result.needs_reattest, true);
  assert.deepEqual(miss1.result.unanswered_flags, ["J-1"]);
  assert.equal(miss1.result.lane_status, "attesting");

  const ok = await h.attest("FLAG J-1: OK — fixture\n", "FIXED");
  assert.equal(ok.result.stance, "FIXED");
  assert.equal(ok.result.task_status, "done");
  assert.equal(ok.result.lane_status, "done");
  assert.equal(Object.hasOwn(ok.result, "contradiction"), false);
  assert.equal(h.task().status, "done");
});
