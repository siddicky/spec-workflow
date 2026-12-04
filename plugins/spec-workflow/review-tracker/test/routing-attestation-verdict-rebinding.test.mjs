import assert from "node:assert/strict";
import test from "node:test";
import { attestationLocked } from "../server/impl.mjs";
import { pinRan } from "./routing-pins.mjs";

const firstHead = "a".repeat(40);
const nextHead = "b".repeat(40);
const decision = (iteration, tier) => ({
  point: "attester", task_id: "T-1", lane: "L-1", iteration, mode: "live", ran: { tier },
});

test("recording a newer verdict cannot rebind a legacy fixed-settings defect", (t) => {
  const task = { id: "T-1" };
  const lane = {
    id: "L-1",
    task_id: task.id,
    iterations: 1,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
    ],
    attest: { stance: "PARTIAL", iteration: 1, snapshot: firstHead, routing: { tier: null } },
  };
  // The routed attempt was abandoned. The retry used the kill switch and saved no decision.
  const state = { lanes: [lane], routing: { mode: "live", decisions: [decision(1, "quick")] } };
  assert.equal(attestationLocked(task, "live", state), true);

  lane.iterations = 2;
  lane.history.push({ iter: 2, head_sha: nextHead });
  lane.attest = { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: null } };
  state.routing.decisions.push(decision(2, null));
  assert.equal(attestationLocked(task, "live", state), true, "iteration 2 is pending");

  // The newer review reports FIXED but still needs its flags answered, so another assignment is needed.
  lane.attest.needs_reattest = ["J-1"];
  task.attest_runs = [{ verdict: "FIXED", ran_tier: null }];
  lane.history.push({ attest_unrecorded: "FIXED", snapshot: nextHead, unanswered_flags: ["J-1"] });
  assert.equal(attestationLocked(task, "live", state), true, "the earlier fixed-settings PARTIAL still governs the retry");
  pinRan(t, "R:routing-attestation-verdict-rebinding");
});

test("reassigning a pending review preserves a stamped high-tier defect", (t) => {
  const ts = "2026-12-03T14:00:00.000Z";
  const task = { id: "T-1", attest_runs: [{ ts, verdict: "PARTIAL", ran_tier: "high" }] };
  const lane = {
    id: "L-1",
    task_id: task.id,
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { ts, attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: "PARTIAL", recorded_at: ts, iteration: 1, snapshot: firstHead, routing: { tier: "high" } },
  };
  const state = { lanes: [lane], routing: { mode: "live", decisions: [decision(1, "high")] } };
  assert.equal(attestationLocked(task, "live", state), false);

  state.routing.decisions.push(decision(2, "high"));
  lane.attest = { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "high" } };
  assert.equal(attestationLocked(task, "live", state), false, "reissuing iteration 2 must still route at the high floor");
  pinRan(t, "R:routing-attestation-verdict-rebinding");
});
