import assert from "node:assert/strict";
import test from "node:test";
import { resumeNote } from "../server/orchestration.mjs";

test("a regenerated note uses the current attempt and live next action", () => {
  const state = {
    run_id: "run", wave: 2, revision: 4, status: "open", tasks: [],
    waves: [{ gate: { status: "HELD", cycle: 1, unresolved: ["F-1"] } }],
    lanes: [{ id: "L-1", task_id: "T-1", status: "running", attempt_id: "earlier", out_dir: "/earlier" }],
  };
  const details = { heads: { repo: "abc" }, previous: "/boundary.json", dispatcherLock: "/dispatch.lock" };
  const status = { lanes: [{ id: "L-1", reported_status: "running" }], next_actions: [] };
  const old = resumeNote(state, status, details);
  state.revision++;
  Object.assign(state.lanes[0], { attempt_id: "current", out_dir: "/current" });
  status.lanes[0].reported_status = "finished_unrecorded";
  status.next_actions = [{ tool: "record_lane_iteration", command: "private execution command" }];
  const fresh = resumeNote(state, status, details);
  assert.equal(fresh.revision, old.revision + 1);
  assert.equal(fresh.lanes[0].result_path, "/current/result.json");
  assert.equal(fresh.lanes[0].attempt_id, "current");
  assert.equal(fresh.lanes[0].status, "finished_unrecorded");
  assert.deepEqual(fresh.next_tools, ["record_lane_iteration"]);
  assert.deepEqual(fresh.gate.unresolved, ["F-1"]);
  assert.doesNotMatch(JSON.stringify(fresh), /earlier|private execution command/);
});
