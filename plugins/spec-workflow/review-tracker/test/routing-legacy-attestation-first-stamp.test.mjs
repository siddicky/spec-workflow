import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";
import { pinRan } from "./routing-pins.mjs";

test("creating the first stamp for an unrecorded FIXED verdict preserves a legacy defect lock", (t) => {
  const task = { id: "T-1" };
  const firstHead = "a".repeat(40);
  const nextHead = "b".repeat(40);
  const lane = {
    id: "L-1",
    task_id: task.id,
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: null } },
  };
  const state = {
    lanes: [lane],
    routing: {
      mode: "live",
      decisions: [1, 2].map((iteration) => ({
        point: "attester",
        task_id: task.id,
        lane: lane.id,
        iteration,
        ran: { tier: null },
      })),
    },
  };
  assert.equal(attestationLocked(task, "live", state), true);

  task.attest_runs = [{ verdict: "FIXED", ran_tier: null }];
  lane.attest.needs_reattest = ["J-1"];
  lane.history.push({ attest_unrecorded: "FIXED", snapshot: nextHead, unanswered_flags: ["J-1"] });

  assert.equal(
    attestationLocked(task, "live", state),
    true,
    "the first stamp does not supersede the earlier PARTIAL that ran fixed settings",
  );
  pinRan(t, "R:routing-legacy-attestation-first-stamp");
});
