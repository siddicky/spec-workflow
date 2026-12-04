import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";
import { pinRan } from "./routing-pins.mjs";

test("a decision without an iteration cannot claim an unnumbered verdict on a multi-attempt legacy lane", (t) => {
  const task = { id: "T-1" };
  const lane = {
    id: "L-1", task_id: task.id, attest_count: 2,
    history: [{ attest: "PARTIAL" }],
  };
  const decisions = [
    { point: "attester", task_id: task.id, lane: lane.id, ran: { tier: "quick" } },
    { point: "attester", task_id: task.id, lane: lane.id, iteration: 2, ran: { tier: null } },
  ];

  assert.equal(attestationLocked(task, "live", { lanes: [lane], routing: { decisions } }), true,
    "the verdict carries no iteration and the lane has more than one decision");
  pinRan(t, "R:routing-legacy-attestation-unnumbered-decision");
});
