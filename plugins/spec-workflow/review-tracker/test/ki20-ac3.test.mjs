import { test } from "node:test";
import assert from "node:assert/strict";
import { setupIntegrityFlag, setupReproFlag } from "./helpers/ki20-fixture.mjs";

test("P-3.1 unflagged run keeps legacy second-miss FIXED acceptance and exact response shape", async (t) => {
  const h = await setupIntegrityFlag(t, { params: { monotonic_gate: false, lane_iter_cap: 3 } });
  assert.equal(h.state().monotonic_gate, undefined);

  const miss1 = await h.attest("", "FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 likely_weakened tests/existing.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);

  const miss2 = await h.attest("", "FIXED");
  assert.deepEqual(Object.keys(miss2.result).sort(), [
    "evidence",
    "flags",
    "lane_id",
    "lane_status",
    "next",
    "repros",
    "stance",
    "task_id",
    "task_status",
    "unanswered_flags",
  ]);
  assert.equal(miss2.result.stance, "FIXED");
  assert.deepEqual(miss2.result.flags, ["J-1 UNANSWERED"]);
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.lane_status, "done");
  assert.equal(miss2.result.task_status, "done");
  assert.equal(miss2.result.next, "done");
  assert.equal(Object.hasOwn(miss2.result, "contradiction"), false);
  assert.equal(h.task().status, "done");
});

test("P-3.2 unflagged run still marks unanswered repro_edited flag answered on second PARTIAL", async (t) => {
  const h = await setupReproFlag(t, { params: { monotonic_gate: false, lane_iter_cap: 3 }, mode: "edited" });
  assert.equal(h.state().monotonic_gate, undefined);

  const miss1 = await h.attest("", "PARTIAL");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);

  const miss2 = await h.attest("", "PARTIAL");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(h.reps()[0].edits[0].answered, true);
});
