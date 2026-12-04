import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";
import { pinRan } from "./routing-pins.mjs";

test("a pending retry on the same snapshot cannot claim an unanswered legacy fixed-settings verdict", (t) => {
  const task = { id: "T-1" };
  const snapshot = "a".repeat(40);
  const lane = {
    id: "L-1", task_id: task.id, attest_count: 1,
    history: [
      { iter: 1, head_sha: snapshot },
      { attest_unrecorded: "NOT-FIXED", snapshot, unanswered_flags: ["J-1"] },
    ],
    attest: {
      stance: null, iteration: 1, snapshot, needs_reattest: ["J-1"],
      routing: { tier: null },
    },
  };
  const state = { lanes: [lane], routing: { decisions: [] } };
  assert.equal(attestationLocked(task, "live", state), true);

  // A pre-upgrade retry is already pending on the same commit when the tracker resumes.
  lane.attest_count = 2;
  lane.attest = { stance: null, iteration: 1, snapshot, routing: { tier: "high" } };
  state.routing.decisions.push({
    point: "attester", task_id: task.id, lane: lane.id, iteration: 1,
    mode: "live", ran: { tier: "high" },
  });

  assert.equal(attestationLocked(task, "live", state), true,
    "the pending high retry did not return the earlier fixed-settings verdict");
  pinRan(t, "R:routing-legacy-attestation-pending-same-head");
});
