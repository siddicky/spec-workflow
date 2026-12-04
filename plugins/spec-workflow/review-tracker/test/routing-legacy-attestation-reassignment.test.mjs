import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";
import { pinRan } from "./routing-pins.mjs";

const task = { id: "T-1" };
const firstHead = "a".repeat(40);
const nextHead = "b".repeat(40);

function legacyState() {
  const lane = {
    id: "L-1",
    task_id: task.id,
    iterations: 1,
    history: [{ iter: 1, head_sha: firstHead }],
    attest: {
      stance: "NOT-FIXED",
      iteration: 1,
      snapshot: firstHead,
      routing: { tier: null },
    },
  };
  const state = {
    lanes: [lane],
    routing: {
      mode: "live",
      decisions: [{
        point: "attester",
        task_id: task.id,
        lane: lane.id,
        iteration: 1,
        mode: "live",
        ran: { tier: "quick" },
      }],
    },
  };
  return { lane, state };
}

test("a legacy fixed-settings defect stays locked when the next attestation is reassigned", (t) => {
  const { lane, state } = legacyState();
  lane.history.push(
    { attest: "NOT-FIXED", reviewed_iter: 1, snapshot: firstHead },
    { iter: 2, head_sha: nextHead },
  );
  lane.iterations = 2;
  assert.equal(attestationLocked(task, "live", state), true);

  state.routing.decisions.push({
    point: "attester",
    task_id: task.id,
    lane: lane.id,
    iteration: 2,
    mode: "live",
    ran: { tier: null },
  });
  lane.attest = {
    stance: null,
    iteration: 2,
    snapshot: nextHead,
    routing: { tier: null },
  };

  assert.equal(
    attestationLocked(task, "live", state),
    true,
    "a pending assignment must not erase the prior fixed-settings defect",
  );
  pinRan(t, "R:routing-legacy-attestation-reassignment");
});

test("a legacy fixed-settings verdict awaiting flag answers holds the lock", (t) => {
  const { lane, state } = legacyState();
  lane.attest.stance = null;
  lane.attest.needs_reattest = ["J-1"];
  lane.history.push({
    attest_unrecorded: "NOT-FIXED",
    snapshot: firstHead,
    unanswered_flags: ["J-1"],
  });

  assert.equal(
    attestationLocked(task, "live", state),
    true,
    "the only routed decision was abandoned before the fixed-settings review",
  );
  pinRan(t, "R:routing-legacy-attestation-reassignment");
});
