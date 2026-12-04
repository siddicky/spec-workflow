import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";
import { pinRan } from "./routing-pins.mjs";

test("a later routed assignment cannot unlock a legacy PARTIAL verdict", (t) => {
  const task = { id: "T-1" };
  const state = {
    lanes: [{
      id: "L-1",
      task_id: task.id,
      history: [
        { iter: 1 },
        { attest: "PARTIAL", reviewed_iter: 1 },
        { iter: 2 },
      ],
    }],
    routing: { mode: "live", decisions: [] },
  };
  assert.equal(attestationLocked(task, "live", state), true);

  state.routing.decisions.push({
    point: "attester",
    task_id: task.id,
    lane: "L-1",
    iteration: 2,
    mode: "live",
    ran: { tier: "quick" },
  });

  assert.equal(
    attestationLocked(task, "live", state),
    true,
    "the only decision belongs to iteration 2, which has no verdict yet",
  );
  pinRan(t, "R:routing-legacy-attestation-lock");
});

test("an abandoned routed attempt cannot unlock a fixed-settings retry", (t) => {
  const task = { id: "T-1" };
  const snapshot = "a".repeat(40);
  const state = {
    lanes: [{
      id: "L-1",
      task_id: task.id,
      history: [
        { iter: 1, head_sha: snapshot },
        { attest: "NOT-FIXED", reviewed_iter: 1, snapshot },
      ],
      attest: {
        stance: "NOT-FIXED",
        iteration: 1,
        snapshot,
        routing: { tier: null },
      },
    }],
    routing: {
      mode: "live",
      decisions: [{
        point: "attester",
        task_id: task.id,
        lane: "L-1",
        iteration: 1,
        mode: "live",
        ran: { tier: "quick" },
      }],
    },
  };

  assert.equal(
    attestationLocked(task, "live", state),
    true,
    "the recorded verdict came from the fixed-settings retry",
  );
  pinRan(t, "R:routing-legacy-attestation-lock");
});
