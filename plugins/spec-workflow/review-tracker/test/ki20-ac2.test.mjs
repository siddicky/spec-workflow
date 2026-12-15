import { test } from "node:test";
import assert from "node:assert/strict";
import { contradictionFor, setupReproFlag } from "./helpers/ki20-fixture.mjs";

const EXPECTED_J1 = contradictionFor("J-1");
const EXPECTED_J2 = contradictionFor("J-2");

test("P-2.1 flagged run demotes repeated-miss FIXED with unanswered repro_edited flag to PARTIAL and keeps task open", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited" });
  const miss1 = await h.attest("", "FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);
  assert.equal(miss1.result.lane_status, "attesting");

  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.contradiction, EXPECTED_J1);
  assert.equal(miss2.result.evidence, `${EXPECTED_J1} | attester: fixture finding`);
  assert.equal(miss2.result.lane_status, "checking");
  assert.notEqual(miss2.result.task_status, "done");
  assert.notEqual(h.task().status, "done");
  assert.equal(h.task().accepted_on_unconfirmed, undefined);
  assert.equal(miss2.result.accepted_on_unconfirmed, undefined);
});

test("P-2.2 control: answering repro_edited flag OK with FIXED on re-attestation closes the task done", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited" });
  const miss1 = await h.attest("", "FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);

  const ok = await h.attest("FLAG J-1: OK — fixture\n", "FIXED");
  assert.equal(ok.result.stance, "FIXED");
  assert.equal(ok.result.contradiction, undefined);
  assert.equal(ok.result.lane_status, "done");
  assert.equal(ok.result.task_status, "done");
  assert.equal(h.task().status, "done");
});

test("P-2.3 flagged run demotes repeated-miss FIXED with unanswered repro_deleted flag to PARTIAL", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 4 }, mode: "deleted" });
  const miss1 = await h.attest("", "FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_deleted tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);
  assert.equal(miss1.result.lane_status, "attesting");

  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.contradiction, EXPECTED_J1);
  assert.equal(miss2.result.lane_status, "checking");
  assert.notEqual(miss2.result.task_status, "done");
  assert.notEqual(h.task().status, "done");
});

test("P-2.4 flagged run returns lane and task at lane_iter_cap on repeated-miss FIXED with unanswered repro_edited flag", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 2 }, mode: "edited" });
  const miss1 = await h.attest("", "FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);

  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.contradiction, EXPECTED_J1);
  assert.equal(miss2.result.lane_status, "returned");
  assert.equal(miss2.result.task_status, "returned");
  assert.equal(h.task().status, "returned");
});

test("P-2.5 unanswered repro_edited flag stays unanswered after demoted FIXED and is asked again on the next iteration", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited" });
  const miss1 = await h.attest("", "FIXED");
  assert.equal(miss1.result.needs_reattest, true);
  const miss2 = await h.attest("", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.equal(miss2.result.contradiction, EXPECTED_J1);
  assert.equal(h.reps()[0].edits[0].answered, false);

  const iter3 = await h.iterate("echo '// iter 3' >> src/f.mjs");
  assert.equal(iter3.rec.lane_status, "attesting");

  const nextMiss = await h.attest("", "FIXED");
  assert.deepEqual(nextMiss.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(nextMiss.result.needs_reattest, true);
  assert.equal(nextMiss.result.lane_status, "attesting");
  assert.notEqual(h.task().status, "done");

  const answered = await h.attest("FLAG J-1: OK — fixture\n", "FIXED");
  assert.equal(answered.result.stance, "FIXED");
  assert.equal(answered.result.contradiction, undefined);
  assert.equal(answered.result.lane_status, "done");
  assert.equal(answered.result.task_status, "done");
  assert.equal(h.task().status, "done");
  assert.equal(h.reps()[0].edits[0].answered, true);
});

test("P-2.6 unanswered repro_edited flag stays unanswered after a repeated-miss PARTIAL and is asked again next iteration", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited" });
  const miss1 = await h.attest("", "PARTIAL");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);

  const miss2 = await h.attest("", "PARTIAL");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.lane_status, "checking");
  assert.equal(h.reps()[0].edits[0].answered, false);

  const iter3 = await h.iterate("echo '// iter 3' >> src/f.mjs");
  assert.equal(iter3.rec.lane_status, "attesting");

  const nextAssign = await h.assign();
  assert.deepEqual(nextAssign.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
});

test("P-2.6 unanswered repro_edited flag stays unanswered after a repeated-miss NOT-FIXED and is asked again next iteration", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited" });
  const miss1 = await h.attest("", "NOT-FIXED");
  assert.deepEqual(miss1.at.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
  assert.equal(miss1.result.needs_reattest, true);

  const miss2 = await h.attest("", "NOT-FIXED");
  assert.equal(miss2.result.stance, "NOT-FIXED");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-1"]);
  assert.equal(miss2.result.lane_status, "checking");
  assert.equal(h.reps()[0].edits[0].answered, false);

  const iter3 = await h.iterate("echo '// iter 3' >> src/f.mjs");
  assert.equal(iter3.rec.lane_status, "attesting");

  const nextAssign = await h.assign();
  assert.deepEqual(nextAssign.flags, ["J-1 repro_edited tests/R-1.test.mjs"]);
});

test("P-2.7 mixed answers: J-1 OK and J-2 omitted marks R-1 answered, keeps R-2 unanswered, demotes FIXED naming J-2", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited", ids: ["R-1", "R-2"] });
  const miss1 = await h.attest("FLAG J-1: OK — fixture\n", "FIXED");
  assert.deepEqual(miss1.at.flags, [
    "J-1 repro_edited tests/R-1.test.mjs",
    "J-2 repro_edited tests/R-2.test.mjs",
  ]);
  assert.equal(miss1.result.needs_reattest, true);
  assert.deepEqual(miss1.result.unanswered_flags, ["J-2"]);

  const miss2 = await h.attest("FLAG J-1: OK — fixture\n", "FIXED");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-2"]);
  assert.equal(miss2.result.contradiction, EXPECTED_J2);
  assert.equal(miss2.result.evidence, `${EXPECTED_J2} | attester: fixture finding`);
  assert.equal(miss2.result.lane_status, "checking");
  assert.notEqual(miss2.result.task_status, "done");
  assert.notEqual(h.task().status, "done");

  const r1 = h.reps().find((r) => r.id === "R-1");
  const r2 = h.reps().find((r) => r.id === "R-2");
  assert.equal(r1.edits[0].answered, true);
  assert.equal(r2.edits[0].answered, false);

  const iter3 = await h.iterate("echo '// iter 3' >> src/f.mjs");
  assert.equal(iter3.rec.lane_status, "attesting");

  const nextAssign = await h.assign();
  assert.deepEqual(nextAssign.flags, ["J-1 repro_edited tests/R-2.test.mjs"]);
});

test("P-2.7 mixed answers: J-1 PROBLEM and J-2 omitted marks R-1 answered and keeps R-2 unanswered", async (t) => {
  const h = await setupReproFlag(t, { params: { lane_iter_cap: 3 }, mode: "edited", ids: ["R-1", "R-2"] });
  const miss1 = await h.attest("FLAG J-1: PROBLEM — weakened assertion\n", "PARTIAL");
  assert.deepEqual(miss1.at.flags, [
    "J-1 repro_edited tests/R-1.test.mjs",
    "J-2 repro_edited tests/R-2.test.mjs",
  ]);
  assert.equal(miss1.result.needs_reattest, true);
  assert.deepEqual(miss1.result.unanswered_flags, ["J-2"]);

  const miss2 = await h.attest("FLAG J-1: PROBLEM — weakened assertion\n", "PARTIAL");
  assert.equal(miss2.result.stance, "PARTIAL");
  assert.deepEqual(miss2.result.unanswered_flags, ["J-2"]);
  assert.equal(miss2.result.lane_status, "checking");
  assert.notEqual(h.task().status, "done");

  const r1 = h.reps().find((r) => r.id === "R-1");
  const r2 = h.reps().find((r) => r.id === "R-2");
  assert.equal(r1.edits[0].answered, true);
  assert.equal(r2.edits[0].answered, false);

  const iter3 = await h.iterate("echo '// iter 3' >> src/f.mjs");
  assert.equal(iter3.rec.lane_status, "attesting");

  const nextAssign = await h.assign();
  assert.deepEqual(nextAssign.flags, ["J-1 repro_edited tests/R-2.test.mjs"]);
});
