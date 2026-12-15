import { test } from "node:test";
import assert from "node:assert/strict";
import { contradictionFor, setupIntegrityFlag } from "./helpers/ki20-fixture.mjs";

const EXPECTED = contradictionFor("J-1");

test("P-1.1 flagged run demotes repeated-miss FIXED with unanswered test-integrity flag to PARTIAL and keeps task open", async (t) => {
  const h = await setupIntegrityFlag(t, { params: { lane_iter_cap: 3 } });
  const miss1 = await h.attest("", "FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 likely_weakened tests/existing.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);
  assert.deepEqual(miss1.result.unanswered_flags, ["J-1"]);
  assert.equal(miss1.result.lane_status, "attesting");
  assert.equal(h.lane().status, "attesting");

  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.contradiction, EXPECTED);
  assert.equal(miss2.result.evidence, `${EXPECTED} | attester: fixture finding`);
  assert.equal(miss2.result.lane_status, "checking");
  assert.notEqual(miss2.result.task_status, "done");
  assert.notEqual(h.task().status, "done");
  assert.equal(h.task().accepted_on_unconfirmed, undefined);
  assert.equal(miss2.result.accepted_on_unconfirmed, undefined);
});

test("P-1.2 flagged run returns lane and task at lane_iter_cap on repeated-miss FIXED with unanswered flag", async (t) => {
  const h = await setupIntegrityFlag(t, { params: { lane_iter_cap: 2 } });
  const miss1 = await h.attest("", "FIXED");
  assert.equal(miss1.result.needs_reattest, true);
  assert.equal(miss1.result.lane_status, "attesting");

  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.contradiction, EXPECTED);
  assert.equal(miss2.result.lane_status, "returned");
  assert.equal(miss2.result.task_status, "returned");
  assert.equal(h.task().status, "returned");
  assert.equal(h.task().accepted_on_unconfirmed, undefined);
});

test("P-1.3 lane history records PARTIAL, unanswered_flags and the new contradiction text after repeated-miss FIXED", async (t) => {
  const h = await setupIntegrityFlag(t, { params: { lane_iter_cap: 3 } });
  const miss1 = await h.attest("", "FIXED");
  assert.equal(miss1.result.needs_reattest, true);
  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.equal(miss2.result.contradiction, EXPECTED);

  const last = h.lane().history.at(-1);
  assert.equal(last.attest, "PARTIAL");
  assert.deepEqual(last.unanswered_flags, ["J-1"]);
  assert.equal(last.contradiction, EXPECTED);
});

test("P-1.4 flagged run with an agreed review rule keeps the existing review-rule contradiction text", async (t) => {
  const h = await setupIntegrityFlag(t, {
    params: { lane_iter_cap: 3 },
    reviewRule: { rule: "always keep value exported", command: "test -f src/f.mjs", fails_with: "missing", passes_with: "ok" },
  });
  const miss1 = await h.attest("", "FIXED");
  assert.equal(miss1.result.needs_reattest, true);

  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.contradiction, "agreed review has unanswered integrity flags: J-1");
  assert.equal(miss2.result.evidence, "agreed review has unanswered integrity flags: J-1 | attester: fixture finding");
  assert.equal(miss2.result.lane_status, "checking");
  assert.notEqual(h.task().status, "done");
});
