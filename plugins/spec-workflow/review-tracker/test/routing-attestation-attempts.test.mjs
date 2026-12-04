// The recovered attestation verdicts of the model-routing plan's attester lock (step 5, F-021 recovery): a
// defect verdict is bound to the settings of the ONE attestation attempt that actually produced it, and nothing
// recorded later changes that binding or hides it — not a newer assignment on the same lane, not a newer stamp
// on the task, not a decision saved by a different attempt of the same iteration. The lock releases only when
// the attempt that produced the defect is identified and its launch tier is one the policy knows; every state
// that leaves the attempt unidentified holds the fixed settings. These are direct unit cases of the four
// behaviours: a pending newer assignment, an unrecorded defect verdict, the first stamp after the upgrade, and
// the legitimate release. Expected values come from that rule, not from the recovery code.
import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";

const firstHead = "a".repeat(40);
const nextHead = "b".repeat(40);

function stateOf(lane, decisions) {
  return { lanes: [lane], routing: { mode: "live", decisions } };
}

test("a stored assignment that has produced no verdict yet says nothing about an earlier fixed-settings verdict", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "NOT-FIXED", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: null } },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 2, mode: "live", ran: { tier: "standard" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    true,
    "two attempts ran the lane's attester decisions and the verdict cannot be told between them",
  );
});

test("an unrecorded defect verdict is bound to the stored assignment that returned it, not to the abandoned decision of its iteration", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 1,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest_unrecorded: "NOT-FIXED", snapshot: firstHead, unanswered_flags: ["J-1"] },
    ],
    attest: { stance: null, iteration: 1, snapshot: firstHead, routing: { tier: null }, needs_reattest: ["J-1"] },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    true,
    "the stored assignment ran the fixed settings and left the verdict unrecorded; the quick decision was abandoned",
  );
});

test("the first stamp written after the upgrade does not supersede an earlier legacy fixed-settings defect", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: null } },
  };
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ verdict: "FIXED", ran_tier: null }] }, "live", stateOf(lane, [
      { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: null } },
      { point: "attester", task_id: "T-1", lane: "L-1", iteration: 2, mode: "live", ran: { tier: null } },
    ])),
    true,
    "the stamps are an addition to the recovered history, never a replacement for it",
  );
});

test("a defect verdict whose own attempt ran at a known tier releases the lock", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 1,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
    ],
    attest: { stance: "PARTIAL", iteration: 1, snapshot: firstHead, routing: { tier: "quick" } },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    false,
    "the stored assignment produced the verdict at quick, so monotonicity covers the next attestation",
  );
});
