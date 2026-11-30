import assert from "node:assert/strict";
import test from "node:test";
import { nextActions, pausedHints } from "../server/orchestration.mjs";

test("a paused retry offers only reset and preserves permitted records", () => {
  const hints = pausedHints([
    "reset_lane L-3 then assign_lane_iteration T-1",
    "assign_lane_iteration T-2",
    "record_lane_iteration L-4",
  ]);
  assert.deepEqual(hints, ["reset_lane L-3", "record_lane_iteration L-4"]);
  const actions = nextActions("fixture", hints, { paused: true });
  assert.deepEqual(actions.map(({ tool, args }) => [tool, args.lane_id]), [
    ["reset_lane", "L-3"],
    ["record_lane_iteration", "L-4"],
  ]);
  assert.ok(actions.every((action) => !action.mechanical));
});
